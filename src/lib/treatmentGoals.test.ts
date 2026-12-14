import { describe, expect, it } from "vitest";
import {
  goalProgressPercent,
  goalTrend,
  isMissingGoalsTableError,
  latestMeasurementByGoal,
  measurementMemoryFact,
  scopeGoals,
  validateGoalValue,
  type GoalMeasurement,
  type TreatmentGoal,
} from "./treatmentGoals";

// Phase 2 measurable goals. All data synthetic.
const goal = (over: Partial<TreatmentGoal> = {}): TreatmentGoal => ({
  id: "goal-1",
  tenant_id: "tenant-a",
  branch_id: "branch-1",
  treatment_plan_id: "plan-1",
  patient_id: "patient-1",
  kind: "pain",
  label_ar: "ألم أسفل الظهر",
  label_en: "Low back pain",
  unit: "/10",
  baseline_value: 6,
  target_value: 2,
  target_date: null,
  status: "active",
  created_at: "2026-12-14T00:00:00Z",
  updated_at: "2026-12-14T00:00:00Z",
  ...over,
});

const measurement = (over: Partial<GoalMeasurement> = {}): GoalMeasurement => ({
  id: "m-1",
  tenant_id: "tenant-a",
  goal_id: "goal-1",
  treatment_session_id: null,
  measured_at: "2026-12-14",
  value: 4,
  note: null,
  created_at: "2026-12-14T00:00:00Z",
  ...over,
});

describe("goalProgressPercent", () => {
  it("pain improving downward: 6 -> 2, current 4 is 50%", () => {
    expect(goalProgressPercent(6, 2, 4)).toBe(50);
  });
  it("ROM improving upward: 45 -> 90, current 45 is 0%, 90 is 100%", () => {
    expect(goalProgressPercent(45, 90, 45)).toBe(0);
    expect(goalProgressPercent(45, 90, 90)).toBe(100);
  });
  it("stable at baseline reads 0", () => {
    expect(goalProgressPercent(6, 2, 6)).toBe(0);
  });
  it("regression goes negative instead of being clamped away", () => {
    expect(goalProgressPercent(6, 2, 8)).toBe(-50);
    expect(goalProgressPercent(45, 90, 30)).toBe(-33);
  });
  it("overshoot beyond the target caps at 100", () => {
    expect(goalProgressPercent(6, 2, 0)).toBe(100);
    expect(goalProgressPercent(45, 90, 120)).toBe(100);
  });
  it("zero-length goal is 100 only at the target value", () => {
    expect(goalProgressPercent(3, 3, 3)).toBe(100);
    expect(goalProgressPercent(3, 3, 4)).toBe(0);
  });
});

describe("goalTrend", () => {
  it("classifies improving, stable, regressing, achieved, no data", () => {
    expect(goalTrend(goal(), measurement({ value: 4 }))).toBe("improving");
    expect(goalTrend(goal(), measurement({ value: 6 }))).toBe("stable");
    expect(goalTrend(goal(), measurement({ value: 7 }))).toBe("regressing");
    expect(goalTrend(goal(), measurement({ value: 2 }))).toBe("achieved");
    expect(goalTrend(goal(), null)).toBe("no_data");
  });
});

describe("validateGoalValue", () => {
  it("enforces the clinical scale per kind", () => {
    expect(validateGoalValue("pain", 10)).toBe(true);
    expect(validateGoalValue("pain", 11)).toBe(false);
    expect(validateGoalValue("pain", -1)).toBe(false);
    expect(validateGoalValue("rom", 180)).toBe(true);
    expect(validateGoalValue("rom", 361)).toBe(false);
    expect(validateGoalValue("strength", 5)).toBe(true);
    expect(validateGoalValue("strength", 5.5)).toBe(false);
    expect(validateGoalValue("pain", Number.NaN)).toBe(false);
  });
});

describe("tenant isolation (defensive scoping)", () => {
  it("drops foreign-tenant and foreign-plan goals", () => {
    const rows = [
      goal(),
      goal({ id: "g2", tenant_id: "tenant-b" }),
      goal({ id: "g3", treatment_plan_id: "plan-2" }),
    ];
    expect(scopeGoals(rows, "tenant-a", "plan-1").map((g) => g.id)).toEqual(["goal-1"]);
  });
  it("drops foreign-tenant measurements from the latest map", () => {
    const rows = [
      measurement({ id: "m1", value: 5, measured_at: "2026-12-10" }),
      measurement({ id: "m2", tenant_id: "tenant-b", value: 1, measured_at: "2026-12-14" }),
    ];
    expect(latestMeasurementByGoal(rows, "tenant-a").get("goal-1")?.id).toBe("m1");
  });
  it("latest measurement wins by date", () => {
    const rows = [
      measurement({ id: "old", value: 6, measured_at: "2026-12-01" }),
      measurement({ id: "new", value: 3, measured_at: "2026-12-14" }),
    ];
    expect(latestMeasurementByGoal(rows, "tenant-a").get("goal-1")?.value).toBe(3);
  });
});

describe("missing tables degrade safely", () => {
  it("recognises not-applied migration errors only", () => {
    expect(isMissingGoalsTableError({ code: "42P01" })).toBe(true);
    expect(isMissingGoalsTableError({ code: "PGRST205" })).toBe(true);
    expect(
      isMissingGoalsTableError({
        message: 'relation "public.treatment_plan_goals" does not exist',
      }),
    ).toBe(true);
    expect(isMissingGoalsTableError({ code: "42501", message: "permission denied" })).toBe(false);
    expect(isMissingGoalsTableError(null)).toBe(false);
  });
});

describe("measurementMemoryFact", () => {
  it("builds a ready-to-retain progress fact without writing memory", () => {
    const fact = measurementMemoryFact(goal(), measurement({ value: 4 }));
    expect(fact.category).toBe("progress");
    expect(fact.source).toBe("session");
    expect(fact.fact).toContain("ألم أسفل الظهر");
    expect(fact.fact).toContain("4/10");
    expect(fact.fact).toContain("50%");
  });
});
