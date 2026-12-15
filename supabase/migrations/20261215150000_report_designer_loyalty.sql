-- Report designer + branch letterhead + loyalty points (additive only).
--
-- IMPORTANT: this migration has NOT been applied to Production
-- (rqcmnfzfytyyicelvifk). It is recorded here for source control and
-- review only. NEVER run `supabase db push` against Production: this
-- repo's migrations directory does not match Production's applied
-- migration history (see the warning at the top of supabase/config.toml).
-- When Belal approves production application, apply these statements one
-- by one via the Supabase Management API, exactly like treatment goals,
-- home exercises, the body map, plan templates, grouped weekly booking,
-- session packages and the nutrition library. The UI degrades safely
-- ("not set up yet") while these objects do not exist yet, and booking /
-- treatment plans / packages / invoices / existing prints keep working
-- unchanged (prints fall back to clinic_profile, then the branch row).
--
-- Discovery (current schema, verified in code before building):
--   * `report_templates` already exists, but it is a GLOBAL system
--     catalogue for operational/financial reports (name/category/
--     description, seeded system rows, used by ScheduledReports together
--     with report_schedules and saved_reports). It has no tenant_id and
--     no branch_id. Reusing it for per-branch patient-facing templates
--     would mean altering a live table and mixing audiences, so this
--     phase creates a separate `patient_report_templates` table and
--     leaves the old catalogue completely untouched.
--   * `loyalty_settings` exists as a global singleton (id = 1) with no
--     tenant/branch scope and no ledger. It is not reused; loyalty here
--     is per-branch rules plus an append-only per-patient ledger.
--   * `clinic_profile` already holds per-branch name/logo/address/phone.
--     The letterhead is a new per-branch row on top of it; absent or
--     inactive, prints fall back to clinic_profile then the branch row.
--     This migration seeds nothing: no clinic's data is planted as a
--     default for other branches, and starter report templates are UI
--     suggestions the branch reviews and saves itself.
--
-- Safety rules enforced here:
--   * A report template carries no patient values, structurally: the
--     template table has no patient reference and no clinical value
--     columns at all. Values are generated at preview/print time from
--     the open patient's own rows; the generation audit stores only who
--     generated which kind of report for whom and when, never content.
--   * Nothing is sent anywhere: no WhatsApp, no email, no automatic
--     sending of reports or points. Printing is the browser print only.
--   * Loyalty earn/redeem is manual and documented: reason is NOT NULL,
--     the actor is recorded, the ledger is append-only for authenticated
--     users (select + insert only), and a trigger under a per-patient
--     advisory lock refuses any entry that would take the balance
--     negative. Redemption never discounts or edits an invoice.
--   * Points never expire silently: expiry_days only drives a
--     display-only warning in the UI; the balance never drops by itself.
--
-- Tenant isolation: RLS on every table (tenant + branch access +
-- permission), guard triggers verify branch/tenant and cross-row scope,
-- zero anon anywhere.
--
-- Rollback: docs/report-designer/rollback.sql.

create table public.branch_letterheads (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  branch_id uuid not null references public.branches(id) on delete cascade,
  display_name_ar text check (char_length(coalesce(display_name_ar, '')) <= 200),
  display_name_en text check (char_length(coalesce(display_name_en, '')) <= 200),
  logo_url text check (char_length(coalesce(logo_url, '')) <= 1500000),
  address_ar text check (char_length(coalesce(address_ar, '')) <= 500),
  address_en text check (char_length(coalesce(address_en, '')) <= 500),
  phone text check (char_length(coalesce(phone, '')) <= 50),
  whatsapp text check (char_length(coalesce(whatsapp, '')) <= 50),
  email text check (char_length(coalesce(email, '')) <= 200),
  primary_color text check (primary_color is null or primary_color ~ '^#[0-9a-fA-F]{6}$'),
  footer_ar text check (char_length(coalesce(footer_ar, '')) <= 500),
  footer_en text check (char_length(coalesce(footer_en, '')) <= 500),
  is_active boolean not null default true,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint branch_letterheads_name_present
    check (nullif(trim(coalesce(display_name_ar, '')), '') is not null
        or nullif(trim(coalesce(display_name_en, '')), '') is not null)
);

comment on table public.branch_letterheads is
  'Per-branch print letterhead (logo, display name, address, phone, primary colour, footer). Absent or inactive, prints fall back to clinic_profile then the branch row, so existing prints never break. Nothing is seeded.';

create unique index branch_letterheads_branch_uidx
  on public.branch_letterheads (branch_id);

create table public.patient_report_templates (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  branch_id uuid not null references public.branches(id) on delete cascade,
  kind text not null check (kind in ('progress', 'nutrition')),
  name text not null check (nullif(trim(name), '') is not null and char_length(name) <= 200),
  title text not null check (nullif(trim(title), '') is not null and char_length(title) <= 200),
  intro_text text check (char_length(coalesce(intro_text, '')) <= 2000),
  closing_text text check (char_length(coalesce(closing_text, '')) <= 2000),
  sections jsonb not null default '[]'::jsonb
    check (jsonb_typeof(sections) = 'array' and jsonb_array_length(sections) <= 20),
  is_active boolean not null default true,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index patient_report_templates_branch_idx
  on public.patient_report_templates (branch_id, kind, is_active);

create table public.patient_report_generations (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  branch_id uuid not null references public.branches(id) on delete cascade,
  patient_id uuid not null references public.patients(id) on delete cascade,
  template_id uuid references public.patient_report_templates(id) on delete set null,
  kind text not null check (kind in ('progress', 'nutrition')),
  action text not null default 'print' check (action in ('preview', 'print')),
  generated_by uuid not null references public.profiles(id) on delete restrict,
  created_at timestamptz not null default now()
);

comment on table public.patient_report_templates is
  'Reusable per-branch templates for patient-facing progress and nutrition reports: fixed titles, intro/closing text and visible-section configuration only. Structurally carries no patient values (no patient reference, no clinical value columns); values are generated at preview/print time from the open patient only. Separate from the global report_templates operational catalogue, which is untouched.';

comment on table public.patient_report_generations is
  'Audit of report generation: who generated which kind of report for which patient and when. Report content is never stored here. Append-only for authenticated users.';

create index patient_report_generations_patient_idx
  on public.patient_report_generations (patient_id, created_at desc);

create table public.loyalty_rules (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  branch_id uuid not null references public.branches(id) on delete cascade,
  points_per_package integer not null default 0 check (points_per_package between 0 and 100000),
  points_per_referral integer not null default 0 check (points_per_referral between 0 and 100000),
  points_per_session integer not null default 0 check (points_per_session between 0 and 100000),
  redeem_threshold_points integer not null default 0 check (redeem_threshold_points between 0 and 100000),
  redemption_value_text text check (char_length(coalesce(redemption_value_text, '')) <= 500),
  expiry_days integer check (expiry_days is null or expiry_days between 30 and 3650),
  is_active boolean not null default true,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.loyalty_rules is
  'Per-branch loyalty earn rules (package purchase/renewal, referral that actually booked, executed session), redemption threshold and value text, and an optional expiry window used for display-only warnings. Rules only suggest points; every grant is manual and documented in loyalty_ledger. Separate from the global loyalty_settings singleton, which is untouched.';

create unique index loyalty_rules_branch_uidx
  on public.loyalty_rules (branch_id);

create table public.loyalty_ledger (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  branch_id uuid not null references public.branches(id) on delete cascade,
  patient_id uuid not null references public.patients(id) on delete cascade,
  kind text not null check (kind in ('earn', 'redeem', 'reversal')),
  source text not null check (source in ('package', 'referral', 'session', 'manual', 'redemption', 'reversal')),
  points_delta integer not null check (points_delta <> 0 and points_delta between -100000 and 100000),
  reason text not null check (char_length(trim(reason)) >= 3 and char_length(reason) <= 500),
  reference_text text check (char_length(coalesce(reference_text, '')) <= 500),
  related_patient_id uuid references public.patients(id) on delete set null,
  reverses_entry_id uuid references public.loyalty_ledger(id) on delete restrict,
  created_by uuid not null references public.profiles(id) on delete restrict,
  created_at timestamptz not null default now(),
  constraint loyalty_ledger_delta_matches_kind check (
    (kind = 'earn' and points_delta > 0 and source in ('package', 'referral', 'session', 'manual'))
    or (kind = 'redeem' and points_delta < 0 and source = 'redemption')
    or (kind = 'reversal' and source = 'reversal' and reverses_entry_id is not null)
  ),
  constraint loyalty_ledger_related_not_self
    check (related_patient_id is null or related_patient_id <> patient_id)
);

comment on table public.loyalty_ledger is
  'Append-only loyalty points ledger per patient and branch: manual documented earn/redeem/reversal entries with reason, reference and actor. Balance is the sum of points_delta and a trigger refuses any entry that would take it negative. Redemption never discounts or edits an invoice automatically, and points never expire silently.';

create index loyalty_ledger_patient_idx
  on public.loyalty_ledger (branch_id, patient_id, created_at desc);

create unique index loyalty_ledger_reverses_uidx
  on public.loyalty_ledger (reverses_entry_id)
  where reverses_entry_id is not null;

-- Guard: the branch must belong to the stated tenant on every new table,
-- so denormalised scope columns can never point at another tenant.
create or replace function public.guard_report_designer_branch_tenant()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_branch public.branches%rowtype;
begin
  select * into v_branch from public.branches where id = new.branch_id;
  if not found or v_branch.tenant_id <> new.tenant_id then
    raise exception 'report_designer_scope_mismatch';
  end if;
  return new;
end;
$$;

revoke all on function public.guard_report_designer_branch_tenant() from public, anon, authenticated;

create trigger branch_letterheads_scope_guard
  before insert or update on public.branch_letterheads
  for each row execute function public.guard_report_designer_branch_tenant();

create trigger patient_report_templates_scope_guard
  before insert or update on public.patient_report_templates
  for each row execute function public.guard_report_designer_branch_tenant();

create trigger patient_report_generations_scope_guard
  before insert or update on public.patient_report_generations
  for each row execute function public.guard_report_designer_branch_tenant();

create trigger loyalty_rules_scope_guard
  before insert or update on public.loyalty_rules
  for each row execute function public.guard_report_designer_branch_tenant();

create trigger loyalty_ledger_scope_guard
  before insert or update on public.loyalty_ledger
  for each row execute function public.guard_report_designer_branch_tenant();

-- Guard: a generation audit row may only reference a template from the
-- same tenant/branch and of the same kind.
create or replace function public.guard_report_generation_template_scope()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_template public.patient_report_templates%rowtype;
begin
  if new.template_id is not null then
    select * into v_template from public.patient_report_templates where id = new.template_id;
    if not found
       or v_template.tenant_id <> new.tenant_id
       or v_template.branch_id <> new.branch_id
       or v_template.kind <> new.kind then
      raise exception 'report_generation_template_scope_mismatch';
    end if;
  end if;
  return new;
end;
$$;

revoke all on function public.guard_report_generation_template_scope() from public, anon, authenticated;

create trigger patient_report_generations_template_guard
  before insert or update on public.patient_report_generations
  for each row execute function public.guard_report_generation_template_scope();

-- Guard: loyalty balance can never go negative, and a reversal must
-- exactly cancel an entry of the same patient/branch/tenant. The
-- advisory lock serialises concurrent entries for one patient+branch so
-- two simultaneous redemptions cannot both pass the balance check.
create or replace function public.guard_loyalty_ledger_balance()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_original public.loyalty_ledger%rowtype;
  v_balance integer;
begin
  perform pg_advisory_xact_lock(hashtext(new.patient_id::text || ':' || new.branch_id::text));
  if new.kind = 'reversal' then
    select * into v_original from public.loyalty_ledger where id = new.reverses_entry_id;
    if not found
       or v_original.tenant_id <> new.tenant_id
       or v_original.branch_id <> new.branch_id
       or v_original.patient_id <> new.patient_id
       or v_original.kind = 'reversal'
       or new.points_delta <> -v_original.points_delta then
      raise exception 'loyalty_reversal_mismatch';
    end if;
  end if;
  select coalesce(sum(points_delta), 0) into v_balance
    from public.loyalty_ledger
   where tenant_id = new.tenant_id
     and branch_id = new.branch_id
     and patient_id = new.patient_id;
  if v_balance + new.points_delta < 0 then
    raise exception 'loyalty_insufficient_balance';
  end if;
  return new;
end;
$$;

revoke all on function public.guard_loyalty_ledger_balance() from public, anon, authenticated;

create trigger loyalty_ledger_balance_guard
  before insert on public.loyalty_ledger
  for each row execute function public.guard_loyalty_ledger_balance();

alter table public.branch_letterheads enable row level security;

alter table public.patient_report_templates enable row level security;

alter table public.patient_report_generations enable row level security;

alter table public.loyalty_rules enable row level security;

alter table public.loyalty_ledger enable row level security;

create policy branch_letterheads_select_scoped
  on public.branch_letterheads
  for select to authenticated
  using (
    public.user_has_tenant_access(tenant_id)
    and public.user_has_branch_access(branch_id)
    and (
      public.has_permission((select auth.uid()), 'medical_records.view')
      or public.has_permission((select auth.uid()), 'treatment_plans.view')
      or public.has_permission((select auth.uid()), 'invoices.view')
      or public.has_permission((select auth.uid()), 'settings.view')
    )
  );

create policy branch_letterheads_write_scoped
  on public.branch_letterheads
  for all to authenticated
  using (
    public.user_has_tenant_access(tenant_id)
    and public.user_has_branch_access(branch_id)
    and public.has_permission((select auth.uid()), 'settings.edit')
  )
  with check (
    public.user_has_tenant_access(tenant_id)
    and public.user_has_branch_access(branch_id)
    and public.has_permission((select auth.uid()), 'settings.edit')
  );

create policy patient_report_templates_select_scoped
  on public.patient_report_templates
  for select to authenticated
  using (
    public.user_has_tenant_access(tenant_id)
    and public.user_has_branch_access(branch_id)
    and (
      public.has_permission((select auth.uid()), 'medical_records.view')
      or public.has_permission((select auth.uid()), 'treatment_plans.view')
    )
  );

create policy patient_report_templates_write_scoped
  on public.patient_report_templates
  for all to authenticated
  using (
    public.user_has_tenant_access(tenant_id)
    and public.user_has_branch_access(branch_id)
    and public.has_permission((select auth.uid()), 'medical_records.edit')
  )
  with check (
    public.user_has_tenant_access(tenant_id)
    and public.user_has_branch_access(branch_id)
    and public.has_permission((select auth.uid()), 'medical_records.edit')
  );

create policy patient_report_generations_select_scoped
  on public.patient_report_generations
  for select to authenticated
  using (
    public.user_has_tenant_access(tenant_id)
    and public.user_has_branch_access(branch_id)
    and (
      public.has_permission((select auth.uid()), 'medical_records.view')
      or public.has_permission((select auth.uid()), 'treatment_plans.view')
    )
  );

create policy patient_report_generations_insert_scoped
  on public.patient_report_generations
  for insert to authenticated
  with check (
    public.user_has_tenant_access(tenant_id)
    and public.user_has_branch_access(branch_id)
    and generated_by = (select auth.uid())
    and (
      public.has_permission((select auth.uid()), 'medical_records.view')
      or public.has_permission((select auth.uid()), 'treatment_plans.view')
    )
  );

create policy loyalty_rules_select_scoped
  on public.loyalty_rules
  for select to authenticated
  using (
    public.user_has_tenant_access(tenant_id)
    and public.user_has_branch_access(branch_id)
    and (
      public.has_permission((select auth.uid()), 'invoices.view')
      or public.has_permission((select auth.uid()), 'medical_records.view')
      or public.has_permission((select auth.uid()), 'settings.view')
    )
  );

create policy loyalty_rules_write_scoped
  on public.loyalty_rules
  for all to authenticated
  using (
    public.user_has_tenant_access(tenant_id)
    and public.user_has_branch_access(branch_id)
    and (
      public.has_permission((select auth.uid()), 'invoices.edit')
      or public.has_permission((select auth.uid()), 'settings.edit')
    )
  )
  with check (
    public.user_has_tenant_access(tenant_id)
    and public.user_has_branch_access(branch_id)
    and (
      public.has_permission((select auth.uid()), 'invoices.edit')
      or public.has_permission((select auth.uid()), 'settings.edit')
    )
  );

create policy loyalty_ledger_select_scoped
  on public.loyalty_ledger
  for select to authenticated
  using (
    public.user_has_tenant_access(tenant_id)
    and public.user_has_branch_access(branch_id)
    and (
      public.has_permission((select auth.uid()), 'invoices.view')
      or public.has_permission((select auth.uid()), 'medical_records.view')
    )
  );

create policy loyalty_ledger_insert_scoped
  on public.loyalty_ledger
  for insert to authenticated
  with check (
    public.user_has_tenant_access(tenant_id)
    and public.user_has_branch_access(branch_id)
    and created_by = (select auth.uid())
    and (
      public.has_permission((select auth.uid()), 'invoices.create')
      or public.has_permission((select auth.uid()), 'invoices.edit')
    )
  );

revoke all on public.branch_letterheads from anon;

revoke all on public.patient_report_templates from anon;

revoke all on public.patient_report_generations from anon;

revoke all on public.loyalty_rules from anon;

revoke all on public.loyalty_ledger from anon;

grant select, insert, update, delete on public.branch_letterheads to authenticated;

grant select, insert, update, delete on public.patient_report_templates to authenticated;

grant select, insert, update, delete on public.loyalty_rules to authenticated;

-- Append-only audit/ledger: authenticated users can read and add rows,
-- never rewrite or delete history.
revoke update, delete on public.patient_report_generations from authenticated;

grant select, insert on public.patient_report_generations to authenticated;

revoke update, delete on public.loyalty_ledger from authenticated;

grant select, insert on public.loyalty_ledger to authenticated;

grant all on public.branch_letterheads to service_role;

grant all on public.patient_report_templates to service_role;

grant all on public.patient_report_generations to service_role;

grant all on public.loyalty_rules to service_role;

grant all on public.loyalty_ledger to service_role;
