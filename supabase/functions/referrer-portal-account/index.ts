import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import { sessionGuardResponse } from "../_shared/active-session.ts";

// Referrer portal phase 1: staff-side account provisioning for external
// referring doctors. Actions:
//   create_login   - create the auth user with a one-time temporary
//                    password returned once to the staff member, who hands
//                    it to the doctor; the doctor must change it at first
//                    login (must_change_password). No email is sent.
//   reset_password - set a new temporary password, returned once, and
//                    force a change at next login.
// Suspending/reactivating is a plain status update through RLS in the UI
// and takes effect on every portal RPC immediately.

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });
}

const allowedRoles = new Set(["system_owner", "admin", "manager"]);

function randomTemporaryPassword() {
  const bytes = crypto.getRandomValues(new Uint8Array(18));
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%";
  return Array.from(bytes, (byte) => alphabet[byte % alphabet.length]).join("");
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
    if (!supabaseUrl || !serviceKey || !anonKey) return jsonResponse({ error: "Server configuration error" }, 500);

    const authorization = req.headers.get("Authorization") ?? "";
    if (!authorization) return jsonResponse({ error: "Unauthorized" }, 401);

    const callerClient = createClient(supabaseUrl, anonKey, { global: { headers: { Authorization: authorization } } });
    const { data: callerData, error: callerError } = await callerClient.auth.getUser();
    if (callerError || !callerData.user) return jsonResponse({ error: "Unauthorized" }, 401);

    const guard = await sessionGuardResponse(callerClient, jsonResponse);
    if (guard) return guard;

    const admin = createClient(supabaseUrl, serviceKey);
    const body = await req.json().catch(() => ({}));
    const action = typeof body.action === "string" ? body.action : "";
    const doctorId = typeof body.referring_doctor_id === "string" ? body.referring_doctor_id : "";
    if (!doctorId || !["create_login", "reset_password"].includes(action)) {
      return jsonResponse({ error: "action and referring_doctor_id are required" }, 400);
    }

    // Authorization before the doctor row is read.
    const { data: roles } = await admin.from("user_roles").select("role").eq("user_id", callerData.user.id);
    const callerRoles = new Set((roles ?? []).map((row: { role: string }) => String(row.role)));
    const isSystemOwner = callerRoles.has("system_owner");
    if (!Array.from(callerRoles).some((role) => allowedRoles.has(role))) {
      return jsonResponse({ error: "Forbidden" }, 403);
    }
    let scope: Set<string> | null = null;
    if (!isSystemOwner) {
      const { data: links } = await admin.from("staff_branches").select("branch_id").eq("user_id", callerData.user.id).limit(500);
      scope = new Set((links ?? []).map((row: { branch_id: string }) => String(row.branch_id)));
    }

    const notFound = () => jsonResponse({ error: "Referring doctor not found" }, 404);
    const { data: doctor, error: doctorError } = await admin
      .from("referring_doctors")
      .select("id,branch_id,email,name_ar,name_en,auth_user_id,status")
      .eq("id", doctorId)
      .maybeSingle();
    if (doctorError || !doctor) return notFound();
    if (scope && !scope.has(String(doctor.branch_id))) return notFound();

    if (action === "reset_password") {
      if (!doctor.auth_user_id) return jsonResponse({ error: "no_login_yet" }, 400);
      const temporaryPassword = randomTemporaryPassword();
      const { error: updateError } = await admin.auth.admin.updateUserById(doctor.auth_user_id, {
        password: temporaryPassword,
      });
      if (updateError) return jsonResponse({ error: updateError.message }, 400);
      await admin.from("referring_doctors")
        .update({ must_change_password: true, updated_at: new Date().toISOString() })
        .eq("id", doctor.id);
      return jsonResponse({ success: true, credentials: { email: doctor.email, password: temporaryPassword } });
    }

    // create_login
    if (doctor.auth_user_id) return jsonResponse({ success: true, already_enabled: true });
    const email = String(doctor.email ?? "").trim().toLowerCase();
    if (!email.includes("@")) return jsonResponse({ error: "doctor_email_required" }, 400);

    const fullName = doctor.name_en || doctor.name_ar || "Referring doctor";
    const temporaryPassword = randomTemporaryPassword();
    const { data: created, error: createError } = await admin.auth.admin.createUser({
      email,
      password: temporaryPassword,
      email_confirm: true,
      user_metadata: { full_name: fullName, referrer_portal: true, referring_doctor_id: doctor.id, force_password_change: true },
    });
    if (createError || !created.user) return jsonResponse({ error: createError?.message ?? "Account creation failed" }, 400);

    // A portal identity is not staff and must never receive clinic access.
    await admin.from("user_roles").delete().eq("user_id", created.user.id);
    await admin.from("profiles").upsert({ id: created.user.id, email, full_name: fullName }, { onConflict: "id" });

    const { error: linkError } = await admin.from("referring_doctors")
      .update({ auth_user_id: created.user.id, must_change_password: true, updated_at: new Date().toISOString() })
      .eq("id", doctor.id);
    if (linkError) {
      await admin.auth.admin.deleteUser(created.user.id).catch(() => {});
      return jsonResponse({ error: `Account provisioning failed: ${linkError.message}` }, 500);
    }

    return jsonResponse({
      success: true,
      already_enabled: false,
      credentials: { email, password: temporaryPassword },
    });
  } catch (error) {
    return jsonResponse({ error: error instanceof Error ? error.message : "Unknown error" }, 500);
  }
});
