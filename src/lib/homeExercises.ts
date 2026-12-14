// Home exercises inside a treatment plan: doctor-prescribed exercises from
// a small built-in library (or free entry), per-session execution logs
// (done / partial / missed, pain, difficulty, next-day pain, new numbness
// or weakness), weekly adherence, and display-only safety alerts.
//
// Safety contract:
// - Nothing is prescribed automatically and nothing is sent anywhere. The
//   doctor picks the exercise, edits the dose, and sets the pain limit per
//   patient; alerts only render inside the system for human review.
// - The pain limit is doctor-set, never a fixed system number.
// - Tenant isolation is enforced by RLS; the scoping helpers are a second,
//   defensive line that drops foreign-tenant rows before render.
// - The tables may not exist yet (migration not applied to Production).
//   A missing-table error degrades to "not set up yet", never breaks the
//   treatment-plan page.
// - Memory feeding is prepare-only, same as treatment goals: a log yields
//   a ready-to-retain fact, but nothing writes memory while the tenant
//   memory flag is OFF.

export type ExerciseStatus = "active" | "paused" | "completed" | "cancelled";
export type LogStatus = "done" | "partial" | "missed";
export type NextDayPain = "less" | "same" | "higher";

export type HomeExercise = {
  id: string;
  tenant_id: string;
  branch_id: string | null;
  treatment_plan_id: string;
  patient_id: string;
  goal_id: string | null;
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
  start_date: string;
  end_date: string | null;
  /** Doctor-set pain ceiling for this patient (0-10). Never a system default. */
  pain_limit: number | null;
  doctor_note: string | null;
  video_url: string | null;
  status: ExerciseStatus | string;
  paused_from: string | null;
  paused_until: string | null;
  created_at: string;
  updated_at: string;
};

export type HomeExerciseLog = {
  id: string;
  tenant_id: string;
  prescription_id: string;
  logged_date: string;
  status: LogStatus | string;
  pain_during: number | null;
  difficulty: number | null;
  next_day_pain: NextDayPain | string | null;
  /** New numbness or weakness reported with this log. */
  new_symptoms: boolean;
  note: string | null;
  created_at: string;
};

export type LibraryExercise = {
  key: string;
  body_area_ar: string;
  name_ar: string;
  instructions_ar: string;
  sets: number;
  reps: number | null;
  hold_seconds: number | null;
  times_per_day: number;
  days_per_week: number;
  /** Directional exercises a doctor picks only after assessment. */
  doctor_only?: boolean;
};

/**
 * Small starter library. Doses are starting points the doctor edits at
 * prescription time; editing a prescription never changes the template.
 */
export const EXERCISE_LIBRARY: LibraryExercise[] = [
  { key: "chin-tuck", body_area_ar: "رقبة", name_ar: "سحب الذقن للداخل", instructions_ar: "اقعد ضهرك مستقيم، رجّع دقنك لورا كأنك بتعمل دقن مزدوجة من غير ما تنزّل راسك، واثبت ثم ارجع", sets: 2, reps: 10, hold_seconds: 5, times_per_day: 2, days_per_week: 7 },
  { key: "neck-rotation", body_area_ar: "رقبة", name_ar: "دوران الرقبة", instructions_ar: "لف راسك ببطء ناحية كتفك لحد شد خفيف، اثبت وارجع، وكرر الناحية التانية", sets: 2, reps: 5, hold_seconds: 5, times_per_day: 2, days_per_week: 7 },
  { key: "scapular-squeeze", body_area_ar: "رقبة/كتف", name_ar: "ضم لوحي الكتف", instructions_ar: "قرّب لوحي كتفك من بعض ونزّلهم لتحت من غير ما ترفع كتافك لودانك", sets: 2, reps: 10, hold_seconds: 5, times_per_day: 2, days_per_week: 7 },
  { key: "pendulum", body_area_ar: "كتف", name_ar: "البندول", instructions_ar: "سند إيدك السليمة على ترابيزة، سيّب دراعك التانية مرتاحة وحرّكها دوائر صغيرة ببطء", sets: 2, reps: null, hold_seconds: 30, times_per_day: 2, days_per_week: 7 },
  { key: "wall-climb", body_area_ar: "كتف", name_ar: "تسلق الحائط بالأصابع", instructions_ar: "واجه الحيطة وامشِ بصوابعك لفوق على قد ما تقدر من غير ألم فوق الحد، ثم انزل ببطء", sets: 2, reps: 8, hold_seconds: null, times_per_day: 2, days_per_week: 7 },
  { key: "isometric-external-rotation", body_area_ar: "كتف", name_ar: "دوران خارجي ثابت", instructions_ar: "كوعك لازق في جنبك ومتني 90 درجة، ادفع ضهر إيدك في حيطة أو إيدك التانية من غير حركة", sets: 3, reps: 8, hold_seconds: 5, times_per_day: 1, days_per_week: 7 },
  { key: "cat-camel", body_area_ar: "ضهر", name_ar: "القطة والجمل", instructions_ar: "على إيديك وركبك، قوّس ضهرك لفوق ببطء ثم ارجع وسيّب بطنك تنزل سنة صغيرة", sets: 2, reps: 8, hold_seconds: null, times_per_day: 2, days_per_week: 7 },
  { key: "knee-to-chest", body_area_ar: "ضهر", name_ar: "ركبة للصدر", instructions_ar: "نام على ضهرك واسحب ركبة واحدة ناحية صدرك لحد شد خفيف، وبدّل", sets: 2, reps: 6, hold_seconds: 10, times_per_day: 2, days_per_week: 7 },
  { key: "bridge", body_area_ar: "ضهر/حوض", name_ar: "الكوبري", instructions_ar: "نام على ضهرك وركبك متنية، ارفع حوضك لحد ما جسمك يعمل خط مستقيم ثم انزل ببطء", sets: 3, reps: 10, hold_seconds: 3, times_per_day: 1, days_per_week: 7 },
  { key: "bird-dog", body_area_ar: "ضهر/جذع", name_ar: "الطائر والكلب", instructions_ar: "على إيديك وركبك، مد دراع ورجل عكس بعض مع الحفاظ على ضهر ثابت، وبدّل", sets: 2, reps: 6, hold_seconds: 5, times_per_day: 1, days_per_week: 7 },
  { key: "dead-bug", body_area_ar: "جذع", name_ar: "الحشرة الميتة", instructions_ar: "نام على ضهرك وارفع دراعاتك وركبك 90 درجة، نزّل دراع ورجل عكس بعض ببطء من غير ما ضهرك يقوّس", sets: 2, reps: 6, hold_seconds: null, times_per_day: 1, days_per_week: 7 },
  { key: "prone-press-up", body_area_ar: "ضهر", name_ar: "الانحناء للخلف على البطن — اختيار طبيب فقط", instructions_ar: "نام على بطنك وادفع بصدرك لفوق على كوعك أو إيديك بالقدر اللي الدكتور حدده", sets: 1, reps: 10, hold_seconds: null, times_per_day: 2, days_per_week: 7, doctor_only: true },
  { key: "quad-set", body_area_ar: "ركبة", name_ar: "شد العضلة الأمامية", instructions_ar: "اقعد أو نام ورجلك مفرودة، شد عضلة فخذك واضغط ركبتك لتحت ثم رخي", sets: 3, reps: 10, hold_seconds: 5, times_per_day: 2, days_per_week: 7 },
  { key: "straight-leg-raise", body_area_ar: "ركبة", name_ar: "رفع الرجل مفرودة", instructions_ar: "نام على ضهرك، اثني ركبة وارفع الرجل التانية مفرودة لحد مستوى الركبة المتنية ثم انزل ببطء", sets: 2, reps: 8, hold_seconds: null, times_per_day: 1, days_per_week: 7 },
  { key: "sit-to-stand", body_area_ar: "ركبة", name_ar: "القيام والجلوس", instructions_ar: "اقعد على كرسي ثابت وقوم واقعد ببطء من غير ما ركبك تدخل لجوه؛ استخدم إيديك عند الحاجة", sets: 2, reps: 8, hold_seconds: null, times_per_day: 1, days_per_week: 7 },
  { key: "heel-slide", body_area_ar: "ركبة", name_ar: "زحلقة الكعب", instructions_ar: "نام على ضهرك وزحلّق كعبك ناحيتك لحد ثني مريح ثم ارجع", sets: 2, reps: 10, hold_seconds: null, times_per_day: 2, days_per_week: 7 },
  { key: "ankle-pump", body_area_ar: "كاحل", name_ar: "مضخة الكاحل", instructions_ar: "حرّك مشط رجلك لفوق ولتحت ببطء في مدى مريح", sets: 3, reps: 15, hold_seconds: null, times_per_day: 3, days_per_week: 7 },
  { key: "heel-raise", body_area_ar: "كاحل", name_ar: "رفع الكعب", instructions_ar: "اقف ساند على كرسي، ارفع كعبك على مشط رجلك ثم انزل ببطء", sets: 2, reps: 10, hold_seconds: null, times_per_day: 1, days_per_week: 7 },
  { key: "single-leg-stand", body_area_ar: "كاحل/توازن", name_ar: "وقوف على رجل واحدة بسند", instructions_ar: "اقف جنب كرسي أو حيطة وارفع رجل سنة صغيرة مع سند خفيف", sets: 3, reps: null, hold_seconds: 20, times_per_day: 1, days_per_week: 7 },
  { key: "clamshell", body_area_ar: "حوض", name_ar: "فتح الركبة على الجنب", instructions_ar: "نام على جنبك وركبك متنية، افتح الركبة اللي فوق زي الصدفة من غير ما حوضك يلف", sets: 2, reps: 10, hold_seconds: null, times_per_day: 1, days_per_week: 7 },
];

const DAY_MS = 24 * 60 * 60 * 1000;

function parseDay(value: string): number {
  return Date.parse(`${value.slice(0, 10)}T00:00:00Z`);
}

export function validatePainValue(value: number): boolean {
  return Number.isFinite(value) && value >= 0 && value <= 10;
}

export type WeeklyAdherence = {
  /** Prescribed slots that fell due inside the window. */
  due: number;
  /** done = 1, partial = 0.5, missed = 0. */
  score: number;
  /** 0-100, or null when nothing fell due in the window. */
  percent: number | null;
};

/**
 * Adherence over the trailing 7 days ending at `asOf` (inclusive).
 * Due slots scale with the days the prescription was actually active in
 * the window: future days, days before start / after end, and the pause
 * interval never enter the denominator.
 */
export function weeklyAdherence(
  rx: Pick<
    HomeExercise,
    "times_per_day" | "days_per_week" | "start_date" | "end_date" | "paused_from" | "paused_until" | "status"
  >,
  logs: Pick<HomeExerciseLog, "logged_date" | "status">[],
  asOf: string,
): WeeklyAdherence {
  const end = parseDay(asOf);
  const windowStart = end - 6 * DAY_MS;
  const start = Math.max(windowStart, parseDay(rx.start_date));
  const last = rx.end_date ? Math.min(end, parseDay(rx.end_date)) : end;
  let activeDays = 0;
  for (let day = start; day <= last; day += DAY_MS) {
    const paused =
      rx.paused_from &&
      day >= parseDay(rx.paused_from) &&
      (!rx.paused_until || day <= parseDay(rx.paused_until));
    if (!paused) activeDays += 1;
  }
  const due = (rx.times_per_day * rx.days_per_week * activeDays) / 7;
  let score = 0;
  for (const log of logs) {
    const day = parseDay(log.logged_date);
    if (day < windowStart || day > end) continue;
    if (log.status === "done") score += 1;
    else if (log.status === "partial") score += 0.5;
  }
  const percent =
    due <= 0 ? null : Math.min(100, Math.round((score / due) * 100));
  return { due: Math.round(due * 10) / 10, score, percent };
}

export type ExerciseAlert = {
  level: "yellow" | "red";
  reason_ar: string;
  reason_en: string;
};

/**
 * Display-only safety alerts for human review. Never sends anything and
 * never changes the dose. Red: new numbness/weakness, pain above the
 * doctor's limit twice in a row, or next-day pain higher twice. Yellow:
 * one breach of the doctor's limit, difficulty 8-10, or adherence < 50%.
 */
export function exerciseAlerts(
  rx: Pick<HomeExercise, "pain_limit" | "status">,
  logs: HomeExerciseLog[],
  adherence: WeeklyAdherence,
): ExerciseAlert[] {
  if (rx.status !== "active") return [];
  const sorted = [...logs].sort((a, b) =>
    a.logged_date === b.logged_date
      ? a.created_at.localeCompare(b.created_at)
      : a.logged_date.localeCompare(b.logged_date),
  );
  const alerts: ExerciseAlert[] = [];
  const latest = sorted[sorted.length - 1];

  if (latest?.new_symptoms) {
    alerts.push({
      level: "red",
      reason_ar: "تنميل أو ضعف جديد — محتاج مراجعة بشرية",
      reason_en: "New numbness or weakness — needs human review",
    });
  }

  if (rx.pain_limit != null) {
    const withPain = sorted.filter((l) => l.pain_during != null);
    const lastTwo = withPain.slice(-2);
    if (
      lastTwo.length === 2 &&
      lastTwo.every((l) => Number(l.pain_during) > Number(rx.pain_limit))
    ) {
      alerts.push({
        level: "red",
        reason_ar: "الألم عدّى حد الدكتور مرتين ورا بعض",
        reason_en: "Pain exceeded the doctor's limit twice in a row",
      });
    } else if (
      withPain.length > 0 &&
      Number(withPain[withPain.length - 1].pain_during) > Number(rx.pain_limit)
    ) {
      alerts.push({
        level: "yellow",
        reason_ar: "الألم عدّى حد الدكتور في آخر مرة",
        reason_en: "Pain exceeded the doctor's limit last time",
      });
    }
  }

  const higherCount = sorted.filter((l) => l.next_day_pain === "higher").length;
  if (higherCount >= 2) {
    alerts.push({
      level: "red",
      reason_ar: "ألم تاني يوم أعلى من المعتاد مرتين",
      reason_en: "Next-day pain higher than usual twice",
    });
  }

  if (latest?.difficulty != null && Number(latest.difficulty) >= 8) {
    alerts.push({
      level: "yellow",
      reason_ar: "صعوبة عالية في آخر مرة",
      reason_en: "High difficulty last time",
    });
  }

  if (adherence.percent != null && adherence.percent < 50 && adherence.due >= 2) {
    alerts.push({
      level: "yellow",
      reason_ar: "الالتزام الأسبوعي أقل من 50%",
      reason_en: "Weekly adherence below 50%",
    });
  }

  return alerts;
}

/** Average pain of the last 3 logged sessions vs the 3 before them. */
export function painTrend(
  logs: Pick<HomeExerciseLog, "pain_during" | "logged_date" | "created_at">[],
): "improving" | "stable" | "worsening" | "no_data" {
  const withPain = logs
    .filter((l) => l.pain_during != null)
    .sort((a, b) =>
      a.logged_date === b.logged_date
        ? a.created_at.localeCompare(b.created_at)
        : a.logged_date.localeCompare(b.logged_date),
    );
  if (withPain.length < 2) return "no_data";
  const recent = withPain.slice(-3);
  const earlier = withPain.slice(-6, -3);
  if (!earlier.length) return "no_data";
  const avg = (rows: typeof withPain) =>
    rows.reduce((sum, l) => sum + Number(l.pain_during), 0) / rows.length;
  const diff = avg(recent) - avg(earlier);
  if (diff <= -1) return "improving";
  if (diff >= 1) return "worsening";
  return "stable";
}

/** Defensive tenant scoping, same pattern as goals and the staff inbox. */
export function scopePrescriptions(
  rows: HomeExercise[],
  tenantId: string | null,
  planId: string,
): HomeExercise[] {
  return rows.filter(
    (row) =>
      row.treatment_plan_id === planId &&
      (!tenantId || row.tenant_id === tenantId),
  );
}

export function scopeLogs(
  rows: HomeExerciseLog[],
  tenantId: string | null,
  prescriptionIds: string[],
): HomeExerciseLog[] {
  const ids = new Set(prescriptionIds);
  return rows.filter(
    (row) => ids.has(row.prescription_id) && (!tenantId || row.tenant_id === tenantId),
  );
}

/** True when the home-exercise tables are not applied yet. */
export function isMissingHomeExerciseTableError(
  error: { code?: string; message?: string } | null | undefined,
): boolean {
  if (!error) return false;
  if (error.code === "42P01" || error.code === "PGRST205") return true;
  const message = (error.message ?? "").toLowerCase();
  return (
    message.includes("home_exercise_prescriptions") ||
    message.includes("home_exercise_logs")
  ) && (message.includes("does not exist") || message.includes("schema cache") || message.includes("could not find"));
}

const LOG_LABEL_AR: Record<string, string> = {
  done: "تم",
  partial: "جزئي",
  missed: "ما اتعملش",
};

const STATUS_LABEL: Record<string, { ar: string; en: string }> = {
  active: { ar: "نشط", en: "Active" },
  paused: { ar: "موقوف مؤقتاً", en: "Paused" },
  completed: { ar: "اكتمل", en: "Completed" },
  cancelled: { ar: "ملغي", en: "Cancelled" },
};

/** Human label for a stored prescription status; never render the raw enum. */
export function exerciseStatusLabel(status: string, ar: boolean): string {
  const label = STATUS_LABEL[status];
  if (!label) return ar ? "حالة غير معروفة" : "Unknown status";
  return ar ? label.ar : label.en;
}

/**
 * Ready-to-retain memory fact for one log, prepare-only exactly like
 * treatment goals: nothing is retained while the memory flag is off.
 */
export function exerciseMemoryFact(
  rx: Pick<HomeExercise, "name_ar">,
  log: Pick<HomeExerciseLog, "status" | "logged_date" | "pain_during" | "new_symptoms">,
): { fact: string; category: "progress"; source: "session" } {
  const date = log.logged_date.slice(0, 10);
  const pain = log.pain_during != null ? `، ألم أثناء التمرين ${log.pain_during}/10` : "";
  const symptoms = log.new_symptoms ? "، مع تنميل أو ضعف جديد" : "";
  return {
    fact: `تمرين منزلي «${rx.name_ar}» بتاريخ ${date}: ${LOG_LABEL_AR[log.status] ?? "مسجل"}${pain}${symptoms}`,
    category: "progress",
    source: "session",
  };
}
