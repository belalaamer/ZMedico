-- The Leads desk is used by the system owner as well as the receptionist, but
-- the original row policies only named admin/manager/receptionist. Additive
-- owner policies keep the existing grants untouched and let the owner record a
-- not-interested number or convert an existing lead for the exclusion list.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';

drop policy if exists leads_system_owner_insert on public.leads;
create policy leads_system_owner_insert on public.leads
  for insert to authenticated
  with check (public.has_role(auth.uid(), 'system_owner'::public.app_role));

drop policy if exists leads_system_owner_update on public.leads;
create policy leads_system_owner_update on public.leads
  for update to authenticated
  using (public.has_role(auth.uid(), 'system_owner'::public.app_role))
  with check (public.has_role(auth.uid(), 'system_owner'::public.app_role));

notify pgrst, 'reload schema';

commit;
