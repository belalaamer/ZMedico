// Nutrition library: foods / meals / day templates, a needs calculator
// that only SUGGESTS, weekly patient plans frozen as snapshots, and
// weight/measurement follow-up.
//
// Discovery (current schema, verified in code before building):
// - There is no nutrition module at all: no foods, meals, plans, weight
//   or measurement tables. This phase builds it from scratch, additively.
// - Allergies and conditions already live in medical_history
//   (has_allergies, allergies_ar/en, has_diabetes, has_hypertension,
//   has_heart_disease, has_bleeding_disorder); plan warnings are built
//   on top of those fields, never duplicated into a second record.
//
// Safety rules implemented here and in the migration:
// - No automatic prescription: the calculator proposes calories/protein,
//   the doctor edits and confirms the goal himself. A plan cannot be
//   saved without a doctor-entered goal (goal columns are NOT NULL with
//   clinical ranges in the database; validatePlanGoal mirrors them).
// - Allergy / condition / weight-loss-injection warnings are display
//   only: they never block the doctor and never recommend a drug or a
//   dose. The medication name/dose on a plan is free text the doctor
//   types; the system suggests nothing.
// - A saved plan is a snapshot: plan meals store resolved item names and
//   macros as JSON at creation time, so editing or archiving library
//   foods/meals/days can never rewrite a patient's saved plan.
// - Starter foods/meals are suggestions shown in the UI only; nothing is
//   seeded automatically. The doctor reviews, edits and saves the
//   clinic's own copy before first use (same pattern as plan templates).
// - Nothing is sent anywhere: printing/PDF is the browser print of the
//   plan only. No WhatsApp, no external message in this phase.

export type NutritionFood = {
  id: string;
  tenant_id: string;
  branch_id: string;
  name_ar: string | null;
  name_en: string | null;
  serving_label_ar: string | null;
  serving_label_en: string | null;
  grams: number;
  kcal: number;
  protein_g: number;
  carbs_g: number;
  fat_g: number;
  allergens: string | null;
  is_active: boolean;
};

export type NutritionMealItem = {
  id: string;
  tenant_id: string;
  branch_id: string;
  meal_id: string;
  food_id: string | null;
  quantity: number; // servings of the food
  sort_order: number;
};

export type NutritionMeal = {
  id: string;
  tenant_id: string;
  branch_id: string;
  name_ar: string | null;
  name_en: string | null;
  meal_type: MealType;
  notes: string | null;
  is_active: boolean;
};

export type MealType = "breakfast" | "lunch" | "dinner" | "snack";

export const MEAL_TYPES: MealType[] = ["breakfast", "lunch", "dinner", "snack"];

export const MEAL_TYPE_LABEL: Record<MealType, { ar: string; en: string }> = {
  breakfast: { ar: "فطار", en: "Breakfast" },
  lunch: { ar: "غدا", en: "Lunch" },
  dinner: { ar: "عشا", en: "Dinner" },
  snack: { ar: "سناك", en: "Snack" },
};

export type NutritionDayTemplate = {
  id: string;
  tenant_id: string;
  branch_id: string;
  name_ar: string | null;
  name_en: string | null;
  is_active: boolean;
};

export type NutritionDayTemplateMeal = {
  id: string;
  tenant_id: string;
  branch_id: string;
  day_template_id: string;
  meal_id: string;
  slot: MealType;
  sort_order: number;
};

/** One frozen line inside a saved plan meal (snapshot, never re-resolved). */
export type PlanItemSnapshot = {
  name: string;
  serving_label: string | null;
  quantity: number;
  grams: number;
  kcal: number;
  protein_g: number;
  carbs_g: number;
  fat_g: number;
};

export type NutritionPlan = {
  id: string;
  tenant_id: string;
  branch_id: string;
  patient_id: string;
  title: string | null;
  starts_on: string; // YYYY-MM-DD
  goal_kcal: number;
  goal_protein_g: number;
  calculator: CalculatorInputs | null;
  medication_name: string | null;
  medication_dose: string | null;
  show_calories: boolean;
  status: "active" | "archived";
  notes: string | null;
  created_at: string;
};

export type NutritionPlanMeal = {
  id: string;
  tenant_id: string;
  branch_id: string;
  plan_id: string;
  day_index: number; // 1..7
  slot: MealType;
  name: string;
  items: PlanItemSnapshot[];
  alternatives: PlanItemSnapshot[];
  sort_order: number;
};

export type NutritionMeasurement = {
  id: string;
  tenant_id: string;
  branch_id: string;
  patient_id: string;
  plan_id: string | null;
  measured_on: string; // YYYY-MM-DD
  weight_kg: number | null;
  waist_cm: number | null;
  chest_cm: number | null;
  hips_cm: number | null;
  arm_cm: number | null;
  thigh_cm: number | null;
  body_fat_pct: number | null;
  notes: string | null;
};

export type Macros = { kcal: number; protein_g: number; carbs_g: number; fat_g: number };

export const ZERO_MACROS: Macros = { kcal: 0, protein_g: 0, carbs_g: 0, fat_g: 0 };

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

export function sumMacros(parts: Macros[]): Macros {
  const total = parts.reduce(
    (acc, p) => ({
      kcal: acc.kcal + (Number(p.kcal) || 0),
      protein_g: acc.protein_g + (Number(p.protein_g) || 0),
      carbs_g: acc.carbs_g + (Number(p.carbs_g) || 0),
      fat_g: acc.fat_g + (Number(p.fat_g) || 0),
    }),
    { ...ZERO_MACROS },
  );
  return {
    kcal: Math.round(total.kcal),
    protein_g: round1(total.protein_g),
    carbs_g: round1(total.carbs_g),
    fat_g: round1(total.fat_g),
  };
}

/** Macros of `quantity` servings of a food. */
export function foodMacros(food: Pick<NutritionFood, "kcal" | "protein_g" | "carbs_g" | "fat_g">, quantity: number): Macros {
  const q = Number(quantity) || 0;
  return {
    kcal: (Number(food.kcal) || 0) * q,
    protein_g: (Number(food.protein_g) || 0) * q,
    carbs_g: (Number(food.carbs_g) || 0) * q,
    fat_g: (Number(food.fat_g) || 0) * q,
  };
}

/** Resolve a library meal to frozen snapshot lines + totals. */
export function snapshotMealItems(
  items: NutritionMealItem[],
  foodsById: Map<string, NutritionFood>,
  lang: "ar" | "en",
): { lines: PlanItemSnapshot[]; totals: Macros } {
  const lines: PlanItemSnapshot[] = [];
  for (const item of [...items].sort((a, b) => a.sort_order - b.sort_order)) {
    const food = item.food_id ? foodsById.get(item.food_id) : undefined;
    if (!food) continue;
    const m = foodMacros(food, item.quantity);
    lines.push({
      name: foodDisplayName(food, lang),
      serving_label: lang === "ar" ? food.serving_label_ar || food.serving_label_en : food.serving_label_en || food.serving_label_ar,
      quantity: item.quantity,
      grams: round1((Number(food.grams) || 0) * item.quantity),
      kcal: Math.round(m.kcal),
      protein_g: round1(m.protein_g),
      carbs_g: round1(m.carbs_g),
      fat_g: round1(m.fat_g),
    });
  }
  return { lines, totals: sumMacros(lines) };
}

export function planMealTotals(meal: Pick<NutritionPlanMeal, "items">): Macros {
  return sumMacros(meal.items ?? []);
}

export function planDayTotals(meals: NutritionPlanMeal[], dayIndex: number): Macros {
  return sumMacros(meals.filter((m) => m.day_index === dayIndex).map(planMealTotals));
}

/** Display-only flag when a day is far from the doctor's goal. */
export const GOAL_DEVIATION_KCAL = 250;

export function goalDeviation(dayKcal: number, goalKcal: number): "ok" | "over" | "under" {
  if (dayKcal - goalKcal > GOAL_DEVIATION_KCAL) return "over";
  if (goalKcal - dayKcal > GOAL_DEVIATION_KCAL) return "under";
  return "ok";
}

/** Aggregated shopping list from frozen plan lines (alternatives excluded). */
export function shoppingList(meals: NutritionPlanMeal[]): { name: string; servings: number; grams: number }[] {
  const byName = new Map<string, { name: string; servings: number; grams: number }>();
  for (const meal of meals) {
    for (const line of meal.items ?? []) {
      const row = byName.get(line.name) ?? { name: line.name, servings: 0, grams: 0 };
      row.servings = round1(row.servings + (Number(line.quantity) || 0));
      row.grams = round1(row.grams + (Number(line.grams) || 0));
      byName.set(line.name, row);
    }
  }
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name, "ar"));
}

// ---------------------------------------------------------------------
// Needs calculator (Mifflin-St Jeor). Suggestion only: the doctor edits
// and confirms the goal; nothing here is ever saved automatically.
// ---------------------------------------------------------------------

export type ActivityLevel = "sedentary" | "light" | "moderate" | "active" | "athlete";

export const ACTIVITY_FACTOR: Record<ActivityLevel, number> = {
  sedentary: 1.2,
  light: 1.375,
  moderate: 1.55,
  active: 1.725,
  athlete: 1.9,
};

export const ACTIVITY_LABEL: Record<ActivityLevel, { ar: string; en: string }> = {
  sedentary: { ar: "قليل الحركة", en: "Sedentary" },
  light: { ar: "نشاط خفيف", en: "Light" },
  moderate: { ar: "نشاط متوسط", en: "Moderate" },
  active: { ar: "نشاط عالي", en: "Active" },
  athlete: { ar: "رياضي", en: "Athlete" },
};

export type CalculatorInputs = {
  sex: "male" | "female";
  age_years: number;
  weight_kg: number;
  height_cm: number;
  activity: ActivityLevel;
};

export type CalculatorSuggestion = {
  bmr_kcal: number;
  tdee_kcal: number;
  /** Suggested targets the doctor may adopt, edit or ignore. */
  deficit_kcal: number;
  maintenance_kcal: number;
  surplus_kcal: number;
  protein_g: number;
};

export function validateCalculatorInputs(input: Partial<CalculatorInputs>): string | null {
  if (input.sex !== "male" && input.sex !== "female") return "sex_required";
  if (!(Number(input.age_years) >= 5 && Number(input.age_years) <= 110)) return "age_invalid";
  if (!(Number(input.weight_kg) >= 20 && Number(input.weight_kg) <= 400)) return "weight_invalid";
  if (!(Number(input.height_cm) >= 80 && Number(input.height_cm) <= 250)) return "height_invalid";
  if (!input.activity || !(input.activity in ACTIVITY_FACTOR)) return "activity_required";
  return null;
}

export function suggestNeeds(input: CalculatorInputs): CalculatorSuggestion {
  const bmr =
    10 * input.weight_kg + 6.25 * input.height_cm - 5 * input.age_years + (input.sex === "male" ? 5 : -161);
  const tdee = bmr * ACTIVITY_FACTOR[input.activity];
  const round10 = (n: number) => Math.round(n / 10) * 10;
  return {
    bmr_kcal: Math.round(bmr),
    tdee_kcal: Math.round(tdee),
    deficit_kcal: round10(tdee - 500),
    maintenance_kcal: round10(tdee),
    surplus_kcal: round10(tdee + 300),
    // 1.6 g/kg suggestion; the doctor sets the real protein goal.
    protein_g: Math.round(input.weight_kg * 1.6),
  };
}

/**
 * The doctor's confirmed goal. Empty/invalid means the plan must not be
 * saved — a suggestion is never silently promoted to a goal.
 */
export function validatePlanGoal(goalKcal: unknown, goalProteinG: unknown): string | null {
  const kcal = Number(goalKcal);
  const protein = Number(goalProteinG);
  if (goalKcal === "" || goalKcal === null || goalKcal === undefined || !Number.isFinite(kcal)) return "goal_kcal_required";
  if (kcal < 800 || kcal > 6000) return "goal_kcal_invalid";
  if (goalProteinG === "" || goalProteinG === null || goalProteinG === undefined || !Number.isFinite(protein))
    return "goal_protein_required";
  if (protein < 20 || protein > 400) return "goal_protein_invalid";
  return null;
}

export function validateFoodInput(input: {
  nameAr: string;
  nameEn: string;
  grams: number;
  kcal: number;
  proteinG: number;
  carbsG: number;
  fatG: number;
}): string | null {
  if (!input.nameAr.trim() && !input.nameEn.trim()) return "name_required";
  if (!(input.grams > 0 && input.grams <= 2000)) return "grams_invalid";
  if (!(input.kcal >= 0 && input.kcal <= 5000)) return "kcal_invalid";
  for (const v of [input.proteinG, input.carbsG, input.fatG]) {
    if (!(v >= 0 && v <= 500)) return "macros_invalid";
  }
  return null;
}

export function validateMeasurementInput(input: Partial<NutritionMeasurement>): string | null {
  const ranges: [keyof NutritionMeasurement, number, number][] = [
    ["weight_kg", 20, 400],
    ["waist_cm", 30, 300],
    ["chest_cm", 30, 300],
    ["hips_cm", 30, 300],
    ["arm_cm", 10, 100],
    ["thigh_cm", 20, 150],
    ["body_fat_pct", 2, 70],
  ];
  let any = false;
  for (const [key, min, max] of ranges) {
    const v = input[key] as number | null | undefined;
    if (v === null || v === undefined) continue;
    any = true;
    if (!(Number(v) >= min && Number(v) <= max)) return `${key}_invalid`;
  }
  return any ? null : "measurement_empty";
}

// ---------------------------------------------------------------------
// Warnings (display only, never blocking, never a drug recommendation)
// ---------------------------------------------------------------------

export type MedicalHistoryLite = {
  has_allergies?: boolean | null;
  allergies_ar?: string | null;
  allergies_en?: string | null;
  has_diabetes?: boolean | null;
  has_hypertension?: boolean | null;
  has_heart_disease?: boolean | null;
  has_bleeding_disorder?: boolean | null;
};

export type PlanWarning = { kind: "allergy" | "condition" | "medication" | "protein"; text_ar: string; text_en: string };

const CONDITION_LABEL: [keyof MedicalHistoryLite, string, string][] = [
  ["has_diabetes", "سكر", "Diabetes"],
  ["has_hypertension", "ضغط", "Hypertension"],
  ["has_heart_disease", "قلب", "Heart disease"],
  ["has_bleeding_disorder", "اضطراب نزيف", "Bleeding disorder"],
];

/**
 * Warnings shown while building/saving a plan: recorded allergies (with a
 * named conflict when a chosen food lists a matching allergen), recorded
 * conditions, and the doctor-entered weight-loss medication. Display
 * only — the doctor decides; nothing here blocks or recommends.
 */
export function planWarnings(input: {
  history: MedicalHistoryLite | null;
  chosenFoods: Pick<NutritionFood, "name_ar" | "name_en" | "allergens">[];
  medicationName?: string | null;
  medicationDose?: string | null;
  dayProteinG?: number | null;
  goalProteinG?: number | null;
}): PlanWarning[] {
  const warnings: PlanWarning[] = [];
  const h = input.history;
  if (h?.has_allergies) {
    const detail = h.allergies_ar || h.allergies_en || "";
    warnings.push({
      kind: "allergy",
      text_ar: `حساسية مسجلة في الملف${detail ? `: ${detail}` : ""}`,
      text_en: `Recorded allergy${detail ? `: ${detail}` : ""}`,
    });
    const allergyText = `${h.allergies_ar ?? ""} ${h.allergies_en ?? ""}`.toLowerCase();
    for (const food of input.chosenFoods) {
      const tags = (food.allergens ?? "")
        .split(/[,،]/)
        .map((t) => t.trim().toLowerCase())
        .filter(Boolean);
      const hit = tags.find((t) => allergyText.includes(t));
      if (hit) {
        warnings.push({
          kind: "allergy",
          text_ar: `تعارض محتمل: «${food.name_ar || food.name_en}» يحتوي على ${hit}`,
          text_en: `Possible conflict: "${food.name_en || food.name_ar}" contains ${hit}`,
        });
      }
    }
  }
  if (h) {
    const conditions = CONDITION_LABEL.filter(([key]) => h[key]);
    if (conditions.length > 0) {
      warnings.push({
        kind: "condition",
        text_ar: `حالات مسجلة: ${conditions.map((c) => c[1]).join("، ")}`,
        text_en: `Recorded conditions: ${conditions.map((c) => c[2]).join(", ")}`,
      });
    }
  }
  if (input.medicationName?.trim()) {
    warnings.push({
      kind: "medication",
      text_ar: `دواء إنقاص وزن مسجل في الخطة: ${input.medicationName.trim()}${input.medicationDose?.trim() ? ` — ${input.medicationDose.trim()}` : ""} (راجع البروتين والشهية)`,
      text_en: `Weight-loss medication on plan: ${input.medicationName.trim()}${input.medicationDose?.trim() ? ` — ${input.medicationDose.trim()}` : ""} (watch protein/appetite)`,
    });
    if (
      input.dayProteinG != null &&
      input.goalProteinG != null &&
      input.goalProteinG > 0 &&
      input.dayProteinG < input.goalProteinG * 0.8
    ) {
      warnings.push({
        kind: "protein",
        text_ar: "بروتين اليوم أقل من 80% من هدف الطبيب مع دواء إنقاص الوزن",
        text_en: "Day protein is below 80% of the doctor's goal on weight-loss medication",
      });
    }
  }
  return warnings;
}

/** Defensive tenant/branch/patient scoping for rows read in the UI. */
export function scopeNutritionRows<T extends { tenant_id: string; branch_id: string; patient_id?: string }>(
  rows: T[],
  scope: { tenantId?: string | null; branchId?: string | null; patientId?: string | null },
): T[] {
  return rows.filter(
    (r) =>
      (!scope.tenantId || r.tenant_id === scope.tenantId) &&
      (!scope.branchId || r.branch_id === scope.branchId) &&
      (!scope.patientId || !r.patient_id || r.patient_id === scope.patientId),
  );
}

/** True when the nutrition migration has not been applied yet. */
export function isMissingNutritionError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const e = error as { code?: string; message?: string };
  if (e.code === "42P01" || e.code === "42703" || e.code === "42883") return true;
  if (e.code === "PGRST202" || e.code === "PGRST205") return true;
  const message = String(e.message ?? "").toLowerCase();
  return (
    message.includes("nutrition_") &&
    (message.includes("does not exist") || message.includes("schema cache") || message.includes("could not find"))
  );
}

export function foodDisplayName(food: Pick<NutritionFood, "name_ar" | "name_en">, lang: "ar" | "en"): string {
  return (lang === "ar" ? food.name_ar || food.name_en : food.name_en || food.name_ar) || "صنف";
}

export function mealDisplayName(meal: Pick<NutritionMeal, "name_ar" | "name_en">, lang: "ar" | "en"): string {
  return (lang === "ar" ? meal.name_ar || meal.name_en : meal.name_en || meal.name_ar) || "وجبة";
}

/**
 * Starter suggestions (Egyptian staples). Shown in the library UI only —
 * never seeded. The doctor reviews/edits and saves the clinic copy.
 * Values are approximate per serving and must be reviewed before use.
 */
export type StarterFood = Omit<NutritionFood, "id" | "tenant_id" | "branch_id" | "is_active">;

export const STARTER_FOODS: StarterFood[] = [
  { name_ar: "بيضة مسلوقة", name_en: "Boiled egg", serving_label_ar: "بيضة", serving_label_en: "1 egg", grams: 50, kcal: 78, protein_g: 6.3, carbs_g: 0.6, fat_g: 5.3, allergens: "بيض, egg" },
  { name_ar: "فول مدمس", name_en: "Fava beans (ful)", serving_label_ar: "طبق صغير", serving_label_en: "small bowl", grams: 200, kcal: 220, protein_g: 13, carbs_g: 33, fat_g: 2, allergens: null },
  { name_ar: "جبنة قريش", name_en: "Cottage cheese (qareesh)", serving_label_ar: "قطعة", serving_label_en: "1 piece", grams: 100, kcal: 98, protein_g: 11, carbs_g: 3.4, fat_g: 4.3, allergens: "لبن, milk" },
  { name_ar: "زبادي يوناني", name_en: "Greek yogurt", serving_label_ar: "علبة", serving_label_en: "1 cup", grams: 170, kcal: 100, protein_g: 17, carbs_g: 6, fat_g: 0.7, allergens: "لبن, milk" },
  { name_ar: "صدر فراخ مشوي", name_en: "Grilled chicken breast", serving_label_ar: "قطعة", serving_label_en: "1 piece", grams: 150, kcal: 248, protein_g: 46, carbs_g: 0, fat_g: 5.4, allergens: null },
  { name_ar: "أرز أبيض مطبوخ", name_en: "Cooked white rice", serving_label_ar: "كوب", serving_label_en: "1 cup", grams: 180, kcal: 234, protein_g: 4.3, carbs_g: 51, fat_g: 0.4, allergens: null },
  { name_ar: "عيش بلدي", name_en: "Baladi bread", serving_label_ar: "رغيف", serving_label_en: "1 loaf", grams: 90, kcal: 240, protein_g: 8, carbs_g: 48, fat_g: 1.5, allergens: "قمح, wheat, جلوتين, gluten" },
  { name_ar: "تونة بالماء", name_en: "Tuna in water", serving_label_ar: "علبة مصفاة", serving_label_en: "1 drained can", grams: 120, kcal: 132, protein_g: 29, carbs_g: 0, fat_g: 1, allergens: "سمك, fish" },
  { name_ar: "سلطة خضراء", name_en: "Green salad", serving_label_ar: "طبق", serving_label_en: "1 bowl", grams: 200, kcal: 50, protein_g: 2, carbs_g: 9, fat_g: 0.5, allergens: null },
  { name_ar: "موزة", name_en: "Banana", serving_label_ar: "ثمرة", serving_label_en: "1 fruit", grams: 120, kcal: 107, protein_g: 1.3, carbs_g: 27, fat_g: 0.4, allergens: null },
];
