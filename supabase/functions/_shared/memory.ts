// ZMedico patient-memory layer (phase 1, NOT deployed yet).
//
// Design: FREE-PLAN.md -- pgvector in the existing Supabase database,
// Cloudflare Workers AI free tier for models (bge-m3 embeddings,
// GLM-4.7-Flash fact extraction), one memory bank per patient.
//
// Hard rules baked in here:
// - Fail-closed flag: memory is OFF unless memory_tenant_settings has
//   memory_enabled = true for the tenant. Absent row = off.
// - Bank identity (tenant_id + patient_id) always comes from server-side
//   rows (conversation), never from caller/patient input.
// - Recall is fail-soft: any error returns [] and the agent reply proceeds
//   without memory. Memory is assisting context, never a source of truth
//   for prices, slots, or bookings (tools only).
// - Secrets are read from Deno.env at call time and never logged. The
//   Cloudflare token/account id are provisioned in the deployment phase:
//   CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_WORKERS_AI_TOKEN.

import type { SupabaseClient } from "jsr:@supabase/supabase-js@2";

export const MEMORY_EMBED_MODEL = "@cf/baai/bge-m3";
export const MEMORY_EXTRACT_MODEL = "@cf/zai-org/glm-4.7-flash";
export const MEMORY_EMBED_DIMS = 1024;

export type MemoryFact = {
  id: string;
  fact: string;
  category: string;
  source: string;
  created_at: string;
  similarity: number;
};

export type ExtractedFact = { fact: string; category: string };

const CATEGORIES = new Set([
  "complaint", "progress", "preference", "objection", "appointment", "lifestyle",
]);

// Extraction prompt with the three fixes from MODEL-MEASUREMENT.md:
// 1. side/numbers copied literally, 2. gender-neutral phrasing + sharper
// category definitions, 3. no inferred causes/diagnoses. Plus a negation
// rule added after the 2026-12-12 production e2e test flipped
// "مش عايزة أدوية تاني" into "عايزة أدوية تاني".
export const EXTRACTION_PROMPT = `استخرج الحقائق المهمة عن المريض من المحادثة دي.
ارجع JSON بس: قائمة عناصر {fact, category} حيث category واحدة من:
complaint (شكوى أو إصابة أو أعراض حالية)، progress (تحسن أو تراجع أو نتيجة جلسات)، preference (مواعيد أو أهداف أو تفضيلات)، objection (اعتراض سعر أو خوف أو رفض)، appointment (موعد محدد متفق عليه)، lifestyle (شغل أو عادات أو ظروف حياة).
قواعد صارمة:
- انسخ الجهة (شمال/يمين) والأرقام (درجة الألم، المواعيد، المدد) حرفياً زي ما المريض قالها بالظبط، وما تستنتجش جهة أو رقم مش مذكور.
- حافظ على النفي زي ما هو: «مش عايز» تفضل نفي وما تتحولش لإثبات أبداً.
- صياغة محايدة الجنس وبضمير الغائب: ما تستخدمش ضمائر مؤنثة أو مذكرة عن المريض، وما تكتبش بصيغة المتكلم.
- ما تستنتجش أسباب أو تشخيصات؛ الحقائق من كلام المريض أو ملحوظة الجلسة فقط.
- حقيقة واحدة في كل عنصر، بصياغة قصيرة واضحة، من غير أرقام تليفونات أو بيانات دفع.
- لو مفيش حقائق ارجع [].`;

function cloudflareConfig(): { accountId: string; token: string } | null {
  const accountId = Deno.env.get("CLOUDFLARE_ACCOUNT_ID");
  const token = Deno.env.get("CLOUDFLARE_WORKERS_AI_TOKEN");
  if (!accountId || !token) return null;
  return { accountId, token };
}

// Exported for the nightly conversation review, which runs on the same
// Cloudflare Workers AI free tier and must not duplicate the credential
// handling. Callers pass a model id and body; secrets stay in Deno.env.
export async function workersAi(model: string, body: unknown): Promise<any> {
  const cfg = cloudflareConfig();
  if (!cfg) throw new Error("cloudflare_workers_ai_not_configured");
  const res = await fetch(
    `https://api.cloudflare.com/client/v4/accounts/${cfg.accountId}/ai/run/${model}`,
    {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${cfg.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    },
  );
  if (!res.ok) throw new Error(`workers_ai_http_${res.status}`);
  const json = await res.json();
  return json?.result ?? json;
}

export async function isMemoryEnabled(
  client: SupabaseClient,
  tenantId: string,
): Promise<boolean> {
  const { data, error } = await client
    .from("memory_tenant_settings")
    .select("memory_enabled")
    .eq("tenant_id", tenantId)
    .maybeSingle();
  if (error) {
    console.error("[memory] flag lookup failed:", error);
    return false; // fail-closed
  }
  return data?.memory_enabled === true;
}

export async function embedTexts(texts: string[]): Promise<number[][]> {
  const result = await workersAi(MEMORY_EMBED_MODEL, { text: texts });
  const data = result?.data;
  if (!Array.isArray(data) || data.length !== texts.length) {
    throw new Error("workers_ai_embedding_shape");
  }
  return data;
}

export async function extractFacts(input: string): Promise<ExtractedFact[]> {
  const result = await workersAi(MEMORY_EXTRACT_MODEL, {
    messages: [
      { role: "system", content: EXTRACTION_PROMPT },
      { role: "user", content: input },
    ],
    // 700 was measured to return empty content on longer inputs
    // (2026-12-12 e2e); 1200 worked. Thinking stays disabled.
    max_tokens: 1200,
    temperature: 0,
    chat_template_kwargs: { enable_thinking: false },
  });
  const raw = result?.response ??
    result?.choices?.[0]?.message?.content ?? "";
  const parsed = parseExtractedFacts(String(raw));
  // Exact-text dedup + hard cap: GLM-4.7-Flash was measured (2026-12-12
  // negation test a2) falling into a repetition loop that filled
  // max_tokens with one repeated fact and truncated the JSON.
  const seen = new Set<string>();
  const facts: ExtractedFact[] = [];
  for (const f of parsed) {
    if (seen.has(f.fact)) continue;
    seen.add(f.fact);
    facts.push(f);
    if (facts.length >= 20) break;
  }
  return facts;
}

// Tolerant parse: strict JSON first, then salvage every complete
// {"fact": ..., "category": ...} object from truncated/looping output so
// one bad generation degrades to fewer facts instead of a failed retain
// that the cron would retry (and re-bill) forever.
export function parseExtractedFacts(raw: string): ExtractedFact[] {
  const text = raw.replace(/```json|```/g, "").trim();
  const clean = (f: any): ExtractedFact | null =>
    typeof f?.fact === "string" && f.fact.trim().length > 0
      ? {
        fact: f.fact.trim(),
        category: CATEGORIES.has(f.category) ? f.category : "complaint",
      }
      : null;
  try {
    const parsed = JSON.parse(text);
    if (Array.isArray(parsed)) {
      return parsed.map(clean).filter((f): f is ExtractedFact => f !== null);
    }
  } catch { /* fall through to salvage */ }
  const salvaged: ExtractedFact[] = [];
  for (const m of text.matchAll(/\{[^{}]*"fact"\s*:\s*"(?:[^"\\]|\\.)*"[^{}]*\}/g)) {
    try {
      const f = clean(JSON.parse(m[0]));
      if (f) salvaged.push(f);
    } catch { /* skip malformed fragment */ }
  }
  return salvaged;
}

// Recall for one patient bank. Fail-soft: returns [] on any error, when the
// flag is off, or when the patient is unknown (lead conversations).
export async function recallMemory(
  client: SupabaseClient,
  tenantId: string,
  patientId: string | null,
  query: string,
  limit = 8,
): Promise<MemoryFact[]> {
  try {
    if (!patientId || !query.trim()) return [];
    if (!(await isMemoryEnabled(client, tenantId))) return [];
    const [embedding] = await embedTexts([query]);
    const { data, error } = await client.rpc("memory_recall", {
      p_tenant_id: tenantId,
      p_patient_id: patientId,
      // pgvector accepts the text form "[v1,v2,...]" for vector params.
      p_query_embedding: `[${embedding.join(",")}]`,
      p_limit: limit,
    });
    if (error) {
      console.error("[memory] recall rpc failed:", error);
      return [];
    }
    return (data ?? []) as MemoryFact[];
  } catch (err) {
    console.error("[memory] recall failed (continuing without memory):", err);
    return [];
  }
}

export function formatMemoryContext(facts: MemoryFact[]): string {
  if (facts.length === 0) return "";
  const lines = facts.map((f) => `- ${f.fact}`);
  return [
    ``,
    `PATIENT MEMORY (assisting context from earlier interactions with THIS patient only):`,
    ...lines,
    `Use it to personalize tone and follow-ups. It is NOT a source of truth:`,
    `prices, availability, bookings and medical facts must still come from tools.`,
    `Never mention that you have a memory system or quote these notes verbatim.`,
  ].join("\n");
}
