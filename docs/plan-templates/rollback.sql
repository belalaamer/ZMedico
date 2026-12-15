-- Rollback for 20261214210000_treatment_plan_templates.sql.
-- Drops only what that migration adds. Goals and exercise prescriptions
-- already applied to patient plans are plain rows in their own tables and
-- are intentionally untouched. Run statement by statement on Production
-- only with Belal's separate approval, never via db push.
drop table if exists public.treatment_plan_template_exercises;
drop table if exists public.treatment_plan_template_goals;
drop table if exists public.treatment_plan_templates;
