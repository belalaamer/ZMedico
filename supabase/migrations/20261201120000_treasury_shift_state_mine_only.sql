-- Scope the till shift desk to the signed-in user's own custody drawer. The
-- branch-wide read stays the default for Treasury and DailyClose; the shift
-- desk passes _only_mine = true and receives:
--   * the treasury it is custodian of, and
--   * for a holder of treasury.shift.settle, closed shifts awaiting settlement.
-- An idle Clinic Safe / Bank Treasury is never part of that view.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';

drop function if exists public.fn_treasury_shift_state_v2(uuid);

create or replace function public.fn_treasury_shift_state_v2(
  _branch_id uuid,
  _only_mine boolean default false
)
returns table (
  treasury_id uuid, name_en text, name_ar text, currency text,
  shift_id uuid, shift_status text, opened_at timestamptz, opened_by uuid,
  opener_name text, opening_counted numeric, opening_book numeric, opening_gap numeric,
  inherited_counted numeric, opening_variance numeric, shift_cash_income numeric,
  shift_cash_outflow numeric, shift_non_cash_income numeric, shift_non_cash_outflow numeric,
  shift_entries integer, expected_cash numeric, cumulative_cash numeric,
  unexplained_book_movement numeric, last_closed_at timestamptz,
  last_closer_name text, last_counted numeric, last_variance numeric,
  last_handed_over_name text,
  last_shift_id uuid, last_expected_closing numeric, last_settled_at timestamptz,
  last_status text,
  shift_collected_cash numeric, shift_collected_non_cash numeric, shift_collected_entries integer
)
language sql
stable
security definer
set search_path = public
as $function$
  with state as (
    select
      s.treasury_id, s.name_en, s.name_ar, s.currency,
      s.shift_id, s.shift_status, s.opened_at, s.opened_by,
      s.opener_name, s.opening_counted, s.opening_book, s.opening_gap,
      s.inherited_counted, s.opening_variance, s.shift_cash_income,
      s.shift_cash_outflow, s.shift_non_cash_income, s.shift_non_cash_outflow,
      s.shift_entries, s.expected_cash, s.cumulative_cash,
      s.unexplained_book_movement, s.last_closed_at,
      s.last_closer_name, s.last_counted, s.last_variance,
      s.last_handed_over_name,
      p.id as last_shift_id,
      p.expected_closing as last_expected_closing,
      p.settled_at as last_settled_at,
      case
        when s.shift_id is not null then 'open'
        when p.id is null then 'idle'
        when p.settled_at is null then 'closed_pending_settlement'
        else 'settled'
      end as last_status,
      c.cash_collected as shift_collected_cash,
      c.non_cash_collected as shift_collected_non_cash,
      c.entries as shift_collected_entries
    from public.fn_treasury_shift_state(_branch_id) s
    left join lateral (
      select sh.id, sh.expected_closing, sh.settled_at
        from public.treasury_shifts sh
       where sh.treasury_id = s.treasury_id
         and sh.closed_at is not null
       order by sh.closed_at desc
       limit 1
    ) p on true
    left join lateral (
      select
        coalesce(sum(pay.amount) filter (where pay.payment_method = 'cash'::public.payment_method), 0) as cash_collected,
        coalesce(sum(pay.amount) filter (where pay.payment_method <> 'cash'::public.payment_method), 0) as non_cash_collected,
        count(*)::integer as entries
        from public.payments pay
       where pay.shift_id = s.shift_id
         and pay.deleted_at is null
    ) c on true
  )
  select st.*
    from state st
   where not _only_mine
      or public.has_role(auth.uid(), 'system_owner'::public.app_role)
      or exists (
        select 1
          from public.treasury t
         where t.id = st.treasury_id
           and t.custodian_user_id = auth.uid()
           and t.deleted_at is null
      )
      or (
        st.last_status = 'closed_pending_settlement'
        and public.has_permission(auth.uid(), 'treasury.shift.settle')
      );
$function$;

revoke all on function public.fn_treasury_shift_state_v2(uuid, boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.fn_treasury_shift_state_v2(uuid, boolean)
  to authenticated, service_role;

comment on function public.fn_treasury_shift_state_v2(uuid, boolean) is
  'Branch shift state; _only_mine keeps the caller''s custody and a settler''s pending custody.';

-- ---------------------------------------------------------------------------
-- A system owner may open a custody drawer on behalf of its assigned
-- custodian. The shift keeps that custodian (custodian_user_id), so collection
-- and custody stay with the person who owns the drawer; opened_by records the
-- owner who actually performed the count.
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

  if v_custodian is null
     or (
       v_custodian is distinct from v_actor
       and not public.has_role(v_actor, 'system_owner'::public.app_role)
     ) then
    raise exception 'Only the assigned drawer custodian may open this till'
      USING ERRCODE = '42501';
  end if;

  select * into v_prev from public.treasury_shifts s
    where s.treasury_id = _treasury_id and s.closed_at is not null
    order by s.closed_at desc limit 1;

  insert into public.treasury_shifts (
    branch_id, treasury_id, custodian_user_id, opened_by, opening_counted, opening_book,
    inherited_from, inherited_counted, notes
  ) values (
    v_branch, _treasury_id, v_custodian, v_actor, _opening_counted, coalesce(v_book, 0),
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
-- A system owner may close any custody drawer. closed_by records the owner;
-- custodian_user_id and the drawer's custody do not move.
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
     or (
       not public.has_role(v_actor, 'system_owner'::public.app_role)
       and (
         v_custodian is distinct from v_actor
         or v_shift.custodian_user_id is distinct from v_actor
       )
     ) then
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

-- The trigger is the guard for every close path, including close-and-settle.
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
       or (
         NEW.custodian_user_id is distinct from auth.uid()
         and not public.has_role(auth.uid(), 'system_owner'::public.app_role)
       )
     ) then
    raise exception 'Only the assigned drawer custodian may close this till'
      using errcode = '42501';
  end if;
  return NEW;
end;
$function$;

notify pgrst, 'reload schema';

commit;
