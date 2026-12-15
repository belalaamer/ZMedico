-- Session packages with automatic consumption and internal expiry alerts
-- (additive only).
--
-- IMPORTANT: this migration has NOT been applied to Production
-- (rqcmnfzfytyyicelvifk). It is recorded here for source control and review
-- only. NEVER run `supabase db push` against Production: this repo's
-- migrations directory does not match Production's applied migration
-- history (see the warning at the top of supabase/config.toml). When Belal
-- approves production application, apply these statements one by one via
-- the Supabase Management API, exactly like treatment goals
-- (20261214150000_treatment_plan_goals.sql), home exercises
-- (20261214170000_home_exercises.sql), the body map
-- (20261214190000_body_map.sql), plan templates
-- (20261214210000_treatment_plan_templates.sql), and grouped weekly
-- booking (20261215090000_grouped_weekly_booking.sql). The UI degrades
-- safely ("not set up yet") while these objects do not exist yet, and
-- booking / treatment plans / invoices keep working unchanged.
--
-- Discovery (current schema, verified in code before building):
--   * There is no standalone session-package table. subscription_plans is
--     the SaaS tenant catalogue, coupons are discounts, and the patient
--     wallet is a money balance; none is a session balance.
--   * The closest existing balance is treatment_plans.total_sessions with
--     treatment_sessions rows (pending / completed / missed / cancelled,
--     optionally linked to an appointment). Grouped booking only warns
--     against that balance; nothing consumed it automatically.
--   * appointments statuses: scheduled / confirmed / in_progress /
--     completed / cancelled / no_show / departed. Completing a treatment
--     session in the UI syncs its linked appointment to completed, so the
--     appointment transition is the reliable "session executed" signal.
--     `departed` is ambiguous and never consumes.
--   * invoices carry patient/branch/total/paid_amount; invoice_items are
--     service/product/procedure lines. A treatment plan may display a
--     linked invoice, but creating one only presets the patient. Package
--     billing is therefore display/link only here: selling a package
--     never creates or edits an invoice; it may link an existing one.
--
-- What this adds (nothing existing is altered except one nullable
-- additive column on appointments):
--   1. session_package_definitions -- name, session count, price,
--      validity days, per branch.
--   2. patient_session_packages -- a sold package: snapshot of name /
--      sessions / price, start + expiry dates, optional treatment-plan
--      and invoice links (documentation only).
--   3. session_package_consumptions -- the auditable ledger. Balance is
--      always total_sessions + sum(delta); there is no mutable counter
--      to drift. Charges are -1, reversals +1, uncovered completions 0.
--   4. appointments.session_package_id + a scope guard.
--   5. Consumption triggers: completing a linked appointment (or a plan
--      session with no appointment) charges exactly once; reopening and
--      re-completing never double-charges; cancelling / no-show after a
--      charge auto-reverses with a system ledger entry; cancelled /
--      no-show never deduct by default. Zero balance, expired, cancelled
--      or not-yet-started packages record an uncovered completion
--      (delta 0) instead of going negative or blocking the visit.
--   6. RPCs for defining, selling, cancelling, documented reversal,
--      documented no-show charge override, and linking a booked series.
--   7. Alerts (low balance / expiring soon / expired / exhausted) are
--      computed for display inside the system only. Nothing is sent:
--      no WhatsApp and no external message of any kind.
--
-- Tenant isolation: RLS on all three tables (tenant + branch access +
-- appointments.view / invoices.view / treatment_plans.view for reads, no
-- direct client writes), RPCs check permissions, tenant and branch.
-- No anon anywhere.
--
-- Rollback: docs/session-packages/rollback.sql.

create table public.session_package_definitions (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  branch_id uuid not null references public.branches(id) on delete cascade,
  name_ar text,
  name_en text,
  total_sessions integer not null check (total_sessions between 1 and 200),
  price numeric(12,2) not null default 0 check (price >= 0),
  validity_days integer not null check (validity_days between 1 and 1095),
  is_active boolean not null default true,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint session_package_definitions_name_present
    check (nullif(trim(coalesce(name_ar, '')), '') is not null
        or nullif(trim(coalesce(name_en, '')), '') is not null)
);

comment on table public.session_package_definitions is
  'Sellable session-package definitions per branch: name, session count, price, validity days. Sold packages snapshot these values, so editing a definition never rewrites a sold package. Writes only through the session-package RPCs; tenant isolation via RLS.';

create table public.patient_session_packages (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  branch_id uuid not null references public.branches(id) on delete cascade,
  patient_id uuid not null references public.patients(id) on delete cascade,
  definition_id uuid not null references public.session_package_definitions(id) on delete restrict,
  treatment_plan_id uuid references public.treatment_plans(id) on delete set null,
  invoice_id uuid references public.invoices(id) on delete set null,
  name_ar text,
  name_en text,
  total_sessions integer not null check (total_sessions between 1 and 200),
  price numeric(12,2) not null default 0 check (price >= 0),
  starts_on date not null,
  expires_on date not null,
  status text not null default 'active' check (status in ('active', 'cancelled')),
  cancel_reason text,
  cancelled_by uuid references public.profiles(id) on delete set null,
  cancelled_at timestamptz,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint patient_session_packages_dates_valid check (expires_on >= starts_on)
);

comment on table public.patient_session_packages is
  'A session package sold to a patient: snapshot name/sessions/price, start and expiry (last usable day, inclusive), optional treatment-plan and invoice links for documentation only. Remaining balance is derived from session_package_consumptions, never stored. Expired/exhausted are derived states; only cancellation is stored.';

create table public.session_package_consumptions (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  branch_id uuid not null references public.branches(id) on delete cascade,
  patient_package_id uuid not null references public.patient_session_packages(id) on delete restrict,
  appointment_id uuid references public.appointments(id) on delete restrict,
  treatment_session_id uuid references public.treatment_sessions(id) on delete restrict,
  kind text not null check (kind in ('consumption', 'no_show_charge', 'uncovered_completion', 'reversal')),
  delta integer not null check (delta in (-1, 0, 1)),
  reason text,
  reverses_id uuid references public.session_package_consumptions(id) on delete restrict,
  reversed_at timestamptz,
  reversed_by uuid references public.profiles(id) on delete set null,
  reverse_reason text,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  constraint session_package_consumptions_delta_matches_kind check (
    (kind in ('consumption', 'no_show_charge') and delta = -1)
    or (kind = 'uncovered_completion' and delta = 0)
    or (kind = 'reversal' and delta in (0, 1) and reverses_id is not null)
  ),
  constraint session_package_consumptions_reason_for_override check (
    kind not in ('no_show_charge', 'reversal')
    or nullif(trim(coalesce(reason, '')), '') is not null
  )
);

comment on table public.session_package_consumptions is
  'Auditable session-package ledger: consumption and documented no-show charges (-1), reversals (+1, or 0 when reversing an uncovered completion), and uncovered completions (0: executed with zero balance / expired / cancelled / not yet started). Balance = package total + sum(delta). Partial unique indexes guarantee at most one active charge per appointment and per treatment session, so reopening and re-completing never double-charges.';

alter table public.appointments
  add column session_package_id uuid
    references public.patient_session_packages(id) on delete restrict;

comment on column public.appointments.session_package_id is
  'Sold session package this appointment will consume when completed, if any. Scope-guarded to the same patient and branch; immutable while an active ledger charge exists for the appointment.';

create index session_package_definitions_branch_idx
  on public.session_package_definitions (branch_id, is_active, created_at desc);

create index patient_session_packages_branch_patient_idx
  on public.patient_session_packages (branch_id, patient_id, expires_on);

create index patient_session_packages_plan_idx
  on public.patient_session_packages (treatment_plan_id)
  where treatment_plan_id is not null;

create index session_package_consumptions_package_idx
  on public.session_package_consumptions (patient_package_id, created_at desc);

create unique index session_package_consumptions_active_appointment_uidx
  on public.session_package_consumptions (appointment_id)
  where appointment_id is not null
    and kind in ('consumption', 'no_show_charge', 'uncovered_completion')
    and reversed_at is null;

create unique index session_package_consumptions_active_session_uidx
  on public.session_package_consumptions (treatment_session_id)
  where treatment_session_id is not null
    and kind in ('consumption', 'no_show_charge', 'uncovered_completion')
    and reversed_at is null;

create index appointments_session_package_idx
  on public.appointments (session_package_id, scheduled_at)
  where session_package_id is not null;

alter table public.session_package_definitions enable row level security;

alter table public.patient_session_packages enable row level security;

alter table public.session_package_consumptions enable row level security;

create policy session_package_definitions_select_scoped
  on public.session_package_definitions
  for select to authenticated
  using (
    public.user_has_tenant_access(tenant_id)
    and public.user_has_branch_access(branch_id)
    and (
      public.has_permission((select auth.uid()), 'appointments.view')
      or public.has_permission((select auth.uid()), 'invoices.view')
      or public.has_permission((select auth.uid()), 'treatment_plans.view')
    )
  );

create policy patient_session_packages_select_scoped
  on public.patient_session_packages
  for select to authenticated
  using (
    public.user_has_tenant_access(tenant_id)
    and public.user_has_branch_access(branch_id)
    and (
      public.has_permission((select auth.uid()), 'appointments.view')
      or public.has_permission((select auth.uid()), 'invoices.view')
      or public.has_permission((select auth.uid()), 'treatment_plans.view')
    )
  );

create policy session_package_consumptions_select_scoped
  on public.session_package_consumptions
  for select to authenticated
  using (
    public.user_has_tenant_access(tenant_id)
    and public.user_has_branch_access(branch_id)
    and (
      public.has_permission((select auth.uid()), 'appointments.view')
      or public.has_permission((select auth.uid()), 'invoices.view')
      or public.has_permission((select auth.uid()), 'treatment_plans.view')
    )
  );

revoke all on public.session_package_definitions from anon;

revoke all on public.patient_session_packages from anon;

revoke all on public.session_package_consumptions from anon;

revoke insert, update, delete on public.session_package_definitions from authenticated;

revoke insert, update, delete on public.patient_session_packages from authenticated;

revoke insert, update, delete on public.session_package_consumptions from authenticated;

grant select on public.session_package_definitions to authenticated;

grant select on public.patient_session_packages to authenticated;

grant select on public.session_package_consumptions to authenticated;

grant all on public.session_package_definitions to service_role;

grant all on public.patient_session_packages to service_role;

grant all on public.session_package_consumptions to service_role;

-- Remaining balance for one package, derived from the ledger.
create or replace function public.session_package_remaining(p_package_id uuid)
returns integer
language sql
stable
security definer
set search_path = public
as $$
  select greatest(0, p.total_sessions + coalesce((
    select sum(c.delta) from public.session_package_consumptions c
    where c.patient_package_id = p.id
  ), 0))::integer
  from public.patient_session_packages p
  where p.id = p_package_id;
$$;

revoke all on function public.session_package_remaining(uuid) from public, anon, authenticated;

-- Charge one session, or record an uncovered completion. Serializes on
-- the package row so concurrent completions cannot overdraw the balance.
-- Returns 'charged', 'uncovered', or 'already' (active charge exists).
create or replace function public.session_package_charge(
  p_package_id uuid,
  p_appointment_id uuid,
  p_treatment_session_id uuid,
  p_kind text,
  p_reason text,
  p_actor uuid
)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_pkg public.patient_session_packages%rowtype;
  v_today date := (now() at time zone 'Africa/Cairo')::date;
  v_remaining integer;
  v_unavailable text;
begin
  select * into v_pkg
  from public.patient_session_packages
  where id = p_package_id
  for update;

  if not found then
    return 'already';
  end if;

  if exists (
    select 1 from public.session_package_consumptions c
    where c.reversed_at is null
      and c.kind in ('consumption', 'no_show_charge', 'uncovered_completion')
      and (
        (p_appointment_id is not null and c.appointment_id = p_appointment_id)
        or (p_treatment_session_id is not null and c.treatment_session_id = p_treatment_session_id)
      )
  ) then
    return 'already';
  end if;

  v_remaining := public.session_package_remaining(p_package_id);

  v_unavailable := case
    when v_pkg.status = 'cancelled' then 'package_cancelled'
    when v_today < v_pkg.starts_on then 'package_not_started'
    when v_today > v_pkg.expires_on then 'package_expired'
    when v_remaining <= 0 then 'package_exhausted'
    else null
  end;

  if v_unavailable is not null then
    if p_kind = 'no_show_charge' then
      raise exception 'session_package_unavailable:%', v_unavailable;
    end if;
    insert into public.session_package_consumptions (
      tenant_id, branch_id, patient_package_id, appointment_id,
      treatment_session_id, kind, delta, reason, created_by
    ) values (
      v_pkg.tenant_id, v_pkg.branch_id, v_pkg.id, p_appointment_id,
      p_treatment_session_id, 'uncovered_completion', 0,
      coalesce(nullif(trim(coalesce(p_reason, '')), ''), v_unavailable), p_actor
    );
    return 'uncovered';
  end if;

  insert into public.session_package_consumptions (
    tenant_id, branch_id, patient_package_id, appointment_id,
    treatment_session_id, kind, delta, reason, created_by
  ) values (
    v_pkg.tenant_id, v_pkg.branch_id, v_pkg.id, p_appointment_id,
    p_treatment_session_id, p_kind, -1,
    nullif(trim(coalesce(p_reason, '')), ''), p_actor
  );
  return 'charged';
end;
$$;

revoke all on function public.session_package_charge(uuid, uuid, uuid, text, text, uuid)
  from public, anon, authenticated;

-- Give back the active charge for an appointment/session, with a ledger
-- reversal entry. Explicit no-show charges are never auto-reversed; they
-- need the documented manual reversal RPC.
create or replace function public.session_package_auto_reverse(
  p_appointment_id uuid,
  p_treatment_session_id uuid,
  p_reason text,
  p_actor uuid
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_charge public.session_package_consumptions%rowtype;
begin
  select * into v_charge
  from public.session_package_consumptions c
  where c.reversed_at is null
    and c.kind in ('consumption', 'uncovered_completion')
    and (
      (p_appointment_id is not null and c.appointment_id = p_appointment_id)
      or (p_treatment_session_id is not null and c.treatment_session_id = p_treatment_session_id)
    )
  order by c.created_at desc
  limit 1
  for update;

  if not found then
    return false;
  end if;

  update public.session_package_consumptions
  set reversed_at = now(), reversed_by = p_actor, reverse_reason = p_reason
  where id = v_charge.id;

  insert into public.session_package_consumptions (
    tenant_id, branch_id, patient_package_id, appointment_id,
    treatment_session_id, kind, delta, reason, reverses_id, created_by
  ) values (
    v_charge.tenant_id, v_charge.branch_id, v_charge.patient_package_id,
    v_charge.appointment_id, v_charge.treatment_session_id,
    'reversal', -v_charge.delta, p_reason, v_charge.id, p_actor
  );
  return true;
end;
$$;

revoke all on function public.session_package_auto_reverse(uuid, uuid, text, uuid)
  from public, anon, authenticated;

-- Resolve the package for an appointment: explicit link first, otherwise
-- the earliest-expiring active package linked to the treatment plan of a
-- treatment session attached to this appointment.
create or replace function public.session_package_for_appointment(
  p_appointment_id uuid,
  p_linked_package_id uuid,
  out package_id uuid,
  out treatment_session_id uuid
)
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  package_id := p_linked_package_id;
  select ts.id into treatment_session_id
  from public.treatment_sessions ts
  where ts.appointment_id = p_appointment_id
  order by ts.session_number
  limit 1;

  if package_id is null and treatment_session_id is not null then
    select p.id into package_id
    from public.treatment_sessions ts
    join public.patient_session_packages p
      on p.treatment_plan_id = ts.treatment_plan_id
     and p.status = 'active'
    where ts.id = treatment_session_id
    order by p.expires_on, p.created_at
    limit 1;
  end if;
end;
$$;

revoke all on function public.session_package_for_appointment(uuid, uuid)
  from public, anon, authenticated;

create or replace function public.consume_session_package_on_appointment()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_package_id uuid;
  v_session_id uuid;
begin
  if tg_op = 'INSERT' then
    if new.status::text <> 'completed' or new.deleted_at is not null then
      return new;
    end if;
  elsif old.status::text = new.status::text then
    return new;
  end if;

  select package_id, treatment_session_id
    into v_package_id, v_session_id
  from public.session_package_for_appointment(new.id, new.session_package_id);

  if v_package_id is null then
    return new;
  end if;

  if new.status::text = 'completed' then
    perform public.session_package_charge(
      v_package_id, new.id, v_session_id, 'consumption', null, auth.uid()
    );
  elsif new.status::text in ('cancelled', 'no_show') then
    perform public.session_package_auto_reverse(
      new.id, v_session_id,
      'auto_reverse_appointment_' || new.status::text, auth.uid()
    );
  end if;
  -- Reopening to scheduled/confirmed/in_progress keeps the charge: the
  -- session happened, and re-completing is deduped by the active charge.
  -- Giving the session back is the documented reversal RPC.
  return new;
end;
$$;

revoke all on function public.consume_session_package_on_appointment()
  from public, anon, authenticated;

drop trigger if exists trg_consume_session_package_appointment_insert on public.appointments;

create trigger trg_consume_session_package_appointment_insert
  after insert on public.appointments
  for each row execute function public.consume_session_package_on_appointment();

drop trigger if exists trg_consume_session_package_appointment_update on public.appointments;

create trigger trg_consume_session_package_appointment_update
  after update of status on public.appointments
  for each row execute function public.consume_session_package_on_appointment();

-- Plan sessions completed without an appointment consume through their
-- plan's package. Sessions with an appointment are owned by the
-- appointment trigger (the UI syncs the appointment to completed), so
-- the same visit can never charge twice.
create or replace function public.consume_session_package_on_treatment_session()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_package_id uuid;
begin
  if new.appointment_id is not null then
    return new;
  end if;
  if tg_op = 'UPDATE' and old.status = new.status then
    return new;
  end if;

  select p.id into v_package_id
  from public.patient_session_packages p
  where p.treatment_plan_id = new.treatment_plan_id
    and p.status = 'active'
  order by p.expires_on, p.created_at
  limit 1;

  if v_package_id is null then
    return new;
  end if;

  if new.status = 'completed' then
    perform public.session_package_charge(
      v_package_id, null, new.id, 'consumption', null, auth.uid()
    );
  elsif new.status in ('missed', 'cancelled') then
    perform public.session_package_auto_reverse(
      null, new.id, 'auto_reverse_session_' || new.status, auth.uid()
    );
  end if;
  return new;
end;
$$;

revoke all on function public.consume_session_package_on_treatment_session()
  from public, anon, authenticated;

drop trigger if exists trg_consume_session_package_session_insert on public.treatment_sessions;

create trigger trg_consume_session_package_session_insert
  after insert on public.treatment_sessions
  for each row execute function public.consume_session_package_on_treatment_session();

drop trigger if exists trg_consume_session_package_session_update on public.treatment_sessions;

create trigger trg_consume_session_package_session_update
  after update of status on public.treatment_sessions
  for each row execute function public.consume_session_package_on_treatment_session();

-- Scope guard for the appointment -> package link.
create or replace function public.guard_appointment_session_package()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_pkg public.patient_session_packages%rowtype;
  v_link_changed boolean;
  v_today date := (now() at time zone 'Africa/Cairo')::date;
begin
  if new.session_package_id is null then
    return new;
  end if;

  select * into v_pkg
  from public.patient_session_packages
  where id = new.session_package_id;

  if not found
     or v_pkg.patient_id is distinct from new.patient_id
     or v_pkg.branch_id is distinct from new.branch_id then
    raise exception 'session_package_scope_mismatch';
  end if;

  v_link_changed := tg_op = 'INSERT'
    or old.session_package_id is distinct from new.session_package_id;

  if v_link_changed then
    if tg_op = 'UPDATE' and exists (
      select 1 from public.session_package_consumptions c
      where c.appointment_id = new.id
        and c.reversed_at is null
        and c.kind in ('consumption', 'no_show_charge', 'uncovered_completion')
    ) then
      raise exception 'session_package_link_immutable_after_charge';
    end if;
    if v_pkg.status = 'cancelled' then
      raise exception 'session_package_unavailable:package_cancelled';
    end if;
    if v_today > v_pkg.expires_on then
      raise exception 'session_package_unavailable:package_expired';
    end if;
    if public.session_package_remaining(v_pkg.id) <= 0 then
      raise exception 'session_package_unavailable:package_exhausted';
    end if;
  end if;

  return new;
end;
$$;

revoke all on function public.guard_appointment_session_package()
  from public, anon, authenticated;

drop trigger if exists trg_guard_appointment_session_package on public.appointments;

create trigger trg_guard_appointment_session_package
  before insert or update of session_package_id, patient_id, branch_id
  on public.appointments
  for each row execute function public.guard_appointment_session_package();

create or replace function public.create_session_package_definition(
  p_branch_id uuid,
  p_name_ar text,
  p_name_en text,
  p_total_sessions integer,
  p_price numeric,
  p_validity_days integer
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_branch public.branches%rowtype;
  v_id uuid;
begin
  if auth.uid() is null
     or not public.has_permission(auth.uid(), 'invoices.edit') then
    raise exception 'session_package_forbidden';
  end if;

  select * into v_branch
  from public.branches
  where id = p_branch_id and is_active = true;

  if not found then
    raise exception 'branch_unavailable';
  end if;

  if not public.user_has_branch_access(p_branch_id)
     or not public.user_has_tenant_access(v_branch.tenant_id) then
    raise exception 'session_package_forbidden';
  end if;

  insert into public.session_package_definitions (
    tenant_id, branch_id, name_ar, name_en, total_sessions, price,
    validity_days, created_by
  ) values (
    v_branch.tenant_id, p_branch_id,
    nullif(trim(coalesce(p_name_ar, '')), ''),
    nullif(trim(coalesce(p_name_en, '')), ''),
    p_total_sessions, coalesce(p_price, 0), p_validity_days, auth.uid()
  )
  returning id into v_id;

  return jsonb_build_object('definition_id', v_id);
end;
$$;

revoke all on function public.create_session_package_definition(uuid, text, text, integer, numeric, integer)
  from public, anon;

grant execute on function public.create_session_package_definition(uuid, text, text, integer, numeric, integer)
  to authenticated, service_role;

create or replace function public.update_session_package_definition(
  p_definition_id uuid,
  p_name_ar text,
  p_name_en text,
  p_total_sessions integer,
  p_price numeric,
  p_validity_days integer,
  p_is_active boolean
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_def public.session_package_definitions%rowtype;
begin
  if auth.uid() is null
     or not public.has_permission(auth.uid(), 'invoices.edit') then
    raise exception 'session_package_forbidden';
  end if;

  select * into v_def
  from public.session_package_definitions
  where id = p_definition_id
  for update;

  if not found then
    raise exception 'session_package_definition_not_found';
  end if;

  if not public.user_has_branch_access(v_def.branch_id)
     or not public.user_has_tenant_access(v_def.tenant_id) then
    raise exception 'session_package_forbidden';
  end if;

  update public.session_package_definitions
  set name_ar = nullif(trim(coalesce(p_name_ar, '')), ''),
      name_en = nullif(trim(coalesce(p_name_en, '')), ''),
      total_sessions = p_total_sessions,
      price = coalesce(p_price, 0),
      validity_days = p_validity_days,
      is_active = coalesce(p_is_active, is_active),
      updated_at = now()
  where id = p_definition_id;

  return jsonb_build_object('definition_id', p_definition_id);
end;
$$;

revoke all on function public.update_session_package_definition(uuid, text, text, integer, numeric, integer, boolean)
  from public, anon;

grant execute on function public.update_session_package_definition(uuid, text, text, integer, numeric, integer, boolean)
  to authenticated, service_role;

create or replace function public.sell_session_package(
  p_definition_id uuid,
  p_patient_id uuid,
  p_starts_on date,
  p_treatment_plan_id uuid default null,
  p_invoice_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_def public.session_package_definitions%rowtype;
  v_patient_branch uuid;
  v_starts date := coalesce(p_starts_on, (now() at time zone 'Africa/Cairo')::date);
  v_id uuid;
  v_expires date;
begin
  if auth.uid() is null
     or not public.has_permission(auth.uid(), 'invoices.create') then
    raise exception 'session_package_forbidden';
  end if;

  select * into v_def
  from public.session_package_definitions
  where id = p_definition_id and is_active = true;

  if not found then
    raise exception 'session_package_definition_unavailable';
  end if;

  if not public.user_has_branch_access(v_def.branch_id)
     or not public.user_has_tenant_access(v_def.tenant_id) then
    raise exception 'session_package_forbidden';
  end if;

  select branch_id into v_patient_branch
  from public.patients
  where id = p_patient_id and deleted_at is null;

  if not found then
    raise exception 'patient_unavailable';
  end if;

  if v_patient_branch is not null and not exists (
    select 1 from public.branches b
    where b.id = v_patient_branch and b.tenant_id = v_def.tenant_id
  ) then
    raise exception 'patient_unavailable';
  end if;

  if p_treatment_plan_id is not null and not exists (
    select 1 from public.treatment_plans tp
    where tp.id = p_treatment_plan_id
      and tp.patient_id = p_patient_id
      and tp.deleted_at is null
      and (tp.branch_id is null or tp.branch_id = v_def.branch_id)
  ) then
    raise exception 'treatment_plan_unavailable';
  end if;

  if p_invoice_id is not null and not exists (
    select 1 from public.invoices i
    where i.id = p_invoice_id
      and i.patient_id = p_patient_id
      and i.branch_id = v_def.branch_id
      and i.deleted_at is null
  ) then
    raise exception 'invoice_unavailable';
  end if;

  -- validity_days counts usable days including the start day.
  v_expires := v_starts + (v_def.validity_days - 1);

  insert into public.patient_session_packages (
    tenant_id, branch_id, patient_id, definition_id, treatment_plan_id,
    invoice_id, name_ar, name_en, total_sessions, price, starts_on,
    expires_on, created_by
  ) values (
    v_def.tenant_id, v_def.branch_id, p_patient_id, v_def.id,
    p_treatment_plan_id, p_invoice_id, v_def.name_ar, v_def.name_en,
    v_def.total_sessions, v_def.price, v_starts, v_expires, auth.uid()
  )
  returning id into v_id;

  return jsonb_build_object(
    'patient_package_id', v_id,
    'starts_on', v_starts,
    'expires_on', v_expires,
    'total_sessions', v_def.total_sessions
  );
end;
$$;

revoke all on function public.sell_session_package(uuid, uuid, date, uuid, uuid)
  from public, anon;

grant execute on function public.sell_session_package(uuid, uuid, date, uuid, uuid)
  to authenticated, service_role;

create or replace function public.cancel_patient_session_package(
  p_patient_package_id uuid,
  p_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_pkg public.patient_session_packages%rowtype;
begin
  if auth.uid() is null
     or not public.has_permission(auth.uid(), 'invoices.edit') then
    raise exception 'session_package_forbidden';
  end if;

  if nullif(trim(coalesce(p_reason, '')), '') is null then
    raise exception 'session_package_reason_required';
  end if;

  select * into v_pkg
  from public.patient_session_packages
  where id = p_patient_package_id
  for update;

  if not found then
    raise exception 'session_package_not_found';
  end if;

  if not public.user_has_branch_access(v_pkg.branch_id)
     or not public.user_has_tenant_access(v_pkg.tenant_id) then
    raise exception 'session_package_forbidden';
  end if;

  if v_pkg.status = 'cancelled' then
    raise exception 'session_package_already_cancelled';
  end if;

  update public.patient_session_packages
  set status = 'cancelled',
      cancel_reason = trim(p_reason),
      cancelled_by = auth.uid(),
      cancelled_at = now(),
      updated_at = now()
  where id = p_patient_package_id;

  return jsonb_build_object('patient_package_id', p_patient_package_id, 'status', 'cancelled');
end;
$$;

revoke all on function public.cancel_patient_session_package(uuid, text)
  from public, anon;

grant execute on function public.cancel_patient_session_package(uuid, text)
  to authenticated, service_role;

-- Documented reversal of one ledger charge (reception override path).
create or replace function public.reverse_session_package_consumption(
  p_consumption_id uuid,
  p_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_charge public.session_package_consumptions%rowtype;
  v_reversal_id uuid;
begin
  if auth.uid() is null
     or not (
       public.has_permission(auth.uid(), 'appointments.edit')
       or public.has_permission(auth.uid(), 'invoices.edit')
     ) then
    raise exception 'session_package_forbidden';
  end if;

  if nullif(trim(coalesce(p_reason, '')), '') is null then
    raise exception 'session_package_reason_required';
  end if;

  select * into v_charge
  from public.session_package_consumptions
  where id = p_consumption_id
  for update;

  if not found then
    raise exception 'session_package_consumption_not_found';
  end if;

  if not public.user_has_branch_access(v_charge.branch_id)
     or not public.user_has_tenant_access(v_charge.tenant_id) then
    raise exception 'session_package_forbidden';
  end if;

  if v_charge.kind = 'reversal' or v_charge.reversed_at is not null then
    raise exception 'session_package_consumption_not_reversible';
  end if;

  update public.session_package_consumptions
  set reversed_at = now(), reversed_by = auth.uid(), reverse_reason = trim(p_reason)
  where id = p_consumption_id;

  insert into public.session_package_consumptions (
    tenant_id, branch_id, patient_package_id, appointment_id,
    treatment_session_id, kind, delta, reason, reverses_id, created_by
  ) values (
    v_charge.tenant_id, v_charge.branch_id, v_charge.patient_package_id,
    v_charge.appointment_id, v_charge.treatment_session_id,
    'reversal', -v_charge.delta, trim(p_reason), v_charge.id, auth.uid()
  )
  returning id into v_reversal_id;

  return jsonb_build_object(
    'reversal_id', v_reversal_id,
    'remaining', public.session_package_remaining(v_charge.patient_package_id)
  );
end;
$$;

revoke all on function public.reverse_session_package_consumption(uuid, text)
  from public, anon;

grant execute on function public.reverse_session_package_consumption(uuid, text)
  to authenticated, service_role;

-- Explicit, documented no-show / cancellation charge. The default is
-- always no deduction; this override is the only path that charges one.
create or replace function public.charge_no_show_session_package(
  p_appointment_id uuid,
  p_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_appt public.appointments%rowtype;
  v_package_id uuid;
  v_session_id uuid;
  v_outcome text;
begin
  if auth.uid() is null
     or not public.has_permission(auth.uid(), 'appointments.edit') then
    raise exception 'session_package_forbidden';
  end if;

  if nullif(trim(coalesce(p_reason, '')), '') is null then
    raise exception 'session_package_reason_required';
  end if;

  select * into v_appt
  from public.appointments
  where id = p_appointment_id and deleted_at is null
  for update;

  if not found then
    raise exception 'appointment_unavailable';
  end if;

  if v_appt.status::text not in ('no_show', 'cancelled') then
    raise exception 'session_package_no_show_charge_requires_no_show_or_cancelled';
  end if;

  select package_id, treatment_session_id
    into v_package_id, v_session_id
  from public.session_package_for_appointment(v_appt.id, v_appt.session_package_id);

  if v_package_id is null then
    raise exception 'session_package_not_linked';
  end if;

  if not exists (
    select 1 from public.patient_session_packages p
    where p.id = v_package_id
      and public.user_has_branch_access(p.branch_id)
      and public.user_has_tenant_access(p.tenant_id)
  ) then
    raise exception 'session_package_forbidden';
  end if;

  v_outcome := public.session_package_charge(
    v_package_id, v_appt.id, v_session_id, 'no_show_charge', trim(p_reason), auth.uid()
  );

  if v_outcome = 'already' then
    raise exception 'session_package_already_charged';
  end if;

  return jsonb_build_object(
    'patient_package_id', v_package_id,
    'remaining', public.session_package_remaining(v_package_id)
  );
end;
$$;

revoke all on function public.charge_no_show_session_package(uuid, text)
  from public, anon;

grant execute on function public.charge_no_show_session_package(uuid, text)
  to authenticated, service_role;

-- Link already-booked appointments (e.g. a grouped weekly series) to a
-- sold package in one call. The scope guard re-validates every row.
create or replace function public.link_appointments_to_session_package(
  p_patient_package_id uuid,
  p_appointment_ids uuid[]
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_pkg public.patient_session_packages%rowtype;
  v_linked integer;
begin
  if auth.uid() is null
     or not public.has_permission(auth.uid(), 'appointments.edit') then
    raise exception 'session_package_forbidden';
  end if;

  if p_appointment_ids is null
     or cardinality(p_appointment_ids) < 1
     or cardinality(p_appointment_ids) > 100 then
    raise exception 'session_package_invalid_appointments';
  end if;

  select * into v_pkg
  from public.patient_session_packages
  where id = p_patient_package_id;

  if not found then
    raise exception 'session_package_not_found';
  end if;

  if not public.user_has_branch_access(v_pkg.branch_id)
     or not public.user_has_tenant_access(v_pkg.tenant_id) then
    raise exception 'session_package_forbidden';
  end if;

  if exists (
    select 1 from public.appointments a
    where a.id = any (p_appointment_ids)
      and (
        a.deleted_at is not null
        or a.patient_id is distinct from v_pkg.patient_id
        or a.branch_id is distinct from v_pkg.branch_id
        or a.status::text not in ('scheduled', 'confirmed', 'in_progress')
      )
  ) or (
    select count(*) from public.appointments a
    where a.id = any (p_appointment_ids)
  ) <> cardinality(p_appointment_ids) then
    raise exception 'session_package_link_scope_mismatch';
  end if;

  update public.appointments
  set session_package_id = p_patient_package_id
  where id = any (p_appointment_ids);

  get diagnostics v_linked = row_count;

  return jsonb_build_object('linked_count', v_linked);
end;
$$;

revoke all on function public.link_appointments_to_session_package(uuid, uuid[])
  from public, anon;

grant execute on function public.link_appointments_to_session_package(uuid, uuid[])
  to authenticated, service_role;
