-- Safe cutover hardening for per-custodian drawer activation (additive, no Gate 2):
--   1. fn_treasury_shift_open: reset inherited_counted to 0 after a settled shift
--      so opening Shift #2 with an empty drawer (0.00) does not produce a false
--      negative opening_variance equal to -prev.closing_counted.
--   2. fn_treasury_shift_close: enforce assigned custodian ownership on close
--      (custodian_user_id = auth.uid()), matching fn_treasury_shift_open.
--   3. transfer_treasury_funds: evaluate _treasury_assert_open_period against
--      (statement_timestamp() at time zone 'Africa/Cairo')::date instead of UTC
--      to eliminate the 00:00-02:00 Cairo midnight window mismatch with DailyClose.
--   4. _tg_payment_drawer_cash_guard: server-side BEFORE INSERT guard on payments
--      blocking direct cash inserts (including cash wallet top-ups) by an
--      activated drawer custodian when the branch has an active requires_shift
--      cash route, while leaving legacy colleagues and non-cash methods intact.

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

  select t.current_balance, t.custodian_user_id
    into v_book, v_custodian
    from public.treasury t
   where t.id = _treasury_id
     and t.deleted_at is null
     for update;

  if not found then
    raise exception 'Treasury not found' USING ERRCODE = '23503';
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

-- ---------------------------------------------------------------------------
-- 4. Server-side guard blocking direct cash inserts by active custodians
-- ---------------------------------------------------------------------------
create or replace function public._tg_payment_drawer_cash_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_actor uuid := auth.uid();
  v_cycle_id uuid;
  v_requires_shift boolean;
  v_has_active_drawer boolean;
begin
  if current_setting('role', true) <> 'authenticated'
     or v_actor is null
     or NEW.payment_batch_id is not null
     or NEW.shift_id is not null
     or NEW.branch_id is null
     or NEW.payment_method <> 'cash'::public.payment_method then
    return NEW;
  end if;

  select exists (
    select 1
      from public.treasury t
     where t.branch_id = NEW.branch_id
       and t.account_kind = 'cash'
       and t.custodian_user_id = v_actor
       and t.parent_treasury_id is not null
       and t.is_active
       and t.deleted_at is null
  ) into v_has_active_drawer;

  if not v_has_active_drawer then
    return NEW;
  end if;

  v_cycle_id := public._financial_cycle_for_date(
    NEW.branch_id,
    coalesce(NEW.payment_date, (statement_timestamp() at time zone 'Africa/Cairo')::date)
  );

  select r.requires_shift
    into v_requires_shift
    from public.treasury_payment_routes r
   where r.branch_id = NEW.branch_id
     and r.payment_method = 'cash'::public.payment_method
     and r.is_active
     and (r.financial_cycle_id is null or r.financial_cycle_id = v_cycle_id)
   order by (r.financial_cycle_id is null) asc
   limit 1;

  if coalesce(v_requires_shift, false) then
    if coalesce(NEW.is_wallet_topup, false) then
      raise exception 'Cash wallet top-ups are not supported on a drawer custody route'
        using errcode = '0A000';
    end if;
    raise exception 'Direct cash collection is blocked for active drawer custodians; use fn_treasury_payment_collect'
      using errcode = '42501';
  end if;

  return NEW;
end;
$function$;

revoke all on function public._tg_payment_drawer_cash_guard()
  from public, anon, authenticated, service_role;

drop trigger if exists trg_payment_01_drawer_cash_guard on public.payments;
drop trigger if exists aaa_trg_payment_drawer_cash_guard on public.payments;
create trigger aaa_trg_payment_drawer_cash_guard
  before insert on public.payments
  for each row execute function public._tg_payment_drawer_cash_guard();

comment on function public._tg_payment_drawer_cash_guard() is
  'Blocks direct legacy cash inserts (and cash wallet top-ups) by activated drawer custodians without touching legacy colleagues.';

commit;
