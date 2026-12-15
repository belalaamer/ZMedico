import { useCallback, useEffect, useMemo, useState } from "react";
import { AlertTriangle, Apple, Calculator, Copy, Plus, Printer, Ruler, ShoppingBasket, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Can } from "@/components/Can";
import { useBranch } from "@/contexts/BranchContext";
import { useI18n } from "@/contexts/I18nContext";
import { supabase } from "@/integrations/supabase/client";
import { formatDate } from "@/lib/format";
import { localDateOnly } from "@/lib/localDate";
import {
  ACTIVITY_LABEL,
  MEAL_TYPES,
  MEAL_TYPE_LABEL,
  foodDisplayName,
  goalDeviation,
  isMissingNutritionError,
  mealDisplayName,
  planDayTotals,
  planMealTotals,
  planWarnings,
  scopeNutritionRows,
  shoppingList,
  snapshotMealItems,
  suggestNeeds,
  validateCalculatorInputs,
  validateMeasurementInput,
  validatePlanGoal,
  type ActivityLevel,
  type CalculatorInputs,
  type MealType,
  type MedicalHistoryLite,
  type NutritionDayTemplate,
  type NutritionDayTemplateMeal,
  type NutritionFood,
  type NutritionMeal,
  type NutritionMealItem,
  type NutritionMeasurement,
  type NutritionPlan,
  type NutritionPlanMeal,
  type PlanItemSnapshot,
} from "@/lib/nutrition";
import {
  letterheadFooterHtml,
  letterheadHeaderHtml,
  resolveLetterhead,
  type ResolvedLetterhead,
} from "@/lib/reportDesigner";

// Nutrition in the patient file: needs calculator (suggestion only — the
// doctor confirms the goal himself, saving is impossible without it),
// weekly plan builder from the library with alternatives, day totals vs
// the doctor goal, shopping list, Arabic print, and weight/measurement
// follow-up. Saved plans are frozen snapshots; library edits never
// rewrite them. Warnings (allergy/conditions/weight-loss medication)
// are display-only. Nothing is sent anywhere. Degrades to a "not set
// up yet" note while the migration is not applied.

type DraftMeal = { slot: MealType; name: string; items: PlanItemSnapshot[]; alternatives: PlanItemSnapshot[] };

const DAY_LABEL = ["اليوم 1", "اليوم 2", "اليوم 3", "اليوم 4", "اليوم 5", "اليوم 6", "اليوم 7"];
const DAY_LABEL_EN = ["Day 1", "Day 2", "Day 3", "Day 4", "Day 5", "Day 6", "Day 7"];

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] as string));
}

export default function PatientNutrition({ patientId, patientName }: { patientId: string; patientName?: string }) {
  const { lang } = useI18n();
  const ar = lang === "ar";
  const { currentBranchId, subscription } = useBranch();
  const tenantId = (subscription as any)?.tenant_id ?? null;
  const [notSetUp, setNotSetUp] = useState(false);
  const [loading, setLoading] = useState(true);
  const [history, setHistory] = useState<MedicalHistoryLite | null>(null);
  const [foods, setFoods] = useState<NutritionFood[]>([]);
  const [meals, setMeals] = useState<NutritionMeal[]>([]);
  const [mealItems, setMealItems] = useState<NutritionMealItem[]>([]);
  const [dayTemplates, setDayTemplates] = useState<NutritionDayTemplate[]>([]);
  const [dayTemplateMeals, setDayTemplateMeals] = useState<NutritionDayTemplateMeal[]>([]);
  const [plans, setPlans] = useState<NutritionPlan[]>([]);
  const [planMeals, setPlanMeals] = useState<NutritionPlanMeal[]>([]);
  const [measurements, setMeasurements] = useState<NutritionMeasurement[]>([]);
  const [openPlanId, setOpenPlanId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // Calculator + doctor goal (goal starts EMPTY on purpose: a suggestion
  // is never silently promoted to a goal).
  const [calc, setCalc] = useState({ sex: "male" as "male" | "female", age: "", weight: "", height: "", activity: "moderate" as ActivityLevel });
  const [goalKcal, setGoalKcal] = useState("");
  const [goalProtein, setGoalProtein] = useState("");
  const [planTitle, setPlanTitle] = useState("");
  const [startsOn, setStartsOn] = useState(localDateOnly());
  const [medicationName, setMedicationName] = useState("");
  const [medicationDose, setMedicationDose] = useState("");
  const [showCalories, setShowCalories] = useState(true);
  const [draft, setDraft] = useState<Record<number, DraftMeal[]>>({});
  const [chosenFoods, setChosenFoods] = useState<NutritionFood[]>([]);
  const [pickDay, setPickDay] = useState("1");
  const [pickMealId, setPickMealId] = useState("");
  const [pickDayTemplateId, setPickDayTemplateId] = useState("");
  const [freeMeal, setFreeMeal] = useState({ name: "", slot: "lunch" as MealType, kcal: "", protein: "" });

  const [measureForm, setMeasureForm] = useState({ measured_on: localDateOnly(), weight_kg: "", waist_cm: "", chest_cm: "", hips_cm: "", arm_cm: "", thigh_cm: "", body_fat_pct: "" });
  // Branch letterhead for the print, resolved with a safe fallback chain
  // (letterhead → clinic_profile → branch). A missing letterhead table
  // simply leaves the print exactly as it was before this phase.
  const [printLetterhead, setPrintLetterhead] = useState<ResolvedLetterhead | null>(null);

  const load = useCallback(async () => {
    if (!currentBranchId) { setLoading(false); return; }
    setLoading(true);
    const branch = (table: string) => (supabase as any).from(table).select("*").eq("branch_id", currentBranchId);
    const [hist, f, m, mi, dt, dtm, pl, ms] = await Promise.all([
      supabase.from("medical_history").select("has_allergies, allergies_ar, allergies_en, has_diabetes, has_hypertension, has_heart_disease, has_bleeding_disorder").eq("patient_id", patientId).maybeSingle(),
      branch("nutrition_foods"), branch("nutrition_meals"), branch("nutrition_meal_items"),
      branch("nutrition_day_templates"), branch("nutrition_day_template_meals"),
      (supabase as any).from("nutrition_plans").select("*").eq("patient_id", patientId).eq("branch_id", currentBranchId).order("starts_on", { ascending: false }),
      (supabase as any).from("nutrition_measurements").select("*").eq("patient_id", patientId).eq("branch_id", currentBranchId).order("measured_on", { ascending: false }),
    ]);
    const firstError = [f, m, mi, dt, dtm, pl, ms].find((r) => r.error)?.error;
    if (firstError) {
      if (isMissingNutritionError(firstError)) setNotSetUp(true);
      else toast.error(ar ? "تعذر تحميل التغذية" : "Could not load nutrition");
      setLoading(false);
      return;
    }
    setNotSetUp(false);
    setHistory((hist.data as MedicalHistoryLite) ?? null);
    // Letterhead is best-effort: any failure keeps the previous print.
    try {
      const [lh, cp, br] = await Promise.all([
        (supabase as any).from("branch_letterheads").select("*").eq("branch_id", currentBranchId).maybeSingle(),
        supabase.from("clinic_profile").select("clinic_name_ar,clinic_name_en,logo_url,address_ar,address_en,phone,social_whatsapp,email,tagline_ar,tagline_en").eq("branch_id", currentBranchId).maybeSingle(),
        supabase.from("branches").select("name_ar,name_en,address,phone,email").eq("id", currentBranchId).maybeSingle(),
      ]);
      setPrintLetterhead(resolveLetterhead({
        letterhead: lh.error ? null : lh.data ?? null,
        clinicProfile: cp.data ?? null,
        branch: br.data ?? null,
      }));
    } catch {
      setPrintLetterhead(null);
    }
    const scope = { tenantId, branchId: currentBranchId };
    setFoods(scopeNutritionRows(f.data ?? [], scope));
    setMeals(scopeNutritionRows(m.data ?? [], scope));
    setMealItems(scopeNutritionRows(mi.data ?? [], scope));
    setDayTemplates(scopeNutritionRows(dt.data ?? [], scope));
    setDayTemplateMeals(scopeNutritionRows(dtm.data ?? [], scope));
    const scopedPlans = scopeNutritionRows((pl.data ?? []) as NutritionPlan[], { ...scope, patientId });
    setPlans(scopedPlans);
    setMeasurements(scopeNutritionRows(ms.data ?? [], { ...scope, patientId }));
    if (scopedPlans.length > 0) {
      const { data } = await (supabase as any).from("nutrition_plan_meals").select("*").in("plan_id", scopedPlans.map((p: NutritionPlan) => p.id));
      setPlanMeals(scopeNutritionRows(data ?? [], scope));
    } else setPlanMeals([]);
    setLoading(false);
  }, [currentBranchId, tenantId, patientId, ar]);

  useEffect(() => { void load(); }, [load]);

  const foodsById = useMemo(() => new Map(foods.map((f) => [f.id, f])), [foods]);
  const mealsById = useMemo(() => new Map(meals.map((m) => [m.id, m])), [meals]);

  const calcInputs: CalculatorInputs | null = useMemo(() => {
    const input = { sex: calc.sex, age_years: Number(calc.age), weight_kg: Number(calc.weight), height_cm: Number(calc.height), activity: calc.activity };
    return validateCalculatorInputs(input) ? null : input;
  }, [calc]);
  const suggestion = calcInputs ? suggestNeeds(calcInputs) : null;

  const draftMealsAsPlan = (dayIndex: number): NutritionPlanMeal[] =>
    (draft[dayIndex] ?? []).map((m, i) => ({
      id: `draft-${dayIndex}-${i}`, tenant_id: tenantId ?? "", branch_id: currentBranchId ?? "", plan_id: "draft", day_index: dayIndex, slot: m.slot,
      name: m.name, items: m.items, alternatives: m.alternatives, sort_order: i + 1,
    }));

  const warnings = planWarnings({
    history, chosenFoods, medicationName, medicationDose,
    dayProteinG: planDayTotals(draftMealsAsPlan(1), 1).protein_g || null,
    goalProteinG: Number(goalProtein) || null,
  });

  const snapshotLibraryMeal = (mealId: string): DraftMeal | null => {
    const meal = mealsById.get(mealId);
    if (!meal) return null;
    const items = mealItems.filter((i) => i.meal_id === mealId);
    const { lines } = snapshotMealItems(items, foodsById, ar ? "ar" : "en");
    setChosenFoods((prev) => {
      const ids = new Set(prev.map((f) => f.id));
      const added = items.map((i) => (i.food_id ? foodsById.get(i.food_id) : undefined)).filter((f): f is NutritionFood => !!f && !ids.has(f.id));
      return [...prev, ...added];
    });
    return { slot: meal.meal_type, name: mealDisplayName(meal, ar ? "ar" : "en"), items: lines, alternatives: [] };
  };

  const addLibraryMeal = () => {
    const dm = snapshotLibraryMeal(pickMealId);
    if (!dm) { toast.error(ar ? "اختار وجبة من المكتبة" : "Pick a library meal"); return; }
    const day = Number(pickDay);
    setDraft((prev) => ({ ...prev, [day]: [...(prev[day] ?? []), dm] }));
  };

  const addDayTemplate = () => {
    const day = Number(pickDay);
    const rows = dayTemplateMeals.filter((x) => x.day_template_id === pickDayTemplateId).sort((a, b) => a.sort_order - b.sort_order);
    if (rows.length === 0) { toast.error(ar ? "اختار يوم جاهز" : "Pick a ready day"); return; }
    const added = rows.map((r) => {
      const dm = snapshotLibraryMeal(r.meal_id);
      return dm ? { ...dm, slot: r.slot } : null;
    }).filter((x): x is DraftMeal => !!x);
    setDraft((prev) => ({ ...prev, [day]: [...(prev[day] ?? []), ...added] }));
  };

  const addFreeMeal = () => {
    if (!freeMeal.name.trim()) { toast.error(ar ? "اسم الوجبة مطلوب" : "Meal name is required"); return; }
    const day = Number(pickDay);
    const line: PlanItemSnapshot = {
      name: freeMeal.name.trim(), serving_label: null, quantity: 1, grams: 0,
      kcal: Number(freeMeal.kcal) || 0, protein_g: Number(freeMeal.protein) || 0, carbs_g: 0, fat_g: 0,
    };
    setDraft((prev) => ({ ...prev, [day]: [...(prev[day] ?? []), { slot: freeMeal.slot, name: freeMeal.name.trim(), items: [line], alternatives: [] }] }));
    setFreeMeal({ name: "", slot: "lunch", kcal: "", protein: "" });
  };

  const addAlternative = (dayIndex: number, mealIndex: number) => {
    const dm = snapshotLibraryMeal(pickMealId);
    if (!dm) { toast.error(ar ? "اختار وجبة البديل من المكتبة الأول" : "Pick the alternative meal first"); return; }
    setDraft((prev) => ({
      ...prev,
      [dayIndex]: (prev[dayIndex] ?? []).map((m, i) => i === mealIndex ? { ...m, alternatives: [...m.alternatives, ...dm.items] } : m),
    }));
  };

  const savePlan = async (copyOf?: NutritionPlan) => {
    const goalError = copyOf ? null : validatePlanGoal(goalKcal, goalProtein);
    if (goalError) {
      toast.error(ar ? "هدف السعرات والبروتين لازم الطبيب يدخله ويؤكده بنفسه قبل الحفظ" : "The doctor must enter and confirm the calorie/protein goal before saving");
      return;
    }
    const sourceMeals: { day_index: number; slot: MealType; name: string; items: PlanItemSnapshot[]; alternatives: PlanItemSnapshot[] }[] = copyOf
      ? planMeals.filter((m) => m.plan_id === copyOf.id).map((m) => ({ day_index: m.day_index, slot: m.slot, name: m.name, items: m.items, alternatives: m.alternatives }))
      : Object.entries(draft).flatMap(([day, list]) => list.map((m) => ({ day_index: Number(day), slot: m.slot, name: m.name, items: m.items, alternatives: m.alternatives })));
    if (sourceMeals.length === 0) { toast.error(ar ? "ضيف وجبة واحدة على الأقل للخطة" : "Add at least one meal to the plan"); return; }
    setSaving(true);
    const { data: plan, error } = await (supabase as any).from("nutrition_plans").insert({
      tenant_id: tenantId, branch_id: currentBranchId, patient_id: patientId,
      title: copyOf ? copyOf.title : planTitle.trim() || null,
      starts_on: copyOf ? localDateOnly() : startsOn,
      goal_kcal: copyOf ? copyOf.goal_kcal : Number(goalKcal),
      goal_protein_g: copyOf ? copyOf.goal_protein_g : Number(goalProtein),
      calculator: copyOf ? copyOf.calculator : calcInputs,
      medication_name: copyOf ? copyOf.medication_name : medicationName.trim() || null,
      medication_dose: copyOf ? copyOf.medication_dose : medicationDose.trim() || null,
      show_calories: copyOf ? copyOf.show_calories : showCalories,
    }).select("id").single();
    if (error || !plan) { setSaving(false); toast.error(ar ? "تعذر حفظ الخطة" : "Could not save the plan"); return; }
    const { error: mealsError } = await (supabase as any).from("nutrition_plan_meals").insert(
      sourceMeals.map((m, idx) => ({
        tenant_id: tenantId, branch_id: currentBranchId, plan_id: plan.id,
        day_index: m.day_index, slot: m.slot, name: m.name, items: m.items, alternatives: m.alternatives, sort_order: idx + 1,
      })),
    );
    if (mealsError) {
      await (supabase as any).from("nutrition_plans").delete().eq("id", plan.id);
      setSaving(false);
      toast.error(ar ? "تعذر حفظ وجبات الخطة — ما اتحفظتش خطة ناقصة" : "Plan meals failed — no partial plan was saved");
      return;
    }
    setSaving(false);
    setDraft({}); setChosenFoods([]);
    toast.success(ar ? "اتحفظت الخطة الأسبوعية" : "Weekly plan saved");
    void load();
  };

  const archivePlan = async (plan: NutritionPlan) => {
    const { error } = await (supabase as any).from("nutrition_plans")
      .update({ status: plan.status === "active" ? "archived" : "active", updated_at: new Date().toISOString() }).eq("id", plan.id);
    if (error) { toast.error(ar ? "تعذر التحديث" : "Could not update"); return; }
    void load();
  };

  const printPlan = (plan: NutritionPlan) => {
    const rows = planMeals.filter((m) => m.plan_id === plan.id).sort((a, b) => a.day_index - b.day_index || a.sort_order - b.sort_order);
    const dayHtml = [1, 2, 3, 4, 5, 6, 7].map((day) => {
      const dayRows = rows.filter((m) => m.day_index === day);
      if (dayRows.length === 0) return "";
      const totals = planDayTotals(rows, day);
      const mealsHtml = dayRows.map((m) => {
        const lines = m.items.map((l) =>
          `<li>${escapeHtml(l.name)}${l.serving_label ? ` (${escapeHtml(l.serving_label)}${l.quantity !== 1 ? ` × ${l.quantity}` : ""})` : ""}${plan.show_calories ? ` — ${l.kcal} سعرة · بروتين ${l.protein_g}جم` : ""}</li>`).join("");
        const alts = m.alternatives.length
          ? `<div class="alt">بدائل: ${m.alternatives.map((l) => escapeHtml(l.name)).join("، ")}</div>` : "";
        return `<div class="meal"><h4>${MEAL_TYPE_LABEL[m.slot].ar}: ${escapeHtml(m.name)}</h4><ul>${lines}</ul>${alts}</div>`;
      }).join("");
      return `<section><h3>${DAY_LABEL[day - 1]}${plan.show_calories ? ` — ${totals.kcal} سعرة · بروتين ${totals.protein_g}جم` : ""}</h3>${mealsHtml}</section>`;
    }).join("");
    const shopping = shoppingList(rows).map((s) => `<li>${escapeHtml(s.name)} — ${s.servings} حصة${s.grams ? ` (${s.grams} جم)` : ""}</li>`).join("");
    const win = window.open("", "_blank");
    if (!win) { toast.error(ar ? "المتصفح منع نافذة الطباعة" : "Popup blocked"); return; }
    win.document.write(`<!doctype html><html dir="rtl" lang="ar"><head><meta charset="utf-8"><title>خطة تغذية</title>
      <style>body{font-family:system-ui,sans-serif;padding:24px;color:#111}h1{font-size:20px}h3{margin:18px 0 6px;border-bottom:2px solid #333;padding-bottom:4px}h4{margin:10px 0 4px}ul{margin:4px 0;padding-inline-start:20px}.alt{color:#555;font-size:13px}.meta{color:#444}</style></head>
      <body>${printLetterhead ? letterheadHeaderHtml(printLetterhead) : ""}<h1>خطة تغذية أسبوعية${plan.title ? ` — ${escapeHtml(plan.title)}` : ""}</h1>
      <p class="meta">${patientName ? `المريض: ${escapeHtml(patientName)} · ` : ""}بداية الخطة: ${escapeHtml(plan.starts_on)}${plan.show_calories ? ` · الهدف اليومي: ${plan.goal_kcal} سعرة · بروتين ${plan.goal_protein_g}جم` : ""}</p>
      ${dayHtml}<section><h3>قائمة التسوق</h3><ul>${shopping}</ul></section>${printLetterhead ? letterheadFooterHtml(printLetterhead) : ""}</body></html>`);
    win.document.close();
    win.focus();
    win.print();
  };

  const saveMeasurement = async () => {
    const num = (v: string) => (v.trim() === "" ? null : Number(v));
    const input = {
      weight_kg: num(measureForm.weight_kg), waist_cm: num(measureForm.waist_cm), chest_cm: num(measureForm.chest_cm),
      hips_cm: num(measureForm.hips_cm), arm_cm: num(measureForm.arm_cm), thigh_cm: num(measureForm.thigh_cm),
      body_fat_pct: num(measureForm.body_fat_pct),
    };
    if (validateMeasurementInput(input)) { toast.error(ar ? "دخل قياس واحد على الأقل بقيم صحيحة" : "Enter at least one valid measurement"); return; }
    setSaving(true);
    const { error } = await (supabase as any).from("nutrition_measurements").insert({
      tenant_id: tenantId, branch_id: currentBranchId, patient_id: patientId,
      plan_id: plans.find((p) => p.status === "active")?.id ?? null,
      measured_on: measureForm.measured_on, ...input,
    });
    setSaving(false);
    if (error) { toast.error(ar ? "تعذر حفظ القياس" : "Could not save the measurement"); return; }
    setMeasureForm({ measured_on: localDateOnly(), weight_kg: "", waist_cm: "", chest_cm: "", hips_cm: "", arm_cm: "", thigh_cm: "", body_fat_pct: "" });
    toast.success(ar ? "اتحفظ القياس" : "Measurement saved");
    void load();
  };

  if (notSetUp) {
    return (
      <Card className="p-6 text-center space-y-2">
        <Apple className="mx-auto h-8 w-8 text-muted-foreground" />
        <p className="font-medium">{ar ? "التغذية لسه ما اتفعّلتش" : "Nutrition is not set up yet"}</p>
        <p className="text-sm text-muted-foreground">
          {ar ? "هتشتغل بعد تنفيذ تحديث قاعدة البيانات الخاص بها. باقي ملف المريض شغال عادي." : "It will work after its database update is applied. The rest of the patient file keeps working."}
        </p>
      </Card>
    );
  }
  if (loading) return <p className="text-sm text-muted-foreground">{ar ? "جارٍ التحميل…" : "Loading…"}</p>;

  const weightPoints = [...measurements].filter((m) => m.weight_kg != null).sort((a, b) => a.measured_on.localeCompare(b.measured_on));
  const weightPath = (() => {
    if (weightPoints.length < 2) return null;
    const values = weightPoints.map((m) => Number(m.weight_kg));
    const min = Math.min(...values), max = Math.max(...values), span = max - min || 1;
    return values.map((v, i) => `${(i / (values.length - 1)) * 260},${36 - ((v - min) / span) * 30}`).join(" ");
  })();

  return (
    <div className="space-y-4">
      {warnings.length > 0 && (
        <Card className="p-3 border-amber-500/50 space-y-1">
          {warnings.map((w, i) => (
            <p key={i} className="text-sm flex items-center gap-2"><AlertTriangle className="h-4 w-4 text-amber-600 shrink-0" />{ar ? w.text_ar : w.text_en}</p>
          ))}
          <p className="text-xs text-muted-foreground">{ar ? "تحذيرات عرض فقط — القرار للطبيب، ومفيش منع قسري ولا توصية دوائية." : "Display-only warnings — the doctor decides; no hard block, no drug recommendation."}</p>
        </Card>
      )}

      <Card className="p-4 space-y-3">
        <h3 className="font-bold flex items-center gap-2"><Calculator className="h-5 w-5" />{ar ? "حاسبة الاحتياج وهدف الطبيب" : "Needs calculator & doctor goal"}</h3>
        <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
          <div><Label>{ar ? "الجنس" : "Sex"}</Label>
            <Select value={calc.sex} onValueChange={(v) => setCalc({ ...calc, sex: v as "male" | "female" })}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="male">{ar ? "ذكر" : "Male"}</SelectItem><SelectItem value="female">{ar ? "أنثى" : "Female"}</SelectItem></SelectContent>
            </Select></div>
          <div><Label>{ar ? "العمر" : "Age"}</Label><Input type="number" value={calc.age} onChange={(e) => setCalc({ ...calc, age: e.target.value })} /></div>
          <div><Label>{ar ? "الوزن (كجم)" : "Weight (kg)"}</Label><Input type="number" value={calc.weight} onChange={(e) => setCalc({ ...calc, weight: e.target.value })} /></div>
          <div><Label>{ar ? "الطول (سم)" : "Height (cm)"}</Label><Input type="number" value={calc.height} onChange={(e) => setCalc({ ...calc, height: e.target.value })} /></div>
          <div><Label>{ar ? "النشاط" : "Activity"}</Label>
            <Select value={calc.activity} onValueChange={(v) => setCalc({ ...calc, activity: v as ActivityLevel })}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>{(Object.keys(ACTIVITY_LABEL) as ActivityLevel[]).map((a) => <SelectItem key={a} value={a}>{ACTIVITY_LABEL[a][ar ? "ar" : "en"]}</SelectItem>)}</SelectContent>
            </Select></div>
        </div>
        {suggestion && (
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span className="text-muted-foreground">
              {ar ? `اقتراح الحاسبة: أيض أساسي ${suggestion.bmr_kcal} · احتياج يومي ${suggestion.tdee_kcal} سعرة · بروتين مقترح ${suggestion.protein_g}جم` : `Suggestion: BMR ${suggestion.bmr_kcal} · TDEE ${suggestion.tdee_kcal} kcal · protein ${suggestion.protein_g}g`}
            </span>
            <Button size="sm" variant="outline" onClick={() => { setGoalKcal(String(suggestion.deficit_kcal)); setGoalProtein(String(suggestion.protein_g)); }}>
              {ar ? `عجز ${suggestion.deficit_kcal}` : `Deficit ${suggestion.deficit_kcal}`}
            </Button>
            <Button size="sm" variant="outline" onClick={() => { setGoalKcal(String(suggestion.maintenance_kcal)); setGoalProtein(String(suggestion.protein_g)); }}>
              {ar ? `ثبات ${suggestion.maintenance_kcal}` : `Maintenance ${suggestion.maintenance_kcal}`}
            </Button>
            <Button size="sm" variant="outline" onClick={() => { setGoalKcal(String(suggestion.surplus_kcal)); setGoalProtein(String(suggestion.protein_g)); }}>
              {ar ? `زيادة ${suggestion.surplus_kcal}` : `Surplus ${suggestion.surplus_kcal}`}
            </Button>
          </div>
        )}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          <div><Label>{ar ? "هدف السعرات (الطبيب يؤكد)" : "Calorie goal (doctor confirms)"}</Label>
            <Input type="number" value={goalKcal} onChange={(e) => setGoalKcal(e.target.value)} placeholder={ar ? "يدخله الطبيب" : "Doctor-entered"} /></div>
          <div><Label>{ar ? "هدف البروتين جم (الطبيب يؤكد)" : "Protein goal g (doctor confirms)"}</Label>
            <Input type="number" value={goalProtein} onChange={(e) => setGoalProtein(e.target.value)} placeholder={ar ? "يدخله الطبيب" : "Doctor-entered"} /></div>
          <div><Label>{ar ? "عنوان الخطة" : "Plan title"}</Label><Input value={planTitle} onChange={(e) => setPlanTitle(e.target.value)} /></div>
          <div><Label>{ar ? "بداية الخطة" : "Starts on"}</Label><Input type="date" value={startsOn} onChange={(e) => setStartsOn(e.target.value)} /></div>
          <div><Label>{ar ? "دواء إنقاص وزن (اختياري)" : "Weight-loss medication (optional)"}</Label><Input value={medicationName} onChange={(e) => setMedicationName(e.target.value)} placeholder={ar ? "يكتبه الطبيب" : "Doctor-typed"} /></div>
          <div><Label>{ar ? "الجرعة (اختياري)" : "Dose (optional)"}</Label><Input value={medicationDose} onChange={(e) => setMedicationDose(e.target.value)} placeholder={ar ? "يكتبه الطبيب" : "Doctor-typed"} /></div>
          <label className="flex items-center gap-2 text-sm pt-6">
            <Checkbox checked={showCalories} onCheckedChange={(v) => setShowCalories(v === true)} />
            {ar ? "إظهار السعرات في نسخة المريض" : "Show calories on patient copy"}
          </label>
        </div>
        <p className="text-xs text-muted-foreground">
          {ar ? "الحاسبة تقترح بس — الخطة ما تتحفظش إلا بهدف يدخله الطبيب ويؤكده بنفسه." : "The calculator only suggests — a plan cannot save without a doctor-entered, confirmed goal."}
        </p>
      </Card>

      <Card className="p-4 space-y-3">
        <h3 className="font-bold flex items-center gap-2"><Apple className="h-5 w-5" />{ar ? "بناء الخطة الأسبوعية" : "Build the weekly plan"}</h3>
        <div className="flex flex-wrap gap-2 items-end">
          <div><Label>{ar ? "اليوم" : "Day"}</Label>
            <Select value={pickDay} onValueChange={setPickDay}>
              <SelectTrigger className="w-32"><SelectValue /></SelectTrigger>
              <SelectContent>{[1, 2, 3, 4, 5, 6, 7].map((d) => <SelectItem key={d} value={String(d)}>{ar ? DAY_LABEL[d - 1] : DAY_LABEL_EN[d - 1]}</SelectItem>)}</SelectContent>
            </Select></div>
          <div className="min-w-52"><Label>{ar ? "وجبة من المكتبة" : "Library meal"}</Label>
            <Select value={pickMealId} onValueChange={setPickMealId}>
              <SelectTrigger><SelectValue placeholder={ar ? "اختار وجبة" : "Pick a meal"} /></SelectTrigger>
              <SelectContent>{meals.filter((m) => m.is_active).map((m) => <SelectItem key={m.id} value={m.id}>{mealDisplayName(m, ar ? "ar" : "en")} · {MEAL_TYPE_LABEL[m.meal_type][ar ? "ar" : "en"]}</SelectItem>)}</SelectContent>
            </Select></div>
          <Can permission="medical_records.edit"><Button variant="outline" onClick={addLibraryMeal}><Plus className="h-4 w-4 me-1" />{ar ? "ضيف الوجبة" : "Add meal"}</Button></Can>
          <div className="min-w-52"><Label>{ar ? "يوم جاهز" : "Ready day"}</Label>
            <Select value={pickDayTemplateId} onValueChange={setPickDayTemplateId}>
              <SelectTrigger><SelectValue placeholder={ar ? "اختار يوم" : "Pick a day"} /></SelectTrigger>
              <SelectContent>{dayTemplates.filter((d) => d.is_active).map((d) => <SelectItem key={d.id} value={d.id}>{mealDisplayName(d, ar ? "ar" : "en")}</SelectItem>)}</SelectContent>
            </Select></div>
          <Can permission="medical_records.edit"><Button variant="outline" onClick={addDayTemplate}><Plus className="h-4 w-4 me-1" />{ar ? "ضيف اليوم" : "Add day"}</Button></Can>
        </div>
        <div className="flex flex-wrap gap-2 items-end">
          <div className="min-w-44"><Label>{ar ? "وجبة حرة" : "Free meal"}</Label><Input value={freeMeal.name} onChange={(e) => setFreeMeal({ ...freeMeal, name: e.target.value })} /></div>
          <div><Label>{ar ? "النوع" : "Type"}</Label>
            <Select value={freeMeal.slot} onValueChange={(v) => setFreeMeal({ ...freeMeal, slot: v as MealType })}>
              <SelectTrigger className="w-32"><SelectValue /></SelectTrigger>
              <SelectContent>{MEAL_TYPES.map((t) => <SelectItem key={t} value={t}>{MEAL_TYPE_LABEL[t][ar ? "ar" : "en"]}</SelectItem>)}</SelectContent>
            </Select></div>
          <div className="w-28"><Label>{ar ? "سعرات" : "Calories"}</Label><Input type="number" value={freeMeal.kcal} onChange={(e) => setFreeMeal({ ...freeMeal, kcal: e.target.value })} /></div>
          <div className="w-28"><Label>{ar ? "بروتين جم" : "Protein g"}</Label><Input type="number" value={freeMeal.protein} onChange={(e) => setFreeMeal({ ...freeMeal, protein: e.target.value })} /></div>
          <Can permission="medical_records.edit"><Button variant="outline" onClick={addFreeMeal}><Plus className="h-4 w-4 me-1" />{ar ? "ضيف" : "Add"}</Button></Can>
        </div>

        {[1, 2, 3, 4, 5, 6, 7].map((day) => {
          const list = draft[day] ?? [];
          if (list.length === 0) return null;
          const totals = planDayTotals(draftMealsAsPlan(day), day);
          const deviation = Number(goalKcal) ? goalDeviation(totals.kcal, Number(goalKcal)) : "ok";
          return (
            <div key={day} className="border rounded-md p-3 space-y-2">
              <p className="font-medium">
                {ar ? DAY_LABEL[day - 1] : DAY_LABEL_EN[day - 1]} · {totals.kcal} {ar ? "سعرة" : "kcal"} · {ar ? "بروتين" : "P"} {totals.protein_g}g
                {Number(goalKcal) > 0 && <span className="text-muted-foreground"> / {ar ? "الهدف" : "goal"} {goalKcal}</span>}
                {deviation !== "ok" && <Badge variant="outline" className="ms-2">{deviation === "over" ? (ar ? "أعلى من الهدف بفرق كبير" : "Well over goal") : (ar ? "أقل من الهدف بفرق كبير" : "Well under goal")}</Badge>}
              </p>
              {list.map((m, idx) => (
                <div key={idx} className="flex items-start justify-between gap-2 text-sm">
                  <div>
                    <span className="font-medium">{MEAL_TYPE_LABEL[m.slot][ar ? "ar" : "en"]}: {m.name}</span>
                    <span className="text-muted-foreground"> — {m.items.map((l) => l.name).join("، ")}</span>
                    {m.alternatives.length > 0 && <span className="text-muted-foreground"> · {ar ? "بدائل" : "Alternatives"}: {m.alternatives.map((l) => l.name).join("، ")}</span>}
                  </div>
                  <Can permission="medical_records.edit">
                    <div className="flex gap-1 shrink-0">
                      <Button size="sm" variant="ghost" onClick={() => addAlternative(day, idx)}>{ar ? "بديل" : "Alternative"}</Button>
                      <Button size="icon" variant="ghost" onClick={() => setDraft((prev) => ({ ...prev, [day]: (prev[day] ?? []).filter((_, i) => i !== idx) }))}>
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </div>
                  </Can>
                </div>
              ))}
            </div>
          );
        })}
        <Can permission="medical_records.edit">
          <Button disabled={saving} onClick={() => void savePlan()}>{ar ? "حفظ الخطة الأسبوعية" : "Save weekly plan"}</Button>
        </Can>
      </Card>

      <Card className="p-4 space-y-3">
        <h3 className="font-bold">{ar ? "خطط محفوظة" : "Saved plans"}</h3>
        {plans.length === 0 && <p className="text-sm text-muted-foreground">{ar ? "لسه مفيش خطط تغذية للمريض ده." : "No nutrition plans for this patient yet."}</p>}
        {plans.map((plan) => {
          const rows = planMeals.filter((m) => m.plan_id === plan.id);
          const open = openPlanId === plan.id;
          return (
            <div key={plan.id} className={`border rounded-md p-3 space-y-2 ${plan.status === "archived" ? "opacity-60" : ""}`}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="font-medium">
                  {plan.title || (ar ? "خطة تغذية أسبوعية" : "Weekly nutrition plan")} · {formatDate(plan.starts_on, lang)}
                  <span className="text-muted-foreground"> · {ar ? "الهدف" : "Goal"} {plan.goal_kcal} {ar ? "سعرة" : "kcal"} / {ar ? "بروتين" : "P"} {plan.goal_protein_g}g</span>
                  {plan.medication_name && <Badge variant="outline" className="ms-2">{plan.medication_name}{plan.medication_dose ? ` ${plan.medication_dose}` : ""}</Badge>}
                  {plan.status === "archived" && <Badge variant="outline" className="ms-2">{ar ? "مؤرشفة" : "Archived"}</Badge>}
                </p>
                <div className="flex gap-1">
                  <Button size="sm" variant="ghost" onClick={() => setOpenPlanId(open ? null : plan.id)}>{open ? (ar ? "إخفاء" : "Hide") : (ar ? "عرض" : "View")}</Button>
                  <Button size="sm" variant="ghost" onClick={() => printPlan(plan)}><Printer className="h-4 w-4 me-1" />{ar ? "طباعة" : "Print"}</Button>
                  <Can permission="medical_records.edit">
                    <Button size="sm" variant="ghost" disabled={saving} onClick={() => void savePlan(plan)}><Copy className="h-4 w-4 me-1" />{ar ? "نسخ لأسبوع جديد" : "Copy to new week"}</Button>
                    <Button size="sm" variant="ghost" onClick={() => void archivePlan(plan)}>{plan.status === "active" ? (ar ? "أرشفة" : "Archive") : (ar ? "استعادة" : "Restore")}</Button>
                  </Can>
                </div>
              </div>
              {open && (
                <div className="space-y-2 text-sm">
                  {[1, 2, 3, 4, 5, 6, 7].map((day) => {
                    const dayRows = rows.filter((m) => m.day_index === day);
                    if (dayRows.length === 0) return null;
                    const totals = planDayTotals(rows, day);
                    return (
                      <div key={day}>
                        <p className="font-medium">{ar ? DAY_LABEL[day - 1] : DAY_LABEL_EN[day - 1]} · {totals.kcal} {ar ? "سعرة" : "kcal"} · {ar ? "بروتين" : "P"} {totals.protein_g}g</p>
                        {dayRows.map((m) => (
                          <p key={m.id} className="text-muted-foreground">
                            {MEAL_TYPE_LABEL[m.slot][ar ? "ar" : "en"]}: {m.name} ({planMealTotals(m).kcal} {ar ? "سعرة" : "kcal"}) — {m.items.map((l) => l.name).join("، ")}
                            {m.alternatives.length > 0 ? ` · ${ar ? "بدائل" : "Alternatives"}: ${m.alternatives.map((l) => l.name).join("، ")}` : ""}
                          </p>
                        ))}
                      </div>
                    );
                  })}
                  <p className="flex items-center gap-2 pt-1"><ShoppingBasket className="h-4 w-4" />
                    <span>{ar ? "قائمة التسوق" : "Shopping list"}: {shoppingList(rows).map((s) => `${s.name} ×${s.servings}`).join(" · ")}</span>
                  </p>
                </div>
              )}
            </div>
          );
        })}
      </Card>

      <Card className="p-4 space-y-3">
        <h3 className="font-bold flex items-center gap-2"><Ruler className="h-5 w-5" />{ar ? "متابعة الوزن والقياسات" : "Weight & measurements"}</h3>
        {weightPath && (
          <svg viewBox="0 0 260 42" className="w-full max-w-md h-16" role="img" aria-label={ar ? "اتجاه الوزن" : "Weight trend"}>
            <polyline points={weightPath} fill="none" stroke="currentColor" strokeWidth="2" className="text-primary" />
          </svg>
        )}
        <Can permission="medical_records.edit">
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            <div><Label>{ar ? "التاريخ" : "Date"}</Label><Input type="date" value={measureForm.measured_on} onChange={(e) => setMeasureForm({ ...measureForm, measured_on: e.target.value })} /></div>
            <div><Label>{ar ? "الوزن (كجم)" : "Weight (kg)"}</Label><Input type="number" value={measureForm.weight_kg} onChange={(e) => setMeasureForm({ ...measureForm, weight_kg: e.target.value })} /></div>
            <div><Label>{ar ? "الوسط (سم)" : "Waist (cm)"}</Label><Input type="number" value={measureForm.waist_cm} onChange={(e) => setMeasureForm({ ...measureForm, waist_cm: e.target.value })} /></div>
            <div><Label>{ar ? "الصدر (سم)" : "Chest (cm)"}</Label><Input type="number" value={measureForm.chest_cm} onChange={(e) => setMeasureForm({ ...measureForm, chest_cm: e.target.value })} /></div>
            <div><Label>{ar ? "الأرداف (سم)" : "Hips (cm)"}</Label><Input type="number" value={measureForm.hips_cm} onChange={(e) => setMeasureForm({ ...measureForm, hips_cm: e.target.value })} /></div>
            <div><Label>{ar ? "الذراع (سم)" : "Arm (cm)"}</Label><Input type="number" value={measureForm.arm_cm} onChange={(e) => setMeasureForm({ ...measureForm, arm_cm: e.target.value })} /></div>
            <div><Label>{ar ? "الفخذ (سم)" : "Thigh (cm)"}</Label><Input type="number" value={measureForm.thigh_cm} onChange={(e) => setMeasureForm({ ...measureForm, thigh_cm: e.target.value })} /></div>
            <div><Label>{ar ? "نسبة الدهون %" : "Body fat %"}</Label><Input type="number" value={measureForm.body_fat_pct} onChange={(e) => setMeasureForm({ ...measureForm, body_fat_pct: e.target.value })} /></div>
          </div>
          <Button disabled={saving} onClick={() => void saveMeasurement()}>{ar ? "حفظ القياس" : "Save measurement"}</Button>
        </Can>
        <div className="space-y-1 text-sm">
          {measurements.map((m) => (
            <p key={m.id} className="text-muted-foreground">
              {formatDate(m.measured_on, lang)}
              {m.weight_kg != null && ` · ${ar ? "وزن" : "Weight"} ${m.weight_kg} ${ar ? "كجم" : "kg"}`}
              {m.waist_cm != null && ` · ${ar ? "وسط" : "Waist"} ${m.waist_cm} ${ar ? "سم" : "cm"}`}
              {m.chest_cm != null && ` · ${ar ? "صدر" : "Chest"} ${m.chest_cm}`}
              {m.hips_cm != null && ` · ${ar ? "أرداف" : "Hips"} ${m.hips_cm}`}
              {m.arm_cm != null && ` · ${ar ? "ذراع" : "Arm"} ${m.arm_cm}`}
              {m.thigh_cm != null && ` · ${ar ? "فخذ" : "Thigh"} ${m.thigh_cm}`}
              {m.body_fat_pct != null && ` · ${ar ? "دهون" : "Fat"} ${m.body_fat_pct}%`}
            </p>
          ))}
          {measurements.length === 0 && <p className="text-muted-foreground">{ar ? "لسه مفيش قياسات مسجلة." : "No measurements recorded yet."}</p>}
        </div>
      </Card>
    </div>
  );
}
