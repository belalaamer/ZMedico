-- Home exercises in a treatment plan (additive only).
--
-- IMPORTANT: this migration has NOT been applied to Production
-- (rqcmnfzfytyyicelvifk). It is recorded here for source control and review
-- only. NEVER run `supabase db push` against Production: this repo's
-- migrations directory does not match Production's applied migration
-- history (see the warning at the top of supabase/config.toml). When Belal
-- approves production application, apply these statements one by one via
-- the Supabase Management API, exactly like the patient-memory layer
-- (20261212000000_patient_memory_layer.sql), the nightly review
-- (20261213230000_nightly_conversation_review.sql), and treatment goals
-- (20261214150000_treatment_plan_goals.sql). The UI degrades safely while
-- these tables do not exist yet.
--
-- What this adds (nothing existing is altered):
--   1. home_exercise_prescriptions -- one doctor-prescribed home exercise
--      per row on an existing treatment plan, from the built-in library
--      (library_key) or free entry, with dose, schedule, an optional link
--      to a measurable goal, and a pain limit the DOCTOR sets per patient
--      (never a fixed system number). Nothing is prescribed automatically.
--   2. home_exercise_logs -- one execution log per attempt: done /
--      partial / missed, pain during (0-10), difficulty (0-10), next-day
--      pain versus usual, and a new numbness/weakness flag. Alerts are
--      computed in the app and displayed only; nothing is ever sent.
-- Weekly adherence is computed in the app (src/lib/homeExercises.ts),
-- never stored, so it cannot drift.
--
-- Rollback: docs/home-exercises/rollback.sql (drops only what this adds).

create table public.home_exercise_prescriptions (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  branch_id uuid references public.branches(id) on delete set null,
  treatment_plan_id uuid not null references public.treatment_plans(id) on delete cascade,
  patient_id uuid not null references public.patients(id) on delete cascade,
  goal_id uuid references public.treatment_plan_goals(id) on delete set null,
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
  start_date date not null default current_date,
  end_date date,
  -- Pain ceiling set by the doctor for this patient; null until set.
  pain_limit numeric check (pain_limit between 0 and 10),
  doctor_note text,
  video_url text,
  status text not null default 'active'
    check (status in ('active', 'paused', 'completed', 'cancelled')),
  paused_from date,
  paused_until date,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint home_exercise_prescriptions_dates check (
    end_date is null or end_date >= start_date
  )
);

comment on table public.home_exercise_prescriptions is
  'Doctor-prescribed home exercises on a treatment plan (library or free entry) with dose, schedule, optional goal link, and a doctor-set pain limit. Nothing is prescribed automatically. Tenant isolation via RLS (user_has_tenant_access).';

create table public.home_exercise_logs (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  prescription_id uuid not null references public.home_exercise_prescriptions(id) on delete cascade,
  logged_date date not null default current_date,
  status text not null check (status in ('done', 'partial', 'missed')),
  pain_during numeric check (pain_during between 0 and 10),
  difficulty numeric check (difficulty between 0 and 10),
  next_day_pain text check (next_day_pain in ('less', 'same', 'higher')),
  new_symptoms boolean not null default false,
  note text,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now()
);

comment on table public.home_exercise_logs is
  'Execution logs for a home-exercise prescription: done/partial/missed, pain and difficulty 0-10, next-day pain, new numbness/weakness flag. Alerts are display-only in the app; nothing is sent. Each log can feed patient memory once that flag is on; nothing is retained while it is off.';

create index home_exercise_prescriptions_plan_idx
  on public.home_exercise_prescriptions (treatment_plan_id);

create index home_exercise_prescriptions_tenant_patient_idx
  on public.home_exercise_prescriptions (tenant_id, patient_id);

create index home_exercise_logs_prescription_idx
  on public.home_exercise_logs (prescription_id, logged_date desc);

alter table public.home_exercise_prescriptions enable row level security;

alter table public.home_exercise_logs enable row level security;

create policy home_exercise_prescriptions_select_scoped
  on public.home_exercise_prescriptions
  for select to authenticated
  using (public.user_has_tenant_access(tenant_id));

create policy home_exercise_prescriptions_write_scoped
  on public.home_exercise_prescriptions
  for all to authenticated
  using (
    public.user_has_tenant_access(tenant_id)
    and public.has_permission((select auth.uid()), 'treatment_plans.edit')
  )
  with check (
    public.user_has_tenant_access(tenant_id)
    and public.has_permission((select auth.uid()), 'treatment_plans.edit')
  );

create policy home_exercise_logs_select_scoped
  on public.home_exercise_logs
  for select to authenticated
  using (public.user_has_tenant_access(tenant_id));

create policy home_exercise_logs_write_scoped
  on public.home_exercise_logs
  for all to authenticated
  using (
    public.user_has_tenant_access(tenant_id)
    and public.has_permission((select auth.uid()), 'treatment_plans.edit')
  )
  with check (
    public.user_has_tenant_access(tenant_id)
    and public.has_permission((select auth.uid()), 'treatment_plans.edit')
  );

revoke all on public.home_exercise_prescriptions from anon;

revoke all on public.home_exercise_logs from anon;

grant select, insert, update, delete
  on public.home_exercise_prescriptions to authenticated;

grant select, insert, update, delete
  on public.home_exercise_logs to authenticated;

grant all on public.home_exercise_prescriptions to service_role;

grant all on public.home_exercise_logs to service_role;
