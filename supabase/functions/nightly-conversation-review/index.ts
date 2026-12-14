// ZMedico nightly conversation review (phase 1 slice 2, NOT deployed yet).
//
// Internal function, same caller contract shape as memory-retain: pg_cron
// (nightly) or a manual internal call presents a bearer credential; the
// accepted bearers are the dedicated NIGHTLY_REVIEW_CRON_SECRET (Vault
// pattern, same as memory-retain/send-reminder) or the service-role key.
//
// Behavior:
// - Fail-closed flag: only tenants with review_enabled = true in
//   conversation_review_tenant_settings are processed. Zero enabled rows
//   means zero conversations read, zero model calls, zero rows stored.
// - For each recently active conversation of an enabled tenant, generates
//   a summary + booking-intent score + tag + follow-up DRAFT with
//   GLM-4.7-Flash on the Cloudflare Workers AI free tier, assisted by the
//   patient's memory bank via recallMemory (itself flag-gated and
//   tenant+patient isolated; leads without patient_id simply get no
//   memory context).
// - Results land in conversation_nightly_reviews with
//   approval_status = 'pending' for human review. This function NEVER
//   sends a message, never writes to messages, and never activates the
//   WhatsApp channel.
// - Neuron budget: hard cap of 20 conversations per run, one model call
//   each (max_tokens 700, transcript truncated), plus at most one small
//   bge-m3 embedding per patient conversation for recall. That stays far
//   inside the Workers AI free daily neuron allowance even if the cron
//   were accidentally scheduled more than once a night; the
//   (conversation_id, review_date) unique constraint also makes re-runs
//   skip already-reviewed conversations without re-billing.
// - Tenant/branch/patient identity always comes from server-side rows,
//   never from the request body. The optional tenant_id body field only
//   narrows the enabled-tenant set; it can never enable a tenant.

import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";
import {
  MEMORY_EXTRACT_MODEL,
  recallMemory,
  workersAi,
} from "../_shared/memory.ts";
import {
  buildReviewInput,
  NIGHTLY_REVIEW_PROMPT,
  parseNightlyReview,
} from "../_shared/nightly-review.ts";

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

const MAX_CONVERSATIONS_PER_RUN = 20;
const MAX_MESSAGES = 40;
const MAX_TRANSCRIPT_CHARS = 6000;

function cairoReviewDate(now: Date): string {
  // en-CA gives YYYY-MM-DD; the clinic's day boundary is Africa/Cairo.
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Africa/Cairo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return response({ error: "Method not allowed" }, 405);

  let body: any = {};
  try {
    body = await req.json();
  } catch {
    body = {};
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !serviceRoleKey) return response({ error: "Server configuration missing" }, 500);

  const authorization = req.headers.get("Authorization") ?? "";
  const cronSecret = Deno.env.get("NIGHTLY_REVIEW_CRON_SECRET");
  const authorized =
    authorization === `Bearer ${serviceRoleKey}` ||
    (cronSecret !== undefined && cronSecret.length > 0 &&
      authorization === `Bearer ${cronSecret}`);
  if (!authorized) {
    return response({ error: "Forbidden: internal service caller required" }, 403);
  }

  const supabase = createClient(supabaseUrl, serviceRoleKey);

  const requestedTenant = typeof body?.tenant_id === "string" && body.tenant_id.trim()
    ? body.tenant_id.trim()
    : null;
  const windowHours = Math.min(72, Math.max(1, Number(body?.window_hours) || 24));
  const runLimit = Math.min(
    MAX_CONVERSATIONS_PER_RUN,
    Math.max(1, Number(body?.limit) || MAX_CONVERSATIONS_PER_RUN),
  );
  const reviewDate = typeof body?.review_date === "string" &&
      /^\d{4}-\d{2}-\d{2}$/.test(body.review_date)
    ? body.review_date
    : cairoReviewDate(new Date());
  const since = new Date(Date.now() - windowHours * 60 * 60 * 1000).toISOString();

  // Fail-closed gate: the enabled set comes only from the settings table.
  let settingsQuery = supabase
    .from("conversation_review_tenant_settings")
    .select("tenant_id")
    .eq("review_enabled", true);
  if (requestedTenant) settingsQuery = settingsQuery.eq("tenant_id", requestedTenant);
  const { data: enabled, error: settingsError } = await settingsQuery;
  if (settingsError) return response({ ok: false, reason: "settings_load_error" }, 500);
  const tenantIds = (enabled ?? []).map((row: any) => row.tenant_id);
  if (tenantIds.length === 0) {
    return response({ ok: true, skipped: true, reason: "review_disabled_for_all_tenants", processed: 0 });
  }

  let processed = 0;
  let stored = 0;
  let skippedExisting = 0;
  let skippedEmpty = 0;
  let failed = 0;

  for (const tenantId of tenantIds) {
    if (processed >= runLimit) break;
    const { data: conversations, error: convError } = await supabase
      .from("conversations")
      .select("id, tenant_id, branch_id, patient_id, status, last_message_at")
      .eq("tenant_id", tenantId)
      .neq("status", "closed")
      .gte("last_message_at", since)
      .order("last_message_at", { ascending: false })
      .limit(runLimit - processed);
    if (convError) {
      console.error("[nightly-review] conversations load failed:", convError);
      failed += 1;
      continue;
    }

    for (const conversation of conversations ?? []) {
      if (processed >= runLimit) break;

      // Idempotency pre-check: never re-bill a conversation already
      // reviewed today (the unique constraint is the backstop).
      const { data: existing } = await supabase
        .from("conversation_nightly_reviews")
        .select("id")
        .eq("conversation_id", conversation.id)
        .eq("review_date", reviewDate)
        .maybeSingle();
      if (existing) {
        skippedExisting += 1;
        continue;
      }

      const { data: messages, error: msgError } = await supabase
        .from("messages")
        .select("sender_type, content, created_at")
        .eq("conversation_id", conversation.id)
        .order("created_at", { ascending: false })
        .limit(MAX_MESSAGES);
      if (msgError) {
        failed += 1;
        continue;
      }
      const ordered = [...(messages ?? [])].reverse();
      const transcript = ordered
        .filter((m: any) => typeof m.content === "string" && m.content.trim().length > 0)
        .map((m: any) => `${m.sender_type === "patient" ? "المريض" : "العيادة"}: ${m.content}`)
        .join("\n")
        .slice(-MAX_TRANSCRIPT_CHARS);
      if (!transcript) {
        skippedEmpty += 1;
        continue;
      }

      processed += 1;
      try {
        // Memory context is fail-soft and flag-gated inside recallMemory;
        // a lead conversation (no patient_id) gets none.
        const lastPatientMessage = [...ordered].reverse()
          .find((m: any) => m.sender_type === "patient" && typeof m.content === "string")
          ?.content ?? "";
        const facts = conversation.patient_id
          ? await recallMemory(
            supabase,
            conversation.tenant_id,
            conversation.patient_id,
            lastPatientMessage,
            5,
          )
          : [];

        const result = await workersAi(MEMORY_EXTRACT_MODEL, {
          messages: [
            { role: "system", content: NIGHTLY_REVIEW_PROMPT },
            { role: "user", content: buildReviewInput(transcript, facts.map((f) => f.fact)) },
          ],
          max_tokens: 700,
          temperature: 0,
          chat_template_kwargs: { enable_thinking: false },
        });
        const raw = result?.response ??
          result?.choices?.[0]?.message?.content ?? "";
        const review = parseNightlyReview(String(raw));
        if (!review) {
          failed += 1;
          continue;
        }

        const { error: insertError } = await supabase
          .from("conversation_nightly_reviews")
          .insert({
            tenant_id: conversation.tenant_id,
            branch_id: conversation.branch_id,
            conversation_id: conversation.id,
            patient_id: conversation.patient_id,
            review_date: reviewDate,
            summary: review.summary,
            booking_intent_score: review.bookingIntentScore,
            tag: review.tag,
            follow_up_draft: review.followUpDraft || null,
            approval_status: "pending",
            model: MEMORY_EXTRACT_MODEL,
          });
        if (insertError) {
          // 23505 = unique violation: a concurrent run stored it first.
          if ((insertError as any).code === "23505") skippedExisting += 1;
          else {
            console.error("[nightly-review] insert failed:", insertError);
            failed += 1;
          }
          continue;
        }
        stored += 1;
      } catch (err) {
        console.error("[nightly-review] review failed:", err);
        failed += 1;
      }
    }
  }

  return response({
    ok: true,
    review_date: reviewDate,
    tenants_enabled: tenantIds.length,
    processed,
    stored,
    skipped_existing: skippedExisting,
    skipped_empty: skippedEmpty,
    failed,
  });
});
