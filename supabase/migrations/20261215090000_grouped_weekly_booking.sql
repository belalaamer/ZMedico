-- Grouped weekly booking (additive only).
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
-- (20261214190000_body_map.sql), and plan templates
-- (20261214210000_treatment_plan_templates.sql). The UI degrades safely
-- while these objects do not exist yet and ordinary single booking keeps
-- working unchanged.
--
-- Discovery (current schema, verified in code before building):
--   * appointments is the booking table (status scheduled / confirmed /
--     in_progress / completed / cancelled / no_show / departed). Internal
--     booking only warned about doctor/room overlap in the UI; the only
--     database conflict guard was booking-resource capacity. There was no
--     series identity.
--   * branches carries working_days + working_hours_start/end;
--     work_schedules carries per-staff day_of_week/start_time/end_time
--     (staff_profiles.id or linked_user_id maps to the doctor profile).
--     Reception cannot read another doctor's roster under RLS, so the
--     preview RPC below checks it server-side and returns reason codes
--     only, never roster rows.
--   * There is no standalone session-package table. The closest existing
--     balance is treatment_plans.total_sessions with treatment_sessions
--     rows; the UI warns (never blocks, never consumes) when a series is
--     larger than the remaining bookable sessions.
--   * Existing per-appointment reminder triggers enqueue each new
--     appointment's own reminders. This phase creates no extra reminder
--     and sends nothing itself.
--
-- What this adds (nothing existing is altered except two nullable
-- additive columns on appointments):
--   1. appointment_booking_groups -- one weekly series identity.
--   2. appointments.booking_group_id / booking_group_sequence.
--   3. preview_grouped_weekly_booking -- conflict reasons per occurrence
--      (past, duplicate, branch closed/outside hours, outside doctor
--      hours, patient/doctor overlap, room capacity). Saving is blocked
--      in the UI while any included occurrence carries a reason;
--      reception skips or moves it and re-checks.
--   4. create_grouped_weekly_booking -- re-checks inside one transaction
--      under a branch advisory lock and writes the group plus every
--      included appointment, or nothing at all. No silent double booking,
--      no silent partial save. Hard cap 24 occurrences.
--   5. cancel_grouped_booking_remaining -- cancels only future
--      scheduled/confirmed occurrences; past/completed/in-progress/
--      cancelled/no-show history is never rewritten.
--   6. A guard trigger keeps an appointment's group identity immutable
--      and scoped to the same branch/patient as its group.
--
-- Tenant isolation: RLS on the group table (tenant + branch access +
-- appointments.view for reads, no direct client writes), RPCs check
-- branch access, tenant access, and appointments.create/edit. No anon.
--
-- Rollback: docs/grouped-weekly-booking/rollback.sql.

create table public.appointment_booking_groups (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  branch_id uuid not null references public.branches(id) on delete cascade,
  patient_id uuid not null references public.patients(id) on delete cascade,
  doctor_id uuid,
  service_id uuid references public.services(id) on delete set null,
  resource_id uuid references public.booking_resources(id) on delete set null,
  room text,
  duration_minutes integer not null default 30
    check (duration_minutes between 1 and 480),
  weekdays integer[] not null
    check (cardinality(weekdays) between 1 and 7),
  weeks integer not null check (weeks between 1 and 24),
  starts_on date not null,
  local_time time not null,
  status text not null default 'active'
    check (status in ('active', 'cancelled')),
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint appointment_booking_groups_weekdays_valid
    check (weekdays <@ array[0,1,2,3,4,5,6]::integer[]),
  constraint appointment_booking_groups_cap
    check (cardinality(weekdays) * weeks <= 24)
);

comment on table public.appointment_booking_groups is
  'Grouped weekly booking series identity: patient/doctor/service, selected weekdays, weeks, Cairo start date/time. Occurrences are ordinary appointments linked by appointments.booking_group_id. Writes happen only through create_grouped_weekly_booking / cancel_grouped_booking_remaining; tenant isolation via RLS.';

alter table public.appointments
  add column booking_group_id uuid
    references public.appointment_booking_groups(id) on delete restrict;

alter table public.appointments
  add column booking_group_sequence integer
    check (booking_group_sequence between 1 and 24);

comment on column public.appointments.booking_group_id is
  'Grouped weekly booking series this appointment belongs to, if any. Immutable once set (guard trigger).';

create index appointment_booking_groups_branch_patient_idx
  on public.appointment_booking_groups (branch_id, patient_id, created_at desc);

create index appointments_booking_group_idx
  on public.appointments (booking_group_id, scheduled_at)
  where booking_group_id is not null;

create unique index appointments_booking_group_sequence_uidx
  on public.appointments (booking_group_id, booking_group_sequence)
  where booking_group_id is not null;

alter table public.appointment_booking_groups enable row level security;

create policy appointment_booking_groups_select_scoped
  on public.appointment_booking_groups
  for select to authenticated
  using (
    public.user_has_tenant_access(tenant_id)
    and public.user_has_branch_access(branch_id)
    and public.has_permission((select auth.uid()), 'appointments.view')
  );

revoke all on public.appointment_booking_groups from anon;

revoke insert, update, delete on public.appointment_booking_groups from authenticated;

grant select on public.appointment_booking_groups to authenticated;

grant all on public.appointment_booking_groups to service_role;

create or replace function public.guard_appointment_booking_group()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_group public.appointment_booking_groups%rowtype;
begin
  if tg_op = 'UPDATE' then
    if old.booking_group_id is distinct from new.booking_group_id then
      raise exception 'booking_group_immutable';
    end if;
    if old.booking_group_sequence is distinct from new.booking_group_sequence then
      raise exception 'booking_group_immutable';
    end if;
  end if;

  if new.booking_group_id is null then
    if new.booking_group_sequence is not null then
      raise exception 'booking_group_sequence_without_group';
    end if;
    return new;
  end if;

  if new.booking_group_sequence is null then
    raise exception 'booking_group_sequence_required';
  end if;

  select * into v_group
  from public.appointment_booking_groups
  where id = new.booking_group_id;

  if not found
     or v_group.branch_id is distinct from new.branch_id
     or v_group.patient_id is distinct from new.patient_id then
    raise exception 'booking_group_scope_mismatch';
  end if;

  return new;
end;
$$;

revoke all on function public.guard_appointment_booking_group() from public, anon, authenticated;

drop trigger if exists trg_guard_appointment_booking_group on public.appointments;

create trigger trg_guard_appointment_booking_group
  before insert or update of booking_group_id, booking_group_sequence, branch_id, patient_id
  on public.appointments
  for each row execute function public.guard_appointment_booking_group();

create or replace function public.preview_grouped_weekly_booking(
  p_branch_id uuid,
  p_patient_id uuid,
  p_doctor_id uuid,
  p_service_id uuid,
  p_resource_id uuid,
  p_room text,
  p_duration_minutes integer,
  p_occurrences timestamptz[],
  p_exclude_appointment_id uuid default null
)
returns table (occurrence timestamptz, conflict_reasons text[])
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_branch public.branches%rowtype;
  v_patient_branch uuid;
  v_occurrence timestamptz;
  v_local timestamp;
  v_local_end timestamp;
  v_reasons text[];
  v_count integer;
  v_resource public.booking_resources%rowtype;
  v_service_kind text := 'service';
begin
  if auth.uid() is null
     or not (
       public.has_permission(auth.uid(), 'appointments.create')
       or public.has_permission(auth.uid(), 'appointments.edit')
     ) then
    raise exception 'grouped_booking_forbidden';
  end if;

  if p_occurrences is null
     or cardinality(p_occurrences) < 1
     or cardinality(p_occurrences) > 24 then
    raise exception 'grouped_booking_invalid_occurrences';
  end if;

  if p_duration_minutes is null or p_duration_minutes < 1 or p_duration_minutes > 480 then
    raise exception 'grouped_booking_invalid_duration';
  end if;

  select * into v_branch
  from public.branches
  where id = p_branch_id and is_active = true;

  if not found then
    raise exception 'branch_unavailable';
  end if;

  if not public.user_has_branch_access(p_branch_id)
     or not public.user_has_tenant_access(v_branch.tenant_id) then
    raise exception 'grouped_booking_forbidden';
  end if;

  select branch_id into v_patient_branch
  from public.patients
  where id = p_patient_id and deleted_at is null;

  if not found then
    raise exception 'patient_unavailable';
  end if;

  if v_patient_branch is not null and not exists (
    select 1 from public.branches b
    where b.id = v_patient_branch and b.tenant_id = v_branch.tenant_id
  ) then
    raise exception 'patient_unavailable';
  end if;

  if p_doctor_id is not null and not exists (
    select 1
    from public.staff_branches sb
    join public.user_roles ur on ur.user_id = sb.user_id
    where sb.branch_id = p_branch_id
      and sb.user_id = p_doctor_id
      and ur.role = 'doctor'::public.app_role
  ) then
    raise exception 'doctor_unavailable';
  end if;

  if p_service_id is not null then
    if exists (
      select 1 from public.services s
      where s.id = p_service_id and s.tenant_id = v_branch.tenant_id
        and s.is_active = true and s.deleted_at is null
    ) then
      v_service_kind := 'service';
    else
      raise exception 'service_unavailable';
    end if;
  end if;

  if p_resource_id is not null then
    select * into v_resource
    from public.booking_resources r
    where r.id = p_resource_id and r.branch_id = p_branch_id and r.is_active = true;
    if not found then
      raise exception 'resource_unavailable';
    end if;
  elsif nullif(trim(coalesce(p_room, '')), '') is not null then
    select * into v_resource
    from public.booking_resources r
    where r.branch_id = p_branch_id and r.is_active = true
      and (lower(r.name_en) = lower(trim(p_room)) or lower(r.name_ar) = lower(trim(p_room)))
    order by r.display_order, r.name_en
    limit 1;
  end if;

  foreach v_occurrence in array p_occurrences loop
    v_reasons := array[]::text[];
    v_local := v_occurrence at time zone 'Africa/Cairo';
    v_local_end := v_local + make_interval(mins => p_duration_minutes);

    if v_occurrence <= now() then
      v_reasons := array_append(v_reasons, 'past');
    end if;

    select count(*)::integer into v_count
    from unnest(p_occurrences) as o(x)
    where o.x = v_occurrence;
    if v_count > 1 then
      v_reasons := array_append(v_reasons, 'duplicate_occurrence');
    end if;

    if v_branch.working_days is not null
       and cardinality(v_branch.working_days) > 0
       and not (extract(dow from v_local)::integer = any (v_branch.working_days)) then
      v_reasons := array_append(v_reasons, 'branch_closed_day');
    end if;

    if v_branch.working_hours_start is not null
       and v_branch.working_hours_end is not null
       and v_branch.working_hours_end > v_branch.working_hours_start
       and (
         v_local::time < v_branch.working_hours_start
         or v_local_end::date <> v_local::date
         or v_local_end::time > v_branch.working_hours_end
       ) then
      v_reasons := array_append(v_reasons, 'outside_branch_hours');
    end if;

    if p_doctor_id is not null
       and exists (
         select 1
         from public.work_schedules ws
         join public.staff_profiles sp on sp.id = ws.staff_id
         where (sp.id = p_doctor_id or sp.linked_user_id = p_doctor_id)
           and (ws.branch_id = p_branch_id or ws.branch_id is null)
       )
       and not exists (
         select 1
         from public.work_schedules ws
         join public.staff_profiles sp on sp.id = ws.staff_id
         where (sp.id = p_doctor_id or sp.linked_user_id = p_doctor_id)
           and (ws.branch_id = p_branch_id or ws.branch_id is null)
           and ws.day_of_week = extract(dow from v_local)::integer
           and ws.is_working_day = true
           and ws.start_time <= v_local::time
           and v_local_end::date = v_local::date
           and ws.end_time >= v_local_end::time
       ) then
      v_reasons := array_append(v_reasons, 'outside_doctor_hours');
    end if;

    if exists (
      select 1
      from public.appointments a
      join public.branches b on b.id = a.branch_id
      where b.tenant_id = v_branch.tenant_id
        and a.patient_id = p_patient_id
        and a.deleted_at is null
        and a.status::text not in ('cancelled', 'no_show')
        and (p_exclude_appointment_id is null or a.id <> p_exclude_appointment_id)
        and a.scheduled_at < v_occurrence + make_interval(mins => p_duration_minutes)
        and a.scheduled_at + make_interval(mins => coalesce(a.duration_minutes, 30)) > v_occurrence
    ) then
      v_reasons := array_append(v_reasons, 'patient_overlap');
    end if;

    if p_doctor_id is not null and exists (
      select 1
      from public.appointments a
      join public.branches b on b.id = a.branch_id
      where b.tenant_id = v_branch.tenant_id
        and a.doctor_id = p_doctor_id
        and a.deleted_at is null
        and a.status::text not in ('cancelled', 'no_show')
        and (p_exclude_appointment_id is null or a.id <> p_exclude_appointment_id)
        and a.scheduled_at < v_occurrence + make_interval(mins => p_duration_minutes)
        and a.scheduled_at + make_interval(mins => coalesce(a.duration_minutes, 30)) > v_occurrence
    ) then
      v_reasons := array_append(v_reasons, 'doctor_overlap');
    end if;

    if v_resource.id is not null
       and not public.booking_resource_is_eligible(v_resource.id, p_service_id, v_service_kind) then
      v_reasons := array_append(v_reasons, 'resource_capacity');
    elsif v_resource.id is not null then
      select count(*)::integer into v_count
      from public.appointments a
      where a.branch_id = p_branch_id
        and a.deleted_at is null
        and a.status::text not in ('cancelled', 'no_show')
        and (p_exclude_appointment_id is null or a.id <> p_exclude_appointment_id)
        and (a.resource_id = v_resource.id
             or (a.resource_id is null
                 and lower(trim(coalesce(a.room, ''))) in (lower(v_resource.name_en), lower(v_resource.name_ar))))
        and a.scheduled_at < v_occurrence + make_interval(mins => p_duration_minutes)
        and a.scheduled_at + make_interval(mins => coalesce(a.duration_minutes, 30)) > v_occurrence;
      if v_count >= v_resource.capacity then
        v_reasons := array_append(v_reasons, 'resource_capacity');
      end if;
    elsif exists (
      select 1 from public.booking_resources r
      where r.branch_id = p_branch_id and r.is_active = true
    ) and not exists (
      select 1
      from public.booking_resources r
      where r.branch_id = p_branch_id and r.is_active = true
        and public.booking_resource_is_eligible(r.id, p_service_id, v_service_kind)
        and (
          select count(*)
          from public.appointments a
          where a.branch_id = p_branch_id
            and a.deleted_at is null
            and a.status::text not in ('cancelled', 'no_show')
            and (p_exclude_appointment_id is null or a.id <> p_exclude_appointment_id)
            and (a.resource_id = r.id
                 or (a.resource_id is null
                     and lower(trim(coalesce(a.room, ''))) in (lower(r.name_en), lower(r.name_ar))))
            and a.scheduled_at < v_occurrence + make_interval(mins => p_duration_minutes)
            and a.scheduled_at + make_interval(mins => coalesce(a.duration_minutes, 30)) > v_occurrence
        ) < r.capacity
    ) then
      v_reasons := array_append(v_reasons, 'resource_capacity');
    end if;

    occurrence := v_occurrence;
    conflict_reasons := v_reasons;
    return next;
  end loop;
end;
$$;

revoke all on function public.preview_grouped_weekly_booking(uuid, uuid, uuid, uuid, uuid, text, integer, timestamptz[], uuid)
  from public, anon;

grant execute on function public.preview_grouped_weekly_booking(uuid, uuid, uuid, uuid, uuid, text, integer, timestamptz[], uuid)
  to authenticated, service_role;

create or replace function public.create_grouped_weekly_booking(
  p_branch_id uuid,
  p_patient_id uuid,
  p_doctor_id uuid,
  p_service_id uuid,
  p_procedure text,
  p_resource_id uuid,
  p_room text,
  p_duration_minutes integer,
  p_notes text,
  p_weekdays integer[],
  p_weeks integer,
  p_starts_on date,
  p_local_time time,
  p_occurrences timestamptz[]
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_branch public.branches%rowtype;
  v_group_id uuid;
  v_appointment_ids uuid[];
begin
  if auth.uid() is null
     or not public.has_permission(auth.uid(), 'appointments.create') then
    raise exception 'grouped_booking_forbidden';
  end if;

  if p_weekdays is null
     or cardinality(p_weekdays) < 1
     or cardinality(p_weekdays) > 7
     or not (p_weekdays <@ array[0,1,2,3,4,5,6]::integer[])
     or p_weeks is null or p_weeks < 1 or p_weeks > 24
     or cardinality(p_weekdays) * p_weeks > 24
     or p_occurrences is null
     or cardinality(p_occurrences) < 1
     or cardinality(p_occurrences) > cardinality(p_weekdays) * p_weeks
     or p_starts_on is null
     or p_local_time is null
     or cardinality(p_weekdays) <> (
       select count(distinct d) from unnest(p_weekdays) as d
     )
     or exists (
       select 1 from unnest(p_occurrences) as o(occurrence)
       where (o.occurrence at time zone 'Africa/Cairo')::date < p_starts_on
          or (o.occurrence at time zone 'Africa/Cairo')::date
             >= p_starts_on + ((p_weeks + 1) * 7)
     ) then
    raise exception 'grouped_booking_invalid_series';
  end if;

  select * into v_branch
  from public.branches
  where id = p_branch_id and is_active = true;

  if not found then
    raise exception 'branch_unavailable';
  end if;

  -- Serialize grouped creates for this branch, then re-check every
  -- included occurrence. Any conflict (or any later trigger refusal,
  -- e.g. room capacity) rolls the whole transaction back: the group and
  -- its appointments are written together or not at all.
  perform pg_advisory_xact_lock(
    hashtextextended('grouped-weekly-booking:' || p_branch_id::text, 0)
  );

  if exists (
    select 1
    from public.preview_grouped_weekly_booking(
      p_branch_id, p_patient_id, p_doctor_id, p_service_id, p_resource_id,
      p_room, p_duration_minutes, p_occurrences, null
    ) preview
    where cardinality(preview.conflict_reasons) > 0
  ) then
    raise exception 'grouped_booking_conflict';
  end if;

  insert into public.appointment_booking_groups (
    tenant_id, branch_id, patient_id, doctor_id, service_id, resource_id,
    room, duration_minutes, weekdays, weeks, starts_on, local_time,
    status, created_by
  ) values (
    v_branch.tenant_id, p_branch_id, p_patient_id, p_doctor_id, p_service_id,
    p_resource_id, nullif(trim(coalesce(p_room, '')), ''), p_duration_minutes,
    p_weekdays, p_weeks, p_starts_on, p_local_time, 'active', auth.uid()
  )
  returning id into v_group_id;

  with ordered as (
    select
      o.occurrence,
      row_number() over (order by o.occurrence)::integer as sequence
    from unnest(p_occurrences) as o(occurrence)
  ), inserted as (
    insert into public.appointments (
      patient_id, doctor_id, branch_id, scheduled_at, duration_minutes,
      status, service_id, procedure, resource_id, room, notes,
      booking_source, booking_group_id, booking_group_sequence
    )
    select
      p_patient_id, p_doctor_id, p_branch_id, ordered.occurrence,
      p_duration_minutes, 'scheduled'::public.appointment_status,
      p_service_id, nullif(trim(coalesce(p_procedure, '')), ''),
      p_resource_id, nullif(trim(coalesce(p_room, '')), ''),
      nullif(trim(coalesce(p_notes, '')), ''),
      'grouped_weekly', v_group_id, ordered.sequence
    from ordered
    returning id, booking_group_sequence
  )
  select array_agg(id order by booking_group_sequence)
  into v_appointment_ids
  from inserted;

  return jsonb_build_object(
    'group_id', v_group_id,
    'appointment_ids', to_jsonb(v_appointment_ids),
    'count', cardinality(v_appointment_ids)
  );
end;
$$;

revoke all on function public.create_grouped_weekly_booking(uuid, uuid, uuid, uuid, text, uuid, text, integer, text, integer[], integer, date, time, timestamptz[])
  from public, anon;

grant execute on function public.create_grouped_weekly_booking(uuid, uuid, uuid, uuid, text, uuid, text, integer, text, integer[], integer, date, time, timestamptz[])
  to authenticated, service_role;

create or replace function public.cancel_grouped_booking_remaining(
  p_group_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_group public.appointment_booking_groups%rowtype;
  v_cancelled integer;
begin
  if auth.uid() is null
     or not public.has_permission(auth.uid(), 'appointments.edit') then
    raise exception 'grouped_booking_forbidden';
  end if;

  select * into v_group
  from public.appointment_booking_groups
  where id = p_group_id
  for update;

  if not found then
    raise exception 'grouped_booking_not_found';
  end if;

  if not public.user_has_branch_access(v_group.branch_id)
     or not public.user_has_tenant_access(v_group.tenant_id) then
    raise exception 'grouped_booking_forbidden';
  end if;

  -- Only the future, still-booked occurrences. Past, completed,
  -- in-progress, cancelled, and no-show rows are history.
  update public.appointments
  set status = 'cancelled'::public.appointment_status
  where booking_group_id = p_group_id
    and branch_id = v_group.branch_id
    and deleted_at is null
    and scheduled_at > now()
    and status::text in ('scheduled', 'confirmed');

  get diagnostics v_cancelled = row_count;

  if not exists (
    select 1 from public.appointments
    where booking_group_id = p_group_id
      and deleted_at is null
      and scheduled_at > now()
      and status::text in ('scheduled', 'confirmed')
  ) then
    update public.appointment_booking_groups
    set status = 'cancelled', updated_at = now()
    where id = p_group_id;
  end if;

  return jsonb_build_object(
    'group_id', p_group_id,
    'cancelled_count', v_cancelled
  );
end;
$$;

revoke all on function public.cancel_grouped_booking_remaining(uuid)
  from public, anon;

grant execute on function public.cancel_grouped_booking_remaining(uuid)
  to authenticated, service_role;
