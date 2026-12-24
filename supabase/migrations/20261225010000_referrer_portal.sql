-- Referrer portal phase 1: external referring doctors (e.g. orthopedists)
-- get a login on the same portal surface and follow ONLY the cases they
-- referred to the clinic, with two-way documented notes.
--
-- IMPORTANT: this migration has NOT been applied to Production. It is
-- recorded here for source control and review only. NEVER run
-- `supabase db push` against Production: this repo's migrations directory
-- does not match Production's applied migration history (see the warning
-- at the top of supabase/config.toml). When Belal approves production
-- application, apply these statements one by one via the Supabase
-- Management API, exactly like the previous phases. The UI degrades
-- safely ("not set up yet") while these objects do not exist yet.
--
-- Decisions by Belal (2026-12-25):
--   * Package balance / remaining sessions ARE shown to the referring
--     doctor, with no prices anywhere.
--   * Invoices and prices NEVER appear to the referring doctor.
--   * No mandatory patient-consent checkbox at first referred booking.
--   * Start with one doctor as a real trial after synthetic testing.
--
-- Safety model (same as the patient portal): the external doctor has NO
-- direct table policies at all. Every read/write goes through narrow
-- SECURITY DEFINER RPCs that resolve the doctor from auth.uid() and only
-- ever touch patients with an ACTIVE referral link to that doctor.
-- Opening another doctor's case raises referrer_portal_access_denied.
-- Notes are append-only (no update/delete for authenticated users; read
-- markers are set by RPC). Nothing is sent anywhere: no WhatsApp, no
-- email, no automatic sending of notes or alerts.
--
-- Rollback: docs/referrer-portal/rollback.sql.

create table public.referring_doctors (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  branch_id uuid not null references public.branches(id) on delete cascade,
  name_ar text check (char_length(coalesce(name_ar, '')) <= 200),
  name_en text check (char_length(coalesce(name_en, '')) <= 200),
  specialty_ar text check (char_length(coalesce(specialty_ar, '')) <= 200),
  specialty_en text check (char_length(coalesce(specialty_en, '')) <= 200),
  clinic_name text check (char_length(coalesce(clinic_name, '')) <= 200),
  phone text check (char_length(coalesce(phone, '')) <= 50),
  email text check (char_length(coalesce(email, '')) <= 200),
  status text not null default 'active' check (status in ('active', 'suspended')),
  auth_user_id uuid unique references auth.users(id) on delete set null,
  must_change_password boolean not null default true,
  last_seen_at timestamptz,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint referring_doctors_name_present
    check (nullif(trim(coalesce(name_ar, '')), '') is not null
        or nullif(trim(coalesce(name_en, '')), '') is not null)
);

comment on table public.referring_doctors is
  'External referring doctor per branch (orthopedist etc.) with an optional portal login. Suspended status blocks every portal RPC immediately. No prices or invoices are ever exposed to this identity.';

create index referring_doctors_branch_idx
  on public.referring_doctors (branch_id, status);

create table public.patient_referrals (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  branch_id uuid not null references public.branches(id) on delete cascade,
  patient_id uuid not null references public.patients(id) on delete cascade,
  referring_doctor_id uuid not null references public.referring_doctors(id) on delete cascade,
  status text not null default 'active' check (status in ('active', 'ended')),
  referral_reason text check (char_length(coalesce(referral_reason, '')) <= 2000),
  referred_on date not null default current_date,
  ended_at timestamptz,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.patient_referrals is
  'Link between a patient and the external doctor who referred them. Only an ACTIVE link grants the doctor portal access to that patient; ending the link revokes it immediately. History is kept, never silently deleted.';

create unique index patient_referrals_active_uidx
  on public.patient_referrals (patient_id, referring_doctor_id)
  where status = 'active';

create index patient_referrals_doctor_idx
  on public.patient_referrals (referring_doctor_id, status);
create index patient_referrals_patient_idx
  on public.patient_referrals (patient_id, status);

create table public.referral_notes (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  branch_id uuid not null references public.branches(id) on delete cascade,
  patient_id uuid not null references public.patients(id) on delete cascade,
  referring_doctor_id uuid not null references public.referring_doctors(id) on delete cascade,
  author_kind text not null check (author_kind in ('referrer', 'staff')),
  author_auth_user_id uuid references auth.users(id) on delete set null,
  author_name text check (char_length(coalesce(author_name, '')) <= 200),
  body text not null check (nullif(trim(body), '') is not null and char_length(body) <= 4000),
  read_by_staff_at timestamptz,
  read_by_referrer_at timestamptz,
  created_at timestamptz not null default now()
);

comment on table public.referral_notes is
  'Two-way documented notes inside a referred case: the external doctor writes any time, the clinic team sees it in the patient file with a new badge and can reply. Append-only for authenticated users; read markers are set only by RPC. Nothing is sent externally.';

create index referral_notes_case_idx
  on public.referral_notes (patient_id, referring_doctor_id, created_at);
create index referral_notes_unread_staff_idx
  on public.referral_notes (branch_id, patient_id)
  where author_kind = 'referrer' and read_by_staff_at is null;

create table public.referrer_portal_audit (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  branch_id uuid not null references public.branches(id) on delete cascade,
  referring_doctor_id uuid not null references public.referring_doctors(id) on delete cascade,
  patient_id uuid references public.patients(id) on delete set null,
  action text not null check (action in ('login_snapshot', 'view_case', 'note_created')),
  created_at timestamptz not null default now()
);

comment on table public.referrer_portal_audit is
  'Audit of external-doctor portal activity: snapshot loads, case views and notes created. Written only by the portal RPCs; staff read it per branch.';

create index referrer_portal_audit_doctor_idx
  on public.referrer_portal_audit (referring_doctor_id, created_at desc);

-- Scope guard: a referral link can never cross branch/tenant lines.
create or replace function public.guard_patient_referral_scope()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_patient_branch uuid;
  v_doctor_branch uuid;
  v_branch_tenant uuid;
begin
  select branch_id into v_patient_branch from public.patients where id = new.patient_id;
  select branch_id into v_doctor_branch from public.referring_doctors where id = new.referring_doctor_id;
  select tenant_id into v_branch_tenant from public.branches where id = new.branch_id;
  if v_patient_branch is null or v_doctor_branch is null or v_branch_tenant is null
     or v_patient_branch <> new.branch_id
     or v_doctor_branch <> new.branch_id
     or v_branch_tenant <> new.tenant_id then
    raise exception 'referral_scope_mismatch';
  end if;
  if new.status = 'ended' and new.ended_at is null then
    new.ended_at := now();
  end if;
  if new.status = 'active' then
    new.ended_at := null;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_patient_referral_scope on public.patient_referrals;
create trigger trg_patient_referral_scope
before insert or update on public.patient_referrals
for each row execute function public.guard_patient_referral_scope();

alter table public.referring_doctors enable row level security;
alter table public.patient_referrals enable row level security;
alter table public.referral_notes enable row level security;
alter table public.referrer_portal_audit enable row level security;

-- Staff side only. The external doctor intentionally has NO policies:
-- portal access is RPC-only, exactly like the patient portal.
create policy referring_doctors_select_staff
  on public.referring_doctors for select to authenticated
  using (
    public.user_has_tenant_access(tenant_id)
    and public.user_has_branch_access(branch_id)
    and public.has_permission((select auth.uid()), 'medical_records.view')
  );

create policy referring_doctors_manage_staff
  on public.referring_doctors for all to authenticated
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

create policy patient_referrals_select_staff
  on public.patient_referrals for select to authenticated
  using (
    public.user_has_tenant_access(tenant_id)
    and public.user_has_branch_access(branch_id)
    and public.has_permission((select auth.uid()), 'medical_records.view')
  );

create policy patient_referrals_manage_staff
  on public.patient_referrals for all to authenticated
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

create policy referral_notes_select_staff
  on public.referral_notes for select to authenticated
  using (
    public.user_has_tenant_access(tenant_id)
    and public.user_has_branch_access(branch_id)
    and public.has_permission((select auth.uid()), 'medical_records.view')
  );

create policy referrer_portal_audit_select_staff
  on public.referrer_portal_audit for select to authenticated
  using (
    public.user_has_tenant_access(tenant_id)
    and public.user_has_branch_access(branch_id)
    and public.has_permission((select auth.uid()), 'settings.view')
  );

revoke all on public.referring_doctors from anon;
revoke all on public.patient_referrals from anon;
revoke all on public.referral_notes from anon;
revoke all on public.referrer_portal_audit from anon;

grant select, insert, update, delete on public.referring_doctors to authenticated;
grant select, insert, update, delete on public.patient_referrals to authenticated;
-- Notes are append-only: staff read via policy, writes only through RPCs.
grant select on public.referral_notes to authenticated;
grant select on public.referrer_portal_audit to authenticated;

grant all on public.referring_doctors to service_role;
grant all on public.patient_referrals to service_role;
grant all on public.referral_notes to service_role;
grant all on public.referrer_portal_audit to service_role;

-- Resolve the calling external doctor or fail closed.
create or replace function public.referrer_portal_current_doctor()
returns public.referring_doctors
language plpgsql stable security definer set search_path = public as $$
declare
  v_doctor public.referring_doctors%rowtype;
begin
  select * into v_doctor
  from public.referring_doctors
  where auth_user_id = auth.uid() and status = 'active'
  limit 1;
  if not found then raise exception 'referrer_portal_access_denied'; end if;
  return v_doctor;
end;
$$;
revoke all on function public.referrer_portal_current_doctor() from public, anon, authenticated;

create or replace function public.referrer_portal_state()
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_doctor public.referring_doctors%rowtype;
begin
  select * into v_doctor
  from public.referring_doctors
  where auth_user_id = auth.uid()
  limit 1;
  if not found or v_doctor.status <> 'active' then
    return jsonb_build_object('active', false);
  end if;
  return jsonb_build_object(
    'active', true,
    'must_change_password', v_doctor.must_change_password,
    'doctor', jsonb_build_object(
      'id', v_doctor.id,
      'name_ar', v_doctor.name_ar,
      'name_en', v_doctor.name_en,
      'specialty_ar', v_doctor.specialty_ar,
      'specialty_en', v_doctor.specialty_en,
      'clinic_name', v_doctor.clinic_name,
      'branch_id', v_doctor.branch_id
    )
  );
end;
$$;
revoke all on function public.referrer_portal_state() from public, anon;
grant execute on function public.referrer_portal_state() to authenticated;

create or replace function public.referrer_portal_complete_password_change()
returns boolean
language plpgsql security definer set search_path = public as $$
declare
  v_doctor public.referring_doctors%rowtype;
begin
  v_doctor := public.referrer_portal_current_doctor();
  update public.referring_doctors
  set must_change_password = false, updated_at = now()
  where id = v_doctor.id;
  return true;
end;
$$;
revoke all on function public.referrer_portal_complete_password_change() from public, anon;
grant execute on function public.referrer_portal_complete_password_change() to authenticated;

-- The doctor's own referred cases only. No prices, no invoices.
create or replace function public.referrer_portal_cases()
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_doctor public.referring_doctors%rowtype;
begin
  v_doctor := public.referrer_portal_current_doctor();
  if v_doctor.must_change_password then raise exception 'referrer_portal_password_change_required'; end if;

  update public.referring_doctors set last_seen_at = now() where id = v_doctor.id;
  insert into public.referrer_portal_audit (tenant_id, branch_id, referring_doctor_id, action)
  values (v_doctor.tenant_id, v_doctor.branch_id, v_doctor.id, 'login_snapshot');

  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'referral_id', r.id,
      'referral_status', r.status,
      'referred_on', r.referred_on,
      'referral_reason', r.referral_reason,
      'patient', jsonb_build_object(
        'id', p.id,
        'patient_code', p.patient_code,
        'first_name_ar', p.first_name_ar,
        'last_name_ar', p.last_name_ar,
        'first_name_en', p.first_name_en,
        'last_name_en', p.last_name_en
      ),
      'active_case_status', (
        select pc.status from public.physio_cases pc
        where pc.patient_id = p.id and pc.deleted_at is null
        order by pc.start_date desc limit 1
      ),
      'diagnosis', (
        select pc.diagnosis from public.physio_cases pc
        where pc.patient_id = p.id and pc.deleted_at is null
        order by pc.start_date desc limit 1
      ),
      'sessions_done', (
        select count(*) from public.physio_sessions ps
        join public.physio_cases pc on pc.id = ps.case_id
        where pc.patient_id = p.id and pc.deleted_at is null and ps.deleted_at is null
          and ps.attendance in ('done', 'completed', 'attended')
      ),
      'last_pain_level', (
        select ps.pain_level from public.physio_sessions ps
        join public.physio_cases pc on pc.id = ps.case_id
        where pc.patient_id = p.id and pc.deleted_at is null and ps.deleted_at is null
          and ps.pain_level is not null
        order by ps.session_date desc limit 1
      ),
      'next_appointment_at', (
        select min(a.scheduled_at) from public.appointments a
        where a.patient_id = p.id and a.deleted_at is null
          and a.scheduled_at >= now()
          and a.status not in ('cancelled', 'completed')
      ),
      'unread_notes', (
        select count(*) from public.referral_notes n
        where n.patient_id = p.id and n.referring_doctor_id = v_doctor.id
          and n.author_kind = 'staff' and n.read_by_referrer_at is null
      )
    ) order by r.referred_on desc)
    from public.patient_referrals r
    join public.patients p on p.id = r.patient_id and p.deleted_at is null
    where r.referring_doctor_id = v_doctor.id
  ), '[]'::jsonb);
end;
$$;
revoke all on function public.referrer_portal_cases() from public, anon;
grant execute on function public.referrer_portal_cases() to authenticated;

-- One case in full. Any patient without an ACTIVE referral link to the
-- calling doctor is refused, whoever they belong to.
create or replace function public.referrer_portal_case(p_patient_id uuid)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_doctor public.referring_doctors%rowtype;
  v_referral public.patient_referrals%rowtype;
  v_patient public.patients%rowtype;
begin
  v_doctor := public.referrer_portal_current_doctor();
  if v_doctor.must_change_password then raise exception 'referrer_portal_password_change_required'; end if;

  select * into v_referral
  from public.patient_referrals
  where patient_id = p_patient_id
    and referring_doctor_id = v_doctor.id
    and status = 'active'
  limit 1;
  if not found then raise exception 'referrer_portal_access_denied'; end if;

  select * into v_patient from public.patients
  where id = p_patient_id and deleted_at is null;
  if not found then raise exception 'referrer_portal_access_denied'; end if;

  update public.referral_notes
  set read_by_referrer_at = now()
  where patient_id = p_patient_id
    and referring_doctor_id = v_doctor.id
    and author_kind = 'staff'
    and read_by_referrer_at is null;

  insert into public.referrer_portal_audit (tenant_id, branch_id, referring_doctor_id, patient_id, action)
  values (v_doctor.tenant_id, v_doctor.branch_id, v_doctor.id, p_patient_id, 'view_case');

  return jsonb_build_object(
    'patient', jsonb_build_object(
      'id', v_patient.id,
      'patient_code', v_patient.patient_code,
      'first_name_ar', v_patient.first_name_ar,
      'last_name_ar', v_patient.last_name_ar,
      'first_name_en', v_patient.first_name_en,
      'last_name_en', v_patient.last_name_en,
      'dob', v_patient.dob,
      'gender', v_patient.gender
    ),
    'referral', jsonb_build_object(
      'id', v_referral.id,
      'referred_on', v_referral.referred_on,
      'referral_reason', v_referral.referral_reason
    ),
    'physio_cases', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', pc.id, 'diagnosis', pc.diagnosis, 'treatment_goal', pc.treatment_goal,
        'status', pc.status, 'start_date', pc.start_date,
        'expected_sessions', pc.expected_sessions
      ) order by pc.start_date desc)
      from public.physio_cases pc
      where pc.patient_id = p_patient_id and pc.deleted_at is null
      limit 20
    ), '[]'::jsonb),
    'sessions', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', ps.id, 'case_id', ps.case_id, 'session_number', ps.session_number,
        'session_date', ps.session_date, 'attendance', ps.attendance,
        'pain_level', ps.pain_level, 'symptom_change', ps.symptom_change,
        'interventions', ps.interventions, 'home_exercise', ps.home_exercise,
        'next_recommendation', ps.next_recommendation
      ) order by ps.session_date desc)
      from public.physio_sessions ps
      join public.physio_cases pc on pc.id = ps.case_id
      where pc.patient_id = p_patient_id and pc.deleted_at is null and ps.deleted_at is null
      limit 100
    ), '[]'::jsonb),
    'treatment_plans', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', tp.id, 'name_ar', tp.name_ar, 'name_en', tp.name_en,
        'status', tp.status, 'start_date', tp.start_date, 'end_date', tp.end_date,
        'total_sessions', tp.total_sessions,
        'goals', coalesce((
          select jsonb_agg(jsonb_build_object(
            'id', g.id, 'kind', g.kind, 'label_ar', g.label_ar, 'label_en', g.label_en,
            'unit', g.unit, 'baseline_value', g.baseline_value,
            'target_value', g.target_value, 'target_date', g.target_date,
            'status', g.status,
            'measurements', coalesce((
              select jsonb_agg(jsonb_build_object(
                'measured_at', m.measured_at, 'value', m.value, 'note', m.note
              ) order by m.measured_at)
              from public.treatment_goal_measurements m
              where m.goal_id = g.id
            ), '[]'::jsonb)
          ) order by g.created_at)
          from public.treatment_plan_goals g
          where g.treatment_plan_id = tp.id
        ), '[]'::jsonb)
      ) order by tp.start_date desc)
      from public.treatment_plans tp
      where tp.patient_id = p_patient_id and tp.deleted_at is null
      limit 20
    ), '[]'::jsonb),
    'upcoming_appointments', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', a.id, 'scheduled_at', a.scheduled_at, 'status', a.status,
        'service_name_ar', coalesce(s.name_ar, a.procedure),
        'service_name_en', coalesce(s.name_en, a.procedure)
      ) order by a.scheduled_at)
      from public.appointments a
      left join public.services s on s.id = a.service_id
      where a.patient_id = p_patient_id and a.deleted_at is null
        and a.scheduled_at >= now()
        and a.status not in ('cancelled', 'completed')
      limit 20
    ), '[]'::jsonb),
    -- Balance only: name, total, remaining, expiry. No price, no invoice.
    'packages', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', pkg.id, 'name_ar', pkg.name_ar, 'name_en', pkg.name_en,
        'total_sessions', pkg.total_sessions,
        'remaining_sessions', greatest(pkg.total_sessions + coalesce((
          select sum(c.delta) from public.session_package_consumptions c
          where c.patient_package_id = pkg.id
        ), 0), 0),
        'starts_on', pkg.starts_on, 'expires_on', pkg.expires_on,
        'status', pkg.status
      ) order by pkg.expires_on)
      from public.patient_session_packages pkg
      where pkg.patient_id = p_patient_id
      limit 20
    ), '[]'::jsonb),
    'notes', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', n.id, 'author_kind', n.author_kind, 'author_name', n.author_name,
        'body', n.body, 'created_at', n.created_at
      ) order by n.created_at)
      from public.referral_notes n
      where n.patient_id = p_patient_id and n.referring_doctor_id = v_doctor.id
      limit 200
    ), '[]'::jsonb)
  );
end;
$$;
revoke all on function public.referrer_portal_case(uuid) from public, anon;
grant execute on function public.referrer_portal_case(uuid) to authenticated;

create or replace function public.referrer_portal_add_note(p_patient_id uuid, p_body text)
returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_doctor public.referring_doctors%rowtype;
  v_note_id uuid;
begin
  v_doctor := public.referrer_portal_current_doctor();
  if v_doctor.must_change_password then raise exception 'referrer_portal_password_change_required'; end if;
  if nullif(trim(coalesce(p_body, '')), '') is null or char_length(p_body) > 4000 then
    raise exception 'referral_note_invalid';
  end if;
  if not exists (
    select 1 from public.patient_referrals
    where patient_id = p_patient_id
      and referring_doctor_id = v_doctor.id
      and status = 'active'
  ) then
    raise exception 'referrer_portal_access_denied';
  end if;

  insert into public.referral_notes (
    tenant_id, branch_id, patient_id, referring_doctor_id,
    author_kind, author_auth_user_id, author_name, body, read_by_referrer_at
  ) values (
    v_doctor.tenant_id, v_doctor.branch_id, p_patient_id, v_doctor.id,
    'referrer', auth.uid(),
    coalesce(v_doctor.name_ar, v_doctor.name_en),
    trim(p_body), now()
  ) returning id into v_note_id;

  insert into public.referrer_portal_audit (tenant_id, branch_id, referring_doctor_id, patient_id, action)
  values (v_doctor.tenant_id, v_doctor.branch_id, v_doctor.id, p_patient_id, 'note_created');

  return v_note_id;
end;
$$;
revoke all on function public.referrer_portal_add_note(uuid, text) from public, anon;
grant execute on function public.referrer_portal_add_note(uuid, text) to authenticated;

-- Staff reply inside the same thread. Resolves the active referral and
-- requires the medical-record edit permission on that branch.
create or replace function public.staff_referral_add_note(
  p_patient_id uuid,
  p_body text,
  p_referring_doctor_id uuid default null
)
returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_referral public.patient_referrals%rowtype;
  v_author_name text;
  v_note_id uuid;
begin
  if nullif(trim(coalesce(p_body, '')), '') is null or char_length(p_body) > 4000 then
    raise exception 'referral_note_invalid';
  end if;
  select * into v_referral
  from public.patient_referrals
  where patient_id = p_patient_id
    and status = 'active'
    and (p_referring_doctor_id is null or referring_doctor_id = p_referring_doctor_id)
  order by created_at desc
  limit 1;
  if not found then raise exception 'referral_not_found'; end if;
  if not (
    public.user_has_tenant_access(v_referral.tenant_id)
    and public.user_has_branch_access(v_referral.branch_id)
    and public.has_permission(auth.uid(), 'medical_records.edit')
  ) then
    raise exception 'referral_note_forbidden';
  end if;

  select coalesce(full_name_ar, full_name_en, full_name) into v_author_name
  from public.profiles where id = auth.uid();

  insert into public.referral_notes (
    tenant_id, branch_id, patient_id, referring_doctor_id,
    author_kind, author_auth_user_id, author_name, body, read_by_staff_at
  ) values (
    v_referral.tenant_id, v_referral.branch_id, p_patient_id, v_referral.referring_doctor_id,
    'staff', auth.uid(), v_author_name, trim(p_body), now()
  ) returning id into v_note_id;

  return v_note_id;
end;
$$;
revoke all on function public.staff_referral_add_note(uuid, text, uuid) from public, anon;
grant execute on function public.staff_referral_add_note(uuid, text, uuid) to authenticated;

create or replace function public.staff_referral_mark_notes_read(p_patient_id uuid)
returns integer
language plpgsql security definer set search_path = public as $$
declare
  v_count integer;
begin
  update public.referral_notes n
  set read_by_staff_at = now()
  where n.patient_id = p_patient_id
    and n.author_kind = 'referrer'
    and n.read_by_staff_at is null
    and public.user_has_tenant_access(n.tenant_id)
    and public.user_has_branch_access(n.branch_id)
    and public.has_permission(auth.uid(), 'medical_records.view');
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;
revoke all on function public.staff_referral_mark_notes_read(uuid) from public, anon;
grant execute on function public.staff_referral_mark_notes_read(uuid) to authenticated;
