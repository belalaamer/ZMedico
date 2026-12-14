import { describe, expect, it } from "vitest";
import {
  EXERCISE_LIBRARY,
  exerciseAlerts,
  exerciseMemoryFact,
  isMissingHomeExerciseTableError,
  painTrend,
  scopeLogs,
  scopePrescriptions,
  validatePainValue,
  weeklyAdherence,
  type HomeExercise,
  type HomeExerciseLog,
} from "./homeExercises";

// Home exercises phase. All data synthetic.
const rx = (over: Partial<HomeExercise> = {}): HomeExercise => ({
  id: "rx-1",
  tenant_id: "tenant-a",
  branch_id: "branch-1",
  treatment_plan_id: "plan-1",
  patient_id: "patient-1",
  goal_id: null,
  library_key: "bridge",
  name_ar: "الكوبري",
  name_en: null,
  body_area: "ضهر/حوض",
  instructions_ar: "تعليمات",
  sets: 3,
  reps: 10,
  hold_seconds: 3,
  times_per_day: 1,
  days_per_week: 7,
  start_date: "2026-12-01",
  end_date: null,
  pain_limit: 4,
  doctor_note: null,
  video_url: null,
  status: "active",
  paused_from: null,
  paused_until: null,
  created_at: "2026-12-01T00:00:00Z",
  updated_at: "2026-12-01T00:00:00Z",
  ...over,
});

const log = (over: Partial<HomeExerciseLog> = {}): HomeExerciseLog => ({
  id: "log-1",
  tenant_id: "tenant-a",
  prescription_id: "rx-1",
  logged_date: "2026-12-14",
  status: "done",
  pain_during: 2,
  difficulty: 3,
  next_day_pain: "same",
  new_symptoms: false,
  note: null,
  created_at: "2026-12-14T10:00:00Z",
  ...over,
});

describe("exercise library", () => {
  it("has 20 starter exercises with Arabic instructions and editable doses", () => {
    expect(EXERCISE_LIBRARY).toHaveLength(20);
    for (const item of EXERCISE_LIBRARY) {
      expect(item.name_ar.length).toBeGreaterThan(0);
      expect(item.instructions_ar.length).toBeGreaterThan(0);
      expect(item.sets).toBeGreaterThan(0);
    }
    const pressUp = EXERCISE_LIBRARY.find((item) => item.key === "prone-press-up");
    expect(pressUp?.doctor_only).toBe(true);
  });

  it("editing a prescription dose does not mutate the library template", () => {
    const template = EXERCISE_LIBRARY.find((item) => item.key === "bridge")!;
    const prescribed = { ...template, sets: 5, reps: 20 };
    expect(prescribed.sets).toBe(5);
    expect(template.sets).toBe(3);
    expect(template.reps).toBe(10);
  });
});

describe("weekly adherence", () => {
  it("counts done as 1 and partial as 0.5 over due slots", () => {
    const logs = [
      log({ id: "a", logged_date: "2026-12-14", status: "done" }),
      log({ id: "b", logged_date: "2026-12-13", status: "partial" }),
      log({ id: "c", logged_date: "2026-12-12", status: "missed" }),
    ];
    const result = weeklyAdherence(rx(), logs, "2026-12-14");
    expect(result.due).toBe(7);
    expect(result.score).toBe(1.5);
    expect(result.percent).toBe(21);
  });

  it("excludes future days and days before the prescription started", () => {
    const result = weeklyAdherence(
      rx({ start_date: "2026-12-13" }),
      [log({ logged_date: "2026-12-14" }), log({ id: "b", logged_date: "2026-12-13" })],
      "2026-12-14",
    );
    expect(result.due).toBe(2);
    expect(result.percent).toBe(100);
  });

  it("excludes the pause interval from the denominator", () => {
    const result = weeklyAdherence(
      rx({ paused_from: "2026-12-10", paused_until: "2026-12-13" }),
      [log({ logged_date: "2026-12-14" }), log({ id: "b", logged_date: "2026-12-09" }), log({ id: "c", logged_date: "2026-12-08" })],
      "2026-12-14",
    );
    expect(result.due).toBe(3);
    expect(result.percent).toBe(100);
  });

  it("returns null percent when nothing fell due", () => {
    const result = weeklyAdherence(rx({ start_date: "2026-12-20" }), [], "2026-12-14");
    expect(result.percent).toBeNull();
  });
});

describe("display-only alerts", () => {
  const adherence = { due: 7, score: 7, percent: 100 };

  it("raises red immediately for new numbness or weakness", () => {
    const alerts = exerciseAlerts(rx(), [log({ new_symptoms: true })], adherence);
    expect(alerts[0].level).toBe("red");
  });

  it("yellow on one breach of the doctor-set limit, red on two in a row", () => {
    const one = exerciseAlerts(rx(), [log({ pain_during: 6 })], adherence);
    expect(one).toHaveLength(1);
    expect(one[0].level).toBe("yellow");
    const two = exerciseAlerts(
      rx(),
      [
        log({ id: "a", logged_date: "2026-12-13", pain_during: 6 }),
        log({ id: "b", logged_date: "2026-12-14", pain_during: 5 }),
      ],
      adherence,
    );
    expect(two[0].level).toBe("red");
  });

  it("no pain alert when the doctor has not set a limit", () => {
    const alerts = exerciseAlerts(rx({ pain_limit: null }), [log({ pain_during: 9 })], adherence);
    expect(alerts).toHaveLength(0);
  });

  it("red when next-day pain is higher twice; yellow for difficulty and low adherence", () => {
    const alerts = exerciseAlerts(
      rx(),
      [
        log({ id: "a", logged_date: "2026-12-13", next_day_pain: "higher" }),
        log({ id: "b", logged_date: "2026-12-14", next_day_pain: "higher", difficulty: 9 }),
      ],
      { due: 7, score: 2, percent: 29 },
    );
    expect(alerts.map((a) => a.level)).toEqual(["red", "yellow", "yellow"]);
  });

  it("no alerts for a paused prescription", () => {
    const alerts = exerciseAlerts(rx({ status: "paused" }), [log({ new_symptoms: true })], adherence);
    expect(alerts).toHaveLength(0);
  });
});

describe("pain trend and validation", () => {
  it("detects easing and rising pain", () => {
    const easing = [6, 6, 5, 3, 3, 2].map((pain, i) =>
      log({ id: `l${i}`, logged_date: `2026-12-${String(9 + i).padStart(2, "0")}`, pain_during: pain }),
    );
    expect(painTrend(easing)).toBe("improving");
    const rising = [2, 3, 3, 5, 6, 6].map((pain, i) =>
      log({ id: `r${i}`, logged_date: `2026-12-${String(9 + i).padStart(2, "0")}`, pain_during: pain }),
    );
    expect(painTrend(rising)).toBe("worsening");
    expect(painTrend([log()])).toBe("no_data");
  });

  it("validates the 0-10 scale", () => {
    expect(validatePainValue(0)).toBe(true);
    expect(validatePainValue(10)).toBe(true);
    expect(validatePainValue(11)).toBe(false);
    expect(validatePainValue(-1)).toBe(false);
  });
});

describe("tenant isolation and missing tables", () => {
  it("drops foreign-tenant and foreign-plan prescriptions", () => {
    const rows = [
      rx(),
      rx({ id: "rx-2", tenant_id: "tenant-b" }),
      rx({ id: "rx-3", treatment_plan_id: "plan-2" }),
    ];
    expect(scopePrescriptions(rows, "tenant-a", "plan-1").map((r) => r.id)).toEqual(["rx-1"]);
  });

  it("drops foreign-tenant logs and logs of other prescriptions", () => {
    const rows = [
      log(),
      log({ id: "b", tenant_id: "tenant-b" }),
      log({ id: "c", prescription_id: "rx-9" }),
    ];
    expect(scopeLogs(rows, "tenant-a", ["rx-1"]).map((r) => r.id)).toEqual(["log-1"]);
  });

  it("recognises missing-table errors so the UI degrades safely", () => {
    expect(isMissingHomeExerciseTableError({ code: "42P01" })).toBe(true);
    expect(isMissingHomeExerciseTableError({ code: "PGRST205" })).toBe(true);
    expect(
      isMissingHomeExerciseTableError({
        message: "Could not find the table 'public.home_exercise_logs' in the schema cache",
      }),
    ).toBe(true);
    expect(isMissingHomeExerciseTableError({ code: "42501", message: "permission denied" })).toBe(false);
    expect(isMissingHomeExerciseTableError(null)).toBe(false);
  });
});

describe("memory fact (prepare-only)", () => {
  it("builds a progress fact without writing memory", () => {
    const fact = exerciseMemoryFact(rx(), log({ pain_during: 3 }));
    expect(fact.category).toBe("progress");
    expect(fact.fact).toContain("الكوبري");
    expect(fact.fact).toContain("3/10");
    const flagged = exerciseMemoryFact(rx(), log({ new_symptoms: true }));
    expect(flagged.fact).toContain("تنميل أو ضعف جديد");
  });
});
