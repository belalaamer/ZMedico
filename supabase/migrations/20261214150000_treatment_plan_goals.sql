-- Measurable treatment-plan goals, phase 2 (additive only).
--
-- IMPORTANT: this migration has NOT been applied to Production
-- (rqcmnfzfytyyicelvifk). It is recorded here for source control and review
-- only. NEVER run `supabase db push` against Production: this repo's
-- migrations directory does not match Production's applied migration
-- history (see the warning at the top of supabase/config.toml). When Belal
-- approves production application, apply these statements one by one via
-- the Supabase Management API, exactly like the patient-memory layer
-- (20261212000000_patient_memory_layer.sql) and the nightly review
-- (20261213230000_nightly_conversation_review.sql). The UI degrades safely
-- while these tables do not exist yet.
--
-- What this adds (nothing existing is altered):
--   1. treatment_plan_goals -- one measurable goal per row on an existing
--      treatment plan: pain (0-10), ROM (degrees of a named movement), or
--      muscle strength (0-5), with baseline, target, and target date.
--   2. treatment_goal_measurements -- dated measurements per goal,
--      optionally linked to the treatment session they were taken in.
-- Progress percent is computed in the app from baseline/target/latest
-- (src/lib/treatmentGoals.ts), never stored, so it cannot drift.
--
-- Rollback: docs/treatment-goals/rollback.sql (drops only what this adds).

create table public.treatment_plan_goals (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  branch_id uuid references public.branches(id) on delete set null,
  treatment_plan_id uuid not null references public.treatment_plans(id) on delete cascade,
  patient_id uuid not null references public.patients(id) on delete cascade,
  kind text not null check (kind in ('pain', 'rom', 'strength')),
  label_ar text,
  label_en text,
  unit text not null default '',
  baseline_value numeric not null,
  target_value numeric not null,
  target_date date,
  status text not null default 'active'
    check (status in ('active', 'achieved', 'paused', 'cancelled')),
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- Clinical scales enforced in the database, not only in the UI.
  constraint treatment_plan_goals_scale check (
    (kind = 'pain' and baseline_value between 0 and 10 and target_value between 0 and 10)
    or (kind = 'rom' and baseline_value between 0 and 360 and target_value between 0 and 360)
    or (kind = 'strength' and baseline_value between 0 and 5 and target_value between 0 and 5)
  )
);

comment on table public.treatment_plan_goals is
  'Measurable goals on a treatment plan (pain 0-10, ROM degrees, strength 0-5) with baseline and target. Progress is computed in the app from the latest measurement. Tenant isolation via RLS (user_has_tenant_access).';

create table public.treatment_goal_measurements (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  goal_id uuid not null references public.treatment_plan_goals(id) on delete cascade,
  treatment_session_id uuid references public.treatment_sessions(id) on delete set null,
  measured_at date not null default current_date,
  value numeric not null,
  note text,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now()
);

comment on table public.treatment_goal_measurements is
  'Dated measurements for a treatment-plan goal, optionally linked to the session they were taken in. Each measurement can feed the patient-memory layer as a progress fact once that flag is on; nothing is retained while it is off.';

create index treatment_plan_goals_plan_idx
  on public.treatment_plan_goals (treatment_plan_id);

create index treatment_plan_goals_tenant_patient_idx
  on public.treatment_plan_goals (tenant_id, patient_id);

create index treatment_goal_measurements_goal_idx
  on public.treatment_goal_measurements (goal_id, measured_at desc);

alter table public.treatment_plan_goals enable row level security;

alter table public.treatment_goal_measurements enable row level security;

create policy treatment_plan_goals_select_scoped
  on public.treatment_plan_goals
  for select to authenticated
  using (public.user_has_tenant_access(tenant_id));

create policy treatment_plan_goals_write_scoped
  on public.treatment_plan_goals
  for all to authenticated
  using (
    public.user_has_tenant_access(tenant_id)
    and public.has_permission((select auth.uid()), 'treatment_plans.edit')
  )
  with check (
    public.user_has_tenant_access(tenant_id)
    and public.has_permission((select auth.uid()), 'treatment_plans.edit')
  );

create policy treatment_goal_measurements_select_scoped
  on public.treatment_goal_measurements
  for select to authenticated
  using (public.user_has_tenant_access(tenant_id));

create policy treatment_goal_measurements_write_scoped
  on public.treatment_goal_measurements
  for all to authenticated
  using (
    public.user_has_tenant_access(tenant_id)
    and public.has_permission((select auth.uid()), 'treatment_plans.edit')
  )
  with check (
    public.user_has_tenant_access(tenant_id)
    and public.has_permission((select auth.uid()), 'treatment_plans.edit')
  );

revoke all on public.treatment_plan_goals from anon;

revoke all on public.treatment_goal_measurements from anon;

grant select, insert, update, delete
  on public.treatment_plan_goals to authenticated;

grant select, insert, update, delete
  on public.treatment_goal_measurements to authenticated;

grant all on public.treatment_plan_goals to service_role;

grant all on public.treatment_goal_measurements to service_role;
