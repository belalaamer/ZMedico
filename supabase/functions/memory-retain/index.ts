// ZMedico patient-memory retain (phase 1, NOT deployed yet).
//
// Internal function, same caller contract shape as ai-agent-respond: the
// caller presents a bearer credential and a conversation_id; tenant/
// branch/patient are resolved server-side from the conversations row,
// never trusted from the request body. Accepted bearers: the dedicated
// MEMORY_RETAIN_CRON_SECRET (pg_cron dispatcher pattern, same as
// send-reminder) or the service-role key (manual/internal calls).
//
// Intended trigger (deployment phase): pg_cron every 15 minutes picks idle
// conversations and invokes this function per conversation, mirroring the
// existing reminder pattern. Until then nothing calls it.
//
// Behavior:
// - Flag off for the tenant -> 200 {ok:true, skipped:true}, nothing stored.
// - Conversation without patient_id (lead) -> skipped in phase 1; lead
//   banks land with the lead-memory phase.
// - Extracts facts (GLM-4.7-Flash), embeds them (bge-m3), inserts into
//   memory_facts. Exact-text duplicates inside the same bank are skipped;
//   semantic dedup/supersede logic is a later phase (measured gap).
// - Failures return non-200 with a reason; the cron caller retries next
//   cycle. Retain never blocks or breaks the patient-facing reply path.

import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";
import {
  embedTexts,
  extractFacts,
  isMemoryEnabled,
} from "../_shared/memory.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function response(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

const MAX_MESSAGES = 60;

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return response({ error: "Method not allowed" }, 405);

  let body: any;
  try {
    body = await req.json();
  } catch {
    return response({ error: "Invalid JSON" }, 400);
  }
  const conversationId = String(body?.conversation_id ?? "").trim();
  if (!conversationId) return response({ error: "conversation_id is required" }, 400);

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !serviceRoleKey) return response({ error: "Server configuration missing" }, 500);

  const authorization = req.headers.get("Authorization") ?? "";
  const cronSecret = Deno.env.get("MEMORY_RETAIN_CRON_SECRET");
  const authorized =
    authorization === `Bearer ${serviceRoleKey}` ||
    (cronSecret !== undefined && cronSecret.length > 0 &&
      authorization === `Bearer ${cronSecret}`);
  if (!authorized) {
    return response({ error: "Forbidden: internal service caller required" }, 403);
  }

  const supabase = createClient(supabaseUrl, serviceRoleKey);

  const { data: conversation, error: convError } = await supabase
    .from("conversations")
    .select("id, tenant_id, branch_id, patient_id, status")
    .eq("id", conversationId)
    .maybeSingle();
  if (convError) return response({ ok: false, reason: "conversation_load_error" }, 500);
  if (!conversation) return response({ ok: false, reason: "conversation_not_found" }, 404);
  if (!conversation.patient_id) {
    return response({ ok: true, skipped: true, reason: "no_patient_id_lead_phase" });
  }

  if (!(await isMemoryEnabled(supabase, conversation.tenant_id))) {
    return response({ ok: true, skipped: true, reason: "memory_disabled_for_tenant" });
  }

  const { data: messages, error: msgError } = await supabase
    .from("messages")
    .select("sender_type, content, created_at")
    .eq("conversation_id", conversationId)
    .order("created_at", { ascending: true })
    .limit(MAX_MESSAGES);
  if (msgError) return response({ ok: false, reason: "messages_load_error" }, 500);

  const transcript = (messages ?? [])
    .filter((m) => typeof m.content === "string" && m.content.trim().length > 0)
    .map((m) => `${m.sender_type === "ai" ? "العيادة" : "المريض"}: ${m.content}`)
    .join("\n");
  if (!transcript) return response({ ok: true, skipped: true, reason: "empty_transcript" });

  try {
    const extracted = await extractFacts(transcript);
    if (extracted.length === 0) {
      return response({ ok: true, stored: 0, reason: "no_facts_extracted" });
    }

    // Exact-text dedup inside this bank only.
    const { data: existing } = await supabase
      .from("memory_facts")
      .select("fact")
      .eq("tenant_id", conversation.tenant_id)
      .eq("patient_id", conversation.patient_id)
      .is("superseded_at", null);
    const seen = new Set((existing ?? []).map((r) => r.fact));
    const fresh = extracted.filter((f) => !seen.has(f.fact));
    if (fresh.length === 0) {
      return response({ ok: true, stored: 0, reason: "all_duplicates" });
    }

    const embeddings = await embedTexts(fresh.map((f) => f.fact));
    const rows = fresh.map((f, i) => ({
      tenant_id: conversation.tenant_id,
      branch_id: conversation.branch_id,
      patient_id: conversation.patient_id,
      fact: f.fact,
      category: f.category,
      source: "whatsapp",
      source_ref: conversationId,
      embedding: `[${embeddings[i].join(",")}]`,
    }));
    const { error: insertError } = await supabase.from("memory_facts").insert(rows);
    if (insertError) {
      console.error("[memory-retain] insert failed:", insertError);
      return response({ ok: false, reason: "insert_failed" }, 500);
    }
    return response({ ok: true, stored: rows.length, extracted: extracted.length });
  } catch (err) {
    console.error("[memory-retain] retain failed:", err);
    return response(
      { ok: false, reason: "retain_failed", error: err instanceof Error ? err.message : String(err) },
      502,
    );
  }
});
