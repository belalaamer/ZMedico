-- Rollback for 20261214150000_treatment_plan_goals.sql.
-- Drops only what that migration adds. Run statement by statement on
-- Production only with Belal's separate approval, never via db push.
drop table if exists public.treatment_goal_measurements;
drop table if exists public.treatment_plan_goals;
