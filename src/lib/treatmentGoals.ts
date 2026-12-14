// Measurable treatment-plan goals (phase 2): pain / ROM / strength goals
// with dated measurements and an automatically computed progress percent.
//
// Safety contract:
// - Tenant isolation is enforced by RLS. The scoping helper below is a
//   second, defensive line: foreign-tenant rows are dropped before render.
// - The goals tables may not exist yet (migration not applied to
//   Production). A missing-table error must degrade to "goals not set up
//   yet", never break the treatment-plan page.
// - Memory feeding is prepare-only: a measurement produces a ready-to-retain
//   fact (same shape as the patient-memory layer), but nothing here writes
//   memory. Retention stays behind the memory tenant flag, which is OFF.

export type GoalKind = "pain" | "rom" | "strength";

export type TreatmentGoal = {
  id: string;
  tenant_id: string;
  branch_id: string | null;
  treatment_plan_id: string;
  patient_id: string;
  kind: GoalKind;
  label_ar: string | null;
  label_en: string | null;
  unit: string;
  baseline_value: number;
  target_value: number;
  target_date: string | null;
  status: "active" | "achieved" | "paused" | "cancelled" | string;
  created_at: string;
  updated_at: string;
};

export type GoalMeasurement = {
  id: string;
  tenant_id: string;
  goal_id: string;
  treatment_session_id: string | null;
  measured_at: string;
  value: number;
  note: string | null;
  created_at: string;
};

/** Fixed clinical scales per kind. ROM is degrees of a named movement. */
export const GOAL_SCALES: Record<
  GoalKind,
  { min: number; max: number; unit: string; lowerIsBetter: boolean }
> = {
  pain: { min: 0, max: 10, unit: "/10", lowerIsBetter: true },
  rom: { min: 0, max: 360, unit: "°", lowerIsBetter: false },
  strength: { min: 0, max: 5, unit: "/5", lowerIsBetter: false },
};

export function isGoalKind(value: string): value is GoalKind {
  return value === "pain" || value === "rom" || value === "strength";
}

/** Validate a value against the kind's clinical scale. */
export function validateGoalValue(kind: GoalKind, value: number): boolean {
  const scale = GOAL_SCALES[kind];
  return Number.isFinite(value) && value >= scale.min && value <= scale.max;
}

/**
 * Progress from baseline toward target, as a percent.
 * - 0 at baseline, 100 at (or beyond) the target.
 * - Regression goes negative (worse than baseline) so the UI can show it
 *   honestly instead of clamping it away; overshoot caps at 100.
 * - A zero-length goal (baseline === target) is 100 only when the current
 *   value has reached the target in the improving direction, else 0.
 * Direction is derived from baseline -> target, so pain 6 -> 2 and
 * ROM 45 -> 90 both read as improvement.
 */
export function goalProgressPercent(
  baseline: number,
  target: number,
  current: number,
): number {
  const span = target - baseline;
  if (span === 0) {
    return current === target ? 100 : 0;
  }
  const raw = ((current - baseline) / span) * 100;
  if (raw > 100) return 100;
  const rounded = Math.round(raw);
  return rounded === 0 ? 0 : rounded; // normalise -0 at baseline
}

export type GoalTrend = "improving" | "stable" | "regressing" | "achieved" | "no_data";

/** Trend of the latest measurement versus baseline and target. */
export function goalTrend(
  goal: Pick<TreatmentGoal, "baseline_value" | "target_value">,
  latest: GoalMeasurement | null,
): GoalTrend {
  if (!latest) return "no_data";
  const pct = goalProgressPercent(goal.baseline_value, goal.target_value, latest.value);
  if (pct >= 100) return "achieved";
  if (pct > 0) return "improving";
  if (pct < 0) return "regressing";
  return "stable";
}

/** Latest measurement per goal (by measured_at, then created_at). */
export function latestMeasurementByGoal(
  measurements: GoalMeasurement[],
  tenantId: string | null,
): Map<string, GoalMeasurement> {
  const byGoal = new Map<string, GoalMeasurement>();
  for (const m of measurements) {
    if (tenantId && m.tenant_id !== tenantId) continue;
    const existing = byGoal.get(m.goal_id);
    if (
      !existing ||
      m.measured_at > existing.measured_at ||
      (m.measured_at === existing.measured_at && m.created_at > existing.created_at)
    ) {
      byGoal.set(m.goal_id, m);
    }
  }
  return byGoal;
}

/** Defensive tenant scoping, same pattern as the staff inbox. */
export function scopeGoals(
  rows: TreatmentGoal[],
  tenantId: string | null,
  planId: string,
): TreatmentGoal[] {
  return rows.filter(
    (row) =>
      row.treatment_plan_id === planId &&
      (!tenantId || row.tenant_id === tenantId),
  );
}

/** True when the goals tables are not applied yet (PostgREST / PG codes). */
export function isMissingGoalsTableError(
  error: { code?: string; message?: string } | null | undefined,
): boolean {
  if (!error) return false;
  if (error.code === "42P01" || error.code === "PGRST205") return true;
  const message = (error.message ?? "").toLowerCase();
  return (
    message.includes("treatment_plan_goals") ||
    message.includes("treatment_goal_measurements")
  ) && (message.includes("does not exist") || message.includes("schema cache") || message.includes("could not find"));
}

const KIND_LABEL_AR: Record<GoalKind, string> = {
  pain: "درجة الألم",
  rom: "المدى الحركي",
  strength: "قوة العضلات",
};

/**
 * Ready-to-retain memory fact for one measurement, in the patient-memory
 * layer's shape (category progress, source session). Prepare-only: the
 * caller must not write memory while the tenant memory flag is off; this
 * exists so retention can be switched on later without reshaping data.
 */
export function measurementMemoryFact(
  goal: Pick<TreatmentGoal, "kind" | "label_ar" | "unit" | "baseline_value" | "target_value">,
  measurement: Pick<GoalMeasurement, "value" | "measured_at">,
): { fact: string; category: "progress"; source: "session" } {
  const label = goal.label_ar?.trim() || KIND_LABEL_AR[goal.kind];
  const date = measurement.measured_at.slice(0, 10);
  const pct = goalProgressPercent(goal.baseline_value, goal.target_value, measurement.value);
  return {
    fact: `قياس ${label} بتاريخ ${date}: ${measurement.value}${goal.unit} (البداية ${goal.baseline_value}${goal.unit}، الهدف ${goal.target_value}${goal.unit}، التقدم ${pct}%)`,
    category: "progress",
    source: "session",
  };
}
