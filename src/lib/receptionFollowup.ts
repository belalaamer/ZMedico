import { addDaysToDateOnly, cairoDateTimeToIso, cairoPartsOfInstant } from "@/lib/groupedBooking";
import { isNewUncontacted, isQueueActive } from "@/lib/leadFollowup";

/**
 * Daily reception follow-up aggregation.
 *
 * Everything here is derived from rows the desk already writes: `leads`
 * (who entered the lead and when) and `lead_activities` (every logged
 * call, WhatsApp, stage change, booking and loss, with its author).
 * No counters are invented; a missing author lands in the explicit
 * "unattributed" bucket instead of being silently dropped.
 */

export type FollowupPeriod = "today" | "yesterday" | "day_before" | "last7" | "custom";

export type FollowupLead = {
  id: string;
  full_name: string;
  phone: string;
  source: string;
  campaign_name: string | null;
  stage_id: string | null;
  assigned_to: string | null;
  created_by: string | null;
  created_at: string;
  last_contact_at: string | null;
  last_contact_method: string | null;
  next_followup_at: string | null;
  number_of_calls: number;
  number_of_whatsapp_messages: number;
  patient_id: string | null;
  appointment_id: string | null;
  converted_at: string | null;
};

export type FollowupActivity = {
  lead_id: string;
  activity_type: string;
  channel: string | null;
  created_by: string | null;
  occurred_at: string;
};

export type FollowupStage = { id: string; slug: string; is_closed: boolean };

/** Bucket key for rows written without an author (system / public booking). */
export const UNATTRIBUTED = "__unattributed__";

const MANAGEMENT_ROLES = new Set(["system_owner", "admin", "manager"]);

/** The follow-up screen is a management view of the desk's work. */
export function canViewReceptionFollowup(roles: readonly string[]): boolean {
  return roles.some((role) => MANAGEMENT_ROLES.has(role));
}

export type PeriodRange = { startIso: string; endIso: string; startDate: string; endDate: string };

/**
 * Resolve a period preset to a UTC instant range on the Africa/Cairo
 * calendar, so "today" means the clinic's today wherever the viewer is.
 * `endIso` is exclusive; `endDate` is the last included Cairo date.
 */
export function cairoPeriodRange(
  period: FollowupPeriod,
  now: Date = new Date(),
  custom?: { from: string; to: string },
): PeriodRange {
  const today = cairoPartsOfInstant(now.toISOString()).date;
  let startDate = today;
  let endDate = today;
  if (period === "yesterday") {
    startDate = endDate = addDaysToDateOnly(today, -1);
  } else if (period === "day_before") {
    startDate = endDate = addDaysToDateOnly(today, -2);
  } else if (period === "last7") {
    startDate = addDaysToDateOnly(today, -6);
    endDate = today;
  } else if (period === "custom" && custom?.from && custom?.to) {
    startDate = custom.from <= custom.to ? custom.from : custom.to;
    endDate = custom.from <= custom.to ? custom.to : custom.from;
  }
  return {
    startDate,
    endDate,
    startIso: cairoDateTimeToIso(startDate, "00:00"),
    endIso: cairoDateTimeToIso(addDaysToDateOnly(endDate, 1), "00:00"),
  };
}

const CALL_TYPES = new Set(["call_attempt", "no_answer"]);
const CONTACT_TYPES = new Set([
  "call_attempt",
  "no_answer",
  "whatsapp_sent",
  "tentative_booking",
  "appointment_booked",
]);

export type EmployeeSummary = {
  employeeId: string;
  entered: number;
  calls: number;
  whatsapp: number;
  stageChanges: number;
  booked: number;
  lost: number;
  total: number;
};

/**
 * Per-employee work in the period. `entered` comes from leads created in
 * the period; the rest from activities logged in the period. `booked`
 * counts distinct leads with an appointment_booked activity, plus leads
 * converted to a patient in the period that have no such activity
 * (attributed to the assignee, then the creator).
 */
export function summarizeEmployees(
  leadsInPeriod: readonly FollowupLead[],
  activitiesInPeriod: readonly FollowupActivity[],
  convertedInPeriod: readonly FollowupLead[] = [],
): EmployeeSummary[] {
  const byEmployee = new Map<string, EmployeeSummary & { bookedLeadIds: Set<string> }>();
  const bucket = (id: string | null) => {
    const key = id ?? UNATTRIBUTED;
    let row = byEmployee.get(key);
    if (!row) {
      row = {
        employeeId: key,
        entered: 0,
        calls: 0,
        whatsapp: 0,
        stageChanges: 0,
        booked: 0,
        lost: 0,
        total: 0,
        bookedLeadIds: new Set(),
      };
      byEmployee.set(key, row);
    }
    return row;
  };

  for (const lead of leadsInPeriod) bucket(lead.created_by).entered += 1;

  const bookedLeadIds = new Set<string>();
  for (const activity of activitiesInPeriod) {
    const row = bucket(activity.created_by);
    if (CALL_TYPES.has(activity.activity_type)) row.calls += 1;
    else if (activity.activity_type === "whatsapp_sent") row.whatsapp += 1;
    else if (activity.activity_type === "stage_changed") row.stageChanges += 1;
    else if (activity.activity_type === "marked_lost") row.lost += 1;
    else if (activity.activity_type === "appointment_booked") {
      row.bookedLeadIds.add(activity.lead_id);
      bookedLeadIds.add(activity.lead_id);
    }
  }

  for (const lead of convertedInPeriod) {
    if (bookedLeadIds.has(lead.id)) continue;
    bucket(lead.assigned_to ?? lead.created_by).bookedLeadIds.add(lead.id);
    bookedLeadIds.add(lead.id);
  }

  return [...byEmployee.values()]
    .map(({ bookedLeadIds: ids, ...row }) => ({
      ...row,
      booked: ids.size,
      total: row.entered + row.calls + row.whatsapp + row.stageChanges + ids.size + row.lost,
    }))
    .sort((a, b) => b.total - a.total || b.entered - a.entered);
}

/** Leads an employee entered or touched (any logged activity) in the period. */
export function filterLeadsByEmployee(
  leadsInPeriod: readonly FollowupLead[],
  activitiesInPeriod: readonly FollowupActivity[],
  employeeId: string | null,
): FollowupLead[] {
  if (!employeeId) return [...leadsInPeriod];
  const touched = new Set(
    activitiesInPeriod
      .filter((activity) => (activity.created_by ?? UNATTRIBUTED) === employeeId)
      .map((activity) => activity.lead_id),
  );
  return leadsInPeriod.filter(
    (lead) => (lead.created_by ?? UNATTRIBUTED) === employeeId || touched.has(lead.id),
  );
}

/** Latest contact activity per lead, from an unordered activity list. */
export function lastContactByLead(
  activities: readonly FollowupActivity[],
): Map<string, FollowupActivity> {
  const latest = new Map<string, FollowupActivity>();
  for (const activity of activities) {
    if (!CONTACT_TYPES.has(activity.activity_type)) continue;
    const current = latest.get(activity.lead_id);
    if (!current || activity.occurred_at > current.occurred_at) {
      latest.set(activity.lead_id, activity);
    }
  }
  return latest;
}

export type FollowupAlerts = {
  uncontacted: FollowupLead[];
  overdue: FollowupLead[];
};

/**
 * Desk alerts, independent of the selected period: leads still waiting
 * for a first contact, and follow-ups whose due time has passed.
 * Closed leads never alert; an uncontacted lead is reported once, as
 * uncontacted, matching the queue's precedence.
 */
export function buildAlerts(
  leads: readonly FollowupLead[],
  stagesById: ReadonlyMap<string, FollowupStage>,
  now: Date = new Date(),
): FollowupAlerts {
  const uncontacted: FollowupLead[] = [];
  const overdue: FollowupLead[] = [];
  for (const lead of leads) {
    const stage = lead.stage_id ? stagesById.get(lead.stage_id) ?? null : null;
    const shaped = { ...lead, stage };
    if (!isQueueActive(shaped)) continue;
    if (isNewUncontacted(shaped)) {
      uncontacted.push(lead);
    } else if (lead.next_followup_at && new Date(lead.next_followup_at).getTime() < now.getTime()) {
      overdue.push(lead);
    }
  }
  uncontacted.sort((a, b) => a.created_at.localeCompare(b.created_at));
  overdue.sort((a, b) => String(a.next_followup_at).localeCompare(String(b.next_followup_at)));
  return { uncontacted, overdue };
}
