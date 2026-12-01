-- has_permission(uuid, 'treasury.tx.write') returned NULL instead of false when
-- the transaction-local settlement token was unset. Callers written as
-- `if not has_permission(...)` do not enter their raise branch on NULL, so a
-- settle-only accountant could reach manual treasury writers and generic
-- transfers. This is a body-only fix: coalesce the unset setting to ''.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';

create or replace function public.has_permission(_user_id uuid, _permission_key text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $function$
  SELECT public._authz_probe_allowed(_user_id)
     AND (
       public._has_permission_core(_user_id, _permission_key)
       OR (
         _permission_key = 'treasury.tx.write'
         AND coalesce(current_setting('app.allow_treasury_shift_settle', true), '') = 'on'
         AND public._has_permission_core(_user_id, 'treasury.shift.settle')
       )
     );
$function$;

comment on function public.has_permission(uuid, text) is
  'Permission probe; the settlement elevation reads an unset token as empty, never NULL.';

commit;
