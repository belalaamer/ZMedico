-- Rollback for 20261214190000_body_map.sql.
-- Drops only what that migration adds. Run statement by statement on
-- Production only with Belal's separate approval, never via db push.
drop table if exists public.body_map_procedures;
