-- Rollback for the Zmedico patient-memory layer phase 1.
-- Removes ONLY the objects created by migration.sql. Does not touch any
-- pre-existing table or data. The vector extension is left installed on
-- purpose: dropping it could break anything created later that uses it;
-- drop it manually only after confirming nothing else depends on it.
-- Apply statement by statement via the Management API, verifying after each.

drop function if exists public.memory_recall(uuid, uuid, extensions.vector, integer);

drop table if exists public.memory_facts;

drop table if exists public.memory_tenant_settings;

-- Optional, only if pgvector is confirmed unused elsewhere:
-- drop extension if exists vector;
