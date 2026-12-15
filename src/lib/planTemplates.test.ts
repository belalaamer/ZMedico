import { describe, expect, it } from "vitest";
import {
  applyDraftToRows,
  buildApplyDraft,
  canApplyTemplate,
  isMissingTemplatesTableError,
  parseDraftNumber,
  scopeTemplateExercises,
  scopeTemplateGoals,
  scopeTemplates,
  searchTemplates,
  starterTemplateDraft,
  STARTER_TEMPLATES,
  templateDraftToRows,
  templateFromPlan,
  validateApplyDraft,
  validateTemplateDraft,
  type PlanTemplate,
  type PlanTemplateExercise,
  type PlanTemplateGoal,
} from "./planTemplates";
import { EXERCISE_LIBRARY, type HomeExercise } from "./homeExercises";
import type { TreatmentGoal } from "./treatmentGoals";

// Treatment-plan templates phase. All data synthetic.
// Core safety rule under test: baselines and pain limits are never copied
// from a plan into a template, and never from a template into a patient;
// the doctor enters them per patient and saving is impossible without them.

const template = (over: Partial<PlanTemplate> = {}): PlanTemplate => ({
  id: "tpl-1",
  tenant_id: "tenant-a",
  name_ar: "انزلاق قطني",
  name_en: null,
  description_ar: null,
  condition_label: "انزلاق",
  notes: null,
  status: "active",
  created_at: "2026-12-14T00:00:00Z",
  updated_at: "2026-12-14T00:00:00Z",
  ...over,
});

const tplGoal = (over: Partial<PlanTemplateGoal> = {}): PlanTemplateGoal => ({
  id: "tg-1",
  tenant_id: "tenant-a",
  template_id: "tpl-1",
  kind: "pain",
  label_ar: "ألم أسفل الضهر",
  label_en: null,
  unit: "/10",
  suggested_target_value: 3,
  suggested_duration_weeks: 6,
  sort_order: 0,
  created_at: "2026-12-14T00:00:00Z",
  ...over,
});

const tplExercise = (over: Partial<PlanTemplateExercise> = {}): PlanTemplateExercise => ({
  id: "te-1",
  tenant_id: "tenant-a",
  template_id: "tpl-1",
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
  suggested_duration_weeks: 6,
  note: null,
  sort_order: 0,
  created_at: "2026-12-14T00:00:00Z",
  ...over,
});

const planGoal = (over: Partial<TreatmentGoal> = {}): TreatmentGoal => ({
  id: "goal-1",
  tenant_id: "tenant-a",
  branch_id: "branch-1",
  treatment_plan_id: "plan-1",
  patient_id: "patient-1",
  kind: "pain",
  label_ar: "ألم أسفل الضهر",
  label_en: null,
  unit: "/10",
  baseline_value: 8,
  target_value: 2,
  target_date: "2027-01-25",
  status: "active",
  created_at: "2026-12-14T00:00:00Z",
  updated_at: "2026-12-14T00:00:00Z",
  ...over,
});

const planExercise = (over: Partial<HomeExercise> = {}): HomeExercise => ({
  id: "rx-1",
  tenant_id: "tenant-a",
  branch_id: "branch-1",
  treatment_plan_id: "plan-1",
  patient_id: "patient-1",
  goal_id: "goal-1",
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
  start_date: "2026-12-14",
  end_date: "2027-01-25",
  pain_limit: 4,
  doctor_note: null,
  video_url: null,
  status: "active",
  paused_from: null,
  paused_until: null,
  created_at: "2026-12-14T00:00:00Z",
  updated_at: "2026-12-14T00:00:00Z",
  ...over,
});

const applyContext = {
  tenantId: "tenant-a",
  branchId: "branch-1",
  treatmentPlanId: "plan-9",
  patientId: "patient-9",
  today: "2026-12-14",
  createdBy: "user-1",
};

describe("creating a template from an existing plan", () => {
  it("copies structure only: no baseline and no pain limit anywhere in the draft", () => {
    const draft = templateFromPlan({
      name_ar: "من خطة",
      goals: [planGoal()],
      exercises: [planExercise()],
      today: "2026-12-14",
    });
    expect(draft.goals[0].suggested_target_value).toBe("2");
    expect(draft.exercises[0].sets).toBe("3");
    const serialized = JSON.stringify(draft);
    expect(serialized).not.toContain("baseline");
    expect(serialized).not.toContain("pain_limit");
    expect(serialized).not.toContain("patient-1");
    // The source patient's baseline (8) and pain limit (4) as values tied
    // to those fields must not appear as copied fields.
    expect(draft.goals[0]).not.toHaveProperty("baseline_value");
    expect(draft.exercises[0]).not.toHaveProperty("pain_limit");
  });

  it("template rows to insert also have no baseline or pain-limit columns", () => {
    const draft = templateFromPlan({
      name_ar: "من خطة",
      goals: [planGoal()],
      exercises: [planExercise()],
      today: "2026-12-14",
    });
    const rows = templateDraftToRows(draft, "tenant-a", "user-1");
    for (const goal of rows.goals) expect(goal).not.toHaveProperty("baseline_value");
    for (const exercise of rows.exercises) expect(exercise).not.toHaveProperty("pain_limit");
    expect(rows.goals[0].suggested_target_value).toBe(2);
  });
});

describe("applying a template", () => {
  it("starts every baseline and pain limit empty, suggested values prefilled", () => {
    const draft = buildApplyDraft(template(), [tplGoal()], [tplExercise()]);
    expect(draft.goals[0].baseline).toBe("");
    expect(draft.goals[0].target).toBe("3");
    expect(draft.exercises[0].pain_limit).toBe("");
    expect(draft.exercises[0].sets).toBe("3");
  });

  it("cannot save while a baseline or pain limit is missing", () => {
    const draft = buildApplyDraft(template(), [tplGoal()], [tplExercise()]);
    const codes = validateApplyDraft(draft).map((e) => e.code);
    expect(codes).toContain("baseline_required");
    expect(codes).toContain("pain_limit_required");
    expect(applyDraftToRows(draft, applyContext)).toBeNull();

    draft.goals[0].baseline = "7";
    expect(validateApplyDraft(draft).map((e) => e.code)).toContain("pain_limit_required");
    expect(applyDraftToRows(draft, applyContext)).toBeNull();
  });

  it("blank is missing, not zero (Number('') trap)", () => {
    expect(parseDraftNumber("")).toBeNull();
    expect(parseDraftNumber("  ")).toBeNull();
    expect(parseDraftNumber("0")).toBe(0);
    const draft = buildApplyDraft(template(), [tplGoal()], [tplExercise()]);
    draft.goals[0].baseline = "0"; // a real entered zero is valid for pain
    draft.exercises[0].pain_limit = "0";
    expect(validateApplyDraft(draft)).toEqual([]);
  });

  it("rejects out-of-scale baselines, targets, and pain limits", () => {
    const draft = buildApplyDraft(
      template(),
      [tplGoal(), tplGoal({ id: "tg-2", kind: "strength", unit: "/5", suggested_target_value: 4, sort_order: 1 })],
      [tplExercise()],
    );
    draft.goals[0].baseline = "11";
    draft.goals[1].baseline = "3";
    draft.goals[1].target = "6";
    draft.exercises[0].pain_limit = "-1";
    const codes = validateApplyDraft(draft).map((e) => e.code);
    expect(codes).toContain("baseline_out_of_scale");
    expect(codes).toContain("target_out_of_scale");
    expect(codes).toContain("pain_limit_out_of_range");
    expect(applyDraftToRows(draft, applyContext)).toBeNull();
  });

  it("complete apply writes doctor-entered values into goal/exercise rows", () => {
    const draft = buildApplyDraft(template(), [tplGoal()], [tplExercise()]);
    draft.goals[0].baseline = "8";
    draft.goals[0].target = "2"; // doctor adjusted the suggestion
    draft.exercises[0].pain_limit = "4";
    draft.exercises[0].sets = "2"; // doctor adjusted the dose
    const rows = applyDraftToRows(draft, applyContext);
    expect(rows).not.toBeNull();
    expect(rows!.goalRows).toHaveLength(1);
    expect(rows!.goalRows[0]).toMatchObject({
      tenant_id: "tenant-a",
      treatment_plan_id: "plan-9",
      patient_id: "patient-9",
      baseline_value: 8,
      target_value: 2,
      target_date: "2027-01-25", // 6 weeks after 2026-12-14
    });
    expect(rows!.exerciseRows[0]).toMatchObject({
      pain_limit: 4,
      sets: 2,
      start_date: "2026-12-14",
      end_date: "2027-01-25",
    });
    // No link back to the template: later template edits/archiving
    // cannot reach these rows.
    expect(rows!.goalRows[0]).not.toHaveProperty("template_id");
    expect(rows!.exerciseRows[0]).not.toHaveProperty("template_id");
  });

  it("editing the apply draft never mutates the template rows, and vice versa", () => {
    const goal = tplGoal();
    const exercise = tplExercise();
    const draft = buildApplyDraft(template(), [goal], [exercise]);
    draft.goals[0].target = "1";
    draft.exercises[0].sets = "9";
    draft.exercises[0].name_ar = "اسم متغير";
    expect(goal.suggested_target_value).toBe(3);
    expect(exercise.sets).toBe(3);
    expect(exercise.name_ar).toBe("الكوبري");

    const rows = applyDraftToRows(
      { ...draft, goals: [{ ...draft.goals[0], baseline: "6" }], exercises: [{ ...draft.exercises[0], pain_limit: "3" }] },
      applyContext,
    );
    expect(rows!.exerciseRows[0].sets).toBe(9);
    expect(exercise.sets).toBe(3); // plan-side edit did not touch template
  });

  it("an apply with every item removed cannot save", () => {
    const draft = buildApplyDraft(template(), [tplGoal()], [tplExercise()]);
    draft.goals = [];
    draft.exercises = [];
    expect(validateApplyDraft(draft).map((e) => e.code)).toContain("no_items");
    expect(applyDraftToRows(draft, applyContext)).toBeNull();
  });
});

describe("tenant isolation and archiving", () => {
  it("foreign-tenant templates and items are dropped defensively", () => {
    const rows = [template(), template({ id: "tpl-2", tenant_id: "tenant-b" })];
    expect(scopeTemplates(rows, "tenant-a").map((r) => r.id)).toEqual(["tpl-1"]);
    expect(
      scopeTemplateGoals([tplGoal(), tplGoal({ id: "tg-x", tenant_id: "tenant-b" })], "tenant-a", "tpl-1"),
    ).toHaveLength(1);
    expect(
      scopeTemplateExercises(
        [tplExercise(), tplExercise({ id: "te-x", template_id: "tpl-2" })],
        "tenant-a",
        "tpl-1",
      ),
    ).toHaveLength(1);
    expect(canApplyTemplate(template({ tenant_id: "tenant-b" }), "tenant-a")).toBe(false);
  });

  it("archived templates cannot be applied, and archiving touches no plan rows", () => {
    expect(canApplyTemplate(template({ status: "archived" }), "tenant-a")).toBe(false);
    expect(canApplyTemplate(template(), "tenant-a")).toBe(true);
    // Applied rows carry no template reference, so archiving the template
    // afterwards leaves already-created plan rows exactly as they were.
    const draft = buildApplyDraft(template(), [tplGoal()], [tplExercise()]);
    draft.goals[0].baseline = "5";
    draft.exercises[0].pain_limit = "3";
    const rows = applyDraftToRows(draft, applyContext)!;
    const archived = { ...template(), status: "archived" };
    expect(archived.status).toBe("archived");
    expect(rows.goalRows[0].baseline_value).toBe(5);
    expect(rows.exerciseRows[0].pain_limit).toBe(3);
  });

  it("search matches name, condition, and description", () => {
    const rows = [
      template(),
      template({ id: "tpl-2", name_ar: "خشونة ركبة", condition_label: "ركبة" }),
    ];
    expect(searchTemplates(rows, "ركبة").map((r) => r.id)).toEqual(["tpl-2"]);
    expect(searchTemplates(rows, "")).toHaveLength(2);
    expect(searchTemplates(rows, "كتف")).toHaveLength(0);
  });
});

describe("missing tables (migration not applied yet)", () => {
  it("recognises missing-table errors and ignores others", () => {
    expect(isMissingTemplatesTableError({ code: "42P01", message: "relation does not exist" })).toBe(true);
    expect(isMissingTemplatesTableError({ code: "PGRST205", message: "schema cache" })).toBe(true);
    expect(
      isMissingTemplatesTableError({
        message: "Could not find the table 'public.treatment_plan_templates' in the schema cache",
      }),
    ).toBe(true);
    expect(isMissingTemplatesTableError({ code: "42501", message: "permission denied" })).toBe(false);
    expect(isMissingTemplatesTableError(null)).toBe(false);
  });
});

describe("template draft validation", () => {
  it("requires a name and at least one item, and bounds suggested values", () => {
    const empty = templateFromPlan({ name_ar: "", goals: [], exercises: [], today: "2026-12-14" });
    const codes = validateTemplateDraft(empty).map((e) => e.code);
    expect(codes).toContain("name_required");
    expect(codes).toContain("no_items");

    const draft = templateFromPlan({
      name_ar: "قالب",
      goals: [planGoal({ target_value: 99 })],
      exercises: [planExercise({ sets: 99 })],
      today: "2026-12-14",
    });
    const codes2 = validateTemplateDraft(draft).map((e) => e.code);
    expect(codes2).toContain("goal_target_out_of_scale");
    expect(codes2).toContain("exercise_dose_out_of_range");
  });
});

describe("built-in starter suggestions", () => {
  it("has disc, neck, shoulder, and knee starters built from the library", () => {
    expect(STARTER_TEMPLATES.map((s) => s.key)).toEqual([
      "lumbar-disc",
      "neck-posture",
      "shoulder-stiffness",
      "knee-osteoarthritis",
    ]);
    for (const starter of STARTER_TEMPLATES) {
      const draft = starterTemplateDraft(starter.key)!;
      expect(validateTemplateDraft(draft)).toEqual([]);
      expect(draft.goals.length).toBeGreaterThan(0);
      expect(draft.exercises.length).toBeGreaterThan(0);
      for (const exercise of draft.exercises) {
        const libraryItem = EXERCISE_LIBRARY.find((item) => item.key === exercise.library_key);
        expect(libraryItem).toBeDefined();
        expect(exercise.sets).toBe(String(libraryItem!.sets));
        // Directional doctor-only exercises never ride in a starter.
        expect(libraryItem!.doctor_only).not.toBe(true);
      }
      const serialized = JSON.stringify(draft);
      expect(serialized).not.toContain("baseline");
      expect(serialized).not.toContain("pain_limit");
    }
  });

  it("unknown starter key yields nothing", () => {
    expect(starterTemplateDraft("nope")).toBeNull();
  });
});
