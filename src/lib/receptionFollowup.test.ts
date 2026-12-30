import { describe, expect, it } from "vitest";
import {
  UNATTRIBUTED,
  buildAlerts,
  cairoPeriodRange,
  canViewReceptionFollowup,
  filterLeadsByEmployee,
  lastContactByLead,
  summarizeEmployees,
  type FollowupActivity,
  type FollowupLead,
} from "./receptionFollowup";

function lead(partial: Partial<FollowupLead>): FollowupLead {
  return {
    id: "lead-1",
    full_name: "Lead",
    phone: "01000000000",
    source: "manual",
    campaign_name: null,
    stage_id: null,
    assigned_to: null,
    created_by: null,
    created_at: "2026-12-30T08:00:00.000Z",
    last_contact_at: null,
    last_contact_method: null,
    next_followup_at: null,
    number_of_calls: 0,
    number_of_whatsapp_messages: 0,
    patient_id: null,
    appointment_id: null,
    converted_at: null,
    ...partial,
  };
}

function activity(partial: Partial<FollowupActivity>): FollowupActivity {
  return {
    lead_id: "lead-1",
    activity_type: "note",
    channel: "crm",
    created_by: null,
    occurred_at: "2026-12-30T09:00:00.000Z",
    ...partial,
  };
}

describe("canViewReceptionFollowup", () => {
  it("allows management roles only", () => {
    expect(canViewReceptionFollowup(["system_owner"])).toBe(true);
    expect(canViewReceptionFollowup(["admin"])).toBe(true);
    expect(canViewReceptionFollowup(["manager", "doctor"])).toBe(true);
    expect(canViewReceptionFollowup(["receptionist"])).toBe(false);
    expect(canViewReceptionFollowup(["doctor"])).toBe(false);
    expect(canViewReceptionFollowup([])).toBe(false);
  });
});

describe("cairoPeriodRange", () => {
  // 2026-12-30 01:30 Cairo (UTC+2 in winter) = 2026-12-29 23:30 UTC.
  const now = new Date("2026-12-29T23:30:00.000Z");

  it("today is the Cairo calendar day, not the UTC day", () => {
    const range = cairoPeriodRange("today", now);
    expect(range.startDate).toBe("2026-12-30");
    expect(range.endDate).toBe("2026-12-30");
    expect(range.startIso).toBe("2026-12-29T22:00:00.000Z");
    expect(range.endIso).toBe("2026-12-30T22:00:00.000Z");
  });

  it("yesterday and day before step back Cairo days", () => {
    expect(cairoPeriodRange("yesterday", now).startDate).toBe("2026-12-29");
    expect(cairoPeriodRange("day_before", now).startDate).toBe("2026-12-28");
  });

  it("last7 spans seven Cairo days ending today", () => {
    const range = cairoPeriodRange("last7", now);
    expect(range.startDate).toBe("2026-12-24");
    expect(range.endDate).toBe("2026-12-30");
  });

  it("custom range is inclusive and order-proof", () => {
    const range = cairoPeriodRange("custom", now, { from: "2026-12-28", to: "2026-12-26" });
    expect(range.startDate).toBe("2026-12-26");
    expect(range.endDate).toBe("2026-12-28");
    expect(range.endIso).toBe("2026-12-28T22:00:00.000Z");
  });
});

describe("summarizeEmployees", () => {
  it("aggregates entered leads and logged work per employee", () => {
    const leads = [
      lead({ id: "l1", created_by: "sara" }),
      lead({ id: "l2", created_by: "sara" }),
      lead({ id: "l3", created_by: null }),
    ];
    const activities = [
      activity({ lead_id: "l1", activity_type: "call_attempt", created_by: "sara" }),
      activity({ lead_id: "l1", activity_type: "no_answer", created_by: "sara" }),
      activity({ lead_id: "l2", activity_type: "whatsapp_sent", created_by: "mona" }),
      activity({ lead_id: "l2", activity_type: "stage_changed", created_by: "mona" }),
      activity({ lead_id: "l2", activity_type: "appointment_booked", created_by: "mona" }),
      activity({ lead_id: "l2", activity_type: "appointment_booked", created_by: "mona" }),
      activity({ lead_id: "l3", activity_type: "marked_lost", created_by: "sara" }),
      activity({ lead_id: "l3", activity_type: "note", created_by: "sara" }),
    ];
    const rows = summarizeEmployees(leads, activities);
    const sara = rows.find((row) => row.employeeId === "sara");
    const mona = rows.find((row) => row.employeeId === "mona");
    const none = rows.find((row) => row.employeeId === UNATTRIBUTED);
    expect(sara).toMatchObject({ entered: 2, calls: 2, whatsapp: 0, stageChanges: 0, booked: 0, lost: 1 });
    // Booked counts distinct leads, not repeated booking activities.
    expect(mona).toMatchObject({ entered: 0, calls: 0, whatsapp: 1, stageChanges: 1, booked: 1, lost: 0 });
    expect(none).toMatchObject({ entered: 1 });
  });

  it("counts converted leads without a booking activity once", () => {
    const converted = [
      lead({ id: "l9", assigned_to: "sara", converted_at: "2026-12-30T10:00:00.000Z" }),
      lead({ id: "l10", created_by: "mona", converted_at: "2026-12-30T11:00:00.000Z" }),
    ];
    const activities = [
      activity({ lead_id: "l9", activity_type: "appointment_booked", created_by: "sara" }),
    ];
    const rows = summarizeEmployees([], activities, converted);
    expect(rows.find((row) => row.employeeId === "sara")?.booked).toBe(1);
    expect(rows.find((row) => row.employeeId === "mona")?.booked).toBe(1);
  });
});

describe("filterLeadsByEmployee", () => {
  it("keeps leads the employee entered or touched", () => {
    const leads = [
      lead({ id: "l1", created_by: "sara" }),
      lead({ id: "l2", created_by: "mona" }),
      lead({ id: "l3", created_by: null }),
    ];
    const activities = [activity({ lead_id: "l2", activity_type: "call_attempt", created_by: "sara" })];
    expect(filterLeadsByEmployee(leads, activities, "sara").map((row) => row.id)).toEqual(["l1", "l2"]);
    expect(filterLeadsByEmployee(leads, activities, UNATTRIBUTED).map((row) => row.id)).toEqual(["l3"]);
    expect(filterLeadsByEmployee(leads, activities, null)).toHaveLength(3);
  });
});

describe("lastContactByLead", () => {
  it("picks the latest contact activity and ignores non-contact rows", () => {
    const latest = lastContactByLead([
      activity({ lead_id: "l1", activity_type: "whatsapp_sent", created_by: "sara", occurred_at: "2026-12-30T09:00:00.000Z" }),
      activity({ lead_id: "l1", activity_type: "call_attempt", created_by: "mona", occurred_at: "2026-12-30T11:00:00.000Z" }),
      activity({ lead_id: "l1", activity_type: "note", created_by: "sara", occurred_at: "2026-12-30T12:00:00.000Z" }),
    ]);
    expect(latest.get("l1")?.created_by).toBe("mona");
  });
});

describe("buildAlerts", () => {
  const stages = new Map([
    ["new", { id: "new", slug: "new-lead", is_closed: false }],
    ["follow", { id: "follow", slug: "follow-up", is_closed: false }],
    ["lost", { id: "lost", slug: "lost-lead", is_closed: true }],
  ]);
  const now = new Date("2026-12-30T12:00:00.000Z");

  it("separates uncontacted from overdue and skips closed leads", () => {
    const alerts = buildAlerts(
      [
        lead({ id: "fresh", stage_id: "new", created_at: "2026-12-30T08:00:00.000Z" }),
        lead({
          id: "late",
          stage_id: "follow",
          number_of_calls: 1,
          next_followup_at: "2026-12-29T09:00:00.000Z",
        }),
        lead({ id: "closed", stage_id: "lost", next_followup_at: "2026-12-29T09:00:00.000Z" }),
        lead({
          id: "future",
          stage_id: "follow",
          number_of_calls: 1,
          next_followup_at: "2026-12-31T09:00:00.000Z",
        }),
      ],
      stages,
      now,
    );
    expect(alerts.uncontacted.map((row) => row.id)).toEqual(["fresh"]);
    expect(alerts.overdue.map((row) => row.id)).toEqual(["late"]);
  });
});
