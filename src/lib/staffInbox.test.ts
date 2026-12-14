import { describe, expect, it } from "vitest";
import {
  filterConversations,
  intentBand,
  isMissingReviewTableError,
  lastMessagePreview,
  latestReviewByConversation,
  scopeConversations,
  scopeMessages,
  type InboxConversation,
  type InboxMessage,
  type NightlyReview,
} from "./staffInbox";

// Synthetic fixtures only — no real patient data.
const TENANT = "tenant-a";
const OTHER_TENANT = "tenant-b";
const BRANCH = "branch-1";

function conversation(
  overrides: Partial<InboxConversation> = {},
): InboxConversation {
  return {
    id: "conv-1",
    tenant_id: TENANT,
    branch_id: BRANCH,
    channel: "whatsapp",
    external_contact_id: "201000000000",
    patient_id: null,
    status: "ai_active",
    handoff_reason: null,
    handoff_at: null,
    last_message_at: "2026-12-13T10:00:00Z",
    created_at: "2026-12-13T09:00:00Z",
    updated_at: "2026-12-13T10:00:00Z",
    ...overrides,
  };
}

function review(overrides: Partial<NightlyReview> = {}): NightlyReview {
  return {
    id: "rev-1",
    tenant_id: TENANT,
    branch_id: BRANCH,
    conversation_id: "conv-1",
    patient_id: null,
    review_date: "2026-12-13",
    summary: "يسأل عن سعر جلسة العلاج الطبيعي",
    booking_intent_score: 85,
    tag: "hot_lead",
    follow_up_draft: "أهلاً بيك، تحب نحجزلك تقييم؟",
    approval_status: "pending",
    created_at: "2026-12-13T23:00:00Z",
    ...overrides,
  };
}

function message(overrides: Partial<InboxMessage> = {}): InboxMessage {
  return {
    id: "msg-1",
    tenant_id: TENANT,
    conversation_id: "conv-1",
    direction: "inbound",
    sender_type: "patient",
    message_type: "text",
    content: "عندي ألم في ضهري",
    media_url: null,
    ai_generated: false,
    delivery_status: null,
    created_at: "2026-12-13T10:00:00Z",
    ...overrides,
  };
}

describe("staff inbox tenant isolation (defensive scoping over RLS)", () => {
  it("drops conversations from another tenant even with the same branch id", () => {
    const rows = [
      conversation({ id: "mine" }),
      conversation({ id: "foreign", tenant_id: OTHER_TENANT }),
    ];
    expect(scopeConversations(rows, TENANT, BRANCH).map((r) => r.id)).toEqual([
      "mine",
    ]);
  });

  it("drops conversations from another branch but keeps branch-less ones", () => {
    const rows = [
      conversation({ id: "mine" }),
      conversation({ id: "other-branch", branch_id: "branch-2" }),
      conversation({ id: "channel-level", branch_id: null }),
    ];
    expect(scopeConversations(rows, TENANT, BRANCH).map((r) => r.id)).toEqual([
      "mine",
      "channel-level",
    ]);
  });

  it("drops messages from another tenant or another conversation", () => {
    const rows = [
      message({ id: "mine" }),
      message({ id: "foreign", tenant_id: OTHER_TENANT }),
      message({ id: "elsewhere", conversation_id: "conv-2" }),
    ];
    expect(scopeMessages(rows, TENANT, "conv-1").map((r) => r.id)).toEqual([
      "mine",
    ]);
  });

  it("drops nightly reviews from another tenant", () => {
    const byConversation = latestReviewByConversation(
      [review({ id: "foreign", tenant_id: OTHER_TENANT })],
      TENANT,
    );
    expect(byConversation.size).toBe(0);
  });
});

describe("staff inbox filters", () => {
  const rows = [
    conversation({ id: "ai-old", last_message_at: "2026-12-13T08:00:00Z" }),
    conversation({
      id: "human-new",
      status: "human_active",
      last_message_at: "2026-12-13T11:00:00Z",
    }),
    conversation({ id: "ai-hot", last_message_at: "2026-12-13T09:00:00Z" }),
  ];
  const reviews = latestReviewByConversation(
    [
      review({ conversation_id: "ai-hot", booking_intent_score: 90 }),
      review({
        id: "rev-2",
        conversation_id: "ai-old",
        booking_intent_score: 30,
      }),
    ],
    TENANT,
  );

  it("sorts all conversations by last message, newest first", () => {
    expect(filterConversations(rows, "all", reviews).map((r) => r.id)).toEqual([
      "human-new",
      "ai-hot",
      "ai-old",
    ]);
  });

  it("filters agent-handled vs human-handled", () => {
    expect(filterConversations(rows, "ai", reviews).map((r) => r.id)).toEqual([
      "ai-hot",
      "ai-old",
    ]);
    expect(
      filterConversations(rows, "human", reviews).map((r) => r.id),
    ).toEqual(["human-new"]);
  });

  it("filters high booking intent from the nightly review only", () => {
    expect(filterConversations(rows, "hot", reviews).map((r) => r.id)).toEqual([
      "ai-hot",
    ]);
  });

  it("hot filter is empty (not broken) when no review data exists yet", () => {
    expect(filterConversations(rows, "hot", new Map())).toEqual([]);
    expect(filterConversations(rows, "all", new Map())).toHaveLength(3);
  });
});

describe("nightly review merge", () => {
  it("keeps the latest review per conversation", () => {
    const byConversation = latestReviewByConversation(
      [
        review({ id: "old", review_date: "2026-12-12" }),
        review({ id: "new", review_date: "2026-12-13" }),
      ],
      TENANT,
    );
    expect(byConversation.get("conv-1")?.id).toBe("new");
  });
});

describe("missing nightly-review table degrades safely", () => {
  it("recognises PostgREST/Postgres missing-table errors", () => {
    expect(isMissingReviewTableError({ code: "42P01" })).toBe(true);
    expect(isMissingReviewTableError({ code: "PGRST205" })).toBe(true);
    expect(
      isMissingReviewTableError({
        message:
          "Could not find the table 'public.conversation_nightly_reviews' in the schema cache",
      }),
    ).toBe(true);
  });

  it("does not swallow unrelated errors", () => {
    expect(isMissingReviewTableError(null)).toBe(false);
    expect(
      isMissingReviewTableError({ code: "42501", message: "permission denied" }),
    ).toBe(false);
  });
});

describe("intent band and preview", () => {
  it("bands booking-intent scores", () => {
    expect(intentBand(85)).toBe("hot");
    expect(intentBand(70)).toBe("hot");
    expect(intentBand(55)).toBe("warm");
    expect(intentBand(10)).toBe("cold");
  });

  it("picks the latest message as the list preview", () => {
    const preview = lastMessagePreview(
      [
        message({ id: "a", created_at: "2026-12-13T09:00:00Z" }),
        message({ id: "b", created_at: "2026-12-13T10:00:00Z" }),
        message({
          id: "c",
          conversation_id: "conv-2",
          created_at: "2026-12-13T12:00:00Z",
        }),
      ],
      "conv-1",
    );
    expect(preview?.id).toBe("b");
  });
});
