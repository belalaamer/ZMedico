-- Appointment deletion is a system-owner operation. The UI deletes softly
-- (`deleted_at`) so the audit trail and any linked medical/queue history remain
-- intact; the trigger enforces the same boundary for every direct writer, and
-- the hard-DELETE policy is narrowed from admin to system_owner.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';

create or replace function public.soft_delete_appointment(_appointment_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_actor uuid := auth.uid();
  v_id uuid;
begin
  if not coalesce(zmedico_security.session_is_active(), false) then
    raise exception 'Authentication session is no longer active' using errcode = '42501';
  end if;
  if v_actor is null
     or not public.has_role(v_actor, 'system_owner'::public.app_role) then
    raise exception 'Forbidden: only the system owner may delete appointments'
      using errcode = '42501';
  end if;

  update public.appointments
     set deleted_at = statement_timestamp()
   where id = _appointment_id
     and deleted_at is null
  returning id into v_id;

  if v_id is null then
    raise exception 'Appointment not found or already deleted' using errcode = '23503';
  end if;

  return v_id;
end;
$function$;

revoke all on function public.soft_delete_appointment(uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.soft_delete_appointment(uuid)
  to authenticated, service_role;

comment on function public.soft_delete_appointment(uuid) is
  'Soft-deletes an appointment; system owner only.';

create or replace function public._tg_appointments_owner_only_delete()
returns trigger
language plpgsql
security definer
set search_path = public
as $function$
begin
  if OLD.deleted_at is distinct from NEW.deleted_at
     and not public.has_role(auth.uid(), 'system_owner'::public.app_role) then
    raise exception 'Only the system owner may change appointment deletion'
      using errcode = '42501';
  end if;
  return NEW;
end;
$function$;

revoke all on function public._tg_appointments_owner_only_delete()
  from public, anon, authenticated, service_role;

drop trigger if exists trg_appointments_owner_only_delete on public.appointments;
create trigger trg_appointments_owner_only_delete
before update of deleted_at on public.appointments
for each row execute function public._tg_appointments_owner_only_delete();

drop policy if exists appts_delete_admin on public.appointments;
drop policy if exists appts_delete_system_owner on public.appointments;
create policy appts_delete_system_owner on public.appointments
  for delete to authenticated
  using (public.has_role(auth.uid(), 'system_owner'::public.app_role));

notify pgrst, 'reload schema';

commit;
