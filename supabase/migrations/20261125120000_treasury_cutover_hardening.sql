-- Safe cutover hardening for per-custodian drawer activation (additive, no Gate 2):
--   1. fn_treasury_shift_open: reset inherited_counted to 0 after a settled shift
--      so opening Shift #2 with an empty drawer (0.00) does not produce a false
--      negative opening_variance equal to -prev.closing_counted.
--   2. fn_treasury_shift_close: enforce assigned custodian ownership on close
--      (custodian_user_id = auth.uid()), matching fn_treasury_shift_open.
--   3. transfer_treasury_funds: evaluate _treasury_assert_open_period against
--      (statement_timestamp() at time zone 'Africa/Cairo')::date instead of UTC
--      to eliminate the 00:00-02:00 Cairo midnight window mismatch with DailyClose.
--   4. a restrictive payments INSERT policy blocks client-supplied custody links
--      and direct cash by activated custodians, while SECURITY DEFINER collection
--      RPCs and ordinary legacy colleague inserts retain their intended paths.
--   5. a shift-close trigger enforces the same custodian boundary on every
--      close path, including the combined close-and-settle RPC.
--   6. collection splits retain their reference/notes without changing the
--      canonical replay fingerprint used by existing batches.

begin;
set local lock_timeout = '5s';
set local statement_timeout = '120s';

-- ---------------------------------------------------------------------------
-- 1. fn_treasury_shift_open: zero inherited_counted when previous shift settled
-- ---------------------------------------------------------------------------
create or replace function public.fn_treasury_shift_open(
  _treasury_id uuid,
  _opening_counted numeric,
  _notes text default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_branch uuid;
  v_actor uuid := auth.uid();
  v_book numeric;
  v_custodian uuid;
  v_account_kind text;
  v_parent_id uuid;
  v_is_active boolean;
  v_prev public.treasury_shifts%rowtype;
  v_id uuid;
begin
  v_branch := public._treasury_shift_authorize_treasury(_treasury_id, 'treasury.shift.use');

  if _opening_counted is null or _opening_counted::text in ('NaN','Infinity','-Infinity') then
    raise exception 'The opening count must be a real amount' USING ERRCODE = '22023';
  end if;
  if _opening_counted < 0 then
    raise exception 'The opening count cannot be negative' USING ERRCODE = '23514';
  end if;

  if exists (select 1 from public.treasury_shifts s
              where s.treasury_id = _treasury_id and s.closed_at is null) then
    raise exception 'This till is already open -- close it before starting a new shift'
      USING ERRCODE = '23505';
  end if;

  select t.current_balance, t.custodian_user_id, t.account_kind,
         t.parent_treasury_id, t.is_active
    into v_book, v_custodian, v_account_kind, v_parent_id, v_is_active
    from public.treasury t
   where t.id = _treasury_id
     and t.deleted_at is null
     for update;

  if not found then
    raise exception 'Treasury not found' USING ERRCODE = '23503';
  end if;

  if v_account_kind <> 'cash'
     or v_parent_id is null
     or not v_is_active then
    raise exception 'Only an active child cash drawer may open a shift'
      USING ERRCODE = '23514';
  end if;

  if v_custodian is null or v_custodian is distinct from v_actor then
    raise exception 'Only the assigned drawer custodian may open this till'
      USING ERRCODE = '42501';
  end if;

  select * into v_prev from public.treasury_shifts s
    where s.treasury_id = _treasury_id and s.closed_at is not null
    order by s.closed_at desc limit 1;

  insert into public.treasury_shifts (
    branch_id, treasury_id, opened_by, opening_counted, opening_book,
    inherited_from, inherited_counted, notes
  ) values (
    v_branch, _treasury_id, v_actor, _opening_counted, coalesce(v_book, 0),
    v_prev.id,
    case
      when v_prev.id is null then null
      when v_prev.settled_at is not null then 0::numeric
      else v_prev.closing_counted
    end,
    nullif(btrim(coalesce(_notes, '')), '')
  ) returning id into v_id;

  return v_id;
end;
$function$;

-- ---------------------------------------------------------------------------
-- 2. fn_treasury_shift_close: enforce assigned custodian boundary on close
-- ---------------------------------------------------------------------------
create or replace function public.fn_treasury_shift_close(
  _treasury_id uuid,
  _closing_counted numeric,
  _handed_over_to uuid default null,
  _notes text default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_branch uuid;
  v_actor uuid := auth.uid();
  v_book numeric;
  v_custodian uuid;
  v_shift_id uuid;
  v_shift public.treasury_shifts%rowtype;
begin
  v_branch := public._treasury_shift_authorize_treasury(_treasury_id, 'treasury.shift.use');

  if _closing_counted is null or _closing_counted::text in ('NaN','Infinity','-Infinity') then
    raise exception 'The counted amount must be a real amount' USING ERRCODE = '22023';
  end if;
  if _closing_counted < 0 then
    raise exception 'The counted amount cannot be negative' USING ERRCODE = '23514';
  end if;

  select s.id into v_shift_id
    from public.treasury_shifts s
   where s.treasury_id = _treasury_id
     and s.closed_at is null
   order by s.opened_at desc
   limit 1;
  if v_shift_id is null then
    raise exception 'No open shift for this till' USING ERRCODE = '55000';
  end if;

  perform pg_advisory_xact_lock(
    hashtextextended('treasury-transfer:' || v_shift_id::text, 0)
  );

  select * into v_shift
    from public.treasury_shifts s
   where s.id = v_shift_id
     and s.closed_at is null
     for update;
  if not found then
    raise exception 'No open shift for this till' USING ERRCODE = '55000';
  end if;

  select t.current_balance, t.custodian_user_id
    into v_book, v_custodian
    from public.treasury t
   where t.id = _treasury_id
     and t.branch_id = v_branch
     and t.deleted_at is null
     for update;
  if not found then
    raise exception 'Treasury not found' USING ERRCODE = '23503';
  end if;

  if v_custodian is null
     or v_custodian is distinct from v_actor
     or v_shift.custodian_user_id is distinct from v_actor then
    raise exception 'Only the assigned drawer custodian may close this till'
      USING ERRCODE = '42501';
  end if;

  perform public._fn_treasury_shift_validate_handover(
    v_branch, _handed_over_to, v_actor
  );

  return public._fn_treasury_shift_close_locked(
    v_shift, v_book, _closing_counted, _handed_over_to, _notes, null
  );
end;
$function$;

-- ---------------------------------------------------------------------------
-- 3. transfer_treasury_funds: align period check date with Africa/Cairo
-- ---------------------------------------------------------------------------
create or replace function public.transfer_treasury_funds(
  p_from_treasury_id uuid,
  p_to_treasury_id uuid,
  p_amount numeric,
  p_reference_id uuid,
  p_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_actor uuid := auth.uid();
  v_from record;
  v_to record;
  v_existing_count integer;
  v_debit_id uuid;
  v_credit_id uuid;
  v_note text := nullif(btrim(p_note), '');
  v_business_date date := (statement_timestamp() at time zone 'Africa/Cairo')::date;
begin
  if current_setting('role', true) <> 'authenticated'
     or not coalesce(zmedico_security.session_is_active(), false) then
    raise exception 'Authentication session is no longer active' using errcode = '42501';
  end if;
  if v_actor is null then
    raise exception 'Forbidden: authentication required' using errcode = '42501';
  end if;
  if not public.has_permission(v_actor, 'treasury.tx.write') then
    raise exception 'Forbidden: missing permission treasury.tx.write' using errcode = '42501';
  end if;
  if p_from_treasury_id is null or p_to_treasury_id is null
     or p_from_treasury_id = p_to_treasury_id then
    raise exception 'Source and destination treasuries must be different'
      using errcode = '22023';
  end if;
  if p_amount is null or p_amount::text in ('NaN', 'Infinity', '-Infinity')
     or p_amount <= 0 or p_amount <> round(p_amount, 2) then
    raise exception 'Transfer amount must be positive with at most two decimal places'
      using errcode = '22003';
  end if;
  if p_reference_id is null then
    raise exception 'Transfer reference is required' using errcode = '22023';
  end if;
  if length(coalesce(v_note, '')) > 200 then
    raise exception 'Transfer note is too long' using errcode = '22001';
  end if;

  perform pg_advisory_xact_lock(
    hashtextextended('treasury-transfer:' || p_reference_id::text, 0)
  );

  perform 1
  from public.treasury t
  where t.id in (p_from_treasury_id, p_to_treasury_id)
    and t.deleted_at is null
  order by t.id
  for update;

  select t.id, t.branch_id, t.name_en, t.name_ar, t.currency, t.current_balance
    into v_from
  from public.treasury t
  where t.id = p_from_treasury_id and t.deleted_at is null;
  select t.id, t.branch_id, t.name_en, t.name_ar, t.currency
    into v_to
  from public.treasury t
  where t.id = p_to_treasury_id and t.deleted_at is null;

  if v_from.id is null or v_to.id is null then
    raise exception 'Source or destination treasury was not found' using errcode = '23503';
  end if;
  if not public.user_has_branch_access(v_from.branch_id)
     or not public.user_has_branch_access(v_to.branch_id) then
    raise exception 'Forbidden: no access to one or more treasury branches'
      using errcode = '42501';
  end if;
  -- A custody drawer must not be drained, or funded, by the generic transfer
  -- screen: that lets a custodian skip close and settlement. Settlement itself
  -- calls this function with the transaction-local token set after its duty
  -- check, and that is the only allowed path through a drawer.
  if exists (
       select 1
         from public.treasury t
        where t.id in (p_from_treasury_id, p_to_treasury_id)
          and (t.custodian_user_id is not null
               or t.parent_treasury_id is not null)
     )
     and (
       coalesce(current_setting('app.allow_treasury_shift_settle', true), '') <> 'on'
       or not exists (
         select 1
           from public.treasury_shifts s
          where s.id = p_reference_id
            and s.treasury_id in (p_from_treasury_id, p_to_treasury_id)
            and s.closed_at is not null
       )
     ) then
    raise exception 'Custody drawer funds may move only through shift settlement'
      using errcode = '42501';
  end if;
  if nullif(btrim(v_from.currency), '') is null
     or nullif(btrim(v_to.currency), '') is null
     or v_from.currency is distinct from v_to.currency then
    raise exception 'Transfers require treasuries with the same known currency'
      using errcode = '22023';
  end if;

  select count(*)::integer,
         (array_agg(tt.id) filter (
           where tt.treasury_id = p_from_treasury_id
             and tt.transaction_type = 'expense'::public.treasury_tx_type
             and tt.amount = p_amount
         ))[1],
         (array_agg(tt.id) filter (
           where tt.treasury_id = p_to_treasury_id
             and tt.transaction_type = 'income'::public.treasury_tx_type
             and tt.amount = p_amount
         ))[1]
    into v_existing_count, v_debit_id, v_credit_id
  from public.treasury_transactions tt
  where tt.reference_type = 'transfer'
    and tt.reference_id = p_reference_id;

  if v_existing_count > 0 then
    if v_existing_count = 2 and v_debit_id is not null and v_credit_id is not null then
      return jsonb_build_object(
        'reference_id', p_reference_id,
        'debit_id', v_debit_id,
        'credit_id', v_credit_id,
        'idempotent_replay', true
      );
    end if;
    raise exception 'Transfer reference conflicts with an existing ledger entry'
      using errcode = '23505';
  end if;

  -- Keep transfer period checks aligned with clinic business date (Africa/Cairo)
  -- used by Daily Close and shift settlement.
  perform public._treasury_assert_open_period(
    v_from.branch_id, p_from_treasury_id, v_business_date
  );
  perform public._treasury_assert_open_period(
    v_to.branch_id, p_to_treasury_id, v_business_date
  );

  if v_from.current_balance is null or v_from.current_balance < p_amount then
    raise exception 'Insufficient available cash for transfer' using errcode = '23514';
  end if;

  v_debit_id := public.add_treasury_tx(
    p_from_treasury_id, 'expense'::public.treasury_tx_type, p_amount,
    'transfer', p_reference_id,
    'Transfer to ' || v_to.name_en || coalesce(' — ' || v_note, ''),
    'تحويل إلى ' || v_to.name_ar || coalesce(' — ' || v_note, ''),
    v_actor, true
  );

  v_credit_id := public.add_treasury_tx(
    p_to_treasury_id, 'income'::public.treasury_tx_type, p_amount,
    'transfer', p_reference_id,
    'Transfer from ' || v_from.name_en || coalesce(' — ' || v_note, ''),
    'تحويل من ' || v_from.name_ar || coalesce(' — ' || v_note, ''),
    v_actor, true
  );

  return jsonb_build_object(
    'reference_id', p_reference_id,
    'debit_id', v_debit_id,
    'credit_id', v_credit_id,
    'idempotent_replay', false
  );
end;
$function$;

-- The period helper is owner-only; this trigger stays internal and is not an RPC.
create or replace function public._tg_payment_period_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $function$
declare
  t uuid;
begin
  if TG_OP = 'UPDATE'
     and NEW.payment_date is not distinct from OLD.payment_date
     and NEW.treasury_id is not distinct from OLD.treasury_id
     and NEW.branch_id is not distinct from OLD.branch_id then
    return NEW;
  end if;
  if NEW.deleted_at is not null then return NEW; end if;

  t := NEW.treasury_id;
  if t is null and NEW.branch_id is not null then
    t := public.default_treasury_for_branch(NEW.branch_id);
  end if;
  perform public._treasury_assert_open_period(NEW.branch_id, t, NEW.payment_date);
  return NEW;
end;
$function$;

revoke execute on function public._tg_payment_period_guard()
  from public, anon, authenticated;

-- Boolean helper for the restrictive policy. It answers only from auth.uid();
-- a policy expression cannot rely on a function that raises, because PostgreSQL
-- may evaluate it even for a non-cash insert.
create or replace function public.fn_treasury_custodian_has_active_drawer(_branch_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $function$
  select auth.uid() is not null
     and exists (
       select 1
         from public.treasury t
        where t.branch_id = _branch_id
          and t.account_kind = 'cash'
          and t.custodian_user_id = auth.uid()
          and t.parent_treasury_id is not null
          and t.is_active
          and t.deleted_at is null
     );
$function$;

revoke all on function public.fn_treasury_custodian_has_active_drawer(uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.fn_treasury_custodian_has_active_drawer(uuid)
  to authenticated, service_role;

-- A custodian with an active drawer belongs on the drawer path even when the
-- cash route is misconfigured. Returning 'legacy' in that state would let the
-- same person post a direct cash payment with no shift, so the mode fails shut
-- and the desk sees a configuration error instead of a silent bypass.
create or replace function public.fn_treasury_collection_mode(_branch_id uuid)
returns text
language plpgsql
stable
security definer
set search_path = public
as $function$
declare
  v_actor uuid := auth.uid();
begin
  if not coalesce(zmedico_security.session_is_active(), false) then
    raise exception 'Authentication session is no longer active' using errcode = '42501';
  end if;
  if v_actor is null
     or _branch_id is null
     or not public.user_has_branch_access(_branch_id)
     or not public.has_permission(v_actor, 'invoices.create') then
    raise exception 'Forbidden: missing branch or payment permission' using errcode = '42501';
  end if;

  if not public.fn_treasury_custodian_has_active_drawer(_branch_id) then
    return 'legacy';
  end if;

  if not exists (
    select 1
      from public.treasury_payment_routes r
     where r.branch_id = _branch_id
       and r.is_active
       and r.payment_method = 'cash'::public.payment_method
       and r.requires_shift
  ) then
    raise exception 'Active drawer custodian has no active cash shift route'
      using errcode = '23514';
  end if;

  return 'drawer';
end;
$function$;

revoke all on function public.fn_treasury_collection_mode(uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.fn_treasury_collection_mode(uuid)
  to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 4. Restrictive INSERT policy: custody links are written only by trusted RPCs
-- ---------------------------------------------------------------------------
-- RLS is evaluated for direct authenticated inserts. The collection RPC is
-- SECURITY DEFINER and therefore bypasses this policy as the table owner, while
-- a client cannot claim custody by supplying a shift, batch, or drawer id.
drop trigger if exists trg_payment_01_drawer_cash_guard on public.payments;
drop trigger if exists aaa_trg_payment_drawer_cash_guard on public.payments;
drop function if exists public._tg_payment_drawer_cash_guard();

create or replace function public._tg_payment_attach_open_shift()
returns trigger
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_shift uuid;
begin
  if NEW.payment_batch_id is null then
    return NEW;
  end if;
  if NEW.shift_id is null
     and NEW.branch_id is not null
     and NEW.received_by is not null
     and NEW.payment_method <> 'cash'::public.payment_method
     and NEW.payment_method <> 'wallet'::public.payment_method then
    select s.id
      into v_shift
      from public.treasury_shifts s
      join public.treasury t on t.id = s.treasury_id
     where s.branch_id = NEW.branch_id
       and s.custodian_user_id = NEW.received_by
       and s.closed_at is null
       and t.account_kind = 'cash'
       and t.is_active
       and t.deleted_at is null
       and exists (
         select 1
           from public.treasury_payment_routes r
          where r.branch_id = NEW.branch_id
            and r.payment_method = 'cash'::public.payment_method
            and r.requires_shift
            and r.is_active
       )
     order by s.opened_at desc
     limit 1;
    if v_shift is not null then
      NEW.shift_id := v_shift;
    end if;
  end if;
  return NEW;
end;
$function$;

revoke all on function public._tg_payment_attach_open_shift()
  from public, anon, authenticated, service_role;

do $payment_split_metadata$
declare
  v_original text;
  v_guarded text;
  v_decl constant text := $patch$  v_elem jsonb;$patch$;
  v_loop constant text := $patch$    v_elem := v_normalized -> v_i;$patch$;
  v_ref constant text := $patch$'reference_number', nullif(btrim(coalesce(v_elem ->> 'reference_number', '')), '')$patch$;
  v_notes constant text := $patch$v_elem ->> 'notes'$patch$;
begin
  v_original := pg_get_functiondef(
    'public.fn_treasury_payment_collect(uuid,uuid,uuid,jsonb,text,uuid,date,uuid,text)'::regprocedure
  );

  if strpos(v_original, 'v_source_elem jsonb;') <> 0 then
    if strpos(v_original, 'v_source_elem := _splits -> v_i;') = 0
       or strpos(v_original, $patch$'reference_number', nullif(btrim(coalesce(v_source_elem ->> 'reference_number', '')), '')$patch$) = 0
       or strpos(v_original, $patch$v_source_elem ->> 'notes'$patch$) = 0 then
      raise exception 'Collection split metadata patch drift; review before cutover';
    end if;
    return;
  end if;

  if (length(v_original)-length(replace(v_original,v_decl,'')))/length(v_decl) <> 1
     or (length(v_original)-length(replace(v_original,v_loop,'')))/length(v_loop) <> 1
     or (length(v_original)-length(replace(v_original,v_ref,'')))/length(v_ref) <> 1
     or (length(v_original)-length(replace(v_original,v_notes,'')))/length(v_notes) <> 1 then
    raise exception 'Collection split metadata source drift; review before cutover';
  end if;

  v_guarded := replace(
    v_original, v_decl,
    v_decl || chr(10) || '  v_source_elem jsonb;'
  );
  v_guarded := replace(
    v_guarded, v_loop,
    v_loop || chr(10) || '    v_source_elem := _splits -> v_i;'
  );
  v_guarded := replace(
    v_guarded, v_ref,
    $patch$'reference_number', nullif(btrim(coalesce(v_source_elem ->> 'reference_number', '')), '')$patch$
  );
  v_guarded := replace(
    v_guarded, v_notes,
    $patch$v_source_elem ->> 'notes'$patch$
  );
  execute v_guarded;
end;
$payment_split_metadata$;

-- Activation takes 'treasury-cutover:<branch>'. Collection resolves its route
-- before it locks the shift/treasury, so it must take the same branch lock
-- first. Without it, a collection that read the legacy route just before
-- activation could commit into the Clinic Safe after activation, with no shift.
do $collection_cutover_lock$
declare
  v_original text;
  v_guarded text;
  v_anchor constant text :=
    $patch$  if v_key is null or char_length(v_key) < 8 or char_length(v_key) > 200 then$patch$;
  v_lock constant text :=
    $patch$  perform pg_advisory_xact_lock(
    hashtextextended('treasury-cutover:' || _branch_id::text, 0)
  );

$patch$;
begin
  v_original := pg_get_functiondef(
    'public.fn_treasury_payment_collect(uuid,uuid,uuid,jsonb,text,uuid,date,uuid,text)'::regprocedure
  );

  if strpos(v_original, 'treasury-cutover:') <> 0 then
    return;
  end if;
  if (length(v_original) - length(replace(v_original, v_anchor, ''))) / length(v_anchor) <> 1 then
    raise exception 'Collection cutover lock anchor drift; review before cutover';
  end if;

  v_guarded := replace(v_original, v_anchor, v_lock || v_anchor);
  execute v_guarded;
end;
$collection_cutover_lock$;

create or replace function public._tg_payment_links_immutable()
returns trigger
language plpgsql
security definer
set search_path = public
as $fn$
begin
  if NEW.shift_id            is distinct from OLD.shift_id
     or NEW.payment_batch_id is distinct from OLD.payment_batch_id
     or NEW.idempotency_key  is distinct from OLD.idempotency_key
     or NEW.financial_cycle_id is distinct from OLD.financial_cycle_id
     or NEW.split_index       is distinct from OLD.split_index
     or (
       NEW.treasury_id is distinct from OLD.treasury_id
       and not (
         OLD.treasury_id is null
         and pg_trigger_depth() > 1
         and coalesce(current_setting('app.payment_treasury_assignment', true), '') =
             OLD.id::text || ':' || NEW.treasury_id::text
       )
     ) then
    raise exception 'Payment links are permanent -- reverse the payment and record a new one'
      using errcode = '23514';
  end if;
  return NEW;
end;
$fn$;

revoke all on function public._tg_payment_links_immutable()
  from public, anon, authenticated;

create or replace function public.tg_payment_after_insert()
returns trigger
language plpgsql
security definer
set search_path = public
as $function$
declare
  t uuid;
  is_cash boolean;
  is_wallet_spend boolean;
begin
  is_wallet_spend := (NEW.payment_method = 'wallet'::public.payment_method AND NEW.is_wallet_topup = false);

  t := NEW.treasury_id;
  if t is null and NEW.branch_id is not null then
    if NEW.payment_method in ('card'::public.payment_method,'bank_transfer'::public.payment_method) then
      t := public.default_bank_treasury_for_branch(NEW.branch_id);
    else
      t := public.default_treasury_for_branch(NEW.branch_id);
    end if;
    if t is not null then
      perform set_config(
        'app.payment_treasury_assignment',
        NEW.id::text || ':' || t::text,
        true
      );
      update public.payments set treasury_id = t where id = NEW.id;
      perform set_config('app.payment_treasury_assignment', '', true);
    end if;
  end if;

  if not is_wallet_spend and t is null then
    raise exception 'Payment % has no treasury and no default treasury for branch %', NEW.id, NEW.branch_id
      using errcode = 'check_violation';
  end if;

  if t is not null and not is_wallet_spend then
    is_cash := (NEW.payment_method = 'cash'::public.payment_method);
    perform public.add_treasury_tx(
      t, 'income'::public.treasury_tx_type, NEW.amount,
      'payment', NEW.id,
      'Payment received #' || coalesce(NEW.reference_number, substring(NEW.id::text,1,8)),
      'دفعة مستلمة #' || coalesce(NEW.reference_number, substring(NEW.id::text,1,8)),
      NEW.received_by, is_cash);
  end if;

  if NEW.invoice_id is not null then
    perform public.recalc_invoice_payments(NEW.invoice_id);
  end if;
  return NEW;
end;
$function$;

drop policy if exists pay_delete_admin on public.payments;
revoke delete on public.payments from public, anon, authenticated;

drop policy if exists payments_no_direct_drawer_links on public.payments;
-- Treasury RLS hides drawers from receptionists; custody must come from trusted RPCs.
create policy payments_no_direct_drawer_links
on public.payments
as restrictive
for insert
to authenticated
with check (
  payments.payment_batch_id is null
  and payments.shift_id is null
  and payments.treasury_id is null
  and (
    payments.payment_method <> 'cash'::public.payment_method
    or (
      not public.fn_treasury_custodian_has_active_drawer(payments.branch_id)
      and public.fn_treasury_collection_mode(payments.branch_id) = 'legacy'
    )
  )
);

comment on policy payments_no_direct_drawer_links on public.payments is
  'Direct authenticated inserts cannot claim drawer custody links or post cash for an activated drawer custodian; trusted collection RPCs bypass RLS.';


-- ---------------------------------------------------------------------------
-- 5. Every close path must preserve the assigned custodian boundary
-- ---------------------------------------------------------------------------
create or replace function public._tg_treasury_shift_close_custodian()
returns trigger
language plpgsql
security definer
set search_path = public
as $function$
begin
  if OLD.closed_at is null
     and NEW.closed_at is not null
     and (
       auth.uid() is null
       or NEW.custodian_user_id is distinct from auth.uid()
     ) then
    raise exception 'Only the assigned drawer custodian may close this till'
      using errcode = '42501';
  end if;
  return NEW;
end;
$function$;

revoke all on function public._tg_treasury_shift_close_custodian()
  from public, anon, authenticated, service_role;

drop trigger if exists trg_treasury_shift_close_custodian on public.treasury_shifts;
create trigger trg_treasury_shift_close_custodian
before update of closed_at on public.treasury_shifts
for each row execute function public._tg_treasury_shift_close_custodian();


-- ---------------------------------------------------------------------------
-- 6. Invoice header, lines, and coupon redemption share one idempotent commit
-- ---------------------------------------------------------------------------
do $invoice_event_status$
declare
  v_original text;
  v_guarded text;
  v_select constant text := 'inv.total, inv.paid_amount';
begin
  v_original := pg_get_functiondef('public.enqueue_invoice_event(uuid,text)'::regprocedure);
  if strpos(v_original, 'inv.status') <> 0 then
    return;
  end if;
  if (length(v_original)-length(replace(v_original,v_select,'')))/length(v_select) <> 1 then
    raise exception 'Invoice communication helper drift; review before atomic invoice creation';
  end if;
  v_guarded := replace(v_original, v_select, v_select || ', inv.status');
  execute v_guarded;
end;
$invoice_event_status$;

create table if not exists public.invoice_creation_requests (
  request_id uuid primary key,
  created_by uuid not null,
  payload_hash text not null,
  invoice_id uuid not null unique references public.invoices(id) on delete restrict,
  created_at timestamptz not null default statement_timestamp()
);

alter table public.invoice_creation_requests enable row level security;
revoke all on table public.invoice_creation_requests from public, anon, authenticated;

create or replace function public.create_invoice_atomic(
  p_request_id uuid,
  p_patient_id uuid,
  p_branch_id uuid,
  p_invoice_date date,
  p_status public.invoice_status,
  p_notes text,
  p_doctor_id uuid,
  p_insurance_company_id uuid,
  p_manual_discount numeric,
  p_tax_pct numeric,
  p_claim_amount numeric,
  p_coupon_id uuid,
  p_items jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_actor uuid := auth.uid();
  v_payload jsonb;
  v_payload_hash text;
  v_request public.invoice_creation_requests%rowtype;
  v_invoice public.invoices%rowtype;
  v_patient public.patients%rowtype;
  v_branch public.branches%rowtype;
  v_coupon public.coupons%rowtype;
  v_item jsonb;
  v_item_type public.invoice_item_type;
  v_description_en text;
  v_description_ar text;
  v_quantity numeric;
  v_unit_price numeric;
  v_line_total numeric;
  v_covered numeric;
  v_rule_id uuid;
  v_subtotal numeric := 0;
  v_claim_sum numeric := 0;
  v_manual_discount numeric := coalesce(p_manual_discount, 0);
  v_tax_pct numeric := coalesce(p_tax_pct, 0);
  v_claim_amount numeric := coalesce(p_claim_amount, 0);
  v_coupon_discount numeric := 0;
  v_coupon_base numeric;
  v_discount numeric;
  v_tax numeric;
  v_total numeric;
  v_item_count integer;
begin
  if not coalesce(zmedico_security.session_is_active(), false) then
    raise exception 'Authentication session is no longer active' using errcode = '42501';
  end if;
  if v_actor is null then
    raise exception 'Forbidden: authentication required' using errcode = '42501';
  end if;
  if not public.has_permission(v_actor, 'invoices.create') then
    raise exception 'Forbidden: missing permission invoices.create' using errcode = '42501';
  end if;
  if p_request_id is null or p_branch_id is null or p_patient_id is null or p_invoice_date is null then
    raise exception 'Invoice request, patient, branch, and date are required' using errcode = '22023';
  end if;
  if not public.user_has_branch_access(p_branch_id) then
    raise exception 'Forbidden: invoice branch is outside caller scope' using errcode = '42501';
  end if;
  select * into v_branch from public.branches where id = p_branch_id and is_active;
  if not found then
    raise exception 'Invoice branch is not active' using errcode = '23503';
  end if;
  if p_status not in ('draft'::public.invoice_status, 'pending'::public.invoice_status) then
    raise exception 'Invoice status must be draft or pending' using errcode = '23514';
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' then
    raise exception 'Invoice items must be an array' using errcode = '22023';
  end if;
  select count(*) into v_item_count from jsonb_array_elements(p_items);
  if v_item_count < 1 or v_item_count > 200 then
    raise exception 'Invoice must contain between 1 and 200 items' using errcode = '23514';
  end if;

  select * into v_patient
    from public.patients
   where id = p_patient_id
     and branch_id = p_branch_id
     and deleted_at is null;
  if not found then
    raise exception 'Patient not found in invoice branch' using errcode = '23503';
  end if;

  if v_manual_discount::text in ('NaN','Infinity','-Infinity')
     or v_tax_pct::text in ('NaN','Infinity','-Infinity')
     or v_claim_amount::text in ('NaN','Infinity','-Infinity')
     or v_manual_discount < 0 or v_tax_pct < 0 or v_tax_pct > 100 or v_claim_amount < 0 then
    raise exception 'Invoice discount, tax, and claim values are invalid' using errcode = '23514';
  end if;
  if p_insurance_company_id is null and v_claim_amount <> 0 then
    raise exception 'Claim amount requires an insurance company' using errcode = '23514';
  end if;
  if p_insurance_company_id is not null and not exists (
    select 1 from public.insurance_companies
     where id = p_insurance_company_id and is_active
  ) then
    raise exception 'Insurance company is not active' using errcode = '23503';
  end if;
  if p_doctor_id is not null and not exists (
    select 1
      from public.staff_branches sb
      join public.user_roles ur on ur.user_id = sb.user_id
     where sb.user_id = p_doctor_id
       and sb.branch_id = p_branch_id
       and ur.role = 'doctor'::public.app_role
  ) then
    raise exception 'Doctor is not available in invoice branch' using errcode = '23503';
  end if;
  if p_coupon_id is not null and not public.has_permission(v_actor, 'invoices.coupon.apply') then
    raise exception 'Forbidden: missing permission invoices.coupon.apply' using errcode = '42501';
  end if;

  v_payload := jsonb_build_object(
    'patient_id', p_patient_id,
    'branch_id', p_branch_id,
    'invoice_date', p_invoice_date,
    'status', p_status,
    'notes', p_notes,
    'doctor_id', p_doctor_id,
    'insurance_company_id', p_insurance_company_id,
    'manual_discount', v_manual_discount,
    'tax_pct', v_tax_pct,
    'claim_amount', v_claim_amount,
    'coupon_id', p_coupon_id,
    'items', p_items
  );
  v_payload_hash := encode(extensions.digest(convert_to(v_payload::text, 'UTF8'), 'sha256'), 'hex');
  perform pg_advisory_xact_lock(hashtextextended('invoice-create:' || p_request_id::text, 0));

  select * into v_request
    from public.invoice_creation_requests
   where request_id = p_request_id;
  if found then
    if v_request.created_by is distinct from v_actor then
      raise exception 'Invoice request belongs to another user' using errcode = '42501';
    end if;
    if v_request.payload_hash is distinct from v_payload_hash then
      raise exception 'Invoice request id was already used with different facts' using errcode = '23505';
    end if;
    select * into v_invoice from public.invoices where id = v_request.invoice_id;
    return jsonb_build_object(
      'ok', true,
      'invoice_id', v_invoice.id,
      'invoice_number', v_invoice.invoice_number,
      'subtotal', v_invoice.subtotal,
      'discount', v_invoice.discount,
      'tax', v_invoice.tax,
      'total', v_invoice.total,
      'claim_amount', v_invoice.claim_amount,
      'patient_share', v_invoice.total - coalesce(v_invoice.claim_amount, 0),
      'replayed', true
    );
  end if;

  for v_item in select value from jsonb_array_elements(p_items)
  loop
    v_item_type := (v_item->>'item_type')::public.invoice_item_type;
    v_description_en := nullif(trim(v_item->>'description_en'), '');
    v_description_ar := nullif(trim(v_item->>'description_ar'), '');
    v_quantity := coalesce((v_item->>'quantity')::numeric, 0);
    v_unit_price := coalesce((v_item->>'unit_price')::numeric, 0);
    v_covered := coalesce((v_item->>'insurance_covered_amount')::numeric, 0);
    v_rule_id := nullif(v_item->>'insurance_rule_id', '')::uuid;
    if v_description_en is null or char_length(v_description_en) > 1000 then
      raise exception 'Every invoice item needs a description' using errcode = '23514';
    end if;
    if v_quantity::text in ('NaN','Infinity','-Infinity')
       or v_unit_price::text in ('NaN','Infinity','-Infinity')
       or v_covered::text in ('NaN','Infinity','-Infinity')
       or v_quantity <= 0 or v_unit_price < 0 or v_covered < 0 then
      raise exception 'Invoice item quantity, price, or coverage is invalid' using errcode = '23514';
    end if;
    if v_item_type = 'product'::public.invoice_item_type
       and nullif(v_item->>'product_id', '') is not null
       and not exists (
         select 1 from public.products p
          where p.id = (v_item->>'product_id')::uuid
            and p.tenant_id = v_branch.tenant_id
            and p.is_active
            and p.deleted_at is null
       ) then
      raise exception 'Product is not available in this tenant' using errcode = '23503';
    end if;
    if v_item_type = 'procedure'::public.invoice_item_type
       and nullif(v_item->>'product_id', '') is not null
       and not exists (
         select 1 from public.procedures p
          where p.id = (v_item->>'product_id')::uuid
            and p.tenant_id = v_branch.tenant_id
            and p.is_active
            and p.deleted_at is null
       ) then
      raise exception 'Procedure is not available in this tenant' using errcode = '23503';
    end if;
    if v_item_type = 'service'::public.invoice_item_type
       and nullif(v_item->>'product_id', '') is not null
       and not exists (
         select 1 from public.services s
          where s.id = (v_item->>'product_id')::uuid
            and s.tenant_id = v_branch.tenant_id
            and s.is_active
            and s.deleted_at is null
       ) then
      raise exception 'Service is not available in this tenant' using errcode = '23503';
    end if;
    if v_rule_id is not null and (
      p_insurance_company_id is null
      or not exists (
        select 1
          from public.insurance_contract_rules r
          join public.insurance_contracts c on c.id = r.contract_id
         where r.id = v_rule_id
           and c.insurance_company_id = p_insurance_company_id
      )
    ) then
      raise exception 'Insurance rule does not belong to the selected company' using errcode = '23503';
    end if;
    v_line_total := round(v_quantity * v_unit_price, 2);
    if v_covered > v_line_total then
      raise exception 'Line coverage cannot exceed the line total' using errcode = '23514';
    end if;
    v_subtotal := v_subtotal + v_line_total;
    v_claim_sum := v_claim_sum + v_covered;
  end loop;
  v_subtotal := round(v_subtotal, 2);
  v_claim_sum := round(v_claim_sum, 2);
  if v_manual_discount > v_subtotal then
    raise exception 'Manual discount cannot exceed the subtotal' using errcode = '23514';
  end if;
  if v_claim_sum <> v_claim_amount then
    raise exception 'Line coverage must equal the invoice claim amount' using errcode = '23514';
  end if;

  if p_coupon_id is not null then
    select * into v_coupon
      from public.coupons
     where id = p_coupon_id
       and branch_id = p_branch_id
     for update;
    if not found or not v_coupon.is_active then
      raise exception 'Coupon is not available for this branch' using errcode = '23514';
    end if;
    if (v_coupon.starts_at is not null
        and v_coupon.starts_at > (statement_timestamp() at time zone 'Africa/Cairo')::date)
       or (v_coupon.ends_at is not null
        and v_coupon.ends_at < (statement_timestamp() at time zone 'Africa/Cairo')::date) then
      raise exception 'Coupon is outside its active dates' using errcode = '23514';
    end if;
    if v_coupon.usage_limit is not null and coalesce(v_coupon.usage_count, 0) >= v_coupon.usage_limit then
      raise exception 'Coupon usage limit reached' using errcode = '23514';
    end if;
    -- The desk quotes coupons on the amount left after the manual discount,
    -- and apply_coupon_code() is given that same base. Commit on anything else
    -- makes the preview disagree with the saved invoice.
    v_coupon_base := greatest(v_subtotal - v_manual_discount, 0);
    if coalesce(v_coupon.min_order_amount, 0) > v_coupon_base then
      raise exception 'Coupon minimum order amount is not met' using errcode = '23514';
    end if;
    if v_coupon.discount_type = 'percent' then
      v_coupon_discount := round(v_coupon_base * v_coupon.discount_value / 100, 2);
    else
      v_coupon_discount := v_coupon.discount_value;
    end if;
    if v_coupon.max_discount_amount is not null then
      v_coupon_discount := least(v_coupon_discount, v_coupon.max_discount_amount);
    end if;
    v_coupon_discount := least(v_coupon_discount, v_coupon_base);
  end if;

  v_discount := round(v_manual_discount + v_coupon_discount, 2);
  v_tax := round((v_subtotal - v_discount) * v_tax_pct / 100, 2);
  v_total := round(v_subtotal - v_discount + v_tax, 2);
  if v_claim_amount > v_total then
    raise exception 'Claim amount cannot exceed the invoice total' using errcode = '23514';
  end if;

  insert into public.invoices (
    patient_id, branch_id, invoice_date, subtotal, discount, tax,
    status, notes, created_by, doctor_id, insurance_company_id,
    claim_amount, claim_status
  ) values (
    p_patient_id, p_branch_id, p_invoice_date, 0, 0, 0,
    'draft'::public.invoice_status, nullif(trim(p_notes), ''), v_actor,
    p_doctor_id, p_insurance_company_id, 0, 'none'::public.claim_status
  )
  returning * into v_invoice;

  for v_item in select value from jsonb_array_elements(p_items)
  loop
    v_item_type := (v_item->>'item_type')::public.invoice_item_type;
    v_description_en := nullif(trim(v_item->>'description_en'), '');
    v_description_ar := nullif(trim(v_item->>'description_ar'), '');
    v_quantity := coalesce((v_item->>'quantity')::numeric, 0);
    v_unit_price := coalesce((v_item->>'unit_price')::numeric, 0);
    v_covered := coalesce((v_item->>'insurance_covered_amount')::numeric, 0);
    v_rule_id := nullif(v_item->>'insurance_rule_id', '')::uuid;
    insert into public.invoice_items (
      invoice_id, item_type, product_id, description_en, description_ar,
      quantity, unit_price, insurance_covered_amount, insurance_rule_id
    ) values (
      v_invoice.id, v_item_type, nullif(v_item->>'product_id', '')::uuid,
      v_description_en, v_description_ar, v_quantity, v_unit_price,
      v_covered, v_rule_id
    );
  end loop;

  update public.invoices
     set subtotal = v_subtotal,
         discount = v_discount,
         tax = v_tax,
         status = p_status,
         claim_amount = v_claim_amount,
         claim_status = case
           when p_insurance_company_id is not null then 'pending'::public.claim_status
           else 'none'::public.claim_status
         end
   where id = v_invoice.id
   returning * into v_invoice;

  if p_coupon_id is not null then
    insert into public.coupon_redemptions (
      coupon_id, invoice_id, patient_id, branch_id,
      discount_amount, redeemed_by
    ) values (
      p_coupon_id, v_invoice.id, p_patient_id, p_branch_id,
      v_coupon_discount, v_actor
    );
  end if;

  insert into public.invoice_creation_requests (
    request_id, created_by, payload_hash, invoice_id
  ) values (
    p_request_id, v_actor, v_payload_hash, v_invoice.id
  );

  return jsonb_build_object(
    'ok', true,
    'invoice_id', v_invoice.id,
    'invoice_number', v_invoice.invoice_number,
    'subtotal', v_invoice.subtotal,
    'discount', v_invoice.discount,
    'tax', v_invoice.tax,
    'total', v_invoice.total,
    'claim_amount', v_invoice.claim_amount,
    'patient_share', v_invoice.total - coalesce(v_invoice.claim_amount, 0),
    'replayed', false
  );
end;
$function$;

revoke all on function public.create_invoice_atomic(
  uuid, uuid, uuid, date, public.invoice_status, text, uuid, uuid,
  numeric, numeric, numeric, uuid, jsonb
) from public, anon;
grant execute on function public.create_invoice_atomic(
  uuid, uuid, uuid, date, public.invoice_status, text, uuid, uuid,
  numeric, numeric, numeric, uuid, jsonb
) to authenticated;

commit;
