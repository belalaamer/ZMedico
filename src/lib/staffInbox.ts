// Staff inbox (phase 1, slice 1): read/display logic for patient
// conversations plus the nightly-review results from PR #313.
//
// Safety contract:
// - Nothing here sends a message. Approval/rejection and human handoff are
//   internal state changes only; the WhatsApp channel itself is not live.
// - Tenant isolation is enforced by RLS in the database. The scoping helpers
//   below are a second, defensive line: rows that do not belong to the
//   active tenant/branch are dropped before rendering, never displayed.
// - The nightly-review tables may not exist yet (PR #313 not merged /
//   migration not applied). A missing-table error must degrade to "no
//   review data", never break the inbox.

export type ConversationStatus = "ai_active" | "human_active" | string;

export type InboxConversation = {
  id: string;
  tenant_id: string;
  branch_id: string | null;
  channel: string;
  external_contact_id: string;
  patient_id: string | null;
  status: ConversationStatus;
  handoff_reason: string | null;
  handoff_at: string | null;
  last_message_at: string | null;
  created_at: string;
  updated_at: string;
};

export type InboxMessage = {
  id: string;
  tenant_id: string;
  conversation_id: string;
  direction: string;
  sender_type: string;
  message_type: string;
  content: string | null;
  media_url: string | null;
  ai_generated: boolean;
  delivery_status: string | null;
  created_at: string;
};

export type NightlyReview = {
  id: string;
  tenant_id: string;
  branch_id: string | null;
  conversation_id: string;
  patient_id: string | null;
  review_date: string;
  summary: string;
  booking_intent_score: number;
  tag: string;
  follow_up_draft: string | null;
  approval_status: "pending" | "approved" | "rejected" | "dismissed" | string;
  created_at: string;
};

export type InboxFilter = "all" | "ai" | "human" | "hot";

/** Booking-intent score at or above this counts as "hot" for the filter. */
export const HOT_INTENT_THRESHOLD = 70;

export function isHumanHandled(status: ConversationStatus): boolean {
  return status === "human_active";
}

/**
 * Defensive tenant/branch scoping. RLS already restricts rows to the
 * caller's tenant; this drops anything that still does not match the
 * active workspace so a foreign row can never render in the inbox.
 * Conversations without a branch (channel-level) stay visible.
 */
export function scopeConversations(
  rows: InboxConversation[],
  tenantId: string | null,
  branchId: string | null,
): InboxConversation[] {
  return rows.filter((row) => {
    if (tenantId && row.tenant_id !== tenantId) return false;
    if (branchId && row.branch_id && row.branch_id !== branchId) return false;
    return true;
  });
}

export function scopeMessages(
  rows: InboxMessage[],
  tenantId: string | null,
  conversationId: string,
): InboxMessage[] {
  return rows.filter(
    (row) =>
      row.conversation_id === conversationId &&
      (!tenantId || row.tenant_id === tenantId),
  );
}

/** Latest review per conversation (by review_date, then created_at). */
export function latestReviewByConversation(
  reviews: NightlyReview[],
  tenantId: string | null,
): Map<string, NightlyReview> {
  const byConversation = new Map<string, NightlyReview>();
  for (const review of reviews) {
    if (tenantId && review.tenant_id !== tenantId) continue;
    const existing = byConversation.get(review.conversation_id);
    if (
      !existing ||
      review.review_date > existing.review_date ||
      (review.review_date === existing.review_date &&
        review.created_at > existing.created_at)
    ) {
      byConversation.set(review.conversation_id, review);
    }
  }
  return byConversation;
}

export function filterConversations(
  rows: InboxConversation[],
  filter: InboxFilter,
  reviews: Map<string, NightlyReview>,
): InboxConversation[] {
  const sorted = [...rows].sort((a, b) => {
    const at = a.last_message_at ?? a.updated_at;
    const bt = b.last_message_at ?? b.updated_at;
    return bt.localeCompare(at);
  });
  switch (filter) {
    case "ai":
      return sorted.filter((row) => !isHumanHandled(row.status));
    case "human":
      return sorted.filter((row) => isHumanHandled(row.status));
    case "hot":
      return sorted.filter((row) => {
        const review = reviews.get(row.id);
        return !!review && review.booking_intent_score >= HOT_INTENT_THRESHOLD;
      });
    default:
      return sorted;
  }
}

/**
 * True when a Supabase/PostgREST error means the nightly-review table is
 * not there yet (PR #313 unmerged or migration not applied). The inbox
 * treats that as "no review data" instead of an error state.
 */
export function isMissingReviewTableError(
  error: { code?: string; message?: string } | null | undefined,
): boolean {
  if (!error) return false;
  if (error.code === "42P01" || error.code === "PGRST205") return true;
  const message = (error.message ?? "").toLowerCase();
  return (
    message.includes("conversation_nightly_reviews") &&
    (message.includes("does not exist") ||
      message.includes("could not find") ||
      message.includes("schema cache"))
  );
}

export type IntentBand = "hot" | "warm" | "cold";

export function intentBand(score: number): IntentBand {
  if (score >= HOT_INTENT_THRESHOLD) return "hot";
  if (score >= 40) return "warm";
  return "cold";
}

/** Last inbound/outbound preview text for the conversation list. */
export function lastMessagePreview(
  messages: InboxMessage[],
  conversationId: string,
): InboxMessage | null {
  let latest: InboxMessage | null = null;
  for (const message of messages) {
    if (message.conversation_id !== conversationId) continue;
    if (!latest || message.created_at > latest.created_at) latest = message;
  }
  return latest;
}
