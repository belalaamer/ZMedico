-- Lead deletion is a system-owner operation. The desk deletes softly so the
-- activity history survives; the trigger enforces the same boundary for any
-- direct writer, and the hard-DELETE policy is narrowed to the system owner.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';

create or replace function public.soft_delete_lead(_lead_id uuid)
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
    raise exception 'Forbidden: only the system owner may delete leads'
      using errcode = '42501';
  end if;

  update public.leads
     set deleted_at = statement_timestamp(),
         next_followup_at = null,
         updated_at = now()
   where id = _lead_id
     and deleted_at is null
  returning id into v_id;

  if v_id is null then
    raise exception 'Lead not found or already deleted' using errcode = '23503';
  end if;

  return v_id;
end;
$function$;

revoke all on function public.soft_delete_lead(uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.soft_delete_lead(uuid)
  to authenticated, service_role;

comment on function public.soft_delete_lead(uuid) is
  'Soft-deletes a lead and leaves the follow-up queue; system owner only.';

create or replace function public._tg_leads_owner_only_delete()
returns trigger
language plpgsql
security definer
set search_path = public
as $function$
begin
  if OLD.deleted_at is distinct from NEW.deleted_at then
    if not public.has_role(auth.uid(), 'system_owner'::public.app_role) then
      raise exception 'Only the system owner may change lead deletion'
        using errcode = '42501';
    end if;
    if NEW.deleted_at is not null then
      NEW.next_followup_at := null;
      NEW.updated_at := now();
      update public.lead_followups
         set status = 'cancelled',
             updated_at = now()
       where lead_id = NEW.id
         and status = 'pending';
    end if;
  end if;
  return NEW;
end;
$function$;

revoke all on function public._tg_leads_owner_only_delete()
  from public, anon, authenticated, service_role;

drop trigger if exists trg_leads_owner_only_delete on public.leads;
create trigger trg_leads_owner_only_delete
before update of deleted_at on public.leads
for each row execute function public._tg_leads_owner_only_delete();

drop policy if exists leads_admin_delete on public.leads;
drop policy if exists leads_delete_system_owner on public.leads;
create policy leads_delete_system_owner on public.leads
  for delete to authenticated
  using (public.has_role(auth.uid(), 'system_owner'::public.app_role));

notify pgrst, 'reload schema';

commit;
