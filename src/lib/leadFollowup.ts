export type FollowUpKind =
  | "no_answer"
  | "whatsapp_sent"
  | "tentative_booking"
  | "appointment_booked"
  | "snooze_day"
  | "snooze_3d"
  | "snooze_week"
  | "not_interested";

export type FollowUpLead = {
  next_followup_at: string | null;
  number_of_calls: number;
  number_of_whatsapp_messages: number;
  stage?: { slug: string; is_closed: boolean } | null;
};

export type QueueTab = "due" | "tomorrow" | "week" | "new" | "no_next" | "all";

export const PRE_BOOKING_STAGES = new Set([
  "",
  "new-lead",
  "assigned",
  "first-contact",
  "follow-up",
  "tentative-booking",
]);

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

/** Research-backed cadence: day 1, 3, 7, then a final 14-day attempt. */
export function attemptGapDays(previousAttempts: number): number {
  if (previousAttempts <= 0) return 1;
  if (previousAttempts === 1) return 3;
  if (previousAttempts === 2) return 7;
  return 14;
}

export function nextFollowUpFor(
  kind: FollowUpKind,
  lead: Pick<FollowUpLead, "number_of_calls" | "number_of_whatsapp_messages">,
  now: Date = new Date(),
): Date | null {
  if (kind === "no_answer") return new Date(now.getTime() + attemptGapDays(lead.number_of_calls) * DAY_MS);
  if (kind === "whatsapp_sent") return new Date(now.getTime() + attemptGapDays(lead.number_of_whatsapp_messages) * DAY_MS);
  if (kind === "tentative_booking") return new Date(now.getTime() + DAY_MS);
  if (kind === "appointment_booked") return new Date(now.getTime() + 12 * HOUR_MS);
  if (kind === "snooze_day") return new Date(now.getTime() + DAY_MS);
  if (kind === "snooze_3d") return new Date(now.getTime() + 3 * DAY_MS);
  if (kind === "snooze_week") return new Date(now.getTime() + 7 * DAY_MS);
  return null;
}

export type OutcomePlan = {
  activityType: string;
  channel: string;
  metadata: Record<string, unknown>;
  stageSlug: string | null;
  contact: "call" | "whatsapp" | null;
  nextAt: Date | null;
};

/**
 * Maps the desk's one-tap outcome to the activity the trigger consumes.
 * The explicit next_followup_at keeps the UI's promise and the database's
 * cadence identical, even if one side changes later.
 */
export function outcomePlan(
  kind: FollowUpKind,
  lead: FollowUpLead,
  now: Date = new Date(),
  note?: string,
): OutcomePlan {
  const nextAt = nextFollowUpFor(kind, lead, now);
  const base = {
    channel: kind === "whatsapp_sent" ? "whatsapp" : "crm",
    metadata: {
      ...(nextAt ? { next_followup_at: nextAt.toISOString() } : {}),
      ...(kind === "no_answer" || kind === "tentative_booking" || kind === "appointment_booked"
        ? { channel: "call" }
        : {}),
      ...(kind === "whatsapp_sent" ? { channel: "whatsapp" } : {}),
      ...(note?.trim() ? { note: note.trim() } : {}),
    },
  };

  if (kind === "no_answer") {
    return { ...base, activityType: "no_answer", stageSlug: null, contact: "call", nextAt };
  }
  if (kind === "whatsapp_sent") {
    return { ...base, activityType: "whatsapp_sent", stageSlug: null, contact: "whatsapp", nextAt };
  }
  if (kind === "tentative_booking") {
    return { ...base, activityType: "tentative_booking", stageSlug: "tentative-booking", contact: null, nextAt };
  }
  if (kind === "appointment_booked") {
    return { ...base, activityType: "appointment_booked", stageSlug: "appointment-booked", contact: null, nextAt };
  }
  if (kind === "not_interested") {
    return {
      activityType: "marked_lost",
      channel: "crm",
      metadata: note?.trim() ? { note: note.trim() } : {},
      stageSlug: "lost-lead",
      contact: null,
      nextAt: null,
    };
  }
  return {
    activityType: "followup_scheduled",
    channel: "crm",
    metadata: { next_followup_at: nextAt!.toISOString(), channel: "call", ...(note?.trim() ? { note: note.trim() } : {}) },
    stageSlug: null,
    contact: null,
    nextAt,
  };
}

function startOfDay(date: Date): Date {
  const copy = new Date(date);
  copy.setHours(0, 0, 0, 0);
  return copy;
}

export function isQueueActive(lead: FollowUpLead): boolean {
  return !lead.stage?.is_closed;
}

export function isPreBooking(lead: FollowUpLead): boolean {
  const slug = lead.stage?.slug ?? "";
  return PRE_BOOKING_STAGES.has(slug);
}

export function isNewUncontacted(lead: FollowUpLead): boolean {
  return isQueueActive(lead)
    && isPreBooking(lead)
    && lead.number_of_calls === 0
    && lead.number_of_whatsapp_messages === 0;
}

export function hasNoNextStep(lead: FollowUpLead): boolean {
  return isQueueActive(lead)
    && isPreBooking(lead)
    && (lead.number_of_calls > 0 || lead.number_of_whatsapp_messages > 0)
    && !lead.next_followup_at;
}

/** The queue tab a lead currently belongs to, if any. */
export function queueTabFor(lead: FollowUpLead, now: Date = new Date()): QueueTab | null {
  if (!isQueueActive(lead)) return null;
  // First response outranks a future date: an uncontacted lead must be answered
  // now, not quietly moved to "tomorrow" by a date someone typed at intake.
  if (isNewUncontacted(lead)) return "new";
  const due = lead.next_followup_at ? new Date(lead.next_followup_at) : null;
  const today = startOfDay(now).getTime();
  const tomorrow = today + DAY_MS;
  const weekEnd = today + 7 * DAY_MS;

  if (due) {
    const time = due.getTime();
    if (time < now.getTime()) return "due";
    if (time < tomorrow) return "due";
    if (time < tomorrow + DAY_MS) return "tomorrow";
    if (time < weekEnd) return "week";
    return null;
  }
  if (hasNoNextStep(lead)) return "no_next";
  return null;
}

/** Queue ordering: the oldest promise first, then priority. */
export function queueLeads<T extends FollowUpLead & { priority?: string }>(
  leads: T[],
  tab: QueueTab,
  now: Date = new Date(),
): T[] {
  const priorityRank: Record<string, number> = { urgent: 0, high: 1, medium: 2, low: 3 };
  return leads
    .filter((lead) => isQueueActive(lead))
    .filter((lead) => (tab === "all" ? true : queueTabFor(lead, now) === tab))
    .sort((a, b) => {
      const aDue = a.next_followup_at ? new Date(a.next_followup_at).getTime() : Number.NEGATIVE_INFINITY;
      const bDue = b.next_followup_at ? new Date(b.next_followup_at).getTime() : Number.NEGATIVE_INFINITY;
      if (aDue !== bDue) return aDue - bDue;
      const aRank = priorityRank[a.priority ?? "medium"] ?? 2;
      const bRank = priorityRank[b.priority ?? "medium"] ?? 2;
      return aRank - bRank;
    });
}
