-- The invoice and payment dialogs ask one question before they open: does the
-- signed-in user own a cash drawer in this branch, and is that drawer's shift
-- open? The shift desk itself is scoped by fn_treasury_shift_state_v2, but a
-- settler also receives other people's pending custody there, so the desk rows
-- cannot answer "is MY till open". This returns only booleans about the
-- caller's own custody and never exposes another user's tills.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';

create or replace function public.fn_my_till_gate(_branch_id uuid)
returns table (has_custody boolean, has_open boolean)
language sql
stable
security definer
set search_path = public
as $function$
  select
    exists (
      select 1
        from public.treasury t
       where t.branch_id = _branch_id
         and t.account_kind = 'cash'
         and t.parent_treasury_id is not null
         and t.is_active
         and t.deleted_at is null
         and t.custodian_user_id = auth.uid()
    ) as has_custody,
    exists (
      select 1
        from public.treasury_shifts s
        join public.treasury t on t.id = s.treasury_id
       where t.branch_id = _branch_id
         and t.account_kind = 'cash'
         and t.parent_treasury_id is not null
         and t.is_active
         and t.deleted_at is null
         and t.custodian_user_id = auth.uid()
         and s.closed_at is null
    ) as has_open;
$function$;

revoke all on function public.fn_my_till_gate(uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.fn_my_till_gate(uuid)
  to authenticated, service_role;

comment on function public.fn_my_till_gate(uuid) is
  'For the invoice/payment dialogs: whether the caller has an active cash drawer in the branch and whether one of their shifts is open.';

commit;
