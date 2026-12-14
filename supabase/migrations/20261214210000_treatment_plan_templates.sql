-- Treatment-plan templates (additive only).
--
-- IMPORTANT: this migration has NOT been applied to Production
-- (rqcmnfzfytyyicelvifk). It is recorded here for source control and review
-- only. NEVER run `supabase db push` against Production: this repo's
-- migrations directory does not match Production's applied migration
-- history (see the warning at the top of supabase/config.toml). When Belal
-- approves production application, apply these statements one by one via
-- the Supabase Management API, exactly like treatment goals
-- (20261214150000_treatment_plan_goals.sql), home exercises
-- (20261214170000_home_exercises.sql), and the body map
-- (20261214190000_body_map.sql). The UI degrades safely while these tables
-- do not exist yet.
--
-- What this adds (nothing existing is altered):
--   1. treatment_plan_templates -- one reusable template per row, owned by
--      the tenant (clinic-wide, not per branch): name, description, target
--      condition, general notes, active/archived status.
--   2. treatment_plan_template_goals -- suggested goal structure only:
--      kind, label, SUGGESTED target, suggested duration in weeks.
--   3. treatment_plan_template_exercises -- suggested home exercises with
--      suggested doses (same dose bounds as home_exercise_prescriptions).
--
-- SAFETY CONTRACT, enforced by the schema itself: there is deliberately
-- NO baseline_value column on template goals and NO pain_limit column on
-- template exercises. A template can therefore never carry one patient's
-- starting state into another patient's plan. When a template is applied,
-- the doctor must enter every baseline and every pain limit for that
-- patient on the review screen; the app refuses to save while any is
-- missing (src/lib/planTemplates.ts). Applied rows are plain copies in
-- treatment_plan_goals / home_exercise_prescriptions with no link back to
-- the template, so editing a plan never changes the template, editing or
-- archiving a template never touches plans already created from it, and
-- nothing is prescribed automatically or sent anywhere.
--
-- Built-in starter templates (disc / neck / shoulder / knee) live in code
-- as suggestions only; they are never auto-seeded. A clinic saves its own
-- editable copy explicitly (see docs/plan-templates/README.md).
--
-- Rollback: docs/plan-templates/rollback.sql (drops only what this adds).

create table public.treatment_plan_templates (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  name_ar text not null,
  name_en text,
  description_ar text,
  condition_label text,
  notes text,
  status text not null default 'active'
    check (status in ('active', 'archived')),
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.treatment_plan_templates is
  'Reusable treatment-plan templates owned by the clinic (tenant-wide): suggested measurable goals and suggested home exercises. Templates never carry baseline values or pain limits; the doctor enters those per patient when applying. Tenant isolation via RLS (user_has_tenant_access).';

create table public.treatment_plan_template_goals (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  template_id uuid not null references public.treatment_plan_templates(id) on delete cascade,
  kind text not null check (kind in ('pain', 'rom', 'strength')),
  label_ar text,
  label_en text,
  unit text not null default '',
  -- Suggested target only. There is intentionally no baseline column:
  -- the baseline is the individual patient''s state and is entered by the
  -- doctor at apply time, never copied from a template or another plan.
  suggested_target_value numeric,
  suggested_duration_weeks integer check (suggested_duration_weeks between 1 and 52),
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  constraint treatment_plan_template_goals_scale check (
    suggested_target_value is null
    or (kind = 'pain' and suggested_target_value between 0 and 10)
    or (kind = 'rom' and suggested_target_value between 0 and 360)
    or (kind = 'strength' and suggested_target_value between 0 and 5)
  )
);

comment on table public.treatment_plan_template_goals is
  'Suggested goal structure for a template (kind, label, suggested target, suggested weeks). No baseline column by design: baselines are entered per patient at apply time.';

create table public.treatment_plan_template_exercises (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  template_id uuid not null references public.treatment_plan_templates(id) on delete cascade,
  library_key text,
  name_ar text not null,
  name_en text,
  body_area text,
  instructions_ar text,
  sets integer not null default 1 check (sets between 1 and 20),
  reps integer check (reps between 1 and 200),
  hold_seconds integer check (hold_seconds between 1 and 600),
  times_per_day integer not null default 1 check (times_per_day between 1 and 10),
  days_per_week integer not null default 7 check (days_per_week between 1 and 7),
  suggested_duration_weeks integer check (suggested_duration_weeks between 1 and 52),
  note text,
  sort_order integer not null default 0,
  created_at timestamptz not null default now()
  -- No pain_limit column by design: the pain ceiling is set by the doctor
  -- for the individual patient at apply time, never copied.
);

comment on table public.treatment_plan_template_exercises is
  'Suggested home exercises for a template with suggested doses. No pain_limit column by design: the doctor sets the pain limit per patient at apply time.';

create index treatment_plan_templates_tenant_status_idx
  on public.treatment_plan_templates (tenant_id, status);

create index treatment_plan_template_goals_template_idx
  on public.treatment_plan_template_goals (template_id, sort_order);

create index treatment_plan_template_exercises_template_idx
  on public.treatment_plan_template_exercises (template_id, sort_order);

alter table public.treatment_plan_templates enable row level security;

alter table public.treatment_plan_template_goals enable row level security;

alter table public.treatment_plan_template_exercises enable row level security;

create policy treatment_plan_templates_select_scoped
  on public.treatment_plan_templates
  for select to authenticated
  using (public.user_has_tenant_access(tenant_id));

create policy treatment_plan_templates_write_scoped
  on public.treatment_plan_templates
  for all to authenticated
  using (
    public.user_has_tenant_access(tenant_id)
    and public.has_permission((select auth.uid()), 'treatment_plans.edit')
  )
  with check (
    public.user_has_tenant_access(tenant_id)
    and public.has_permission((select auth.uid()), 'treatment_plans.edit')
  );

create policy treatment_plan_template_goals_select_scoped
  on public.treatment_plan_template_goals
  for select to authenticated
  using (public.user_has_tenant_access(tenant_id));

create policy treatment_plan_template_goals_write_scoped
  on public.treatment_plan_template_goals
  for all to authenticated
  using (
    public.user_has_tenant_access(tenant_id)
    and public.has_permission((select auth.uid()), 'treatment_plans.edit')
  )
  with check (
    public.user_has_tenant_access(tenant_id)
    and public.has_permission((select auth.uid()), 'treatment_plans.edit')
  );

create policy treatment_plan_template_exercises_select_scoped
  on public.treatment_plan_template_exercises
  for select to authenticated
  using (public.user_has_tenant_access(tenant_id));

create policy treatment_plan_template_exercises_write_scoped
  on public.treatment_plan_template_exercises
  for all to authenticated
  using (
    public.user_has_tenant_access(tenant_id)
    and public.has_permission((select auth.uid()), 'treatment_plans.edit')
  )
  with check (
    public.user_has_tenant_access(tenant_id)
    and public.has_permission((select auth.uid()), 'treatment_plans.edit')
  );

revoke all on public.treatment_plan_templates from anon;

revoke all on public.treatment_plan_template_goals from anon;

revoke all on public.treatment_plan_template_exercises from anon;

grant select, insert, update, delete
  on public.treatment_plan_templates to authenticated;

grant select, insert, update, delete
  on public.treatment_plan_template_goals to authenticated;

grant select, insert, update, delete
  on public.treatment_plan_template_exercises to authenticated;

grant all on public.treatment_plan_templates to service_role;

grant all on public.treatment_plan_template_goals to service_role;

grant all on public.treatment_plan_template_exercises to service_role;
