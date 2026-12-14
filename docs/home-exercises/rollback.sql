-- Rollback for 20261214170000_home_exercises.sql.
-- Drops only what that migration adds. Run statement by statement on
-- Production only with Belal's separate approval, never via db push.
drop table if exists public.home_exercise_logs;
drop table if exists public.home_exercise_prescriptions;
