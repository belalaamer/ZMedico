import { readFileSync } from "node:fs";
import ts from "typescript";
import { afterEach, expect, it, vi } from "vitest";

// Nightly conversation review (phase 1 slice 2) driven through the repo's
// Edge-function harness: the real shipped sources (shared parser + function
// body) are transpiled and executed with stubbed clients, so assertions
// land on the code that will deploy, not a copy. All data is synthetic.
const SHARED_PATH = "supabase/functions/_shared/nightly-review.ts";
const FUNCTION_PATH = "supabase/functions/nightly-conversation-review/index.ts";
const MIGRATION_PATH = "supabase/migrations/20261213230000_nightly_conversation_review.sql";

type Row = Record<string, unknown>;
type Query = { data: Row | Row[] | null; error: { message: string; code?: string } | null };
type Write = { table: string; payload: Row };
type Filter = { table: string; method: string; args: unknown[] };

const ENV: Record<string, string> = {
  SUPABASE_URL: "https://local.invalid",
  SUPABASE_SERVICE_ROLE_KEY: "service-role",
  NIGHTLY_REVIEW_CRON_SECRET: "cron-secret",
};

const MODEL_REPLY = JSON.stringify({
  summary: "المريض سأل عن جلسات لآلام أسفل الظهر وسكت بعد معرفة السعر",
  booking_intent_score: 65,
  tag: "price_objection",
  follow_up_draft: "أهلاً بحضرتك، تحب نحدد موعد تقييم يناسبك الأسبوع ده؟",
});

function load(options: {
  settings?: Query;
  conversations?: Query;
  messages?: Query;
  existing?: Query;
  modelReply?: string;
  recallFacts?: Row[];
} = {}) {
  const writes: Write[] = [];
  const filters: Filter[] = [];
  const queriedTables: string[] = [];
  let handler: ((request: Request) => Promise<Response>) | undefined;

  const selectResult = (table: string): Query => {
    if (table === "conversation_review_tenant_settings") {
      return options.settings ?? { data: [], error: null };
    }
    if (table === "conversations") return options.conversations ?? { data: [], error: null };
    if (table === "messages") return options.messages ?? { data: [], error: null };
    if (table === "conversation_nightly_reviews") {
      return options.existing ?? { data: null, error: null };
    }
    return { data: null, error: null };
  };

  const chain = (table: string, result: Query) => {
    const query: Record<string, unknown> = {};
    for (const method of ["eq", "neq", "gte", "order", "limit"]) {
      query[method] = (...args: unknown[]) => {
        filters.push({ table, method, args });
        return query;
      };
    }
    query.maybeSingle = async () => result;
    query.then = (resolve: (value: Query) => void) => resolve(result);
    return query;
  };

  const client = {
    from(table: string) {
      queriedTables.push(table);
      return {
        select: () => chain(table, selectResult(table)),
        insert: (payload: Row) => {
          writes.push({ table, payload });
          return chain(table, { data: null, error: null });
        },
      };
    },
  };

  const deno = {
    env: { get: (name: string) => ENV[name] },
    serve: (fn: (request: Request) => Promise<Response>) => {
      handler = fn;
      return { shutdown: async () => {} };
    },
  };

  const workersAi = vi.fn(async () => ({ response: options.modelReply ?? MODEL_REPLY }));
  const recallMemory = vi.fn(async () => options.recallFacts ?? []);

  const shared = readFileSync(SHARED_PATH, "utf8").replace(/^export /gm, "");
  const fn = readFileSync(FUNCTION_PATH, "utf8").replace(/^import[\s\S]*?;$/gm, "");
  const { outputText } = ts.transpileModule(`${shared}\n${fn}`, {
    compilerOptions: { module: ts.ModuleKind.None, target: ts.ScriptTarget.ES2022 },
  });

  new Function(
    "Deno",
    "createClient",
    "MEMORY_EXTRACT_MODEL",
    "recallMemory",
    "workersAi",
    outputText,
  )(deno, () => client, "@cf/zai-org/glm-4.7-flash", recallMemory, workersAi);

  if (!handler) throw new Error("the module never registered a Deno.serve handler");
  return { writes, filters, queriedTables, workersAi, recallMemory, handler };
}

async function run(
  loaded: ReturnType<typeof load>,
  body: Row = {},
  authorization = "Bearer cron-secret",
): Promise<{ status: number; body: Row }> {
  const response = await loaded.handler(
    new Request("https://local.invalid/functions/v1/nightly-conversation-review", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: authorization },
      body: JSON.stringify(body),
    }),
  );
  return { status: response.status, body: (await response.json()) as Row };
}

const ENABLED = { data: [{ tenant_id: "tenant-1" }], error: null };
const CONVERSATIONS = {
  data: [
    { id: "conv-patient", tenant_id: "tenant-1", branch_id: "branch-1", patient_id: "patient-1", status: "ai_active", last_message_at: "2026-12-13T20:00:00Z" },
    { id: "conv-lead", tenant_id: "tenant-1", branch_id: "branch-1", patient_id: null, status: "human_active", last_message_at: "2026-12-13T19:00:00Z" },
  ],
  error: null,
};
const MESSAGES = {
  data: [
    { sender_type: "patient", content: "عندي وجع في ضهري من أسبوع", created_at: "2026-12-13T19:00:00Z" },
    { sender_type: "ai", content: "سلامتك، تحب تحجز تقييم؟", created_at: "2026-12-13T19:01:00Z" },
  ],
  error: null,
};

afterEach(() => {
  vi.restoreAllMocks();
});

it("flag off (zero enabled rows) generates nothing and reads no conversations", async () => {
  const loaded = load({ settings: { data: [], error: null }, conversations: CONVERSATIONS, messages: MESSAGES });
  const result = await run(loaded);
  expect(result.status).toBe(200);
  expect(result.body).toMatchObject({ ok: true, skipped: true, processed: 0 });
  expect(loaded.workersAi).not.toHaveBeenCalled();
  expect(loaded.recallMemory).not.toHaveBeenCalled();
  expect(loaded.writes).toEqual([]);
  expect(loaded.queriedTables).not.toContain("conversations");
});

it("a tenant_id in the body cannot enable a tenant the flag leaves off", async () => {
  const loaded = load({ settings: { data: [], error: null }, conversations: CONVERSATIONS, messages: MESSAGES });
  const result = await run(loaded, { tenant_id: "tenant-1" });
  expect(result.body).toMatchObject({ ok: true, skipped: true, processed: 0 });
  expect(loaded.workersAi).not.toHaveBeenCalled();
  expect(loaded.writes).toEqual([]);
});

it("rejects callers without the cron secret or service-role bearer", async () => {
  const loaded = load({ settings: ENABLED, conversations: CONVERSATIONS, messages: MESSAGES });
  const result = await run(loaded, {}, "Bearer wrong-secret");
  expect(result.status).toBe(403);
  expect(loaded.workersAi).not.toHaveBeenCalled();
  expect(loaded.writes).toEqual([]);
});

it("stores pending drafts for human approval and never sends a message", async () => {
  const loaded = load({
    settings: ENABLED,
    conversations: CONVERSATIONS,
    messages: MESSAGES,
    recallFacts: [{ fact: "بيفضل المواعيد المسائية" }],
  });
  const result = await run(loaded, { review_date: "2026-12-13" });
  expect(result.body).toMatchObject({ ok: true, processed: 2, stored: 2, failed: 0 });
  expect(loaded.workersAi).toHaveBeenCalledTimes(2);

  const reviews = loaded.writes.filter((w) => w.table === "conversation_nightly_reviews");
  expect(reviews).toHaveLength(2);
  for (const review of reviews) {
    expect(review.payload).toMatchObject({
      tenant_id: "tenant-1",
      review_date: "2026-12-13",
      booking_intent_score: 65,
      tag: "price_objection",
      approval_status: "pending",
    });
    expect(String(review.payload.follow_up_draft)).toContain("موعد");
  }
  // The draft is stored only: no outbound message row is ever written.
  expect(loaded.writes.some((w) => w.table === "messages")).toBe(false);
});

it("isolates memory recall to the conversation's own tenant and patient", async () => {
  const loaded = load({ settings: ENABLED, conversations: CONVERSATIONS, messages: MESSAGES });
  await run(loaded);
  // Only the patient conversation recalls; the lead gets no memory context.
  expect(loaded.recallMemory).toHaveBeenCalledTimes(1);
  expect(loaded.recallMemory).toHaveBeenCalledWith(
    expect.anything(),
    "tenant-1",
    "patient-1",
    expect.any(String),
    5,
  );
  // Conversations are only ever read inside the enabled tenant.
  const tenantFilters = loaded.filters.filter(
    (f) => f.table === "conversations" && f.method === "eq" && f.args[0] === "tenant_id",
  );
  expect(tenantFilters).toEqual([
    { table: "conversations", method: "eq", args: ["tenant_id", "tenant-1"] },
  ]);
});

it("skips a conversation already reviewed today without re-billing the model", async () => {
  const loaded = load({
    settings: ENABLED,
    conversations: { data: [CONVERSATIONS.data[0]], error: null },
    messages: MESSAGES,
    existing: { data: { id: "review-1" }, error: null },
  });
  const result = await run(loaded);
  expect(result.body).toMatchObject({ ok: true, processed: 0, stored: 0, skipped_existing: 1 });
  expect(loaded.workersAi).not.toHaveBeenCalled();
  expect(loaded.writes).toEqual([]);
});

it("clamps the score and whitelists the tag before storing", async () => {
  const loaded = load({
    settings: ENABLED,
    conversations: { data: [CONVERSATIONS.data[0]], error: null },
    messages: MESSAGES,
    modelReply: JSON.stringify({
      summary: "ملخص",
      booking_intent_score: 250,
      tag: "super_hot_invented",
      follow_up_draft: "مسودة",
    }),
  });
  await run(loaded);
  expect(loaded.writes[0]?.payload).toMatchObject({ booking_intent_score: 100, tag: "other" });
});

it("stores nothing when the model output is malformed", async () => {
  const loaded = load({
    settings: ENABLED,
    conversations: { data: [CONVERSATIONS.data[0]], error: null },
    messages: MESSAGES,
    modelReply: "مش JSON خالص",
  });
  const result = await run(loaded);
  expect(result.body).toMatchObject({ ok: true, processed: 1, stored: 0, failed: 1 });
  expect(loaded.writes).toEqual([]);
});

it("caps a run at 20 conversations whatever limit the caller asks for", async () => {
  const many = Array.from({ length: 25 }, (_, i) => ({
    id: `conv-${i}`,
    tenant_id: "tenant-1",
    branch_id: "branch-1",
    patient_id: null,
    status: "ai_active",
    last_message_at: "2026-12-13T20:00:00Z",
  }));
  const loaded = load({
    settings: ENABLED,
    conversations: { data: many, error: null },
    messages: MESSAGES,
  });
  const result = await run(loaded, { limit: 500 });
  expect(result.body).toMatchObject({ processed: 20, stored: 20 });
  expect(loaded.workersAi).toHaveBeenCalledTimes(20);
});

it("migration is additive, fail-closed, RLS-scoped, and warns against db push", () => {
  const sql = readFileSync(MIGRATION_PATH, "utf8");
  expect(sql).toContain("NOT been applied to Production");
  expect(sql).toContain("NEVER run `supabase db push`");
  expect(sql).toContain("review_enabled boolean not null default false");
  expect(sql).toContain("alter table public.conversation_review_tenant_settings enable row level security");
  expect(sql).toContain("alter table public.conversation_nightly_reviews enable row level security");
  expect(sql).toContain("revoke all on public.conversation_nightly_reviews from anon");
  expect(sql).toContain("revoke all on public.conversation_review_tenant_settings from anon");
  expect(sql).toContain("unique (conversation_id, review_date)");
  expect(sql).toContain("approval_status in ('pending', 'approved', 'rejected', 'dismissed')");
  // Staff approval is column-limited; no insert path for authenticated.
  expect(sql).toContain("grant update (approval_status, follow_up_draft, reviewed_by, reviewed_at, updated_at)");
  expect(sql).not.toMatch(/grant insert[^;]*conversation_nightly_reviews[^;]*authenticated/);
  // Nothing existing is altered.
  expect(sql).not.toMatch(/alter table public\.(conversations|messages|tenants|patients|memory_facts)\b/);
  expect(sql).not.toMatch(/drop table/i);
});
