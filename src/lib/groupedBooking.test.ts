import { describe, expect, it } from "vitest";
import {
  applyPreviewReasons,
  balanceWarningNeeded,
  cairoDateTimeToIso,
  cairoPartsOfInstant,
  canSaveGroupedBooking,
  cancelRemainingCandidates,
  generateGroupedOccurrences,
  groupedBookingMemoryFact,
  includedOccurrences,
  isGroupedBookingConflictError,
  isMissingGroupedBookingError,
  moveOccurrence,
  scopeBookingGroup,
  scopeGroupedAppointments,
  sessionBalance,
  unresolvedConflicts,
  validateGroupedConfig,
  type GroupedAppointment,
  type GroupedBookingGroup,
} from "./groupedBooking";

// Grouped weekly booking phase. All data synthetic.
// Core rules under test: multi-day generation in Cairo time, preview
// conflicts block saving until skipped/moved, 24 cap, package-balance
// warning is acknowledge-only, cancel-rest never touches history, and
// tenant/branch scoping drops foreign rows.

describe("generation", () => {
  it("generates a single weekday weekly series at the same Cairo time", () => {
    // 2026-12-19 is a Saturday.
    const rows = generateGroupedOccurrences({
      startDate: "2026-12-19",
      time: "18:30",
      weekdays: [6],
      weeks: 3,
    });
    expect(rows.map((r) => r.date)).toEqual([
      "2026-12-19",
      "2026-12-26",
      "2027-01-02",
    ]);
    expect(rows.every((r) => r.time === "18:30")).toBe(true);
    // Cairo is UTC+2 in December.
    expect(rows[0].scheduledAt).toBe("2026-12-19T16:30:00.000Z");
  });

  it("generates multiple weekdays per week, sorted, none before the start date", () => {
    // Start Wednesday 2026-12-16; Sat/Mon/Wed for two weeks.
    const rows = generateGroupedOccurrences({
      startDate: "2026-12-16",
      time: "10:00",
      weekdays: [3, 6, 1],
      weeks: 2,
    });
    expect(rows.map((r) => r.date)).toEqual([
      "2026-12-16", // Wed
      "2026-12-19", // Sat
      "2026-12-21", // Mon
      "2026-12-23", // Wed
      "2026-12-26", // Sat
      "2026-12-28", // Mon
    ]);
    expect(rows).toHaveLength(6);
  });

  it("converts Cairo wall clock with DST (summer UTC+3, winter UTC+2)", () => {
    expect(cairoDateTimeToIso("2026-07-15", "12:00")).toBe("2026-07-15T09:00:00.000Z");
    expect(cairoDateTimeToIso("2026-01-15", "12:00")).toBe("2026-01-15T10:00:00.000Z");
    expect(cairoPartsOfInstant("2026-07-15T09:00:00.000Z")).toEqual({
      date: "2026-07-15",
      time: "12:00",
      weekday: 3,
    });
  });

  it("enforces the 24-occurrence cap and validates the config", () => {
    expect(
      validateGroupedConfig({ startDate: "2026-12-19", time: "10:00", weekdays: [1, 3, 6], weeks: 9 }),
    ).toContain("too_many_occurrences");
    expect(
      validateGroupedConfig({ startDate: "2026-12-19", time: "10:00", weekdays: [1, 3, 6], weeks: 8 }),
    ).toEqual([]);
    expect(
      validateGroupedConfig({ startDate: "19/12/2026", time: "25:00", weekdays: [], weeks: 0 }),
    ).toEqual(
      expect.arrayContaining([
        "invalid_start_date",
        "invalid_time",
        "no_weekdays",
        "invalid_weeks",
      ]),
    );
    expect(
      generateGroupedOccurrences({ startDate: "2026-12-19", time: "10:00", weekdays: [1, 3, 6], weeks: 9 }),
    ).toEqual([]);
  });
});

describe("preview conflicts", () => {
  const base = () =>
    generateGroupedOccurrences({
      startDate: "2026-12-19",
      time: "18:00",
      weekdays: [6],
      weeks: 3,
    });

  it("marks a mid-series conflict and blocks saving until skipped", () => {
    const rows = base();
    const checked = applyPreviewReasons(rows, [
      { occurrence: rows[0].scheduledAt, conflict_reasons: [] },
      { occurrence: rows[1].scheduledAt, conflict_reasons: ["doctor_overlap"] },
      { occurrence: rows[2].scheduledAt, conflict_reasons: [] },
    ]);
    expect(unresolvedConflicts(checked)).toHaveLength(1);
    expect(
      canSaveGroupedBooking({
        occurrences: checked,
        previewChecked: true,
        balanceWarning: false,
        balanceAcknowledged: false,
      }),
    ).toBe(false);

    const skipped = checked.map((r, i) => (i === 1 ? { ...r, skipped: true } : r));
    expect(includedOccurrences(skipped)).toHaveLength(2);
    expect(
      canSaveGroupedBooking({
        occurrences: skipped,
        previewChecked: true,
        balanceWarning: false,
        balanceAcknowledged: false,
      }),
    ).toBe(true);
  });

  it("moving a conflicted occurrence clears its reasons pending re-check", () => {
    const rows = base();
    const checked = applyPreviewReasons(rows, [
      { occurrence: rows[1].scheduledAt, conflict_reasons: ["patient_overlap", "resource_capacity"] },
    ]);
    const moved = moveOccurrence(checked[1], "2026-12-27", "19:00");
    expect(moved).not.toBeNull();
    expect(moved!.date).toBe("2026-12-27");
    expect(moved!.time).toBe("19:00");
    expect(moved!.reasons).toEqual([]);
    expect(moveOccurrence(checked[1], "2026-13-01", "19:00")).toBeNull();
    expect(moveOccurrence(checked[1], "2026-12-27", "9pm")).toBeNull();
  });

  it("flags duplicates created by moving one occurrence onto another", () => {
    const rows = base();
    const moved = moveOccurrence(rows[1], rows[0].date, rows[0].time)!;
    const checked = applyPreviewReasons([rows[0], moved, rows[2]], []);
    expect(checked[0].reasons).toContain("duplicate_occurrence");
    expect(checked[1].reasons).toContain("duplicate_occurrence");
    expect(checked[2].reasons).toEqual([]);
  });

  it("never saves without a checked preview or with zero included", () => {
    const rows = base();
    expect(
      canSaveGroupedBooking({
        occurrences: rows,
        previewChecked: false,
        balanceWarning: false,
        balanceAcknowledged: false,
      }),
    ).toBe(false);
    const allSkipped = rows.map((r) => ({ ...r, skipped: true }));
    expect(
      canSaveGroupedBooking({
        occurrences: allSkipped,
        previewChecked: true,
        balanceWarning: false,
        balanceAcknowledged: false,
      }),
    ).toBe(false);
  });
});

describe("session balance warning", () => {
  const nowIso = "2026-12-15T00:00:00.000Z";
  const balance = () =>
    sessionBalance({
      branchId: "branch-1",
      plans: [
        { id: "plan-1", branch_id: "branch-1", status: "active", total_sessions: 12, deleted_at: null },
        { id: "plan-2", branch_id: "branch-2", status: "active", total_sessions: 12, deleted_at: null },
        { id: "plan-3", branch_id: "branch-1", status: "completed", total_sessions: 6, deleted_at: null },
      ],
      sessions: [
        { treatment_plan_id: "plan-1", status: "completed", appointment_id: "a-1" },
        { treatment_plan_id: "plan-1", status: "completed", appointment_id: "a-2" },
        { treatment_plan_id: "plan-1", status: "pending", appointment_id: "a-3" },
        { treatment_plan_id: "plan-1", status: "pending", appointment_id: null },
        { treatment_plan_id: "plan-1", status: "missed", appointment_id: "a-4" },
        { treatment_plan_id: "plan-2", status: "completed", appointment_id: "a-5" },
      ],
      appointments: [
        { id: "a-3", scheduled_at: "2026-12-20T10:00:00.000Z", status: "scheduled", deleted_at: null },
      ],
      nowIso,
    });

  it("counts only this branch's active plans, minus completed and scheduled", () => {
    const result = balance();
    expect(result.plans).toBe(1);
    expect(result.totalSessions).toBe(12);
    expect(result.completedSessions).toBe(2);
    expect(result.scheduledSessions).toBe(1);
    expect(result.remaining).toBe(9);
  });

  it("warns only when the series exceeds the remaining balance", () => {
    const result = balance();
    expect(balanceWarningNeeded(result, 9)).toBe(false);
    expect(balanceWarningNeeded(result, 10)).toBe(true);
    expect(balanceWarningNeeded(null, 10)).toBe(false);
    expect(
      balanceWarningNeeded({ ...result, plans: 0, remaining: 0 }, 3),
    ).toBe(false);
  });

  it("warning requires acknowledgement but never blocks after it", () => {
    const rows = generateGroupedOccurrences({
      startDate: "2026-12-19",
      time: "18:00",
      weekdays: [6],
      weeks: 2,
    });
    expect(
      canSaveGroupedBooking({
        occurrences: rows,
        previewChecked: true,
        balanceWarning: true,
        balanceAcknowledged: false,
      }),
    ).toBe(false);
    expect(
      canSaveGroupedBooking({
        occurrences: rows,
        previewChecked: true,
        balanceWarning: true,
        balanceAcknowledged: true,
      }),
    ).toBe(true);
  });
});

describe("series cancellation scope", () => {
  it("cancel-rest touches only future scheduled/confirmed rows", () => {
    const nowIso = "2026-12-15T12:00:00.000Z";
    const rows = [
      { id: "past-scheduled", scheduled_at: "2026-12-14T10:00:00.000Z", status: "scheduled" },
      { id: "past-completed", scheduled_at: "2026-12-10T10:00:00.000Z", status: "completed" },
      { id: "future-scheduled", scheduled_at: "2026-12-20T10:00:00.000Z", status: "scheduled" },
      { id: "future-confirmed", scheduled_at: "2026-12-27T10:00:00.000Z", status: "confirmed" },
      { id: "future-completed", scheduled_at: "2026-12-27T12:00:00.000Z", status: "completed" },
      { id: "future-in-progress", scheduled_at: "2026-12-27T14:00:00.000Z", status: "in_progress" },
      { id: "future-cancelled", scheduled_at: "2027-01-03T10:00:00.000Z", status: "cancelled" },
      { id: "future-no-show", scheduled_at: "2027-01-03T12:00:00.000Z", status: "no_show" },
    ];
    expect(cancelRemainingCandidates(rows, nowIso).map((r) => r.id)).toEqual([
      "future-scheduled",
      "future-confirmed",
    ]);
  });
});

describe("tenant / branch scoping", () => {
  const group = (over: Partial<GroupedBookingGroup> = {}): GroupedBookingGroup => ({
    id: "group-1",
    tenant_id: "tenant-a",
    branch_id: "branch-1",
    patient_id: "patient-1",
    doctor_id: "doctor-1",
    service_id: "service-1",
    resource_id: null,
    room: null,
    duration_minutes: 30,
    weekdays: [6, 1],
    weeks: 4,
    starts_on: "2026-12-19",
    local_time: "18:00:00",
    status: "active",
    created_at: "2026-12-15T00:00:00Z",
    updated_at: "2026-12-15T00:00:00Z",
    ...over,
  });

  const appt = (over: Partial<GroupedAppointment> = {}): GroupedAppointment => ({
    id: "appt-1",
    branch_id: "branch-1",
    patient_id: "patient-1",
    doctor_id: "doctor-1",
    service_id: "service-1",
    scheduled_at: "2026-12-19T16:00:00.000Z",
    duration_minutes: 30,
    status: "scheduled",
    room: null,
    booking_group_id: "group-1",
    booking_group_sequence: 1,
    ...over,
  });

  it("drops a foreign tenant or branch group", () => {
    expect(scopeBookingGroup(group(), "tenant-a", "branch-1")?.id).toBe("group-1");
    expect(scopeBookingGroup(group(), "tenant-b", "branch-1")).toBeNull();
    expect(scopeBookingGroup(group(), "tenant-a", "branch-2")).toBeNull();
    expect(scopeBookingGroup(null, "tenant-a", "branch-1")).toBeNull();
  });

  it("keeps only this group's rows in this branch, sorted", () => {
    const rows = [
      appt({ id: "b", scheduled_at: "2026-12-26T16:00:00.000Z", booking_group_sequence: 2 }),
      appt({ id: "a" }),
      appt({ id: "foreign-group", booking_group_id: "group-2" }),
      appt({ id: "foreign-branch", branch_id: "branch-2" }),
      appt({ id: "single", booking_group_id: null, booking_group_sequence: null }),
    ];
    expect(scopeGroupedAppointments(rows, "group-1", "branch-1").map((r) => r.id)).toEqual([
      "a",
      "b",
    ]);
  });
});

describe("missing migration degradation", () => {
  it("recognizes missing table/column/function errors", () => {
    expect(isMissingGroupedBookingError({ code: "42P01" })).toBe(true);
    expect(isMissingGroupedBookingError({ code: "42703" })).toBe(true);
    expect(isMissingGroupedBookingError({ code: "42883" })).toBe(true);
    expect(isMissingGroupedBookingError({ code: "PGRST202" })).toBe(true);
    expect(
      isMissingGroupedBookingError({
        message: "Could not find the function public.create_grouped_weekly_booking in the schema cache",
      }),
    ).toBe(true);
    expect(isMissingGroupedBookingError({ code: "42501", message: "permission denied" })).toBe(false);
    expect(isMissingGroupedBookingError(null)).toBe(false);
  });

  it("recognizes the atomic conflict refusal", () => {
    expect(isGroupedBookingConflictError({ message: "grouped_booking_conflict" })).toBe(true);
    expect(isGroupedBookingConflictError({ message: "resource_capacity_exceeded" })).toBe(false);
  });
});

describe("memory fact (prepare-only)", () => {
  it("builds an Arabic fact without writing anything", () => {
    const fact = groupedBookingMemoryFact({
      patientId: "patient-1",
      weekdays: [6, 1, 3],
      weeks: 4,
      count: 12,
      firstDate: "2026-12-19",
      lastDate: "2027-01-13",
    });
    expect(fact.kind).toBe("grouped_weekly_booking");
    expect(fact.text_ar).toContain("12 موعد");
    expect(fact.text_ar).toContain("السبت");
  });
});
