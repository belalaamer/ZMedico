import { describe, expect, it } from "vitest";
import {
  applyLoyaltyDelta,
  buildNutritionReport,
  buildProgressReport,
  buildTemplatePayload,
  defaultSections,
  expiringPoints,
  isMissingReportDesignerError,
  isRedeemable,
  letterheadHeaderHtml,
  loyaltyBalance,
  normalizeSections,
  printReportHtml,
  resolveLetterhead,
  scopeReportRows,
  suggestedPoints,
  validateLetterheadInput,
  validateLoyaltyEntry,
  validateLoyaltyRulesInput,
  type BranchLetterhead,
  type LoyaltyLedgerEntry,
  type LoyaltyRules,
  type PatientReportTemplate,
} from "./reportDesigner";

// Synthetic data only — no real patient rows anywhere in this file.
const TENANT = "tenant-a";
const BRANCH = "branch-a";
const PATIENT = "patient-a";

const letterhead: BranchLetterhead = {
  id: "lh-1", tenant_id: TENANT, branch_id: BRANCH,
  display_name_ar: "عيادة الاختبار", display_name_en: "Test Clinic",
  logo_url: null, address_ar: "شارع الاختبار", address_en: null,
  phone: "01000000000", whatsapp: null, email: null,
  primary_color: "#123abc", footer_ar: "شكراً لزيارتكم", footer_en: null,
  is_active: true,
};

const template: PatientReportTemplate = {
  id: "tpl-1", tenant_id: TENANT, branch_id: BRANCH, kind: "progress",
  name: "قالب العيادة", title: "تقرير تقدم", intro_text: "مقدمة ثابتة",
  closing_text: "خاتمة ثابتة", sections: defaultSections("progress"), is_active: true,
};

const rules: LoyaltyRules = {
  id: "rules-1", tenant_id: TENANT, branch_id: BRANCH,
  points_per_package: 100, points_per_referral: 50, points_per_session: 5,
  redeem_threshold_points: 200, redemption_value_text: "200 نقطة = جلسة",
  expiry_days: 365, is_active: true,
};

function entry(partial: Partial<LoyaltyLedgerEntry>): LoyaltyLedgerEntry {
  return {
    id: "e-1", tenant_id: TENANT, branch_id: BRANCH, patient_id: PATIENT,
    kind: "earn", source: "package", points_delta: 100,
    reason: "شراء باقة", reference_text: null, related_patient_id: null,
    reverses_entry_id: null, created_by: "staff-1",
    created_at: "2026-12-01T10:00:00Z", ...partial,
  };
}

describe("template carries no patient values", () => {
  it("payload whitelist drops patient-shaped fields", () => {
    const payload = buildTemplatePayload({
      tenant_id: TENANT, branch_id: BRANCH, kind: "progress",
      name: "قالب", title: "عنوان",
      // Smuggled patient values must never survive into a saved template.
      patient_id: PATIENT, baseline_value: 8, target_value: 2,
      measurement_value: 5, balance: 3, pain_limit: 4,
    } as any);
    expect(Object.keys(payload).sort()).toEqual(
      ["branch_id", "closing_text", "intro_text", "is_active", "kind", "name", "sections", "tenant_id", "title"].sort(),
    );
    expect(JSON.stringify(payload)).not.toContain(PATIENT);
  });

  it("section normalisation drops unknown keys and keeps kind order", () => {
    const sections = normalizeSections("progress", [
      { key: "package", visible: false, heading_ar: "الباقة" },
      { key: "patient_values", visible: true },
      { key: "goals", visible: true },
    ]);
    expect(sections.map((s) => s.key)).toEqual(["goals", "sessions", "package", "home_exercises", "doctor_note"]);
    expect(sections.find((s) => s.key === "package")?.visible).toBe(false);
  });
});

describe("letterhead resolution and fallback", () => {
  it("prefers the branch letterhead", () => {
    const resolved = resolveLetterhead({ letterhead, clinicProfile: { clinic_name_ar: "اسم قديم" }, branch: { name_ar: "فرع" } });
    expect(resolved.name).toBe("عيادة الاختبار");
    expect(resolved.color).toBe("#123abc");
    expect(resolved.source).toBe("letterhead");
  });

  it("falls back to clinic_profile, then branch, then a neutral default", () => {
    expect(resolveLetterhead({ letterhead: null, clinicProfile: { clinic_name_ar: "من الملف", phone: "0111" }, branch: { name_ar: "فرع" } }).source)
      .toBe("clinic_profile");
    const branchOnly = resolveLetterhead({ letterhead: null, clinicProfile: null, branch: { name_ar: "اسم الفرع", phone: "0122" } });
    expect(branchOnly).toMatchObject({ name: "اسم الفرع", phone: "0122", source: "branch" });
    expect(resolveLetterhead({}).name).toBe("العيادة");
  });

  it("inactive letterhead and invalid colour degrade safely", () => {
    const resolved = resolveLetterhead({
      letterhead: { ...letterhead, is_active: false },
      clinicProfile: { clinic_name_ar: "من الملف" },
    });
    expect(resolved.name).toBe("من الملف");
    expect(resolveLetterhead({ letterhead: { ...letterhead, primary_color: "red;evil" } }).color).toBe("#0f766e");
  });

  it("validates letterhead input and escapes print HTML", () => {
    expect(validateLetterheadInput({ displayNameAr: "", displayNameEn: "", primaryColor: "", logoUrl: "" })).toBe("name_required");
    expect(validateLetterheadInput({ displayNameAr: "عيادة", displayNameEn: "", primaryColor: "blue", logoUrl: "" })).toBe("color_invalid");
    expect(validateLetterheadInput({ displayNameAr: "عيادة", displayNameEn: "", primaryColor: "#123abc", logoUrl: "javascript:alert(1)" })).toBe("logo_invalid");
    const html = letterheadHeaderHtml(resolveLetterhead({ letterhead: { ...letterhead, display_name_ar: "<script>x</script>" } }));
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
  });
});

describe("progress report generation", () => {
  const plan = { id: "plan-1", patient_id: PATIENT, name_ar: "خطة", total_sessions: 12, status: "active", start_date: "2026-11-01" };
  const goals: any[] = [
    { id: "g-1", tenant_id: TENANT, branch_id: BRANCH, treatment_plan_id: "plan-1", patient_id: PATIENT, kind: "pain", label_ar: "ألم الضهر", label_en: null, unit: "/10", baseline_value: 8, target_value: 2, target_date: null, status: "active", created_at: "", updated_at: "" },
    { id: "g-2", tenant_id: TENANT, branch_id: BRANCH, treatment_plan_id: "plan-1", patient_id: PATIENT, kind: "rom", label_ar: "ثني الركبة", label_en: null, unit: "°", baseline_value: 45, target_value: 90, target_date: null, status: "active", created_at: "", updated_at: "" },
    // Another patient's goal must never leak into this report.
    { id: "g-foreign", tenant_id: TENANT, branch_id: BRANCH, treatment_plan_id: "plan-1", patient_id: "patient-b", kind: "pain", label_ar: "هدف مريض تاني", label_en: null, unit: "/10", baseline_value: 9, target_value: 1, target_date: null, status: "active", created_at: "", updated_at: "" },
  ];
  const measurements: any[] = [
    { id: "m-1", tenant_id: TENANT, goal_id: "g-1", treatment_session_id: null, measured_at: "2026-12-10", value: 5, note: null, created_at: "" },
  ];

  it("shows baseline → current → target with progress percent, own patient only", () => {
    const report = buildProgressReport({
      patientId: PATIENT, patientName: "مريض اختبار", generatedOn: "2026-12-15",
      template, plan, goals, measurements,
      sessions: [
        { id: "s-1", treatment_plan_id: "plan-1", status: "completed", performed_at: "2026-12-01" },
        { id: "s-2", treatment_plan_id: "plan-1", status: "completed", performed_at: "2026-12-08" },
        { id: "s-3", treatment_plan_id: "plan-1", status: "pending", performed_at: null },
      ],
      packages: [{
        id: "pkg-1", tenant_id: TENANT, branch_id: BRANCH, patient_id: PATIENT, definition_id: "def-1",
        treatment_plan_id: "plan-1", invoice_id: null, name_ar: "باقة 12", name_en: null,
        total_sessions: 12, price: 0, starts_on: "2026-11-01", expires_on: "2027-02-01", status: "active",
      }],
      consumptions: [{ id: "c-1", patient_package_id: "pkg-1", appointment_id: null, treatment_session_id: null, kind: "consumption", delta: -2, reason: null, reversed_at: null, created_at: "" }],
      homeExercises: [], homeLogs: [], doctorNote: "استمر على التمارين",
    });
    const text = JSON.stringify(report);
    expect(text).toContain("ألم الضهر: البداية 8/10 ← الحالية 5/10");
    expect(text).toContain("التقدم 50%");
    expect(text).toContain("جلسات منفذة: 2 من 12");
    expect(text).toContain("متبقي 10 من 12 جلسة");
    expect(text).toContain("استمر على التمارين");
    expect(text).not.toContain("هدف مريض تاني");
    // Goal without a measurement reads "not recorded", never invented.
    expect(text).toContain("ثني الركبة: البداية 45° ← الحالية غير مسجلة");
    expect(report.sections.find((s) => s.key === "goals")?.bars).toEqual([{ label: "ألم الضهر", percent: 50 }]);
  });

  it("hidden template sections stay hidden and missing plan reads not recorded", () => {
    const hidden: PatientReportTemplate = {
      ...template,
      sections: defaultSections("progress").map((s) => (s.key === "package" ? { ...s, visible: false } : s)),
    };
    const report = buildProgressReport({
      patientId: PATIENT, patientName: "مريض", generatedOn: "2026-12-15", template: hidden,
      plan: null, goals: [], measurements: [], sessions: [], packages: [], consumptions: [],
      homeExercises: [], homeLogs: [],
    });
    expect(report.sections.map((s) => s.key)).not.toContain("package");
    expect(JSON.stringify(report)).toContain("غير مسجلة");
  });

  it("print HTML is RTL Arabic with letterhead and escaped values", () => {
    const report = buildProgressReport({
      patientId: PATIENT, patientName: "<b>مريض</b>", generatedOn: "2026-12-15", template,
      plan, goals, measurements, sessions: [], packages: [], consumptions: [], homeExercises: [], homeLogs: [],
    });
    const html = printReportHtml(report, resolveLetterhead({ letterhead }));
    expect(html).toContain('dir="rtl"');
    expect(html).toContain("عيادة الاختبار");
    expect(html).toContain("شكراً لزيارتكم");
    expect(html).not.toContain("<b>مريض</b>");
  });
});

describe("nutrition summary generation", () => {
  it("shows doctor goal, weekly plan and measurement change", () => {
    const plan: any = {
      id: "np-1", tenant_id: TENANT, branch_id: BRANCH, patient_id: PATIENT, title: null,
      starts_on: "2026-12-01", goal_kcal: 1800, goal_protein_g: 120, calculator: null,
      medication_name: null, medication_dose: null, show_calories: true, status: "active", notes: null, created_at: "",
    };
    const report = buildNutritionReport({
      patientId: PATIENT, patientName: "مريض اختبار", generatedOn: "2026-12-15",
      template: null, plan,
      planMeals: [{
        id: "pm-1", tenant_id: TENANT, branch_id: BRANCH, plan_id: "np-1", day_index: 1, slot: "breakfast",
        name: "فطار خفيف", items: [{ name: "بيض", serving_label: null, quantity: 2, grams: 100, kcal: 140, protein_g: 12, carbs_g: 1, fat_g: 10 }],
        alternatives: [], sort_order: 1,
      }],
      measurements: [
        { id: "nm-1", tenant_id: TENANT, branch_id: BRANCH, patient_id: PATIENT, plan_id: "np-1", measured_on: "2026-12-01", weight_kg: 90, waist_cm: 100, chest_cm: null, hips_cm: null, arm_cm: null, thigh_cm: null, body_fat_pct: null, notes: null },
        { id: "nm-2", tenant_id: TENANT, branch_id: BRANCH, patient_id: PATIENT, plan_id: "np-1", measured_on: "2026-12-15", weight_kg: 87.5, waist_cm: 96, chest_cm: null, hips_cm: null, arm_cm: null, thigh_cm: null, body_fat_pct: 28, notes: null },
        // Foreign measurement excluded.
        { id: "nm-3", tenant_id: TENANT, branch_id: BRANCH, patient_id: "patient-b", plan_id: null, measured_on: "2026-12-15", weight_kg: 50, waist_cm: 60, chest_cm: null, hips_cm: null, arm_cm: null, thigh_cm: null, body_fat_pct: null, notes: null },
      ],
    });
    const text = JSON.stringify(report);
    expect(text).toContain("1800 سعرة");
    expect(text).toContain("فطار: فطار خفيف (بيض)");
    expect(text).toContain("الفرق -2.5 كجم");
    expect(text).not.toContain("50 كجم");
  });

  it("missing nutrition data reads not recorded", () => {
    const report = buildNutritionReport({
      patientId: PATIENT, patientName: "مريض", generatedOn: "2026-12-15",
      template: null, plan: null, planMeals: [], measurements: [],
    });
    expect(JSON.stringify(report)).toContain("غير مسجلة");
  });
});

describe("loyalty points", () => {
  it("balance sums only the scoped patient/branch/tenant rows", () => {
    const entries = [
      entry({ id: "e-1", points_delta: 100 }),
      entry({ id: "e-2", kind: "redeem", source: "redemption", points_delta: -30, reason: "استبدال جزئي" }),
      entry({ id: "e-3", patient_id: "patient-b", points_delta: 500 }),
      entry({ id: "e-4", branch_id: "branch-b", points_delta: 500 }),
      entry({ id: "e-5", tenant_id: "tenant-b", points_delta: 500 }),
    ];
    expect(loyaltyBalance(entries, { tenantId: TENANT, branchId: BRANCH, patientId: PATIENT })).toBe(70);
    expect(scopeReportRows(entries, { tenantId: TENANT, branchId: BRANCH, patientId: PATIENT })).toHaveLength(2);
  });

  it("earn/redeem validation: documented reason, no negative balance", () => {
    expect(validateLoyaltyEntry({ kind: "earn", source: "package", points: 100, reason: "شراء باقة 12 جلسة", balance: 0 })).toBeNull();
    expect(validateLoyaltyEntry({ kind: "earn", source: "referral", points: 50, reason: "", balance: 0 })).toBe("reason_required");
    expect(validateLoyaltyEntry({ kind: "redeem", source: "redemption", points: 200, reason: "استبدال جلسة", balance: 150 })).toBe("insufficient_balance");
    expect(validateLoyaltyEntry({ kind: "redeem", source: "redemption", points: 150, reason: "استبدال جلسة", balance: 150 })).toBeNull();
    expect(applyLoyaltyDelta(150, -200)).toEqual({ ok: false, error: "insufficient_balance" });
    expect(applyLoyaltyDelta(150, -150)).toEqual({ ok: true, balance: 0 });
  });

  it("branch rules suggest points; redeemable and expiry are display-only", () => {
    expect(suggestedPoints(rules, "package")).toBe(100);
    expect(suggestedPoints(rules, "referral")).toBe(50);
    expect(suggestedPoints(rules, "session")).toBe(5);
    expect(suggestedPoints(null, "package")).toBe(0);
    expect(isRedeemable(200, rules)).toBe(true);
    expect(isRedeemable(199, rules)).toBe(false);
    const old = entry({ id: "e-old", points_delta: 80, created_at: "2025-12-20T10:00:00Z" });
    // Near the 365-day window: warned about, but balance is unchanged.
    expect(expiringPoints([old], rules, "2026-12-15", { tenantId: TENANT, branchId: BRANCH, patientId: PATIENT })).toBe(80);
    expect(loyaltyBalance([old], { tenantId: TENANT, branchId: BRANCH, patientId: PATIENT })).toBe(80);
    expect(validateLoyaltyRulesInput({ pointsPerPackage: -1, pointsPerReferral: 0, pointsPerSession: 0, redeemThreshold: 0, expiryDays: null })).toBe("points_invalid");
    expect(validateLoyaltyRulesInput({ pointsPerPackage: 100, pointsPerReferral: 50, pointsPerSession: 5, redeemThreshold: 200, expiryDays: 10 })).toBe("expiry_invalid");
  });
});

describe("missing tables degrade safely", () => {
  it("recognises pre-migration errors for the new tables only", () => {
    expect(isMissingReportDesignerError({ code: "42P01", message: "relation does not exist" })).toBe(true);
    expect(isMissingReportDesignerError({ code: "PGRST205", message: "Could not find the table 'public.loyalty_ledger' in the schema cache" })).toBe(true);
    expect(isMissingReportDesignerError({ code: "42501", message: "permission denied" })).toBe(false);
    expect(isMissingReportDesignerError(null)).toBe(false);
  });
});
