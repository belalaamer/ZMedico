import { describe, expect, it } from "vitest";
import {
  attemptGapDays,
  hasNoNextStep,
  isNewUncontacted,
  nextFollowUpFor,
  outcomePlan,
  queueLeads,
  queueTabFor,
  type FollowUpLead,
} from "./leadFollowup";

const NOW = new Date(2026, 11, 9, 12, 0, 0);
const DAY = 24 * 60 * 60 * 1000;

function lead(overrides: Partial<FollowUpLead> = {}): FollowUpLead {
  return {
    next_followup_at: null,
    number_of_calls: 1,
    number_of_whatsapp_messages: 0,
    stage: { slug: "new-lead", is_closed: false },
    ...overrides,
  };
}

describe("follow-up cadence", () => {
  it("uses 1, 3, 7 then 14 day gaps for repeat no-answer attempts", () => {
    expect([0, 1, 2, 3, 7].map(attemptGapDays)).toEqual([1, 3, 7, 14, 14]);
  });

  it("schedules a no-answer from the previous attempt count", () => {
    const due = nextFollowUpFor("no_answer", { number_of_calls: 2, number_of_whatsapp_messages: 0 }, NOW)!;
    expect(due.getTime() - NOW.getTime()).toBe(7 * DAY);
  });

  it("schedules WhatsApp repeats on the same ladder", () => {
    const due = nextFollowUpFor("whatsapp_sent", { number_of_calls: 0, number_of_whatsapp_messages: 1 }, NOW)!;
    expect(due.getTime() - NOW.getTime()).toBe(3 * DAY);
  });

  it("confirms a tentative booking the next day and a confirmed booking in 12 hours", () => {
    expect(nextFollowUpFor("tentative_booking", lead(), NOW)!.getTime() - NOW.getTime()).toBe(DAY);
    expect(nextFollowUpFor("appointment_booked", lead(), NOW)!.getTime() - NOW.getTime()).toBe(12 * 60 * 60 * 1000);
  });

  it("snoozes for a day, three days, or a week; a lost lead has no next date", () => {
    expect(nextFollowUpFor("snooze_day", lead(), NOW)!.getTime() - NOW.getTime()).toBe(DAY);
    expect(nextFollowUpFor("snooze_3d", lead(), NOW)!.getTime() - NOW.getTime()).toBe(3 * DAY);
    expect(nextFollowUpFor("snooze_week", lead(), NOW)!.getTime() - NOW.getTime()).toBe(7 * DAY);
    expect(nextFollowUpFor("not_interested", lead(), NOW)).toBeNull();
  });
});

describe("outcome plan", () => {
  it("carries the explicit next date so the database and the UI agree", () => {
    const plan = outcomePlan("no_answer", lead({ number_of_calls: 1 }), NOW, "no answer");
    expect(plan.activityType).toBe("no_answer");
    expect(plan.metadata.next_followup_at).toBe(new Date(NOW.getTime() + 3 * DAY).toISOString());
    expect(plan.contact).toBe("call");
  });

  it("moves a tentative booking to its own stage", () => {
    const plan = outcomePlan("tentative_booking", lead(), NOW);
    expect(plan.activityType).toBe("tentative_booking");
    expect(plan.stageSlug).toBe("tentative-booking");
    expect(plan.nextAt?.getTime()).toBe(NOW.getTime() + DAY);
  });

  it("marks a lost lead with no future date", () => {
    const plan = outcomePlan("not_interested", lead(), NOW, "price");
    expect(plan.activityType).toBe("marked_lost");
    expect(plan.stageSlug).toBe("lost-lead");
    expect(plan.nextAt).toBeNull();
    expect(plan.metadata).toEqual({ note: "price" });
  });
});

describe("queue buckets", () => {
  it("puts an uncontacted lead in first response, even when it carries a future date", () => {
    expect(queueTabFor(lead({ number_of_calls: 0, next_followup_at: new Date(NOW.getTime() + DAY).toISOString() }), NOW)).toBe("new");
  });

  it("separates overdue and today into the due bucket", () => {
    expect(queueTabFor(lead({ next_followup_at: new Date(NOW.getTime() - 60_000).toISOString() }), NOW)).toBe("due");
    expect(queueTabFor(lead({ next_followup_at: new Date(NOW.getFullYear(), NOW.getMonth(), NOW.getDate(), 18, 0).toISOString() }), NOW)).toBe("due");
  });

  it("separates tomorrow and this week", () => {
    expect(queueTabFor(lead({ next_followup_at: new Date(NOW.getTime() + DAY).toISOString() }), NOW)).toBe("tomorrow");
    expect(queueTabFor(lead({ next_followup_at: new Date(NOW.getTime() + 3 * DAY).toISOString() }), NOW)).toBe("week");
  });

  it("shows a contacted lead with no next step instead of hiding it", () => {
    expect(hasNoNextStep(lead({ number_of_calls: 2, next_followup_at: null }))).toBe(true);
    expect(queueTabFor(lead({ number_of_calls: 2, next_followup_at: null }), NOW)).toBe("no_next");
  });

  it("never queues a closed stage", () => {
    expect(queueTabFor(lead({ stage: { slug: "lost-lead", is_closed: true }, next_followup_at: new Date(NOW.getTime() - DAY).toISOString() }), NOW)).toBeNull();
  });

  it("orders the oldest promise first", () => {
    const older = lead({ next_followup_at: new Date(NOW.getTime() - 2 * DAY).toISOString() });
    const newer = lead({ next_followup_at: new Date(NOW.getTime() - DAY).toISOString() });
    expect(queueLeads([newer, older], "all", NOW)).toEqual([older, newer]);
  });
});
