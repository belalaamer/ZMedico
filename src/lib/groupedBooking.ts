// Grouped weekly booking: book a whole run of weekly sessions in one
// reviewed action instead of one appointment at a time.
//
// Safety contract (non-negotiable):
// - Preview before save, always. Every generated occurrence is shown with
//   its Cairo date/time before anything is written.
// - A conflict never passes silently. An occurrence that overlaps the
//   patient/doctor, exceeds room capacity, falls on a closed branch day,
//   or sits outside branch/doctor working hours is marked in the preview
//   and blocks saving until reception explicitly skips it or moves it.
//   There is no silent double booking and no silent partial save: the
//   create RPC re-checks every included occurrence inside one transaction
//   and either writes the group + all included appointments or nothing.
// - Multi-day weeks from the first version (e.g. Sat/Mon/Wed), hard cap of
//   24 occurrences per series so a typo cannot mint hundreds of rows.
// - Cancelling one occurrence never touches the rest; cancelling "the
//   rest" only touches future scheduled/confirmed occurrences, never a
//   past, completed, in-progress, cancelled, or no-show row.
// - Package balance is a warning only, never a block and never an
//   automatic consumption. There is no standalone session-package table
//   in the current schema; the closest existing balance is the patient's
//   active treatment plans (total_sessions minus completed and already
//   scheduled sessions). Reception must acknowledge the warning, then may
//   still save.
// - Dates/times are Africa/Cairo wall clock, converted to UTC instants
//   with DST-aware offset math, independent of the viewer's machine zone.
// - Tenant isolation is enforced by RLS + RPC checks; the scoping helpers
//   here are a second, defensive line before render.
// - The migration may not be applied yet: a missing table/function error
//   degrades to "not set up yet" and ordinary single booking keeps working.
// - Memory feeding is prepare-only; nothing is retained while the
//   patient-memory tenant flag is off, and no reminder is created here
//   beyond the existing per-appointment reminder triggers.

export const MAX_GROUPED_OCCURRENCES = 24;
export const GROUPED_BOOKING_TIME_ZONE = "Africa/Cairo";

export type GroupedBookingGroup = {
  id: string;
  tenant_id: string;
  branch_id: string;
  patient_id: string;
  doctor_id: string | null;
  service_id: string | null;
  resource_id: string | null;
  room: string | null;
  duration_minutes: number;
  weekdays: number[];
  weeks: number;
  starts_on: string;
  local_time: string;
  status: string;
  created_at: string;
  updated_at: string;
};

export type GroupedAppointment = {
  id: string;
  branch_id: string;
  patient_id: string;
  doctor_id: string | null;
  service_id: string | null;
  scheduled_at: string;
  duration_minutes: number;
  status: string;
  room: string | null;
  booking_group_id: string | null;
  booking_group_sequence: number | null;
};

export type ConflictReason =
  | "past"
  | "duplicate_occurrence"
  | "branch_closed_day"
  | "outside_branch_hours"
  | "outside_doctor_hours"
  | "patient_overlap"
  | "doctor_overlap"
  | "resource_capacity";

export type PreviewOccurrence = {
  /** Stable row key: the originally generated Cairo date+time. */
  key: string;
  /** Cairo calendar date, YYYY-MM-DD (may differ after a manual move). */
  date: string;
  /** Cairo wall-clock time, HH:MM. */
  time: string;
  /** UTC instant sent to the database. */
  scheduledAt: string;
  /** Reception explicitly skipped this occurrence. */
  skipped: boolean;
  /** Conflict reasons from the last preview check; empty = clear. */
  reasons: ConflictReason[];
};

export type GroupedBookingConfig = {
  startDate: string;
  time: string;
  weekdays: number[];
  weeks: number;
};

export type GroupedConfigError =
  | "invalid_start_date"
  | "invalid_time"
  | "no_weekdays"
  | "invalid_weekday"
  | "invalid_weeks"
  | "too_many_occurrences";

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

export function isValidDateOnly(value: string): boolean {
  if (!DATE_RE.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return (
    date.getUTCFullYear() === y &&
    date.getUTCMonth() === m - 1 &&
    date.getUTCDate() === d
  );
}

export function isValidTime(value: string): boolean {
  return TIME_RE.test(value);
}

/** Weekday (0=Sunday) of a calendar date, timezone-independent. */
export function weekdayOfDateOnly(dateOnly: string): number {
  const [y, m, d] = dateOnly.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

export function addDaysToDateOnly(dateOnly: string, days: number): string {
  const [y, m, d] = dateOnly.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d + days));
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
}

/**
 * Convert an Africa/Cairo wall-clock date+time to the UTC instant.
 * Iterates the zone offset so DST transitions resolve correctly.
 */
export function cairoDateTimeToIso(dateOnly: string, time: string): string {
  const [y, mo, d] = dateOnly.split("-").map(Number);
  const [h, mi] = time.split(":").map(Number);
  const wallAsUtc = Date.UTC(y, mo - 1, d, h, mi, 0, 0);
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: GROUPED_BOOKING_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  let instant = wallAsUtc;
  for (let i = 0; i < 3; i += 1) {
    const parts = Object.fromEntries(
      formatter.formatToParts(new Date(instant)).map((p) => [p.type, p.value]),
    );
    const shownAsUtc = Date.UTC(
      Number(parts.year),
      Number(parts.month) - 1,
      Number(parts.day),
      Number(parts.hour),
      Number(parts.minute),
      Number(parts.second),
    );
    const offset = shownAsUtc - instant;
    const next = wallAsUtc - offset;
    if (next === instant) break;
    instant = next;
  }
  return new Date(instant).toISOString();
}

/** Cairo wall-clock parts of an instant, for display. */
export function cairoPartsOfInstant(iso: string): { date: string; time: string; weekday: number } {
  const date = new Date(iso);
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: GROUPED_BOOKING_TIME_ZONE,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
      weekday: "short",
    }).formatToParts(date).map((p) => [p.type, p.value]),
  );
  const dateOnly = `${parts.year}-${parts.month}-${parts.day}`;
  return {
    date: dateOnly,
    time: `${parts.hour}:${parts.minute}`,
    weekday: weekdayOfDateOnly(dateOnly),
  };
}

export function validateGroupedConfig(
  config: GroupedBookingConfig,
): GroupedConfigError[] {
  const errors: GroupedConfigError[] = [];
  if (!isValidDateOnly(config.startDate)) errors.push("invalid_start_date");
  if (!isValidTime(config.time)) errors.push("invalid_time");
  const uniqueWeekdays = [...new Set(config.weekdays)];
  if (uniqueWeekdays.length === 0) errors.push("no_weekdays");
  if (uniqueWeekdays.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) {
    errors.push("invalid_weekday");
  }
  if (!Number.isInteger(config.weeks) || config.weeks < 1 || config.weeks > MAX_GROUPED_OCCURRENCES) {
    errors.push("invalid_weeks");
  }
  if (
    errors.length === 0 &&
    uniqueWeekdays.length * config.weeks > MAX_GROUPED_OCCURRENCES
  ) {
    errors.push("too_many_occurrences");
  }
  return errors;
}

/**
 * Generate the preview occurrences. The start date opens the first
 * 7-day window: each selected weekday occurs once per week, on/after the
 * start date, at the same Cairo wall-clock time. Nothing is dropped
 * silently — a past occurrence stays in the preview and is marked by the
 * conflict check so reception decides to skip or move it.
 */
export function generateGroupedOccurrences(
  config: GroupedBookingConfig,
): PreviewOccurrence[] {
  if (validateGroupedConfig(config).length > 0) return [];
  const weekdays = [...new Set(config.weekdays)].sort((a, b) => a - b);
  const startWeekday = weekdayOfDateOnly(config.startDate);
  const occurrences: PreviewOccurrence[] = [];
  for (let week = 0; week < config.weeks; week += 1) {
    for (const weekday of weekdays) {
      const offset = ((weekday - startWeekday + 7) % 7) + week * 7;
      const date = addDaysToDateOnly(config.startDate, offset);
      occurrences.push({
        key: `${date}T${config.time}`,
        date,
        time: config.time,
        scheduledAt: cairoDateTimeToIso(date, config.time),
        skipped: false,
        reasons: [],
      });
    }
  }
  return occurrences.sort((a, b) => a.scheduledAt.localeCompare(b.scheduledAt));
}

/** Move one occurrence to a new Cairo date/time; it must be re-checked. */
export function moveOccurrence(
  occurrence: PreviewOccurrence,
  date: string,
  time: string,
): PreviewOccurrence | null {
  if (!isValidDateOnly(date) || !isValidTime(time)) return null;
  return {
    ...occurrence,
    date,
    time,
    scheduledAt: cairoDateTimeToIso(date, time),
    skipped: false,
    reasons: [],
  };
}

export type PreviewCheckRow = {
  occurrence: string;
  conflict_reasons: string[] | null;
};

const KNOWN_REASONS = new Set<string>([
  "past",
  "duplicate_occurrence",
  "branch_closed_day",
  "outside_branch_hours",
  "outside_doctor_hours",
  "patient_overlap",
  "doctor_overlap",
  "resource_capacity",
]);

/**
 * Fold server preview rows back onto the preview. Matching is by instant;
 * duplicate instants in the preview are also flagged locally so two rows
 * can never be saved onto the same slot unnoticed.
 */
export function applyPreviewReasons(
  occurrences: PreviewOccurrence[],
  rows: PreviewCheckRow[],
): PreviewOccurrence[] {
  const byInstant = new Map<string, ConflictReason[]>();
  for (const row of rows) {
    const instant = new Date(row.occurrence).toISOString();
    const reasons = (row.conflict_reasons ?? []).filter((r): r is ConflictReason =>
      KNOWN_REASONS.has(r),
    );
    byInstant.set(instant, reasons);
  }
  const counts = new Map<string, number>();
  for (const occurrence of occurrences) {
    if (!occurrence.skipped) {
      counts.set(occurrence.scheduledAt, (counts.get(occurrence.scheduledAt) ?? 0) + 1);
    }
  }
  return occurrences.map((occurrence) => {
    const reasons = [...(byInstant.get(occurrence.scheduledAt) ?? [])];
    if (
      !occurrence.skipped &&
      (counts.get(occurrence.scheduledAt) ?? 0) > 1 &&
      !reasons.includes("duplicate_occurrence")
    ) {
      reasons.push("duplicate_occurrence");
    }
    return { ...occurrence, reasons };
  });
}

export function includedOccurrences(
  occurrences: PreviewOccurrence[],
): PreviewOccurrence[] {
  return occurrences.filter((o) => !o.skipped);
}

/** Included occurrences still carrying an unresolved conflict. */
export function unresolvedConflicts(
  occurrences: PreviewOccurrence[],
): PreviewOccurrence[] {
  return includedOccurrences(occurrences).filter((o) => o.reasons.length > 0);
}

export function canSaveGroupedBooking(input: {
  occurrences: PreviewOccurrence[];
  previewChecked: boolean;
  balanceWarning: boolean;
  balanceAcknowledged: boolean;
}): boolean {
  const included = includedOccurrences(input.occurrences);
  if (!input.previewChecked) return false;
  if (included.length === 0 || included.length > MAX_GROUPED_OCCURRENCES) return false;
  if (unresolvedConflicts(input.occurrences).length > 0) return false;
  if (input.balanceWarning && !input.balanceAcknowledged) return false;
  return true;
}

export function conflictReasonLabel(reason: ConflictReason, lang: "ar" | "en"): string {
  const labels: Record<ConflictReason, { ar: string; en: string }> = {
    past: { ar: "الموعد في الماضي", en: "In the past" },
    duplicate_occurrence: { ar: "مكرر داخل السلسلة", en: "Duplicated inside the series" },
    branch_closed_day: { ar: "الفرع مغلق في هذا اليوم", en: "Branch is closed that day" },
    outside_branch_hours: { ar: "خارج ساعات عمل الفرع", en: "Outside branch working hours" },
    outside_doctor_hours: { ar: "خارج مواعيد عمل الطبيب", en: "Outside the doctor's working hours" },
    patient_overlap: { ar: "المريض عنده موعد متداخل", en: "Patient already has an overlapping appointment" },
    doctor_overlap: { ar: "الطبيب عنده موعد متداخل", en: "Doctor already has an overlapping appointment" },
    resource_capacity: { ar: "سعة الغرفة ممتلئة", en: "Room capacity is full" },
  };
  return labels[reason][lang];
}

// --- Package / treatment-plan session balance (warning only) ---

export type TreatmentPlanBalanceRow = {
  id: string;
  branch_id: string | null;
  status: string;
  total_sessions: number;
  deleted_at: string | null;
};

export type TreatmentSessionBalanceRow = {
  treatment_plan_id: string;
  status: string;
  appointment_id: string | null;
};

export type AppointmentBalanceRow = {
  id: string;
  scheduled_at: string;
  status: string;
  deleted_at: string | null;
};

export type SessionBalance = {
  /** Active plans considered. */
  plans: number;
  totalSessions: number;
  completedSessions: number;
  /** Pending sessions already linked to a future scheduled/confirmed visit. */
  scheduledSessions: number;
  /** Sessions still available to book. Never negative. */
  remaining: number;
};

/**
 * Remaining bookable sessions across the patient's active treatment plans
 * in this branch. A plan from another branch is not this branch's balance.
 * Missed sessions do not consume the balance here (the current schema has
 * no consumption rule); completed and already-scheduled ones do.
 */
export function sessionBalance(input: {
  branchId: string;
  plans: TreatmentPlanBalanceRow[];
  sessions: TreatmentSessionBalanceRow[];
  appointments: AppointmentBalanceRow[];
  nowIso: string;
}): SessionBalance {
  const plans = input.plans.filter(
    (p) =>
      p.status === "active" &&
      !p.deleted_at &&
      (p.branch_id === input.branchId || p.branch_id === null),
  );
  const planIds = new Set(plans.map((p) => p.id));
  const futureBooked = new Set(
    input.appointments
      .filter(
        (a) =>
          !a.deleted_at &&
          (a.status === "scheduled" || a.status === "confirmed") &&
          a.scheduled_at > input.nowIso,
      )
      .map((a) => a.id),
  );
  let completed = 0;
  let scheduled = 0;
  for (const session of input.sessions) {
    if (!planIds.has(session.treatment_plan_id)) continue;
    if (session.status === "completed") completed += 1;
    else if (
      session.status === "pending" &&
      session.appointment_id &&
      futureBooked.has(session.appointment_id)
    ) {
      scheduled += 1;
    }
  }
  const total = plans.reduce((sum, p) => sum + Math.max(0, Number(p.total_sessions) || 0), 0);
  return {
    plans: plans.length,
    totalSessions: total,
    completedSessions: completed,
    scheduledSessions: scheduled,
    remaining: Math.max(0, total - completed - scheduled),
  };
}

export function balanceWarningNeeded(
  balance: SessionBalance | null,
  includedCount: number,
): boolean {
  if (!balance || balance.plans === 0) return false;
  return includedCount > balance.remaining;
}

// --- Series management ---

/**
 * Rows "cancel the rest" may touch: future, still scheduled/confirmed.
 * Past, completed, in-progress, cancelled, and no-show rows are history
 * and are never rewritten by a series action.
 */
export function cancelRemainingCandidates<T extends { scheduled_at: string; status: string }>(
  rows: T[],
  nowIso: string,
): T[] {
  return rows.filter(
    (r) =>
      r.scheduled_at > nowIso &&
      (r.status === "scheduled" || r.status === "confirmed"),
  );
}

export function scopeBookingGroup(
  group: GroupedBookingGroup | null,
  tenantId: string | null,
  branchId: string | null,
): GroupedBookingGroup | null {
  if (!group) return null;
  if (tenantId && group.tenant_id !== tenantId) return null;
  if (branchId && group.branch_id !== branchId) return null;
  return group;
}

export function scopeGroupedAppointments(
  rows: GroupedAppointment[],
  groupId: string,
  branchId: string | null,
): GroupedAppointment[] {
  return rows
    .filter((r) => r.booking_group_id === groupId)
    .filter((r) => !branchId || r.branch_id === branchId)
    .sort((a, b) => a.scheduled_at.localeCompare(b.scheduled_at));
}

/** Missing table/column/function = migration not applied yet. */
export function isMissingGroupedBookingError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const e = error as { code?: string; message?: string };
  if (e.code === "42P01" || e.code === "42703" || e.code === "42883") return true;
  if (e.code === "PGRST202" || e.code === "PGRST205") return true;
  const message = String(e.message ?? "").toLowerCase();
  return (
    (message.includes("appointment_booking_groups") ||
      message.includes("booking_group") ||
      message.includes("grouped_weekly_booking") ||
      message.includes("grouped_booking")) &&
    (message.includes("does not exist") ||
      message.includes("schema cache") ||
      message.includes("could not find"))
  );
}

export function isGroupedBookingConflictError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const message = String((error as { message?: string }).message ?? "");
  return message.includes("grouped_booking_conflict");
}

/** Prepare-only patient-memory fact; nothing writes it while the flag is off. */
export function groupedBookingMemoryFact(input: {
  patientId: string;
  weekdays: number[];
  weeks: number;
  count: number;
  firstDate: string;
  lastDate: string;
}): { patient_id: string; kind: string; text_ar: string } {
  const dayNames = ["الأحد", "الاثنين", "الثلاثاء", "الأربعاء", "الخميس", "الجمعة", "السبت"];
  const days = [...new Set(input.weekdays)]
    .sort((a, b) => a - b)
    .map((d) => dayNames[d])
    .join(" و");
  return {
    patient_id: input.patientId,
    kind: "grouped_weekly_booking",
    text_ar: `اتحجزت سلسلة أسبوعية ${input.count} موعد أيام ${days} لمدة ${input.weeks} أسبوع من ${input.firstDate} إلى ${input.lastDate}.`,
  };
}
