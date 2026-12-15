import { describe, expect, it } from "vitest";
import {
  goalDeviation,
  isMissingNutritionError,
  planDayTotals,
  planWarnings,
  scopeNutritionRows,
  shoppingList,
  snapshotMealItems,
  suggestNeeds,
  validateCalculatorInputs,
  validateFoodInput,
  validateMeasurementInput,
  validatePlanGoal,
  type NutritionFood,
  type NutritionPlanMeal,
} from "./nutrition";

const egg: NutritionFood = {
  id: "f1", tenant_id: "t1", branch_id: "b1",
  name_ar: "بيضة مسلوقة", name_en: "Boiled egg",
  serving_label_ar: "بيضة", serving_label_en: "1 egg",
  grams: 50, kcal: 78, protein_g: 6.3, carbs_g: 0.6, fat_g: 5.3,
  allergens: "بيض, egg", is_active: true,
};
const ful: NutritionFood = {
  ...egg, id: "f2", name_ar: "فول مدمس", name_en: "Ful",
  serving_label_ar: "طبق", serving_label_en: "bowl",
  grams: 200, kcal: 220, protein_g: 13, carbs_g: 33, fat_g: 2, allergens: null,
};

describe("needs calculator (suggestion only)", () => {
  it("Mifflin-St Jeor reference numbers, male", () => {
    // 10*90 + 6.25*180 - 5*35 + 5 = 900 + 1125 - 175 + 5 = 1855
    // TDEE moderate = 1855 * 1.55 = 2875.25 -> 2875
    const s = suggestNeeds({ sex: "male", age_years: 35, weight_kg: 90, height_cm: 180, activity: "moderate" });
    expect(s.bmr_kcal).toBe(1855);
    expect(s.tdee_kcal).toBe(2875);
    expect(s.maintenance_kcal).toBe(2880);
    expect(s.deficit_kcal).toBe(2380);
    expect(s.surplus_kcal).toBe(3180);
    expect(s.protein_g).toBe(144);
  });

  it("Mifflin-St Jeor reference numbers, female", () => {
    // 10*70 + 6.25*165 - 5*30 - 161 = 700 + 1031.25 - 150 - 161 = 1420.25
    const s = suggestNeeds({ sex: "female", age_years: 30, weight_kg: 70, height_cm: 165, activity: "sedentary" });
    expect(s.bmr_kcal).toBe(1420);
    expect(s.tdee_kcal).toBe(1704);
    expect(s.protein_g).toBe(112);
  });

  it("rejects out-of-range inputs", () => {
    expect(validateCalculatorInputs({ sex: "male", age_years: 2, weight_kg: 90, height_cm: 180, activity: "light" })).toBe("age_invalid");
    expect(validateCalculatorInputs({ sex: "male", age_years: 35, weight_kg: 10, height_cm: 180, activity: "light" })).toBe("weight_invalid");
    expect(validateCalculatorInputs({ sex: "male", age_years: 35, weight_kg: 90, height_cm: 300, activity: "light" })).toBe("height_invalid");
    expect(validateCalculatorInputs({ age_years: 35, weight_kg: 90, height_cm: 180, activity: "light" })).toBe("sex_required");
    expect(validateCalculatorInputs({ sex: "female", age_years: 35, weight_kg: 90, height_cm: 180, activity: "light" })).toBeNull();
  });
});

describe("doctor-confirmed goal is mandatory", () => {
  it("empty goal never saves (suggestion is not a goal)", () => {
    expect(validatePlanGoal("", "")).toBe("goal_kcal_required");
    expect(validatePlanGoal(null, 120)).toBe("goal_kcal_required");
    expect(validatePlanGoal(2000, "")).toBe("goal_protein_required");
    expect(validatePlanGoal(undefined, undefined)).toBe("goal_kcal_required");
  });
  it("clinical ranges enforced", () => {
    expect(validatePlanGoal(500, 120)).toBe("goal_kcal_invalid");
    expect(validatePlanGoal(9000, 120)).toBe("goal_kcal_invalid");
    expect(validatePlanGoal(2000, 5)).toBe("goal_protein_invalid");
    expect(validatePlanGoal(2000, 120)).toBeNull();
  });
});

describe("meal snapshot freezes library values", () => {
  it("resolves quantities and totals", () => {
    const { lines, totals } = snapshotMealItems(
      [
        { id: "i1", tenant_id: "t1", branch_id: "b1", meal_id: "m1", food_id: "f1", quantity: 2, sort_order: 1 },
        { id: "i2", tenant_id: "t1", branch_id: "b1", meal_id: "m1", food_id: "f2", quantity: 1, sort_order: 2 },
      ],
      new Map([[egg.id, egg], [ful.id, ful]]),
      "ar",
    );
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatchObject({ name: "بيضة مسلوقة", quantity: 2, grams: 100, kcal: 156, protein_g: 12.6 });
    expect(totals).toEqual({ kcal: 376, protein_g: 25.6, carbs_g: 34.2, fat_g: 12.6 });
  });

  it("editing the library afterwards cannot change the snapshot", () => {
    const { lines } = snapshotMealItems(
      [{ id: "i1", tenant_id: "t1", branch_id: "b1", meal_id: "m1", food_id: "f1", quantity: 1, sort_order: 1 }],
      new Map([[egg.id, egg]]),
      "ar",
    );
    const editedEgg = { ...egg, kcal: 999, name_ar: "بيضة معدلة" };
    expect(editedEgg.kcal).toBe(999);
    expect(lines[0].kcal).toBe(78);
    expect(lines[0].name).toBe("بيضة مسلوقة");
  });

  it("missing/archived food lines are skipped, not invented", () => {
    const { lines, totals } = snapshotMealItems(
      [{ id: "i1", tenant_id: "t1", branch_id: "b1", meal_id: "m1", food_id: "gone", quantity: 1, sort_order: 1 }],
      new Map(),
      "ar",
    );
    expect(lines).toEqual([]);
    expect(totals.kcal).toBe(0);
  });
});

const planMeal = (day: number, kcal: number, protein: number): NutritionPlanMeal => ({
  id: `pm-${day}-${kcal}`, tenant_id: "t1", branch_id: "b1", plan_id: "p1", day_index: day, slot: "lunch", name: "غدا",
  items: [{ name: "صنف", serving_label: null, quantity: 1, grams: 100, kcal, protein_g: protein, carbs_g: 10, fat_g: 5 }],
  alternatives: [], sort_order: 1,
});

describe("plan day totals and goal deviation", () => {
  it("sums only the requested day", () => {
    const meals = [planMeal(1, 500, 40), planMeal(1, 700, 50), planMeal(2, 900, 60)];
    expect(planDayTotals(meals, 1)).toEqual({ kcal: 1200, protein_g: 90, carbs_g: 20, fat_g: 10 });
    expect(planDayTotals(meals, 3).kcal).toBe(0);
  });
  it("deviation flag is display-only thresholds", () => {
    expect(goalDeviation(2000, 2000)).toBe("ok");
    expect(goalDeviation(2300, 2000)).toBe("over");
    expect(goalDeviation(1700, 2000)).toBe("under");
    expect(goalDeviation(2200, 2000)).toBe("ok");
  });
  it("shopping list aggregates frozen lines, alternatives excluded", () => {
    const meals: NutritionPlanMeal[] = [
      { ...planMeal(1, 156, 12.6), items: [{ name: "بيضة", serving_label: null, quantity: 2, grams: 100, kcal: 156, protein_g: 12.6, carbs_g: 1.2, fat_g: 10.6 }],
        alternatives: [{ name: "جبنة", serving_label: null, quantity: 1, grams: 100, kcal: 98, protein_g: 11, carbs_g: 3, fat_g: 4 }] },
      { ...planMeal(2, 78, 6.3), items: [{ name: "بيضة", serving_label: null, quantity: 1, grams: 50, kcal: 78, protein_g: 6.3, carbs_g: 0.6, fat_g: 5.3 }] },
    ];
    expect(shoppingList(meals)).toEqual([{ name: "بيضة", servings: 3, grams: 150 }]);
  });
});

describe("warnings are display-only", () => {
  it("recorded allergy + named conflict with a chosen food", () => {
    const w = planWarnings({
      history: { has_allergies: true, allergies_ar: "حساسية بيض", allergies_en: "egg allergy" },
      chosenFoods: [egg, ful],
    });
    expect(w.some((x) => x.kind === "allergy" && x.text_ar.includes("حساسية مسجلة"))).toBe(true);
    expect(w.some((x) => x.text_ar.includes("تعارض محتمل") && x.text_ar.includes("بيضة مسلوقة"))).toBe(true);
    expect(w.some((x) => x.text_ar.includes("فول"))).toBe(false);
  });
  it("conditions and medication surface without blocking", () => {
    const w = planWarnings({
      history: { has_diabetes: true, has_hypertension: true },
      chosenFoods: [],
      medicationName: "مونجارو",
      medicationDose: "5mg أسبوعياً",
      dayProteinG: 60,
      goalProteinG: 120,
    });
    expect(w.map((x) => x.kind)).toEqual(["condition", "medication", "protein"]);
    expect(w[1].text_ar).toContain("مونجارو");
  });
  it("no history, no medication -> no warnings; protein ok -> no protein warning", () => {
    expect(planWarnings({ history: null, chosenFoods: [egg] })).toEqual([]);
    const w = planWarnings({ history: null, chosenFoods: [], medicationName: "ويجوفي", dayProteinG: 110, goalProteinG: 120 });
    expect(w.map((x) => x.kind)).toEqual(["medication"]);
  });
});

describe("input validation and scoping", () => {
  it("food bounds", () => {
    expect(validateFoodInput({ nameAr: "", nameEn: "", grams: 100, kcal: 100, proteinG: 1, carbsG: 1, fatG: 1 })).toBe("name_required");
    expect(validateFoodInput({ nameAr: "x", nameEn: "", grams: 0, kcal: 100, proteinG: 1, carbsG: 1, fatG: 1 })).toBe("grams_invalid");
    expect(validateFoodInput({ nameAr: "x", nameEn: "", grams: 100, kcal: 100, proteinG: 1, carbsG: 1, fatG: 1 })).toBeNull();
  });
  it("measurement bounds and emptiness", () => {
    expect(validateMeasurementInput({})).toBe("measurement_empty");
    expect(validateMeasurementInput({ weight_kg: 5 })).toBe("weight_kg_invalid");
    expect(validateMeasurementInput({ weight_kg: 88.5, waist_cm: 95 })).toBeNull();
  });
  it("tenant/branch/patient scoping drops foreign rows", () => {
    const rows = [
      { id: "1", tenant_id: "t1", branch_id: "b1", patient_id: "p1" },
      { id: "2", tenant_id: "t2", branch_id: "b1", patient_id: "p1" },
      { id: "3", tenant_id: "t1", branch_id: "b2", patient_id: "p1" },
      { id: "4", tenant_id: "t1", branch_id: "b1", patient_id: "p2" },
    ];
    expect(scopeNutritionRows(rows, { tenantId: "t1", branchId: "b1", patientId: "p1" }).map((r) => r.id)).toEqual(["1"]);
  });
  it("missing-table detection for not-set-up state", () => {
    expect(isMissingNutritionError({ code: "42P01", message: "relation nutrition_foods does not exist" })).toBe(true);
    expect(isMissingNutritionError({ code: "PGRST205", message: "Could not find the table 'public.nutrition_plans' in the schema cache" })).toBe(true);
    expect(isMissingNutritionError({ code: "23505", message: "duplicate key" })).toBe(false);
    expect(isMissingNutritionError(null)).toBe(false);
  });
});
