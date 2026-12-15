import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// SQL contract for the nutrition migration: additive only, doctor goal
// structurally mandatory, plan meals frozen with no library FK, RLS +
// zero anon on every table, scope guards on child rows.
describe("nutrition migration SQL contract", () => {
  const sql = readFileSync("supabase/migrations/20261215130000_nutrition_library.sql", "utf8");
  const tables = [
    "nutrition_foods",
    "nutrition_meals",
    "nutrition_meal_items",
    "nutrition_day_templates",
    "nutrition_day_template_meals",
    "nutrition_plans",
    "nutrition_plan_meals",
    "nutrition_measurements",
  ];

  it("creates only new tables, alters nothing existing", () => {
    for (const t of tables) expect(sql).toContain(`create table public.${t} (`);
    expect(sql).not.toMatch(/alter table public\.(?!nutrition_)/);
    expect(sql).not.toMatch(/drop table|drop column/i);
  });

  it("doctor goal is NOT NULL with clinical ranges (no auto-prescription)", () => {
    expect(sql).toContain("goal_kcal integer not null check (goal_kcal between 800 and 6000)");
    expect(sql).toContain("goal_protein_g integer not null check (goal_protein_g between 20 and 400)");
  });

  it("plan meals are frozen jsonb snapshots with no library FK", () => {
    expect(sql).toContain("items jsonb not null");
    expect(sql).toContain("alternatives jsonb not null");
    const planMealsBlock = sql.slice(sql.indexOf("create table public.nutrition_plan_meals"), sql.indexOf("create table public.nutrition_measurements"));
    expect(planMealsBlock).not.toContain("references public.nutrition_foods");
    expect(planMealsBlock).not.toContain("references public.nutrition_meals");
    expect(planMealsBlock).toContain("day_index integer not null check (day_index between 1 and 7)");
  });

  it("RLS on, select+write policies, zero anon on every table", () => {
    for (const t of tables) {
      expect(sql).toContain(`alter table public.${t} enable row level security;`);
      expect(sql).toContain(`create policy ${t}_select_scoped`);
      expect(sql).toContain(`create policy ${t}_write_scoped`);
      expect(sql).toContain(`revoke all on public.${t} from anon;`);
      expect(sql).not.toMatch(new RegExp(`grant[^;]*on public\\.${t} to anon`));
    }
    expect(sql).toContain("medical_records.edit");
    expect(sql).toContain("user_has_tenant_access(tenant_id)");
    expect(sql).toContain("user_has_branch_access(branch_id)");
  });

  it("child scope guards exist and measurement bounds are enforced", () => {
    expect(sql).toContain("guard_nutrition_meal_item_scope");
    expect(sql).toContain("guard_nutrition_day_meal_scope");
    expect(sql).toContain("guard_nutrition_plan_meal_scope");
    expect(sql).toContain("weight_kg numeric(6,1) check (weight_kg between 20 and 400)");
    expect(sql).toContain("nutrition_measurements_not_empty");
  });

  it("seeds nothing (starter foods are UI suggestions only)", () => {
    expect(sql).not.toMatch(/insert into public\.nutrition_/i);
  });
});
