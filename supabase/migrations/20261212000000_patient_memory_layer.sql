-- Patient-memory layer, phase 1 (additive only, flag OFF by default).
--
-- IMPORTANT: this migration was ALREADY APPLIED to Production
-- (rqcmnfzfytyyicelvifk) statement by statement via the Supabase Management
-- API on 2026-12-12, out-of-band, exactly like the rest of Production's
-- history. It is recorded here for source control only. NEVER run
-- `supabase db push` against Production: this repo's migrations directory
-- does not match Production's applied migration history, so a push would
-- attempt to re-run hundreds of already-applied migrations (see the warning
-- at the top of supabase/config.toml).
--
-- Rollback: docs/memory-layer/rollback.sql (drops only what this file adds).

create extension if not exists vector with schema extensions;

create table public.memory_tenant_settings (
  tenant_id uuid primary key references public.tenants(id) on delete cascade,
  memory_enabled boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.memory_tenant_settings is
  'Patient-memory feature flag per tenant. Absent row or memory_enabled=false means memory is OFF (fail-closed, unlike tenant_module_settings which is fail-open UI navigation).';

create table public.memory_facts (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  branch_id uuid references public.branches(id) on delete set null,
  patient_id uuid references public.patients(id) on delete cascade,
  lead_id uuid references public.leads(id) on delete cascade,
  fact text not null check (length(btrim(fact)) > 0),
  category text not null default 'complaint'
    check (category in ('complaint','progress','preference','objection','appointment','lifestyle')),
  source text not null default 'whatsapp'
    check (source in ('whatsapp','session','record','appointment','call','manual','synthetic_test')),
  source_ref text,
  embedding extensions.vector(1024),
  superseded_at timestamptz,
  superseded_by uuid references public.memory_facts(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint memory_facts_bank_owner check (patient_id is not null or lead_id is not null)
);

comment on table public.memory_facts is
  'One memory bank per patient (or lead). Every read MUST filter by tenant_id and patient_id/lead_id; similarity alone never isolates. Superseded facts are kept for audit and excluded from recall. No HNSW index by design: exact cosine search inside one patient bank (FREE-PLAN.md, free-tier RAM).';

create index memory_facts_patient_bank_idx
  on public.memory_facts (tenant_id, patient_id)
  where superseded_at is null;

create index memory_facts_lead_bank_idx
  on public.memory_facts (tenant_id, lead_id)
  where superseded_at is null and lead_id is not null;

create index memory_facts_patient_id_idx
  on public.memory_facts (patient_id);

alter table public.memory_tenant_settings enable row level security;

alter table public.memory_facts enable row level security;

create policy memory_tenant_settings_select_scoped
  on public.memory_tenant_settings
  for select to authenticated
  using (public.user_has_tenant_access(tenant_id));

create policy memory_tenant_settings_write_scoped
  on public.memory_tenant_settings
  for all to authenticated
  using (
    public.has_role((select auth.uid()), 'system_owner'::public.app_role)
    or (public.user_has_tenant_access(tenant_id)
        and public.has_permission((select auth.uid()), 'settings.integrations.manage'))
  )
  with check (
    public.has_role((select auth.uid()), 'system_owner'::public.app_role)
    or (public.user_has_tenant_access(tenant_id)
        and public.has_permission((select auth.uid()), 'settings.integrations.manage'))
  );

create policy memory_facts_select_scoped
  on public.memory_facts
  for select to authenticated
  using (public.user_has_tenant_access(tenant_id));

revoke all on public.memory_tenant_settings from anon;

revoke all on public.memory_facts from anon;

grant select, insert, update, delete on public.memory_tenant_settings to authenticated;

grant select on public.memory_facts to authenticated;

grant all on public.memory_tenant_settings to service_role;

grant all on public.memory_facts to service_role;

create or replace function public.memory_recall(
  p_tenant_id uuid,
  p_patient_id uuid,
  p_query_embedding extensions.vector(1024),
  p_limit integer default 8
)
returns table (
  id uuid,
  fact text,
  category text,
  source text,
  created_at timestamptz,
  similarity double precision
)
language sql
stable
security invoker
set search_path = public, extensions
as $$
  select f.id, f.fact, f.category, f.source, f.created_at,
         1 - (f.embedding <=> p_query_embedding) as similarity
  from public.memory_facts f
  where f.tenant_id = p_tenant_id
    and f.patient_id = p_patient_id
    and f.superseded_at is null
    and f.embedding is not null
    and exists (
      select 1 from public.memory_tenant_settings s
      where s.tenant_id = p_tenant_id and s.memory_enabled = true
    )
  order by f.embedding <=> p_query_embedding
  limit least(greatest(coalesce(p_limit, 8), 1), 50)
$$;

comment on function public.memory_recall(uuid, uuid, extensions.vector, integer) is
  'Patient-memory recall. Mandatory tenant+patient filter, superseded facts excluded, returns nothing while the tenant memory flag is off. Security invoker: RLS still applies to authenticated callers; service_role bypasses RLS as usual.';

revoke all on function public.memory_recall(uuid, uuid, extensions.vector, integer) from public;

revoke all on function public.memory_recall(uuid, uuid, extensions.vector, integer) from anon;

grant execute on function public.memory_recall(uuid, uuid, extensions.vector, integer) to authenticated;

grant execute on function public.memory_recall(uuid, uuid, extensions.vector, integer) to service_role;