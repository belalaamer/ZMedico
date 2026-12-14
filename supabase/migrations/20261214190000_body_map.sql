-- Interactive body map in the patient file (additive only).
--
-- IMPORTANT: this migration has NOT been applied to Production
-- (rqcmnfzfytyyicelvifk). It is recorded here for source control and review
-- only. NEVER run `supabase db push` against Production: this repo's
-- migrations directory does not match Production's applied migration
-- history (see the warning at the top of supabase/config.toml). When Belal
-- approves production application, apply these statements one by one via
-- the Supabase Management API, exactly like treatment goals
-- (20261214150000_treatment_plan_goals.sql) and home exercises
-- (20261214170000_home_exercises.sql). The UI degrades safely while this
-- table does not exist yet.
--
-- What this adds (nothing existing is altered):
--   body_map_procedures -- one recorded procedure per row on a body-map
--   region (front/back, Arabic region names in src/lib/bodyMap.ts):
--   service (cupping / physio / recovery / manual / dry needling / other),
--   quantity, comment, DISPLAY-ONLY price (invoices and packages are
--   never touched in this phase), date, and optional links to a treatment
--   plan or session. Treated regions stay marked in the UI from these
--   rows; history is read chronologically. Each procedure can feed
--   patient memory once that flag is on; nothing is retained while off.
--
-- Rollback: docs/body-map/rollback.sql (drops only what this adds).

create table public.body_map_procedures (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  branch_id uuid references public.branches(id) on delete set null,
  patient_id uuid not null references public.patients(id) on delete cascade,
  treatment_plan_id uuid references public.treatment_plans(id) on delete set null,
  treatment_session_id uuid references public.treatment_sessions(id) on delete set null,
  region_key text not null check (char_length(region_key) between 1 and 64),
  view text not null check (view in ('front', 'back')),
  service text not null
    check (service in ('cupping', 'physio', 'recovery', 'manual', 'dry_needling', 'other')),
  quantity integer check (quantity between 1 and 100),
  comment text,
  -- Display-only in this phase; never written to invoices or packages.
  display_price numeric check (display_price between 0 and 1000000),
  procedure_date date not null default current_date,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.body_map_procedures is
  'Body-map procedures per patient region (front/back): service, quantity, comment, display-only price, optional plan/session link. Invoices are never touched. Tenant isolation via RLS (user_has_tenant_access).';

create index body_map_procedures_patient_idx
  on public.body_map_procedures (patient_id, procedure_date desc);

create index body_map_procedures_tenant_patient_idx
  on public.body_map_procedures (tenant_id, patient_id);

create index body_map_procedures_region_idx
  on public.body_map_procedures (patient_id, region_key, procedure_date desc);

alter table public.body_map_procedures enable row level security;

create policy body_map_procedures_select_scoped
  on public.body_map_procedures
  for select to authenticated
  using (public.user_has_tenant_access(tenant_id));

create policy body_map_procedures_write_scoped
  on public.body_map_procedures
  for all to authenticated
  using (
    public.user_has_tenant_access(tenant_id)
    and public.has_permission((select auth.uid()), 'treatment_plans.edit')
  )
  with check (
    public.user_has_tenant_access(tenant_id)
    and public.has_permission((select auth.uid()), 'treatment_plans.edit')
  );

revoke all on public.body_map_procedures from anon;

grant select, insert, update, delete
  on public.body_map_procedures to authenticated;

grant all on public.body_map_procedures to service_role;
