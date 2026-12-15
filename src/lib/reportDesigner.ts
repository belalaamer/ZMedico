// Report designer + branch letterhead + loyalty points.
//
// Discovery (current schema, verified in code before building):
// - `report_templates` already exists, but it is a GLOBAL system catalogue
//   for operational/financial reports (name/category/description, seeded
//   system rows, used by ScheduledReports with report_schedules /
//   saved_reports). It has no tenant_id and no branch_id, and its
//   categories are financial/operational/medical/hr/inventory. Reusing it
//   for per-branch patient report templates would mean altering a live
//   table and mixing patient-facing templates into a global catalogue, so
//   this phase builds a separate `patient_report_templates` table and
//   leaves the old one completely untouched.
// - `loyalty_settings` also exists as a global singleton (id = 1,
//   referral_reward_amount) with no tenant/branch scope and no ledger.
//   It is not reused; loyalty here is per-branch rules + an append-only
//   per-patient ledger.
// - `clinic_profile` already holds per-branch name/logo/address/phone.
//   The letterhead is a new per-branch row on top of it: when no
//   letterhead row exists (or the table is not applied yet), prints fall
//   back to clinic_profile, then to the branch row, so existing prints
//   keep working exactly as before. Nothing is seeded — in particular no
//   clinic's own data is planted as a default for other branches.
//
// Safety rules implemented here and in the migration:
// - A report template carries NO patient values, structurally: no
//   patient_id, no baseline/target/measurement/balance columns, and
//   buildTemplatePayload() whitelists fields so patient values cannot be
//   smuggled into a saved template from the UI either. Values are
//   generated at preview/print time from the open patient's own rows.
// - Nothing is sent anywhere. Preview and browser print only; no
//   WhatsApp, no email, no automatic sending of reports or points.
// - No generated therapeutic claims: report text is either fixed template
//   text or a note the doctor types before printing. Missing data reads
//   "غير مسجلة" (not recorded) explicitly — never invented or estimated.
// - Loyalty earn/redeem is manual and documented (reason required,
//   reference, actor). The balance can never go negative: validate here,
//   and a database trigger enforces it again under a per-patient lock.
//   Redemption never discounts or edits an invoice automatically.
// - The new tables may not exist yet (migration not applied). A
//   missing-table error degrades to "not set up yet" and every existing
//   screen/print keeps working.

import { goalProgressPercent, latestMeasurementByGoal, type GoalMeasurement, type TreatmentGoal } from "./treatmentGoals";
import { packageRemaining, packageDisplayName, type PatientSessionPackage, type SessionPackageConsumption } from "./sessionPackages";
import { weeklyAdherence, type HomeExercise, type HomeExerciseLog } from "./homeExercises";
import type { NutritionMeasurement, NutritionPlan, NutritionPlanMeal } from "./nutrition";

export const NOT_RECORDED_AR = "غير مسجلة";
export const DEFAULT_LETTERHEAD_COLOR = "#0f766e";

// ---------------------------------------------------------------- letterhead

export type BranchLetterhead = {
  id: string;
  tenant_id: string;
  branch_id: string;
  display_name_ar: string | null;
  display_name_en: string | null;
  logo_url: string | null;
  address_ar: string | null;
  address_en: string | null;
  phone: string | null;
  whatsapp: string | null;
  email: string | null;
  primary_color: string | null;
  footer_ar: string | null;
  footer_en: string | null;
  is_active: boolean;
};

export type ClinicProfileLite = {
  clinic_name_ar?: string | null;
  clinic_name_en?: string | null;
  logo_url?: string | null;
  address_ar?: string | null;
  address_en?: string | null;
  phone?: string | null;
  social_whatsapp?: string | null;
  email?: string | null;
  tagline_ar?: string | null;
  tagline_en?: string | null;
} | null;

export type BranchLite = {
  name_ar?: string | null;
  name_en?: string | null;
  address?: string | null;
  phone?: string | null;
  email?: string | null;
} | null;

export type ResolvedLetterhead = {
  name: string;
  logoUrl: string | null;
  address: string | null;
  phone: string | null;
  whatsapp: string | null;
  email: string | null;
  color: string;
  footer: string | null;
  /** Where the name came from, for honest UI copy. */
  source: "letterhead" | "clinic_profile" | "branch" | "default";
};

const clean = (v: string | null | undefined): string | null => {
  const s = (v ?? "").trim();
  return s ? s : null;
};

export function isValidHexColor(value: string | null | undefined): boolean {
  return /^#[0-9a-fA-F]{6}$/.test((value ?? "").trim());
}

/**
 * Letterhead resolution with a safe fallback chain. An inactive or absent
 * letterhead row, a missing clinic profile, or a missing table upstream
 * all degrade to whatever the branch already had — existing prints never
 * break and never show another clinic's seeded data.
 */
export function resolveLetterhead(input: {
  letterhead?: BranchLetterhead | null;
  clinicProfile?: ClinicProfileLite;
  branch?: BranchLite;
  lang?: "ar" | "en";
}): ResolvedLetterhead {
  const ar = (input.lang ?? "ar") === "ar";
  const lh = input.letterhead && input.letterhead.is_active !== false ? input.letterhead : null;
  const cp = input.clinicProfile ?? null;
  const br = input.branch ?? null;

  const lhName = ar ? clean(lh?.display_name_ar) ?? clean(lh?.display_name_en) : clean(lh?.display_name_en) ?? clean(lh?.display_name_ar);
  const cpName = ar ? clean(cp?.clinic_name_ar) ?? clean(cp?.clinic_name_en) : clean(cp?.clinic_name_en) ?? clean(cp?.clinic_name_ar);
  const brName = ar ? clean(br?.name_ar) ?? clean(br?.name_en) : clean(br?.name_en) ?? clean(br?.name_ar);

  return {
    name: lhName ?? cpName ?? brName ?? (ar ? "العيادة" : "Clinic"),
    logoUrl: clean(lh?.logo_url) ?? clean(cp?.logo_url),
    address:
      (ar ? clean(lh?.address_ar) ?? clean(lh?.address_en) : clean(lh?.address_en) ?? clean(lh?.address_ar)) ??
      (ar ? clean(cp?.address_ar) ?? clean(cp?.address_en) : clean(cp?.address_en) ?? clean(cp?.address_ar)) ??
      clean(br?.address),
    phone: clean(lh?.phone) ?? clean(cp?.phone) ?? clean(br?.phone),
    whatsapp: clean(lh?.whatsapp) ?? clean(cp?.social_whatsapp),
    email: clean(lh?.email) ?? clean(cp?.email) ?? clean(br?.email),
    color: isValidHexColor(lh?.primary_color) ? (lh!.primary_color as string).trim() : DEFAULT_LETTERHEAD_COLOR,
    footer:
      (ar ? clean(lh?.footer_ar) ?? clean(lh?.footer_en) : clean(lh?.footer_en) ?? clean(lh?.footer_ar)) ??
      (ar ? clean(cp?.tagline_ar) ?? clean(cp?.tagline_en) : clean(cp?.tagline_en) ?? clean(cp?.tagline_ar)),
    source: lhName ? "letterhead" : cpName ? "clinic_profile" : brName ? "branch" : "default",
  };
}

export function validateLetterheadInput(input: {
  displayNameAr: string;
  displayNameEn: string;
  primaryColor: string;
  logoUrl: string;
}): string | null {
  if (!input.displayNameAr.trim() && !input.displayNameEn.trim()) return "name_required";
  if (input.primaryColor.trim() && !isValidHexColor(input.primaryColor)) return "color_invalid";
  const logo = input.logoUrl.trim();
  if (logo && !logo.startsWith("data:image/") && !/^https?:\/\//i.test(logo)) return "logo_invalid";
  if (logo.length > 1_500_000) return "logo_too_large";
  return null;
}

export function escapeHtml(s: string): string {
  return String(s ?? "").replace(/[&<>\"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] as string));
}

/** Print header block for a resolved letterhead (escaped, colour-checked). */
export function letterheadHeaderHtml(lh: ResolvedLetterhead): string {
  const contact = [lh.address, lh.phone ? `تليفون: ${lh.phone}` : null, lh.whatsapp ? `واتساب: ${lh.whatsapp}` : null, lh.email]
    .filter(Boolean)
    .map((x) => escapeHtml(x as string))
    .join(" · ");
  return `<header style="border-bottom:3px solid ${lh.color};padding-bottom:10px;margin-bottom:16px;display:flex;gap:14px;align-items:center">
    ${lh.logoUrl ? `<img src="${escapeHtml(lh.logoUrl)}" alt="" style="width:64px;height:64px;object-fit:contain" />` : ""}
    <div><div style="font-size:22px;font-weight:800;color:${lh.color}">${escapeHtml(lh.name)}</div>
    ${contact ? `<div style="color:#444;font-size:13px;margin-top:2px">${contact}</div>` : ""}</div></header>`;
}

export function letterheadFooterHtml(lh: ResolvedLetterhead): string {
  if (!lh.footer) return "";
  return `<footer style="border-top:2px solid ${lh.color};margin-top:20px;padding-top:8px;color:#444;font-size:13px;text-align:center">${escapeHtml(lh.footer)}</footer>`;
}

// ------------------------------------------------------------------ templates

export type ReportKind = "progress" | "nutrition";

export type ReportSectionKey =
  | "goals"
  | "sessions"
  | "package"
  | "home_exercises"
  | "nutrition_goal"
  | "nutrition_plan"
  | "measurements"
  | "doctor_note";

export type ReportSectionConfig = {
  key: ReportSectionKey;
  visible: boolean;
  heading_ar?: string | null;
};

export const SECTION_LABEL_AR: Record<ReportSectionKey, string> = {
  goals: "أهداف خطة العلاج والتقدم",
  sessions: "الجلسات المنفذة",
  package: "رصيد الباقة",
  home_exercises: "التمارين المنزلية والالتزام",
  nutrition_goal: "هدف التغذية",
  nutrition_plan: "الخطة الأسبوعية",
  measurements: "القياسات والمتابعة",
  doctor_note: "ملحوظة الطبيب",
};

export const SECTIONS_BY_KIND: Record<ReportKind, ReportSectionKey[]> = {
  progress: ["goals", "sessions", "package", "home_exercises", "doctor_note"],
  nutrition: ["nutrition_goal", "nutrition_plan", "measurements", "doctor_note"],
};

/**
 * A saved report template. Deliberately has NO patient fields at all:
 * no patient_id, no measurements, no baseline/target, no balance. Patient
 * values exist only in a generated report at preview/print time.
 */
export type PatientReportTemplate = {
  id: string;
  tenant_id: string;
  branch_id: string;
  kind: ReportKind;
  name: string;
  title: string;
  intro_text: string | null;
  closing_text: string | null;
  sections: ReportSectionConfig[];
  is_active: boolean;
};

export function defaultSections(kind: ReportKind): ReportSectionConfig[] {
  return SECTIONS_BY_KIND[kind].map((key) => ({ key, visible: true, heading_ar: SECTION_LABEL_AR[key] }));
}

/** Starter templates: UI suggestions only, never seeded. The branch
 *  reviews/edits and saves its own copy before first use. */
export const STARTER_TEMPLATES: { kind: ReportKind; name: string; title: string; intro_text: string; closing_text: string }[] = [
  {
    kind: "progress",
    name: "تقرير تقدم علاج طبيعي",
    title: "تقرير تقدم العلاج الطبيعي",
    intro_text: "التقرير ده بيوضح أهداف خطة العلاج والقياسات المسجلة لحد تاريخه، ورصيد الجلسات المتبقي.",
    closing_text: "لو عندك أي استفسار عن الخطة أو الجلسات الجاية، تواصل مع العيادة.",
  },
  {
    kind: "nutrition",
    name: "ملخص خطة تغذية",
    title: "ملخص خطة التغذية",
    intro_text: "الملخص ده بيوضح هدف التغذية اللي حدده الطبيب والخطة الأسبوعية والقياسات المسجلة لحد تاريخه.",
    closing_text: "التزم بالخطة وراجع العيادة في الموعد المتفق عليه للمتابعة وتعديل الخطة عند الحاجة.",
  },
];

/** Normalise stored section jsonb: only known keys for the kind, in kind
 *  order, headings trimmed. Unknown/patient-shaped keys are dropped. */
export function normalizeSections(kind: ReportKind, raw: unknown): ReportSectionConfig[] {
  const list = Array.isArray(raw) ? raw : [];
  const byKey = new Map<string, any>();
  for (const item of list) {
    if (item && typeof item === "object" && typeof (item as any).key === "string") byKey.set((item as any).key, item);
  }
  return SECTIONS_BY_KIND[kind].map((key) => {
    const found = byKey.get(key);
    return {
      key,
      visible: found ? found.visible !== false : true,
      heading_ar: clean(found?.heading_ar) ?? SECTION_LABEL_AR[key],
    };
  });
}

/**
 * Whitelisted insert/update payload for a template. Anything else on the
 * input object — patient ids, measurements, balances — is dropped, so a
 * template row can never carry patient values even if a caller passes
 * them by mistake.
 */
export function buildTemplatePayload(input: Record<string, unknown> & {
  tenant_id: string;
  branch_id: string;
  kind: ReportKind;
  name: string;
  title: string;
  intro_text?: string | null;
  closing_text?: string | null;
  sections?: unknown;
  is_active?: boolean;
}): Record<string, unknown> {
  return {
    tenant_id: input.tenant_id,
    branch_id: input.branch_id,
    kind: input.kind,
    name: String(input.name ?? "").trim(),
    title: String(input.title ?? "").trim(),
    intro_text: clean(input.intro_text),
    closing_text: clean(input.closing_text),
    sections: normalizeSections(input.kind, input.sections ?? defaultSections(input.kind)),
    is_active: input.is_active !== false,
  };
}

export function validateTemplateInput(input: { name: string; title: string }): string | null {
  if (!input.name.trim()) return "name_required";
  if (!input.title.trim()) return "title_required";
  return null;
}

// ------------------------------------------------------------ report building

export type GeneratedReportSection = {
  key: ReportSectionKey;
  heading: string;
  lines: string[];
  /** Progress bars for goal lines (display percent clamped 0–100). */
  bars?: { label: string; percent: number }[];
};

export type GeneratedReport = {
  kind: ReportKind;
  title: string;
  patientName: string;
  generatedOn: string;
  intro: string | null;
  sections: GeneratedReportSection[];
  closing: string | null;
};

const KIND_LABEL_AR: Record<string, string> = { pain: "درجة الألم", rom: "المدى الحركي", strength: "قوة العضلات" };

function visibleSections(template: PatientReportTemplate | null, kind: ReportKind): ReportSectionConfig[] {
  const sections = template ? normalizeSections(kind, template.sections) : defaultSections(kind);
  return sections.filter((s) => s.visible);
}

export type TreatmentPlanLite = {
  id: string;
  patient_id: string;
  name_ar?: string | null;
  name_en?: string | null;
  total_sessions?: number | null;
  status?: string | null;
  start_date?: string | null;
};

export type TreatmentSessionLite = {
  id: string;
  treatment_plan_id: string;
  status: string;
  performed_at?: string | null;
  scheduled_date?: string | null;
};

/**
 * Progress report generated from the open patient's own rows only. Every
 * input list is re-scoped to patientId (and the chosen plan) here, so a
 * foreign patient's row can never leak into the printed report even if a
 * caller fetched too broadly. Missing data reads "غير مسجلة".
 */
export function buildProgressReport(input: {
  patientId: string;
  patientName: string;
  generatedOn: string;
  template: PatientReportTemplate | null;
  plan: TreatmentPlanLite | null;
  goals: TreatmentGoal[];
  measurements: GoalMeasurement[];
  sessions: TreatmentSessionLite[];
  packages: PatientSessionPackage[];
  consumptions: SessionPackageConsumption[];
  homeExercises: HomeExercise[];
  homeLogs: HomeExerciseLog[];
  doctorNote?: string;
}): GeneratedReport {
  const plan = input.plan && input.plan.patient_id === input.patientId ? input.plan : null;
  const goals = plan
    ? input.goals.filter((g) => g.patient_id === input.patientId && g.treatment_plan_id === plan.id)
    : [];
  const latest = latestMeasurementByGoal(
    input.measurements.filter((m) => goals.some((g) => g.id === m.goal_id)),
    null,
  );
  const sessions = plan ? input.sessions.filter((s) => s.treatment_plan_id === plan.id) : [];
  const packages = input.packages.filter((p) => p.patient_id === input.patientId && p.status !== "cancelled");
  const exercises = input.homeExercises.filter(
    (e) => e.patient_id === input.patientId && (!plan || e.treatment_plan_id === plan.id),
  );

  const sections: GeneratedReportSection[] = [];
  for (const cfg of visibleSections(input.template, "progress")) {
    const heading = cfg.heading_ar || SECTION_LABEL_AR[cfg.key];
    if (cfg.key === "goals") {
      if (!plan || goals.length === 0) {
        sections.push({ key: cfg.key, heading, lines: [`أهداف قابلة للقياس: ${NOT_RECORDED_AR}`] });
        continue;
      }
      const lines: string[] = [];
      const bars: { label: string; percent: number }[] = [];
      for (const goal of goals) {
        const label = clean(goal.label_ar) ?? clean(goal.label_en) ?? KIND_LABEL_AR[goal.kind] ?? goal.kind;
        const current = latest.get(goal.id);
        if (!current) {
          lines.push(`${label}: البداية ${goal.baseline_value}${goal.unit} ← الحالية ${NOT_RECORDED_AR} ← المستهدفة ${goal.target_value}${goal.unit} · التقدم ${NOT_RECORDED_AR}`);
          continue;
        }
        const pct = goalProgressPercent(goal.baseline_value, goal.target_value, current.value);
        lines.push(
          `${label}: البداية ${goal.baseline_value}${goal.unit} ← الحالية ${current.value}${goal.unit} (${current.measured_at.slice(0, 10)}) ← المستهدفة ${goal.target_value}${goal.unit} · التقدم ${pct}%`,
        );
        bars.push({ label, percent: Math.max(0, Math.min(100, pct)) });
      }
      sections.push({ key: cfg.key, heading, lines, bars });
    } else if (cfg.key === "sessions") {
      const done = sessions.filter((s) => s.status === "completed");
      const last = done
        .map((s) => (s.performed_at ?? s.scheduled_date ?? "").slice(0, 10))
        .filter(Boolean)
        .sort()
        .pop();
      const total = plan?.total_sessions ?? null;
      sections.push({
        key: cfg.key,
        heading,
        lines: [
          plan
            ? `جلسات منفذة: ${done.length}${total != null ? ` من ${total}` : ""} · آخر جلسة: ${last ?? NOT_RECORDED_AR}`
            : `خطة علاج: ${NOT_RECORDED_AR}`,
        ],
      });
    } else if (cfg.key === "package") {
      sections.push({
        key: cfg.key,
        heading,
        lines:
          packages.length === 0
            ? [`باقة جلسات: ${NOT_RECORDED_AR}`]
            : packages.map(
                (p) =>
                  `${packageDisplayName(p, "ar")}: متبقي ${packageRemaining(p, input.consumptions)} من ${p.total_sessions} جلسة · تنتهي ${p.expires_on}`,
              ),
      });
    } else if (cfg.key === "home_exercises") {
      sections.push({
        key: cfg.key,
        heading,
        lines:
          exercises.length === 0
            ? [`تمارين منزلية: ${NOT_RECORDED_AR}`]
            : exercises.map((e) => {
                const logs = input.homeLogs.filter((l) => l.prescription_id === e.id);
                const adherence = weeklyAdherence(e, logs, input.generatedOn);
                return `${e.name_ar}: الالتزام آخر 7 أيام ${adherence.percent == null ? NOT_RECORDED_AR : `${adherence.percent}%`}`;
              }),
      });
    } else if (cfg.key === "doctor_note") {
      const note = clean(input.doctorNote);
      if (note) sections.push({ key: cfg.key, heading, lines: [note] });
    }
  }

  return {
    kind: "progress",
    title: input.template?.title || STARTER_TEMPLATES[0].title,
    patientName: input.patientName,
    generatedOn: input.generatedOn,
    intro: clean(input.template?.intro_text),
    sections,
    closing: clean(input.template?.closing_text),
  };
}

const MEAL_LABEL_AR: Record<string, string> = { breakfast: "فطار", lunch: "غدا", dinner: "عشا", snack: "سناك" };

/** Nutrition summary from the doctor's plan/goal and measurements only. */
export function buildNutritionReport(input: {
  patientId: string;
  patientName: string;
  generatedOn: string;
  template: PatientReportTemplate | null;
  plan: NutritionPlan | null;
  planMeals: NutritionPlanMeal[];
  measurements: NutritionMeasurement[];
  doctorNote?: string;
}): GeneratedReport {
  const plan = input.plan && input.plan.patient_id === input.patientId ? input.plan : null;
  const meals = plan ? input.planMeals.filter((m) => m.plan_id === plan.id) : [];
  const measurements = input.measurements
    .filter((m) => m.patient_id === input.patientId)
    .sort((a, b) => a.measured_on.localeCompare(b.measured_on));

  const sections: GeneratedReportSection[] = [];
  for (const cfg of visibleSections(input.template, "nutrition")) {
    const heading = cfg.heading_ar || SECTION_LABEL_AR[cfg.key];
    if (cfg.key === "nutrition_goal") {
      sections.push({
        key: cfg.key,
        heading,
        lines: plan
          ? [`هدف الطبيب اليومي: ${plan.goal_kcal} سعرة · بروتين ${plan.goal_protein_g} جم · بداية الخطة ${plan.starts_on}`]
          : [`خطة تغذية: ${NOT_RECORDED_AR}`],
      });
    } else if (cfg.key === "nutrition_plan") {
      if (!plan || meals.length === 0) {
        sections.push({ key: cfg.key, heading, lines: [`وجبات الخطة الأسبوعية: ${NOT_RECORDED_AR}`] });
        continue;
      }
      const lines: string[] = [];
      for (let day = 1; day <= 7; day++) {
        const dayMeals = meals.filter((m) => m.day_index === day).sort((a, b) => a.sort_order - b.sort_order);
        if (dayMeals.length === 0) continue;
        const parts = dayMeals.map((m) => {
          const items = (m.items ?? []).map((i) => i.name).filter(Boolean).join("، ");
          return `${MEAL_LABEL_AR[m.slot] ?? m.slot}: ${m.name}${items ? ` (${items})` : ""}`;
        });
        lines.push(`اليوم ${day}: ${parts.join(" · ")}`);
      }
      sections.push({ key: cfg.key, heading, lines: lines.length ? lines : [`وجبات الخطة الأسبوعية: ${NOT_RECORDED_AR}`] });
    } else if (cfg.key === "measurements") {
      if (measurements.length === 0) {
        sections.push({ key: cfg.key, heading, lines: [`قياسات: ${NOT_RECORDED_AR}`] });
        continue;
      }
      const first = measurements[0];
      const last = measurements[measurements.length - 1];
      const lines = [
        `آخر قياس ${last.measured_on}: وزن ${last.weight_kg ?? NOT_RECORDED_AR}${last.weight_kg != null ? " كجم" : ""} · وسط ${last.waist_cm ?? NOT_RECORDED_AR}${last.waist_cm != null ? " سم" : ""} · نسبة دهون ${last.body_fat_pct ?? NOT_RECORDED_AR}${last.body_fat_pct != null ? "%" : ""}`,
      ];
      if (measurements.length > 1 && first.weight_kg != null && last.weight_kg != null) {
        const diff = Math.round((Number(last.weight_kg) - Number(first.weight_kg)) * 10) / 10;
        lines.push(`الوزن من ${first.measured_on} (${first.weight_kg} كجم) إلى ${last.measured_on} (${last.weight_kg} كجم): الفرق ${diff > 0 ? "+" : ""}${diff} كجم`);
      }
      sections.push({ key: cfg.key, heading, lines });
    } else if (cfg.key === "doctor_note") {
      const note = clean(input.doctorNote);
      if (note) sections.push({ key: cfg.key, heading, lines: [note] });
    }
  }

  return {
    kind: "nutrition",
    title: input.template?.title || STARTER_TEMPLATES[1].title,
    patientName: input.patientName,
    generatedOn: input.generatedOn,
    intro: clean(input.template?.intro_text),
    sections,
    closing: clean(input.template?.closing_text),
  };
}

/** Clean Arabic print document: letterhead + generated report + footer.
 *  Browser print only — this function sends nothing anywhere. */
export function printReportHtml(report: GeneratedReport, letterhead: ResolvedLetterhead): string {
  const sections = report.sections
    .map((s) => {
      const bars = (s.bars ?? [])
        .map(
          (b) =>
            `<div style="margin:6px 0"><div style="font-size:13px;color:#333">${escapeHtml(b.label)} — ${b.percent}%</div><div style="background:#e5e7eb;border-radius:999px;height:10px;overflow:hidden"><div style="background:${letterhead.color};height:10px;width:${b.percent}%"></div></div></div>`,
        )
        .join("");
      const lines = s.lines.map((l) => `<li>${escapeHtml(l)}</li>`).join("");
      return `<section><h3 style="color:${letterhead.color};border-bottom:1px solid #ddd;padding-bottom:4px;margin:18px 0 8px">${escapeHtml(s.heading)}</h3><ul style="margin:4px 0;padding-inline-start:20px;line-height:1.9">${lines}</ul>${bars}</section>`;
    })
    .join("");
  return `<!doctype html><html dir="rtl" lang="ar"><head><meta charset="utf-8"><title>${escapeHtml(report.title)}</title>
    <style>body{font-family:system-ui,Tahoma,sans-serif;padding:28px;color:#111}h1{font-size:21px;margin:0 0 6px}.meta{color:#444;font-size:14px}.intro{line-height:1.9}</style></head>
    <body>${letterheadHeaderHtml(letterhead)}
    <h1>${escapeHtml(report.title)}</h1>
    <p class="meta">المريض: ${escapeHtml(report.patientName)} · تاريخ التقرير: ${escapeHtml(report.generatedOn)}</p>
    ${report.intro ? `<p class="intro">${escapeHtml(report.intro)}</p>` : ""}
    ${sections}
    ${report.closing ? `<p class="intro">${escapeHtml(report.closing)}</p>` : ""}
    ${letterheadFooterHtml(letterhead)}
    </body></html>`;
}

// -------------------------------------------------------------------- loyalty

export type LoyaltyRules = {
  id: string;
  tenant_id: string;
  branch_id: string;
  points_per_package: number;
  points_per_referral: number;
  points_per_session: number;
  redeem_threshold_points: number;
  redemption_value_text: string | null;
  expiry_days: number | null;
  is_active: boolean;
};

export type LoyaltyEntryKind = "earn" | "redeem" | "reversal";
export type LoyaltySource = "package" | "referral" | "session" | "manual" | "redemption" | "reversal";

export type LoyaltyLedgerEntry = {
  id: string;
  tenant_id: string;
  branch_id: string;
  patient_id: string;
  kind: LoyaltyEntryKind;
  source: LoyaltySource;
  points_delta: number;
  reason: string;
  reference_text: string | null;
  related_patient_id: string | null;
  reverses_entry_id: string | null;
  created_by: string | null;
  created_at: string;
};

export const LOYALTY_SOURCE_LABEL_AR: Record<LoyaltySource, string> = {
  package: "شراء/تجديد باقة",
  referral: "إحالة مريض جديد",
  session: "جلسة منفذة",
  manual: "منح يدوي",
  redemption: "استبدال",
  reversal: "تراجع",
};

/** Defensive tenant/branch/patient scoping for rows read in the UI. */
export function scopeReportRows<T extends { tenant_id: string; branch_id: string; patient_id?: string }>(
  rows: T[],
  scope: { tenantId?: string | null; branchId?: string | null; patientId?: string | null },
): T[] {
  return rows.filter(
    (r) =>
      (!scope.tenantId || r.tenant_id === scope.tenantId) &&
      (!scope.branchId || r.branch_id === scope.branchId) &&
      (!scope.patientId || r.patient_id === scope.patientId),
  );
}

/** Balance for one patient at one branch = sum of ledger deltas. */
export function loyaltyBalance(
  entries: LoyaltyLedgerEntry[],
  scope: { tenantId?: string | null; branchId?: string | null; patientId: string },
): number {
  return scopeReportRows(entries, scope).reduce((sum, e) => sum + (Number(e.points_delta) || 0), 0);
}

/** Points the branch rules suggest for a source. Suggestion only — staff
 *  confirm the actual grant manually; nothing is awarded automatically. */
export function suggestedPoints(rules: LoyaltyRules | null, source: LoyaltySource): number {
  if (!rules || rules.is_active === false) return 0;
  if (source === "package") return Math.max(0, rules.points_per_package || 0);
  if (source === "referral") return Math.max(0, rules.points_per_referral || 0);
  if (source === "session") return Math.max(0, rules.points_per_session || 0);
  return 0;
}

export function validateLoyaltyEntry(input: {
  kind: LoyaltyEntryKind;
  source: LoyaltySource;
  points: number;
  reason: string;
  balance: number;
}): string | null {
  if (!Number.isInteger(input.points) || input.points <= 0 || input.points > 100_000) return "points_invalid";
  if (input.reason.trim().length < 3) return "reason_required";
  if (input.kind === "earn" && input.source === "redemption") return "source_invalid";
  if (input.kind === "redeem" && input.points > input.balance) return "insufficient_balance";
  return null;
}

/**
 * Apply a delta to a balance, refusing to go negative. Mirrors the
 * database trigger so the rule is unit-tested, not only described in SQL.
 */
export function applyLoyaltyDelta(balance: number, delta: number): { ok: true; balance: number } | { ok: false; error: "insufficient_balance" } {
  const next = balance + delta;
  if (next < 0) return { ok: false, error: "insufficient_balance" };
  return { ok: true, balance: next };
}

/** Display-only alert: balance reached the branch redemption threshold. */
export function isRedeemable(balance: number, rules: LoyaltyRules | null): boolean {
  if (!rules || rules.is_active === false) return false;
  return rules.redeem_threshold_points > 0 && balance >= rules.redeem_threshold_points;
}

/**
 * Points earned long ago that are near/past the branch's optional expiry
 * window. Display only: points are NEVER removed automatically (no silent
 * expiry) — staff decide, and any removal is a documented manual entry.
 */
export function expiringPoints(
  entries: LoyaltyLedgerEntry[],
  rules: LoyaltyRules | null,
  today: string,
  scope: { tenantId?: string | null; branchId?: string | null; patientId: string },
): number {
  if (!rules?.expiry_days || rules.expiry_days <= 0) return 0;
  const todayMs = Date.parse(`${today.slice(0, 10)}T12:00:00Z`);
  if (Number.isNaN(todayMs)) return 0;
  const reversedIds = new Set(entries.map((e) => e.reverses_entry_id).filter(Boolean));
  return scopeReportRows(entries, scope)
    .filter((e) => e.kind === "earn" && !reversedIds.has(e.id))
    .filter((e) => {
      const ageDays = Math.floor((todayMs - Date.parse(e.created_at)) / 86_400_000);
      return ageDays >= (rules.expiry_days as number) - 30;
    })
    .reduce((sum, e) => sum + Math.max(0, e.points_delta), 0);
}

export function validateLoyaltyRulesInput(input: {
  pointsPerPackage: number;
  pointsPerReferral: number;
  pointsPerSession: number;
  redeemThreshold: number;
  expiryDays: number | null;
}): string | null {
  const ints = [input.pointsPerPackage, input.pointsPerReferral, input.pointsPerSession, input.redeemThreshold];
  if (ints.some((n) => !Number.isInteger(n) || n < 0 || n > 100_000)) return "points_invalid";
  if (input.expiryDays != null && (!Number.isInteger(input.expiryDays) || input.expiryDays < 30 || input.expiryDays > 3650))
    return "expiry_invalid";
  return null;
}

// ------------------------------------------------------------- missing tables

const REPORT_DESIGNER_TABLES = [
  "branch_letterheads",
  "patient_report_templates",
  "patient_report_generations",
  "loyalty_rules",
  "loyalty_ledger",
];

/** True when this phase's migration has not been applied yet. */
export function isMissingReportDesignerError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const e = error as { code?: string; message?: string };
  if (e.code === "42P01" || e.code === "42703" || e.code === "42883") return true;
  if (e.code === "PGRST202" || e.code === "PGRST205") return true;
  const message = String(e.message ?? "").toLowerCase();
  return (
    REPORT_DESIGNER_TABLES.some((t) => message.includes(t)) &&
    (message.includes("does not exist") || message.includes("schema cache") || message.includes("could not find"))
  );
}
