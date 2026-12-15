-- Rollback for 20261215130000_nutrition_library.sql.
-- Review only: never run against Production without a separate decision.
-- Drops only the objects this phase added; no existing table is touched.
-- WARNING: dropping nutrition_plans / nutrition_plan_meals /
-- nutrition_measurements destroys saved patient plans and measurements.

drop trigger if exists nutrition_plan_meals_scope_guard on public.nutrition_plan_meals;
drop trigger if exists nutrition_day_template_meals_scope_guard on public.nutrition_day_template_meals;
drop trigger if exists nutrition_meal_items_scope_guard on public.nutrition_meal_items;

drop function if exists public.guard_nutrition_plan_meal_scope();
drop function if exists public.guard_nutrition_day_meal_scope();
drop function if exists public.guard_nutrition_meal_item_scope();

drop table if exists public.nutrition_measurements;
drop table if exists public.nutrition_plan_meals;
drop table if exists public.nutrition_plans;
drop table if exists public.nutrition_day_template_meals;
drop table if exists public.nutrition_day_templates;
drop table if exists public.nutrition_meal_items;
drop table if exists public.nutrition_meals;
drop table if exists public.nutrition_foods;
