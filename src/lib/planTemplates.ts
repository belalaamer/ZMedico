// Treatment-plan templates: a clinic-owned, reusable bundle of SUGGESTED
// measurable goals and SUGGESTED home exercises that the doctor applies to
// a patient's plan in one review screen instead of re-entering everything.
//
// Safety contract (non-negotiable, enforced in schema AND here):
// - A template never carries a baseline value or a pain limit. The tables
//   have no such columns, the draft types have no such fields, and
//   templateFromPlan strips them when a template is created from an
//   existing plan. Baselines and pain limits are the individual patient's
//   state: the doctor enters them per patient on the apply review screen,
//   and validateApplyDraft refuses to save while any of them is missing
//   or out of scale. There is no default and no copied value to fall
//   back to.
// - Applying copies values into treatment_plan_goals and
//   home_exercise_prescriptions as plain rows with no link back to the
//   template, so editing the patient's plan never changes the template,
//   and editing/archiving the template never touches plans already made.
// - Nothing is prescribed automatically and nothing is sent anywhere.
// - Tenant isolation is enforced by RLS; the scoping helpers are a second,
//   defensive line that drops foreign-tenant rows before render.
// - The tables may not exist yet (migration not applied to Production).
//   A missing-table error degrades to "not set up yet", never breaks the
//   treatment-plan page.
// - Built-in starters are suggestions in code only, never auto-seeded:
//   the doctor opens one in the editor, adjusts it, and explicitly saves
//   the clinic's own copy before first use.
// - Memory feeding is prepare-only, same as goals/exercises: applying a
//   template yields a ready-to-retain fact, but nothing writes memory
//   while the patient-memory tenant flag is OFF.

import {
  EXERCISE_LIBRARY,
  validatePainValue,
  type HomeExercise,
} from "./homeExercises";
import { localDateOnly } from "./localDate";
import {
  GOAL_SCALES,
  validateGoalValue,
  type GoalKind,
  type TreatmentGoal,
} from "./treatmentGoals";

export type TemplateStatus = "active" | "archived";

export type PlanTemplate = {
  id: string;
  tenant_id: string;
  name_ar: string;
  name_en: string | null;
  description_ar: string | null;
  condition_label: string | null;
  notes: string | null;
  status: TemplateStatus | string;
  created_at: string;
  updated_at: string;
};

export type PlanTemplateGoal = {
  id: string;
  tenant_id: string;
  template_id: string;
  kind: GoalKind;
  label_ar: string | null;
  label_en: string | null;
  unit: string;
  suggested_target_value: number | null;
  suggested_duration_weeks: number | null;
  sort_order: number;
  created_at: string;
};

export type PlanTemplateExercise = {
  id: string;
  tenant_id: string;
  template_id: string;
  library_key: string | null;
  name_ar: string;
  name_en: string | null;
  body_area: string | null;
  instructions_ar: string | null;
  sets: number;
  reps: number | null;
  hold_seconds: number | null;
  times_per_day: number;
  days_per_week: number;
  suggested_duration_weeks: number | null;
  note: string | null;
  sort_order: number;
  created_at: string;
};

// --- Drafts (form state: numeric fields stay strings until validated) ---

export type TemplateGoalDraft = {
  kind: GoalKind;
  label_ar: string;
  label_en: string;
  suggested_target_value: string;
  suggested_duration_weeks: string;
};

export type TemplateExerciseDraft = {
  library_key: string | null;
  name_ar: string;
  name_en: string;
  body_area: string;
  instructions_ar: string;
  sets: string;
  reps: string;
  hold_seconds: string;
  times_per_day: string;
  days_per_week: string;
  suggested_duration_weeks: string;
  note: string;
};

export type TemplateDraft = {
  name_ar: string;
  name_en: string;
  description_ar: string;
  condition_label: string;
  notes: string;
  goals: TemplateGoalDraft[];
  exercises: TemplateExerciseDraft[];
};

export type ApplyGoalDraft = {
  kind: GoalKind;
  label_ar: string;
  label_en: string;
  unit: string;
  /** Doctor-entered for THIS patient. Always starts empty. */
  baseline: string;
  target: string;
  duration_weeks: string;
};

export type ApplyExerciseDraft = {
  library_key: string | null;
  name_ar: string;
  name_en: string;
  body_area: string;
  instructions_ar: string;
  sets: string;
  reps: string;
  hold_seconds: string;
  times_per_day: string;
  days_per_week: string;
  duration_weeks: string;
  note: string;
  /** Doctor-entered for THIS patient. Always starts empty. */
  pain_limit: string;
};

export type ApplyDraft = {
  template_id: string;
  template_name: string;
  goals: ApplyGoalDraft[];
  exercises: ApplyExerciseDraft[];
};

export type DraftError = { code: string; index?: number };

const DAY_MS = 24 * 60 * 60 * 1000;

/** Strict numeric parse: empty/blank is missing, never silently 0. */
export function parseDraftNumber(value: string): number | null {
  const trimmed = value.trim();
  if (trimmed === "") return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
}

function weeksBetween(fromDate: string, toDate: string | null): string {
  if (!toDate) return "";
  const from = Date.parse(`${fromDate.slice(0, 10)}T00:00:00Z`);
  const to = Date.parse(`${toDate.slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) return "";
  const weeks = Math.ceil((to - from) / (7 * DAY_MS));
  return String(Math.min(52, Math.max(1, weeks)));
}

export function addWeeks(dateOnly: string, weeks: number): string {
  // Noon-local anchor + local calendar walk (same convention as plan
  // session generation): never read a calendar day off UTC.
  const date = new Date(`${dateOnly.slice(0, 10)}T12:00:00`);
  date.setDate(date.getDate() + weeks * 7);
  return localDateOnly(date);
}

function validWeeks(value: string): boolean {
  if (value.trim() === "") return true; // optional
  const parsed = parseDraftNumber(value);
  return parsed != null && Number.isInteger(parsed) && parsed >= 1 && parsed <= 52;
}

function validDose(exercise: {
  sets: string;
  reps: string;
  hold_seconds: string;
  times_per_day: string;
  days_per_week: string;
}): boolean {
  const inRange = (value: string, min: number, max: number, required: boolean) => {
    if (value.trim() === "") return !required;
    const parsed = parseDraftNumber(value);
    return parsed != null && Number.isInteger(parsed) && parsed >= min && parsed <= max;
  };
  return (
    inRange(exercise.sets, 1, 20, true) &&
    inRange(exercise.reps, 1, 200, false) &&
    inRange(exercise.hold_seconds, 1, 600, false) &&
    inRange(exercise.times_per_day, 1, 10, true) &&
    inRange(exercise.days_per_week, 1, 7, true)
  );
}

export function emptyTemplateDraft(): TemplateDraft {
  return {
    name_ar: "",
    name_en: "",
    description_ar: "",
    condition_label: "",
    notes: "",
    goals: [],
    exercises: [],
  };
}

export function emptyGoalDraft(): TemplateGoalDraft {
  return {
    kind: "pain",
    label_ar: "",
    label_en: "",
    suggested_target_value: "",
    suggested_duration_weeks: "",
  };
}

export function emptyExerciseDraft(): TemplateExerciseDraft {
  return {
    library_key: null,
    name_ar: "",
    name_en: "",
    body_area: "",
    instructions_ar: "",
    sets: "2",
    reps: "",
    hold_seconds: "",
    times_per_day: "1",
    days_per_week: "7",
    suggested_duration_weeks: "",
    note: "",
  };
}

/** Fill an exercise draft from the built-in library (dose = starting point). */
export function exerciseDraftFromLibrary(key: string): TemplateExerciseDraft | null {
  const item = EXERCISE_LIBRARY.find((entry) => entry.key === key);
  if (!item) return null;
  return {
    library_key: item.key,
    name_ar: item.name_ar,
    name_en: "",
    body_area: item.body_area_ar,
    instructions_ar: item.instructions_ar,
    sets: String(item.sets),
    reps: item.reps != null ? String(item.reps) : "",
    hold_seconds: item.hold_seconds != null ? String(item.hold_seconds) : "",
    times_per_day: String(item.times_per_day),
    days_per_week: String(item.days_per_week),
    suggested_duration_weeks: "",
    note: "",
  };
}

/**
 * Create a template draft from an existing plan's goals and exercises.
 * Only structure is copied (kind/label/suggested target/dose). Baseline
 * values and pain limits are stripped here and exist nowhere in the
 * draft, so they cannot leak into the template or the next patient.
 */
export function templateFromPlan(input: {
  name_ar: string;
  condition_label?: string;
  goals: TreatmentGoal[];
  exercises: HomeExercise[];
  today: string;
}): TemplateDraft {
  return {
    name_ar: input.name_ar,
    name_en: "",
    description_ar: "",
    condition_label: input.condition_label ?? "",
    notes: "",
    goals: input.goals.map((goal) => ({
      kind: goal.kind,
      label_ar: goal.label_ar ?? "",
      label_en: goal.label_en ?? "",
      suggested_target_value: String(goal.target_value),
      suggested_duration_weeks: weeksBetween(input.today, goal.target_date),
    })),
    exercises: input.exercises.map((rx) => ({
      library_key: rx.library_key,
      name_ar: rx.name_ar,
      name_en: rx.name_en ?? "",
      body_area: rx.body_area ?? "",
      instructions_ar: rx.instructions_ar ?? "",
      sets: String(rx.sets),
      reps: rx.reps != null ? String(rx.reps) : "",
      hold_seconds: rx.hold_seconds != null ? String(rx.hold_seconds) : "",
      times_per_day: String(rx.times_per_day),
      days_per_week: String(rx.days_per_week),
      suggested_duration_weeks: weeksBetween(rx.start_date, rx.end_date),
      note: rx.doctor_note ?? "",
    })),
  };
}

/** Edit an existing template: rows -> draft (deep copy, no shared refs). */
export function templateToDraft(
  template: PlanTemplate,
  goals: PlanTemplateGoal[],
  exercises: PlanTemplateExercise[],
): TemplateDraft {
  return {
    name_ar: template.name_ar,
    name_en: template.name_en ?? "",
    description_ar: template.description_ar ?? "",
    condition_label: template.condition_label ?? "",
    notes: template.notes ?? "",
    goals: [...goals]
      .sort((a, b) => a.sort_order - b.sort_order)
      .map((goal) => ({
        kind: goal.kind,
        label_ar: goal.label_ar ?? "",
        label_en: goal.label_en ?? "",
        suggested_target_value:
          goal.suggested_target_value != null ? String(goal.suggested_target_value) : "",
        suggested_duration_weeks:
          goal.suggested_duration_weeks != null ? String(goal.suggested_duration_weeks) : "",
      })),
    exercises: [...exercises]
      .sort((a, b) => a.sort_order - b.sort_order)
      .map((exercise) => ({
        library_key: exercise.library_key,
        name_ar: exercise.name_ar,
        name_en: exercise.name_en ?? "",
        body_area: exercise.body_area ?? "",
        instructions_ar: exercise.instructions_ar ?? "",
        sets: String(exercise.sets),
        reps: exercise.reps != null ? String(exercise.reps) : "",
        hold_seconds: exercise.hold_seconds != null ? String(exercise.hold_seconds) : "",
        times_per_day: String(exercise.times_per_day),
        days_per_week: String(exercise.days_per_week),
        suggested_duration_weeks:
          exercise.suggested_duration_weeks != null
            ? String(exercise.suggested_duration_weeks)
            : "",
        note: exercise.note ?? "",
      })),
  };
}

export function validateTemplateDraft(draft: TemplateDraft): DraftError[] {
  const errors: DraftError[] = [];
  if (draft.name_ar.trim() === "") errors.push({ code: "name_required" });
  if (draft.goals.length === 0 && draft.exercises.length === 0) {
    errors.push({ code: "no_items" });
  }
  draft.goals.forEach((goal, index) => {
    const target = parseDraftNumber(goal.suggested_target_value);
    if (target != null && !validateGoalValue(goal.kind, target)) {
      errors.push({ code: "goal_target_out_of_scale", index });
    }
    if (!validWeeks(goal.suggested_duration_weeks)) {
      errors.push({ code: "goal_weeks_out_of_range", index });
    }
  });
  draft.exercises.forEach((exercise, index) => {
    if (exercise.name_ar.trim() === "") {
      errors.push({ code: "exercise_name_required", index });
    }
    if (!validDose(exercise)) errors.push({ code: "exercise_dose_out_of_range", index });
    if (!validWeeks(exercise.suggested_duration_weeks)) {
      errors.push({ code: "exercise_weeks_out_of_range", index });
    }
  });
  return errors;
}

/** Rows for insert. Item rows get template_id added by the caller. */
export function templateDraftToRows(
  draft: TemplateDraft,
  tenantId: string,
  createdBy: string | null,
) {
  return {
    template: {
      tenant_id: tenantId,
      name_ar: draft.name_ar.trim(),
      name_en: draft.name_en.trim() || null,
      description_ar: draft.description_ar.trim() || null,
      condition_label: draft.condition_label.trim() || null,
      notes: draft.notes.trim() || null,
      created_by: createdBy,
    },
    goals: draft.goals.map((goal, index) => ({
      tenant_id: tenantId,
      kind: goal.kind,
      label_ar: goal.label_ar.trim() || null,
      label_en: goal.label_en.trim() || null,
      unit: GOAL_SCALES[goal.kind].unit,
      suggested_target_value: parseDraftNumber(goal.suggested_target_value),
      suggested_duration_weeks: parseDraftNumber(goal.suggested_duration_weeks),
      sort_order: index,
    })),
    exercises: draft.exercises.map((exercise, index) => ({
      tenant_id: tenantId,
      library_key: exercise.library_key,
      name_ar: exercise.name_ar.trim(),
      name_en: exercise.name_en.trim() || null,
      body_area: exercise.body_area.trim() || null,
      instructions_ar: exercise.instructions_ar.trim() || null,
      sets: parseDraftNumber(exercise.sets) ?? 1,
      reps: parseDraftNumber(exercise.reps),
      hold_seconds: parseDraftNumber(exercise.hold_seconds),
      times_per_day: parseDraftNumber(exercise.times_per_day) ?? 1,
      days_per_week: parseDraftNumber(exercise.days_per_week) ?? 7,
      suggested_duration_weeks: parseDraftNumber(exercise.suggested_duration_weeks),
      note: exercise.note.trim() || null,
      sort_order: index,
    })),
  };
}

/**
 * Build the apply review draft. Suggested targets/doses are prefilled and
 * editable; every baseline and every pain limit starts EMPTY and must be
 * entered by the doctor for this patient. Deep-copied: editing the draft
 * can never mutate the template rows it came from.
 */
export function buildApplyDraft(
  template: PlanTemplate,
  goals: PlanTemplateGoal[],
  exercises: PlanTemplateExercise[],
): ApplyDraft {
  return {
    template_id: template.id,
    template_name: template.name_ar,
    goals: [...goals]
      .sort((a, b) => a.sort_order - b.sort_order)
      .map((goal) => ({
        kind: goal.kind,
        label_ar: goal.label_ar ?? "",
        label_en: goal.label_en ?? "",
        unit: goal.unit || GOAL_SCALES[goal.kind].unit,
        baseline: "",
        target:
          goal.suggested_target_value != null ? String(goal.suggested_target_value) : "",
        duration_weeks:
          goal.suggested_duration_weeks != null ? String(goal.suggested_duration_weeks) : "",
      })),
    exercises: [...exercises]
      .sort((a, b) => a.sort_order - b.sort_order)
      .map((exercise) => ({
        library_key: exercise.library_key,
        name_ar: exercise.name_ar,
        name_en: exercise.name_en ?? "",
        body_area: exercise.body_area ?? "",
        instructions_ar: exercise.instructions_ar ?? "",
        sets: String(exercise.sets),
        reps: exercise.reps != null ? String(exercise.reps) : "",
        hold_seconds: exercise.hold_seconds != null ? String(exercise.hold_seconds) : "",
        times_per_day: String(exercise.times_per_day),
        days_per_week: String(exercise.days_per_week),
        duration_weeks:
          exercise.suggested_duration_weeks != null
            ? String(exercise.suggested_duration_weeks)
            : "",
        note: exercise.note ?? "",
        pain_limit: "",
      })),
  };
}

/**
 * The save gate for applying. Every remaining goal needs a doctor-entered
 * baseline AND target inside its clinical scale; every remaining exercise
 * needs a doctor-entered pain limit 0-10 and a valid dose. Anything
 * missing keeps the whole apply unsavable.
 */
export function validateApplyDraft(draft: ApplyDraft): DraftError[] {
  const errors: DraftError[] = [];
  if (draft.goals.length === 0 && draft.exercises.length === 0) {
    errors.push({ code: "no_items" });
  }
  draft.goals.forEach((goal, index) => {
    const baseline = parseDraftNumber(goal.baseline);
    if (baseline == null) errors.push({ code: "baseline_required", index });
    else if (!validateGoalValue(goal.kind, baseline)) {
      errors.push({ code: "baseline_out_of_scale", index });
    }
    const target = parseDraftNumber(goal.target);
    if (target == null) errors.push({ code: "target_required", index });
    else if (!validateGoalValue(goal.kind, target)) {
      errors.push({ code: "target_out_of_scale", index });
    }
    if (!validWeeks(goal.duration_weeks)) {
      errors.push({ code: "goal_weeks_out_of_range", index });
    }
  });
  draft.exercises.forEach((exercise, index) => {
    if (exercise.name_ar.trim() === "") {
      errors.push({ code: "exercise_name_required", index });
    }
    const painLimit = parseDraftNumber(exercise.pain_limit);
    if (painLimit == null) errors.push({ code: "pain_limit_required", index });
    else if (!validatePainValue(painLimit)) {
      errors.push({ code: "pain_limit_out_of_range", index });
    }
    if (!validDose(exercise)) errors.push({ code: "exercise_dose_out_of_range", index });
    if (!validWeeks(exercise.duration_weeks)) {
      errors.push({ code: "exercise_weeks_out_of_range", index });
    }
  });
  return errors;
}

/**
 * Rows to insert into the existing goals / prescriptions tables, or null
 * when the draft is incomplete. No template reference is stored, so later
 * template edits or archiving cannot reach these rows.
 */
export function applyDraftToRows(
  draft: ApplyDraft,
  context: {
    tenantId: string;
    branchId: string | null;
    treatmentPlanId: string;
    patientId: string;
    today: string;
    createdBy: string | null;
  },
) {
  if (validateApplyDraft(draft).length > 0) return null;
  const goalRows = draft.goals.map((goal) => {
    const weeks = parseDraftNumber(goal.duration_weeks);
    return {
      tenant_id: context.tenantId,
      branch_id: context.branchId,
      treatment_plan_id: context.treatmentPlanId,
      patient_id: context.patientId,
      kind: goal.kind,
      label_ar: goal.label_ar.trim() || null,
      label_en: goal.label_en.trim() || null,
      unit: goal.unit,
      baseline_value: parseDraftNumber(goal.baseline),
      target_value: parseDraftNumber(goal.target),
      target_date: weeks != null ? addWeeks(context.today, weeks) : null,
      created_by: context.createdBy,
    };
  });
  const exerciseRows = draft.exercises.map((exercise) => {
    const weeks = parseDraftNumber(exercise.duration_weeks);
    return {
      tenant_id: context.tenantId,
      branch_id: context.branchId,
      treatment_plan_id: context.treatmentPlanId,
      patient_id: context.patientId,
      goal_id: null,
      library_key: exercise.library_key,
      name_ar: exercise.name_ar.trim(),
      name_en: exercise.name_en.trim() || null,
      body_area: exercise.body_area.trim() || null,
      instructions_ar: exercise.instructions_ar.trim() || null,
      sets: parseDraftNumber(exercise.sets) ?? 1,
      reps: parseDraftNumber(exercise.reps),
      hold_seconds: parseDraftNumber(exercise.hold_seconds),
      times_per_day: parseDraftNumber(exercise.times_per_day) ?? 1,
      days_per_week: parseDraftNumber(exercise.days_per_week) ?? 7,
      start_date: context.today,
      end_date: weeks != null ? addWeeks(context.today, weeks) : null,
      pain_limit: parseDraftNumber(exercise.pain_limit),
      doctor_note: exercise.note.trim() || null,
      created_by: context.createdBy,
    };
  });
  return { goalRows, exerciseRows };
}

/** Only active templates of the current tenant can be applied. */
export function canApplyTemplate(
  template: PlanTemplate,
  tenantId: string | null,
): boolean {
  return template.status === "active" && (!tenantId || template.tenant_id === tenantId);
}

/** Defensive tenant scoping, same pattern as goals and exercises. */
export function scopeTemplates(
  rows: PlanTemplate[],
  tenantId: string | null,
): PlanTemplate[] {
  return rows.filter((row) => !tenantId || row.tenant_id === tenantId);
}

export function scopeTemplateGoals(
  rows: PlanTemplateGoal[],
  tenantId: string | null,
  templateId: string,
): PlanTemplateGoal[] {
  return rows.filter(
    (row) => row.template_id === templateId && (!tenantId || row.tenant_id === tenantId),
  );
}

export function scopeTemplateExercises(
  rows: PlanTemplateExercise[],
  tenantId: string | null,
  templateId: string,
): PlanTemplateExercise[] {
  return rows.filter(
    (row) => row.template_id === templateId && (!tenantId || row.tenant_id === tenantId),
  );
}

export function searchTemplates(rows: PlanTemplate[], query: string): PlanTemplate[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return rows;
  return rows.filter((row) =>
    [row.name_ar, row.name_en, row.condition_label, row.description_ar]
      .filter(Boolean)
      .some((field) => String(field).toLowerCase().includes(needle)),
  );
}

/** True when the template tables are not applied yet (PostgREST / PG codes). */
export function isMissingTemplatesTableError(
  error: { code?: string; message?: string } | null | undefined,
): boolean {
  if (!error) return false;
  if (error.code === "42P01" || error.code === "PGRST205") return true;
  const message = (error.message ?? "").toLowerCase();
  return (
    message.includes("treatment_plan_templates") ||
    message.includes("treatment_plan_template_goals") ||
    message.includes("treatment_plan_template_exercises")
  ) && (message.includes("does not exist") || message.includes("schema cache") || message.includes("could not find"));
}

/**
 * Ready-to-retain memory fact for one apply, prepare-only exactly like
 * goals/exercises: nothing is retained while the memory flag is off.
 */
export function templateAppliedMemoryFact(
  templateName: string,
  goalCount: number,
  exerciseCount: number,
  date: string,
): { fact: string; category: "progress"; source: "session" } {
  return {
    fact: `اتطبق قالب خطة علاج «${templateName}» بتاريخ ${date.slice(0, 10)}: ${goalCount} هدف و${exerciseCount} تمرين منزلي بعد مراجعة الطبيب وإدخال قيم البداية وحدود الألم للمريض`,
    category: "progress",
    source: "session",
  };
}

// --- Built-in starter suggestions (never auto-seeded) ---
// Doses resolve from EXERCISE_LIBRARY at build time so they cannot drift
// from the library. Directional doctor-only exercises (e.g. prone
// press-up) are deliberately absent: a starter must never smuggle in an
// exercise that needs an assessment decision. Suggested targets are
// starting points the doctor edits in the editor before saving the
// clinic copy, and again on the apply review screen.

export type StarterTemplate = {
  key: string;
  name_ar: string;
  condition_label: string;
  description_ar: string;
  goals: { kind: GoalKind; label_ar: string; suggested_target_value: string; suggested_duration_weeks: string }[];
  exercise_keys: string[];
  exercise_duration_weeks: string;
};

export const STARTER_TEMPLATES: StarterTemplate[] = [
  {
    key: "lumbar-disc",
    name_ar: "انزلاق / ألم أسفل الضهر — بداية مقترحة",
    condition_label: "انزلاق قطني / ألم أسفل الضهر",
    description_ar: "قالب بداية يعدّله الطبيب قبل أول استخدام، مش وصفة جاهزة",
    goals: [
      { kind: "pain", label_ar: "ألم أسفل الضهر", suggested_target_value: "3", suggested_duration_weeks: "6" },
      { kind: "rom", label_ar: "ثني الجذع للأمام", suggested_target_value: "60", suggested_duration_weeks: "6" },
    ],
    exercise_keys: ["cat-camel", "knee-to-chest", "bridge", "bird-dog", "dead-bug"],
    exercise_duration_weeks: "6",
  },
  {
    key: "neck-posture",
    name_ar: "رقبة ووضعية — بداية مقترحة",
    condition_label: "ألم رقبة / وضعية",
    description_ar: "قالب بداية يعدّله الطبيب قبل أول استخدام، مش وصفة جاهزة",
    goals: [
      { kind: "pain", label_ar: "ألم الرقبة", suggested_target_value: "2", suggested_duration_weeks: "4" },
      { kind: "rom", label_ar: "دوران الرقبة", suggested_target_value: "70", suggested_duration_weeks: "4" },
    ],
    exercise_keys: ["chin-tuck", "neck-rotation", "scapular-squeeze"],
    exercise_duration_weeks: "4",
  },
  {
    key: "shoulder-stiffness",
    name_ar: "كتف (تيبس / أوتار) — بداية مقترحة",
    condition_label: "تيبس كتف / أوتار",
    description_ar: "قالب بداية يعدّله الطبيب قبل أول استخدام، مش وصفة جاهزة",
    goals: [
      { kind: "pain", label_ar: "ألم الكتف", suggested_target_value: "3", suggested_duration_weeks: "6" },
      { kind: "rom", label_ar: "رفع الذراع للأمام", suggested_target_value: "150", suggested_duration_weeks: "6" },
    ],
    exercise_keys: ["pendulum", "wall-climb", "isometric-external-rotation", "scapular-squeeze"],
    exercise_duration_weeks: "6",
  },
  {
    key: "knee-osteoarthritis",
    name_ar: "خشونة ركبة — بداية مقترحة",
    condition_label: "خشونة ركبة",
    description_ar: "قالب بداية يعدّله الطبيب قبل أول استخدام، مش وصفة جاهزة",
    goals: [
      { kind: "pain", label_ar: "ألم الركبة", suggested_target_value: "3", suggested_duration_weeks: "6" },
      { kind: "strength", label_ar: "العضلة الأمامية للفخذ", suggested_target_value: "4", suggested_duration_weeks: "6" },
    ],
    exercise_keys: ["quad-set", "straight-leg-raise", "sit-to-stand", "heel-slide"],
    exercise_duration_weeks: "6",
  },
];

/** Starter -> editable draft for the clinic's own copy. */
export function starterTemplateDraft(key: string): TemplateDraft | null {
  const starter = STARTER_TEMPLATES.find((entry) => entry.key === key);
  if (!starter) return null;
  const exercises = starter.exercise_keys
    .map((exerciseKey) => exerciseDraftFromLibrary(exerciseKey))
    .filter((draft): draft is TemplateExerciseDraft => draft != null)
    .map((draft) => ({ ...draft, suggested_duration_weeks: starter.exercise_duration_weeks }));
  return {
    name_ar: starter.name_ar,
    name_en: "",
    description_ar: starter.description_ar,
    condition_label: starter.condition_label,
    notes: "",
    goals: starter.goals.map((goal) => ({ ...goal, label_en: "" })),
    exercises,
  };
}
