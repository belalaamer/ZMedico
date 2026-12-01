-- Behavioral pgTAP regression for 20261125120000_treasury_cutover_hardening.sql
-- and PR #293 Blitz-style per-custodian cutover invariants.
-- Run only against a disposable local database, never Production.

begin;
select plan(87);

create function pg_temp.act(p_uid uuid, p_session uuid) returns void
language plpgsql as $$
begin
  perform set_config(
    'request.jwt.claims',
    json_build_object(
      'iss','https://rqcmnfzfytyyicelvifk.supabase.co/auth/v1',
      'sub',p_uid::text,
      'role','authenticated',
      'session_id',p_session::text,
      'exp',extract(epoch from now()+interval '1 hour')::bigint
    )::text,
    true
  );
  perform set_config('request.jwt.claim.sub',p_uid::text,true);
  perform set_config('role','authenticated',true);
end;
$$;

-- Synthetic isolated branch, users (Mariam custodian, Mohamed accountant,
-- Legacy receptionist, Admin non-custodian), active cycle, treasuries & route.
insert into public.tenants(id,name,slug,subscription_status,subscription_ends_at)
values ('88888888-8888-4888-8888-888888888888','Cutover Pilot Tenant','cutover-pilot-tenant','active',now()+interval '1 year')
on conflict (id) do nothing;

insert into public.allowed_signup_emails(email,role,full_name) values
  ('cutover-mariam@example.test','receptionist','Cutover Mariam'),
  ('cutover-legacy@example.test','receptionist','Cutover Legacy'),
  ('cutover-mohamed@example.test','accountant','Cutover Mohamed'),
  ('cutover-admin@example.test','admin','Cutover Admin')
on conflict (email) do nothing;

insert into auth.users(id,email,is_anonymous,deleted_at) values
  ('f8888888-8888-4888-8888-888888888801','cutover-mariam@example.test',false,null),
  ('f8888888-8888-4888-8888-888888888802','cutover-legacy@example.test',false,null),
  ('f8888888-8888-4888-8888-888888888803','cutover-mohamed@example.test',false,null),
  ('f8888888-8888-4888-8888-888888888804','cutover-admin@example.test',false,null)
on conflict (id) do nothing;

insert into public.profiles(id,email,full_name) values
  ('f8888888-8888-4888-8888-888888888801','cutover-mariam@example.test','Cutover Mariam'),
  ('f8888888-8888-4888-8888-888888888802','cutover-legacy@example.test','Cutover Legacy'),
  ('f8888888-8888-4888-8888-888888888803','cutover-mohamed@example.test','Cutover Mohamed'),
  ('f8888888-8888-4888-8888-888888888804','cutover-admin@example.test','Cutover Admin')
on conflict (id) do nothing;

insert into auth.sessions(id,user_id,not_after) values
  ('e8888888-8888-4888-8888-888888888801','f8888888-8888-4888-8888-888888888801',now()+interval '1 hour'),
  ('e8888888-8888-4888-8888-888888888802','f8888888-8888-4888-8888-888888888802',now()+interval '1 hour'),
  ('e8888888-8888-4888-8888-888888888803','f8888888-8888-4888-8888-888888888803',now()+interval '1 hour'),
  ('e8888888-8888-4888-8888-888888888804','f8888888-8888-4888-8888-888888888804',now()+interval '1 hour')
on conflict (id) do nothing;

insert into public.branches(id,name_en,name_ar,tenant_id) values
  ('b8888888-8888-4888-8888-888888888888','Cutover Pilot Branch','فرع التجربة','88888888-8888-4888-8888-888888888888')
on conflict (id) do nothing;

insert into public.staff_profiles(id,linked_user_id,branch_id,employee_id,status) values
  ('f8888888-8888-4888-8888-888888888801','f8888888-8888-4888-8888-888888888801','b8888888-8888-4888-8888-888888888888','CP-001','active'),
  ('f8888888-8888-4888-8888-888888888802','f8888888-8888-4888-8888-888888888802','b8888888-8888-4888-8888-888888888888','CP-002','active'),
  ('f8888888-8888-4888-8888-888888888803','f8888888-8888-4888-8888-888888888803','b8888888-8888-4888-8888-888888888888','CP-003','active'),
  ('f8888888-8888-4888-8888-888888888804','f8888888-8888-4888-8888-888888888804','b8888888-8888-4888-8888-888888888888','CP-004','active')
on conflict (id) do nothing;

insert into public.staff_branches(user_id,branch_id) values
  ('f8888888-8888-4888-8888-888888888801','b8888888-8888-4888-8888-888888888888'),
  ('f8888888-8888-4888-8888-888888888802','b8888888-8888-4888-8888-888888888888'),
  ('f8888888-8888-4888-8888-888888888803','b8888888-8888-4888-8888-888888888888'),
  ('f8888888-8888-4888-8888-888888888804','b8888888-8888-4888-8888-888888888888')
on conflict do nothing;

delete from public.user_roles
 where user_id in (
   'f8888888-8888-4888-8888-888888888801',
   'f8888888-8888-4888-8888-888888888802',
   'f8888888-8888-4888-8888-888888888803'
 );

insert into public.user_roles(user_id,role) values
  ('f8888888-8888-4888-8888-888888888801','receptionist'),
  ('f8888888-8888-4888-8888-888888888802','receptionist'),
  ('f8888888-8888-4888-8888-888888888803','accountant'),
  ('f8888888-8888-4888-8888-888888888804','admin')
on conflict do nothing;

insert into public.financial_cycles(id,branch_id,name_en,name_ar,start_date,end_date) values
  ('c8888888-8888-4888-8888-888888888888','b8888888-8888-4888-8888-888888888888','Pilot Cycle','دورة التجربة',date '2026-01-01',null)
on conflict (id) do nothing;

insert into public.treasury(id,branch_id,name_en,name_ar,current_balance,non_cash_balance,currency,account_kind,custodian_user_id,parent_treasury_id,is_active,financial_cycle_id,is_default) values
  ('a8888888-8888-4888-8888-888888888801','b8888888-8888-4888-8888-888888888888','Clinic Safe','خزينة العيادة',0,0,'EGP','cash',null,null,true,'c8888888-8888-4888-8888-888888888888',true),
  ('a8888888-8888-4888-8888-888888888802','b8888888-8888-4888-8888-888888888888','Bank Treasury','الخزينة البنكية',0,0,'EGP','bank',null,null,true,'c8888888-8888-4888-8888-888888888888',false),
  ('a8888888-8888-4888-8888-888888888811','b8888888-8888-4888-8888-888888888888','Mariam Cash Drawer','درج مريم',0,0,'EGP','cash','f8888888-8888-4888-8888-888888888801','a8888888-8888-4888-8888-888888888801',true,'c8888888-8888-4888-8888-888888888888',false),
  ('a8888888-8888-4888-8888-888888888812','b8888888-8888-4888-8888-888888888888','Mariam Inactive Drawer','درج مريم غير نشط',0,0,'EGP','cash','f8888888-8888-4888-8888-888888888801','a8888888-8888-4888-8888-888888888801',false,'c8888888-8888-4888-8888-888888888888',false)
on conflict (id) do nothing;

insert into public.treasury_payment_routes(branch_id,financial_cycle_id,payment_method,treasury_id,requires_shift,is_active) values
  ('b8888888-8888-4888-8888-888888888888','c8888888-8888-4888-8888-888888888888','cash',null,true,true),
  ('b8888888-8888-4888-8888-888888888888','c8888888-8888-4888-8888-888888888888','card','a8888888-8888-4888-8888-888888888802',false,true)
on conflict do nothing;

insert into public.patients(id,branch_id,first_name_en,phone,gender) values
  ('18888888-8888-4888-8888-888888888888','b8888888-8888-4888-8888-888888888888','Pilot Patient','01000000001','female')
on conflict (id) do nothing;

insert into public.invoices(id,branch_id,patient_id,invoice_date,subtotal,total,status,invoice_number) values
  ('28888888-8888-4888-8888-888888888801','b8888888-8888-4888-8888-888888888888','18888888-8888-4888-8888-888888888888',(statement_timestamp() at time zone 'Africa/Cairo')::date,500,500,'pending','INV-CP-1'),
  ('28888888-8888-4888-8888-888888888802','b8888888-8888-4888-8888-888888888888','18888888-8888-4888-8888-888888888888',(statement_timestamp() at time zone 'Africa/Cairo')::date,200,200,'pending','INV-CP-2')
on conflict (id) do nothing;

insert into public.branches(id,name_en,name_ar,tenant_id) values
  ('b8888888-8888-4888-8888-888888888889','Other Cutover Branch','فرع آخر','88888888-8888-4888-8888-888888888888')
on conflict (id) do nothing;

insert into public.treasury(id,branch_id,name_en,name_ar,current_balance,non_cash_balance,currency,account_kind,is_active,is_default) values
  ('a8888888-8888-4888-8888-888888888889','b8888888-8888-4888-8888-888888888889','Other Bank','بنك آخر',0,0,'EGP','bank',true,true)
on conflict (id) do nothing;

insert into public.products(id,sku,name_en,name_ar,tenant_id,selling_price,is_active) values
  ('d8888888-8888-4888-8888-888888888807','CP-PRODUCT-1','Cutover Product','منتج التجربة','88888888-8888-4888-8888-888888888888',100,true)
on conflict (id) do nothing;

insert into public.coupons(id,code,discount_type,discount_value,branch_id,is_active,usage_limit) values
  ('d8888888-8888-4888-8888-888888888808','CUTOVER-ATOMIC-1','fixed',15,'b8888888-8888-4888-8888-888888888888',true,1),
  ('d8888888-8888-4888-8888-888888888809','CUTOVER-PERCENT-50','percent',50,'b8888888-8888-4888-8888-888888888888',true,null)
on conflict (id) do nothing;

create temporary table atomic_receipt(request_id uuid primary key, response jsonb);
grant select, insert on table atomic_receipt to authenticated;

-- 1-2: Per-custodian mode check
select pg_temp.act('f8888888-8888-4888-8888-888888888801','e8888888-8888-4888-8888-888888888801');
select is(public.fn_treasury_collection_mode('b8888888-8888-4888-8888-888888888888'), 'drawer',
  'activated custodian gets drawer collection mode');

select pg_temp.act('f8888888-8888-4888-8888-888888888802','e8888888-8888-4888-8888-888888888802');
select is(public.fn_treasury_collection_mode('b8888888-8888-4888-8888-888888888888'), 'legacy',
  'colleague without drawer remains on legacy collection mode');

select is((select prosecdef from pg_proc
  where oid='public._tg_payment_period_guard()'::regprocedure), true,
  'payment period guard runs as an internal security definer trigger');
select is(has_function_privilege('authenticated',
  'public._tg_payment_period_guard()'::regprocedure, 'EXECUTE'), false,
  'payment period guard is not executable by authenticated clients');
select is(has_function_privilege('authenticated',
  'public._treasury_assert_open_period(uuid,uuid,date)'::regprocedure, 'EXECUTE'), false,
  'internal period helper remains unavailable to authenticated clients');

-- 3-9: Direct inserts cannot claim custody or bypass the custodian cash boundary;
-- an ordinary legacy colleague can still post cash without custody links.
select pg_temp.act('f8888888-8888-4888-8888-888888888801','e8888888-8888-4888-8888-888888888801');
select throws_ok($$
  insert into public.payments(patient_id,invoice_id,branch_id,payment_date,amount,payment_method,received_by)
  values ('18888888-8888-4888-8888-888888888888','28888888-8888-4888-8888-888888888801','b8888888-8888-4888-8888-888888888888',(statement_timestamp() at time zone 'Africa/Cairo')::date,50,'cash','f8888888-8888-4888-8888-888888888801')
$$, '42501', null, 'restrictive policy blocks direct cash insert by active custodian');

select throws_ok($$
  insert into public.payments(patient_id,invoice_id,branch_id,payment_date,amount,payment_method,received_by,is_wallet_topup)
  values ('18888888-8888-4888-8888-888888888888',null,'b8888888-8888-4888-8888-888888888888',(statement_timestamp() at time zone 'Africa/Cairo')::date,50,'cash','f8888888-8888-4888-8888-888888888801',true)
$$, '42501', null, 'restrictive policy blocks cash wallet top-up by active custodian');

select throws_ok($$
  insert into public.payments(patient_id,invoice_id,branch_id,payment_date,amount,payment_method,received_by,shift_id)
  values ('18888888-8888-4888-8888-888888888888','28888888-8888-4888-8888-888888888801','b8888888-8888-4888-8888-888888888888',(statement_timestamp() at time zone 'Africa/Cairo')::date,50,'cash','f8888888-8888-4888-8888-888888888801','d8888888-8888-4888-8888-888888888803')
$$, '42501', null, 'client-supplied shift_id cannot bypass the direct cash guard');

select throws_ok($$
  insert into public.payments(patient_id,invoice_id,branch_id,payment_date,amount,payment_method,received_by,payment_batch_id)
  values ('18888888-8888-4888-8888-888888888888','28888888-8888-4888-8888-888888888801','b8888888-8888-4888-8888-888888888888',(statement_timestamp() at time zone 'Africa/Cairo')::date,50,'cash','f8888888-8888-4888-8888-888888888801','d8888888-8888-4888-8888-888888888804')
$$, '42501', null, 'client-supplied payment_batch_id cannot bypass the direct cash guard');

select pg_temp.act('f8888888-8888-4888-8888-888888888802','e8888888-8888-4888-8888-888888888802');
select throws_ok($$
  insert into public.payments(patient_id,invoice_id,branch_id,payment_date,amount,payment_method,received_by,treasury_id)
  values ('18888888-8888-4888-8888-888888888888','28888888-8888-4888-8888-888888888801','b8888888-8888-4888-8888-888888888888',(statement_timestamp() at time zone 'Africa/Cairo')::date,50,'cash','f8888888-8888-4888-8888-888888888802','a8888888-8888-4888-8888-888888888811')
$$, '42501', null, 'legacy colleague cannot attach another custodian drawer');

select throws_ok($$
  insert into public.payments(patient_id,invoice_id,branch_id,payment_date,amount,payment_method,received_by,shift_id)
  values ('18888888-8888-4888-8888-888888888888','28888888-8888-4888-8888-888888888801','b8888888-8888-4888-8888-888888888888',(statement_timestamp() at time zone 'Africa/Cairo')::date,50,'cash','f8888888-8888-4888-8888-888888888802','d8888888-8888-4888-8888-888888888803')
$$, '42501', null, 'legacy colleague cannot claim a shift custody link');

select lives_ok($$
  insert into public.payments(patient_id,invoice_id,branch_id,payment_date,amount,payment_method,received_by)
  values ('18888888-8888-4888-8888-888888888888','28888888-8888-4888-8888-888888888801','b8888888-8888-4888-8888-888888888888',(statement_timestamp() at time zone 'Africa/Cairo')::date,50,'cash','f8888888-8888-4888-8888-888888888802')
$$, 'legacy colleague can still collect cash directly into Clinic Safe');

-- 10-13: Mariam opens Shift #1, collects with idempotent replay, rejects mixed cash+wallet
select pg_temp.act('f8888888-8888-4888-8888-888888888801','e8888888-8888-4888-8888-888888888801');
select lives_ok($$
  select public.fn_treasury_shift_open('a8888888-8888-4888-8888-888888888811', 0)
$$, 'Mariam opens Shift #1 with 0');

select throws_ok($$
  select public.fn_treasury_payment_collect(
    'b8888888-8888-4888-8888-888888888888',
    '18888888-8888-4888-8888-888888888888',
    '28888888-8888-4888-8888-888888888801',
    '[{"amount":100,"payment_method":"cash"},{"amount":50,"payment_method":"wallet"}]'::jsonb,
    'cutover-mixed-key-1',
    'd8888888-8888-4888-8888-888888888801'
  )
$$, '0A000', null, 'server refuses mixed cash+wallet split');

select lives_ok($$
  select public.fn_treasury_payment_collect(
    'b8888888-8888-4888-8888-888888888888',
    '18888888-8888-4888-8888-888888888888',
    '28888888-8888-4888-8888-888888888801',
    '[{"amount":200,"payment_method":"cash"}]'::jsonb,
    'cutover-cash-key-1',
    'd8888888-8888-4888-8888-888888888802'
  )
$$, 'Mariam collects 200 cash into drawer');

select is((
  public.fn_treasury_payment_collect(
    'b8888888-8888-4888-8888-888888888888',
    '18888888-8888-4888-8888-888888888888',
    '28888888-8888-4888-8888-888888888801',
    '[{"amount":200,"payment_method":"cash"}]'::jsonb,
    'cutover-cash-key-1',
    'd8888888-8888-4888-8888-888888888802'
  ) ->> 'idempotent_replay'
), 'true', 'lost-response retry replays without duplicating payment');

-- Direct non-cash payments remain usable while a drawer shift is open. The
-- trusted after-insert trigger may assign a treasury, but no client may forge
-- custody links or later repoint a payment at another drawer/branch.
select lives_ok($$
  insert into public.payments(patient_id,invoice_id,branch_id,payment_date,amount,payment_method,received_by,reference_number)
  values ('18888888-8888-4888-8888-888888888888','28888888-8888-4888-8888-888888888802','b8888888-8888-4888-8888-888888888888',(statement_timestamp() at time zone 'Africa/Cairo')::date,60,'card','f8888888-8888-4888-8888-888888888801','CP-CARD-DIRECT')
$$, 'direct card invoice payment remains usable during open shift');

select is((select treasury_id from public.payments where reference_number='CP-CARD-DIRECT'),
  'a8888888-8888-4888-8888-888888888802'::uuid,
  'trusted trigger assigns the default bank treasury to a direct card payment');
select is((select shift_id from public.payments where reference_number='CP-CARD-DIRECT'), null::uuid,
  'direct card payment does not inherit a cash shift');

select lives_ok($$
  insert into public.payments(patient_id,branch_id,payment_date,amount,payment_method,received_by,is_wallet_topup,reference_number)
  values ('18888888-8888-4888-8888-888888888888','b8888888-8888-4888-8888-888888888888',(statement_timestamp() at time zone 'Africa/Cairo')::date,30,'card','f8888888-8888-4888-8888-888888888801',true,'CP-CARD-TOPUP')
$$, 'direct card wallet top-up remains usable during open shift');
select is((select shift_id from public.payments where reference_number='CP-CARD-TOPUP'), null::uuid,
  'direct card wallet top-up is not attached to the cash shift');

select lives_ok($$
  select public.fn_treasury_payment_collect(
    'b8888888-8888-4888-8888-888888888888',
    '18888888-8888-4888-8888-888888888888',
    '28888888-8888-4888-8888-888888888802',
    '[{"amount":40,"payment_method":"card","reference_number":"CP-CARD-RPC"}]'::jsonb,
    'cutover-card-key-1',
    'd8888888-8888-4888-8888-888888888803'
  )
$$, 'trusted collection RPC accepts non-cash split during open cash shift');
reset role;
select is((select shift_id from public.payments where reference_number='CP-CARD-RPC'),
  (select id from public.treasury_shifts where treasury_id='a8888888-8888-4888-8888-888888888811' and closed_at is null),
  'trusted non-cash RPC row receives open-shift attribution');
select is((select treasury_id from public.payments where reference_number='CP-CARD-RPC'),
  'a8888888-8888-4888-8888-888888888802'::uuid,
  'trusted non-cash RPC row keeps its explicit bank route');
select pg_temp.act('f8888888-8888-4888-8888-888888888801','e8888888-8888-4888-8888-888888888801');

select throws_ok($$
  update public.payments set treasury_id='a8888888-8888-4888-8888-888888888811'
   where reference_number='CP-CARD-DIRECT'
$$, '23514', null, 'payment treasury cannot be repointed to another same-branch drawer');
select throws_ok($$
  update public.payments set treasury_id='a8888888-8888-4888-8888-888888888889'
   where reference_number='CP-CARD-DIRECT'
$$, '23514', null, 'payment treasury cannot be repointed across branches');
select throws_ok($$
  delete from public.payments where reference_number='CP-CARD-DIRECT'
$$, '42501', null, 'authenticated hard delete of a payment is denied');
select is(has_table_privilege('authenticated','public.payments','DELETE'), false,
  'authenticated role has no payment DELETE table privilege');
select pg_temp.act('f8888888-8888-4888-8888-888888888803','e8888888-8888-4888-8888-888888888803');
select lives_ok($$
  update public.payments set deleted_at=statement_timestamp()
   where reference_number='CP-CARD-DIRECT'
$$, 'audited soft-delete remains available for payment reversal');
select is((select paid_amount from public.invoices where id='28888888-8888-4888-8888-888888888802'),
  40::numeric, 'soft-delete reverses only the deleted card payment');
select pg_temp.act('f8888888-8888-4888-8888-888888888801','e8888888-8888-4888-8888-888888888801');

-- 10-12: Custodian-only close boundary (non-custodian & admin rejected; Mariam succeeds)
select pg_temp.act('f8888888-8888-4888-8888-888888888802','e8888888-8888-4888-8888-888888888802');
select throws_ok($$
  select public.fn_treasury_shift_close('a8888888-8888-4888-8888-888888888811', 190)
$$, '42501', null, 'legacy colleague cannot close Mariam shift');

select pg_temp.act('f8888888-8888-4888-8888-888888888804','e8888888-8888-4888-8888-888888888804');
select throws_ok($$
  select public.fn_treasury_shift_close('a8888888-8888-4888-8888-888888888811', 190)
$$, '42501', null, 'non-custodian admin cannot close Mariam shift');

select pg_temp.act('f8888888-8888-4888-8888-888888888801','e8888888-8888-4888-8888-888888888801');
select lives_ok($$
  select public.fn_treasury_shift_close('a8888888-8888-4888-8888-888888888811', 190)
$$, 'Mariam closes her shift with 190 counted (-10 variance)');

-- 13-16: Mariam cannot settle; Mohamed settles; drawer=0 and Clinic Safe=+240 (50 legacy + 190 settled)
select throws_ok($$
  select public.fn_treasury_shift_settle('a8888888-8888-4888-8888-888888888811')
$$, '42501', null, 'receptionist cannot settle custody');

select pg_temp.act('f8888888-8888-4888-8888-888888888803','e8888888-8888-4888-8888-888888888803');
select lives_ok($$
  select public.fn_treasury_shift_settle('a8888888-8888-4888-8888-888888888811')
$$, 'Mohamed accountant settles closed shift without general treasury.tx.write');

reset role;
select is((select current_balance from public.treasury where id='a8888888-8888-4888-8888-888888888811'), 0::numeric,
  'drawer balance returns to zero after settlement');
select is((select current_balance from public.treasury where id='a8888888-8888-4888-8888-888888888801'), 240::numeric,
  'Clinic Safe holds 50 legacy + 190 settled');

-- 17-19: Opening Shift #2 after settlement resets inherited_counted & opening_variance to 0
select pg_temp.act('f8888888-8888-4888-8888-888888888801','e8888888-8888-4888-8888-888888888801');
select lives_ok($$
  select public.fn_treasury_shift_open('a8888888-8888-4888-8888-888888888811', 0)
$$, 'Mariam opens Shift #2 with 0 after settlement');

reset role;
select is((
  select inherited_counted from public.treasury_shifts
   where treasury_id='a8888888-8888-4888-8888-888888888811' and status='open'
   order by opened_at desc limit 1
), 0::numeric, 'Shift #2 inherited_counted resets to 0 after settled Shift #1');

select is((
  select opening_variance from public.treasury_shifts
   where treasury_id='a8888888-8888-4888-8888-888888888811' and status='open'
   order by opened_at desc limit 1
), 0::numeric, 'Shift #2 opening_variance is 0 (not -190)');

-- 25-28: Combined close cannot be used by a non-custodian, and an inactive
-- drawer cannot be reactivated by opening a shift against it.
select pg_temp.act('f8888888-8888-4888-8888-888888888803','e8888888-8888-4888-8888-888888888803');
select throws_ok($$
  select public.fn_treasury_shift_close_and_settle(
    'a8888888-8888-4888-8888-888888888811', 0, null, 'Mohamed must not close Mariam drawer',
    'd8888888-8888-4888-8888-888888888805'
  )
$$, '42501', null, 'Mohamed cannot close-and-settle Mariam shift');

select pg_temp.act('f8888888-8888-4888-8888-888888888804','e8888888-8888-4888-8888-888888888804');
select throws_ok($$
  select public.fn_treasury_shift_close_and_settle(
    'a8888888-8888-4888-8888-888888888811', 0, null, 'Admin must not close Mariam drawer',
    'd8888888-8888-4888-8888-888888888806'
  )
$$, '42501', null, 'close trigger blocks non-custodian admin on combined close-and-settle');

reset role;
select is((
  select status from public.treasury_shifts
   where treasury_id='a8888888-8888-4888-8888-888888888811' and status='open'
   order by opened_at desc limit 1
), 'open', 'rejected combined close leaves Shift #2 open');

select pg_temp.act('f8888888-8888-4888-8888-888888888801','e8888888-8888-4888-8888-888888888801');
select throws_ok($$
  select public.fn_treasury_shift_open('a8888888-8888-4888-8888-888888888812', 0)
$$, '23514', null, 'inactive drawer cannot open a shift');

-- Atomic invoice creation, replay identity, coupon accounting, and rollback.
select pg_temp.act('f8888888-8888-4888-8888-888888888801','e8888888-8888-4888-8888-888888888801');
select lives_ok($$
  insert into pg_temp.atomic_receipt(request_id,response)
  select 'f9999999-9999-4999-8999-999999999801',
    public.create_invoice_atomic(
      'f9999999-9999-4999-8999-999999999801',
      '18888888-8888-4888-8888-888888888888',
      'b8888888-8888-4888-8888-888888888888',
      (statement_timestamp() at time zone 'Africa/Cairo')::date,
      'pending','Atomic cutover invoice',null,null,10,10,0,
      'd8888888-8888-4888-8888-888888888808',
      '[{"item_type":"product","product_id":"d8888888-8888-4888-8888-888888888807","description_en":"Atomic line one","quantity":1,"unit_price":100,"insurance_covered_amount":0},{"item_type":"product","product_id":"d8888888-8888-4888-8888-888888888807","description_en":"Atomic line two","quantity":1,"unit_price":100,"insurance_covered_amount":0}]'::jsonb
    )
$$, 'atomic invoice RPC creates one invoice with lines and coupon');

reset role;
select is((select response->>'ok' from pg_temp.atomic_receipt), 'true',
  'atomic invoice response confirms success');
select is((select response->>'total' from pg_temp.atomic_receipt), '192.50',
  'server computes subtotal, discount, tax, and total');
select is((select count(*)::integer from public.invoices
  where created_by='f8888888-8888-4888-8888-888888888801'), 1,
  'atomic invoice header exists exactly once');
select is((select count(*)::integer from public.invoice_items ii
  join public.invoices i on i.id=ii.invoice_id
  where i.created_by='f8888888-8888-4888-8888-888888888801'), 2,
  'atomic invoice commits both line items');
select is((select count(*)::integer from public.coupon_redemptions
  where redeemed_by='f8888888-8888-4888-8888-888888888801'), 1,
  'atomic invoice commits one coupon redemption');
select is((select usage_count from public.coupons
  where id='d8888888-8888-4888-8888-888888888808'), 1,
  'atomic invoice increments coupon usage exactly once');
select is((select count(*)::integer from public.invoice_creation_requests
  where request_id='f9999999-9999-4999-8999-999999999801'), 1,
  'atomic invoice stores its private request mapping');

select pg_temp.act('f8888888-8888-4888-8888-888888888801','e8888888-8888-4888-8888-888888888801');
select is((
  public.create_invoice_atomic(
    'f9999999-9999-4999-8999-999999999801',
    '18888888-8888-4888-8888-888888888888',
    'b8888888-8888-4888-8888-888888888888',
    (statement_timestamp() at time zone 'Africa/Cairo')::date,
    'pending','Atomic cutover invoice',null,null,10,10,0,
    'd8888888-8888-4888-8888-888888888808',
    '[{"item_type":"product","product_id":"d8888888-8888-4888-8888-888888888807","description_en":"Atomic line one","quantity":1,"unit_price":100,"insurance_covered_amount":0},{"item_type":"product","product_id":"d8888888-8888-4888-8888-888888888807","description_en":"Atomic line two","quantity":1,"unit_price":100,"insurance_covered_amount":0}]'::jsonb
  ) ->> 'replayed'
), 'true', 'same actor and payload replay is reported');
select is((
  public.create_invoice_atomic(
    'f9999999-9999-4999-8999-999999999801',
    '18888888-8888-4888-8888-888888888888',
    'b8888888-8888-4888-8888-888888888888',
    (statement_timestamp() at time zone 'Africa/Cairo')::date,
    'pending','Atomic cutover invoice',null,null,10,10,0,
    'd8888888-8888-4888-8888-888888888808',
    '[{"item_type":"product","product_id":"d8888888-8888-4888-8888-888888888807","description_en":"Atomic line one","quantity":1,"unit_price":100,"insurance_covered_amount":0},{"item_type":"product","product_id":"d8888888-8888-4888-8888-888888888807","description_en":"Atomic line two","quantity":1,"unit_price":100,"insurance_covered_amount":0}]'::jsonb
  ) ->> 'invoice_id'
), (select response->>'invoice_id' from pg_temp.atomic_receipt),
  'replay returns the original invoice identity');

reset role;
select is((select count(*)::integer from public.invoices
  where created_by='f8888888-8888-4888-8888-888888888801'), 1,
  'invoice replay does not duplicate the header');
select is((select count(*)::integer from public.invoice_items ii
  join public.invoices i on i.id=ii.invoice_id
  where i.created_by='f8888888-8888-4888-8888-888888888801'), 2,
  'invoice replay does not duplicate line items');
select is((select count(*)::integer from public.coupon_redemptions
  where redeemed_by='f8888888-8888-4888-8888-888888888801'), 1,
  'invoice replay does not duplicate coupon redemption');
select is((select usage_count from public.coupons
  where id='d8888888-8888-4888-8888-888888888808'), 1,
  'invoice replay does not increment coupon usage again');

select pg_temp.act('f8888888-8888-4888-8888-888888888801','e8888888-8888-4888-8888-888888888801');
select lives_ok($$
  select public.fn_treasury_payment_collect(
    'b8888888-8888-4888-8888-888888888888',
    '18888888-8888-4888-8888-888888888888',
    (select response->>'invoice_id' from pg_temp.atomic_receipt)::uuid,
    '[{"amount":20,"payment_method":"cash"}]'::jsonb,
    'cutover-atomic-payment-key',
    'd8888888-8888-4888-8888-888888888809'
  )
$$, 'atomic invoice can receive a real authorized cash collection');
reset role;
select is((select paid_amount from public.invoices
  where id=(select response->>'invoice_id' from pg_temp.atomic_receipt)::uuid), 20::numeric,
  'cash collection updates atomic invoice paid amount');

select pg_temp.act('f8888888-8888-4888-8888-888888888801','e8888888-8888-4888-8888-888888888801');
select is((
  public.create_invoice_atomic(
    'f9999999-9999-4999-8999-999999999801',
    '18888888-8888-4888-8888-888888888888',
    'b8888888-8888-4888-8888-888888888888',
    (statement_timestamp() at time zone 'Africa/Cairo')::date,
    'pending','Atomic cutover invoice',null,null,10,10,0,
    'd8888888-8888-4888-8888-888888888808',
    '[{"item_type":"product","product_id":"d8888888-8888-4888-8888-888888888807","description_en":"Atomic line one","quantity":1,"unit_price":100,"insurance_covered_amount":0},{"item_type":"product","product_id":"d8888888-8888-4888-8888-888888888807","description_en":"Atomic line two","quantity":1,"unit_price":100,"insurance_covered_amount":0}]'::jsonb
  ) ->> 'total'
), '192.50', 'invoice replay preserves the committed total after payment');
reset role;
select is((select paid_amount from public.invoices
  where id=(select response->>'invoice_id' from pg_temp.atomic_receipt)::uuid), 20::numeric,
  'invoice replay preserves paid amount after collection');

select pg_temp.act('f8888888-8888-4888-8888-888888888802','e8888888-8888-4888-8888-888888888802');
select throws_ok($$
  select public.create_invoice_atomic(
    'f9999999-9999-4999-8999-999999999801',
    '18888888-8888-4888-8888-888888888888',
    'b8888888-8888-4888-8888-888888888888',
    (statement_timestamp() at time zone 'Africa/Cairo')::date,
    'pending','Atomic cutover invoice',null,null,10,10,0,
    'd8888888-8888-4888-8888-888888888808',
    '[{"item_type":"product","product_id":"d8888888-8888-4888-8888-888888888807","description_en":"Atomic line one","quantity":1,"unit_price":100,"insurance_covered_amount":0}]'::jsonb
  )
$$, '42501', null, 'another actor cannot replay someone else''s invoice request');

select pg_temp.act('f8888888-8888-4888-8888-888888888801','e8888888-8888-4888-8888-888888888801');
select throws_ok($$
  select public.create_invoice_atomic(
    'f9999999-9999-4999-8999-999999999801',
    '18888888-8888-4888-8888-888888888888',
    'b8888888-8888-4888-8888-888888888888',
    (statement_timestamp() at time zone 'Africa/Cairo')::date,
    'pending','Changed payload',null,null,10,10,0,
    'd8888888-8888-4888-8888-888888888808',
    '[{"item_type":"product","product_id":"d8888888-8888-4888-8888-888888888807","description_en":"Atomic line one","quantity":1,"unit_price":100,"insurance_covered_amount":0},{"item_type":"product","product_id":"d8888888-8888-4888-8888-888888888807","description_en":"Atomic line two","quantity":1,"unit_price":100,"insurance_covered_amount":0}]'::jsonb
  )
$$, '23505', null, 'same request id cannot be reused with a different payload');

select throws_ok($$
  select public.create_invoice_atomic(
    'f9999999-9999-4999-8999-999999999803',
    '18888888-8888-4888-8888-888888888888',
    'b8888888-8888-4888-8888-888888888888',
    (statement_timestamp() at time zone 'Africa/Cairo')::date,
    'pending','Invalid product',null,null,0,0,0,null,
    '[{"item_type":"product","product_id":"d8888888-8888-4888-8888-888888888899","description_en":"Invalid line","quantity":1,"unit_price":100,"insurance_covered_amount":0}]'::jsonb
  )
$$, '23503', null, 'invalid product rejects the atomic invoice');
reset role;
select is((select count(*)::integer from public.invoices
  where created_by='f8888888-8888-4888-8888-888888888801'), 1,
  'invalid item leaves invoice count unchanged');
select is((select count(*)::integer from public.invoice_items ii
  join public.invoices i on i.id=ii.invoice_id
  where i.created_by='f8888888-8888-4888-8888-888888888801'), 2,
  'invalid item leaves line count unchanged');
select is((select count(*)::integer from public.coupon_redemptions
  where redeemed_by='f8888888-8888-4888-8888-888888888801'), 1,
  'invalid item leaves coupon redemption count unchanged');
select is((select usage_count from public.coupons
  where id='d8888888-8888-4888-8888-888888888808'), 1,
  'invalid item leaves coupon usage unchanged');

select pg_temp.act('f8888888-8888-4888-8888-888888888801','e8888888-8888-4888-8888-888888888801');
select throws_ok($$
  select public.create_invoice_atomic(
    'f9999999-9999-4999-8999-999999999804',
    '18888888-8888-4888-8888-888888888888',
    'b8888888-8888-4888-8888-888888888888',
    (statement_timestamp() at time zone 'Africa/Cairo')::date,
    'pending','Non-finite discount',null,null,'NaN',0,0,null,
    '[{"item_type":"product","product_id":"d8888888-8888-4888-8888-888888888807","description_en":"Valid line","quantity":1,"unit_price":100,"insurance_covered_amount":0}]'::jsonb
  )
$$, '23514', null, 'non-finite invoice discount is rejected');
reset role;
select is((select count(*)::integer from public.invoices
  where created_by='f8888888-8888-4888-8888-888888888801'), 1,
  'non-finite discount leaves invoice count unchanged');

select pg_temp.act('f8888888-8888-4888-8888-888888888801','e8888888-8888-4888-8888-888888888801');
select throws_ok($$
  select public.create_invoice_atomic(
    'f9999999-9999-4999-8999-999999999805',
    '18888888-8888-4888-8888-888888888888',
    'b8888888-8888-4888-8888-888888888888',
    (statement_timestamp() at time zone 'Africa/Cairo')::date,
    'pending','Coupon limit',null,null,0,0,0,
    'd8888888-8888-4888-8888-888888888808',
    '[{"item_type":"product","product_id":"d8888888-8888-4888-8888-888888888807","description_en":"Valid line","quantity":1,"unit_price":100,"insurance_covered_amount":0}]'::jsonb
  )
$$, '23514', null, 'exhausted coupon rejects a new atomic invoice');
reset role;
select is((select count(*)::integer from public.invoices
  where created_by='f8888888-8888-4888-8888-888888888801'), 1,
  'coupon failure leaves invoice count unchanged');
select is((select count(*)::integer from public.invoice_items ii
  join public.invoices i on i.id=ii.invoice_id
  where i.created_by='f8888888-8888-4888-8888-888888888801'), 2,
  'coupon failure leaves line count unchanged');
select is((select count(*)::integer from public.coupon_redemptions
  where redeemed_by='f8888888-8888-4888-8888-888888888801'), 1,
  'coupon failure leaves redemption count unchanged');
select is((select usage_count from public.coupons
  where id='d8888888-8888-4888-8888-888888888808'), 1,
  'coupon failure leaves usage count unchanged');

-- 28: transfer_treasury_funds definition uses Africa/Cairo
select matches(
  pg_get_functiondef('public.transfer_treasury_funds(uuid,uuid,numeric,uuid,text)'::regprocedure),
  $$Africa/Cairo$$,
  'transfer_treasury_funds checks Africa/Cairo business date'
);

-- The helper proves RLS tests execute as authenticated, not as the test owner.
select pg_temp.act('f8888888-8888-4888-8888-888888888801','e8888888-8888-4888-8888-888888888801');
select is(current_user, 'authenticated', 'role helper enforces the authenticated RLS role');
reset role;

-- 79-80: A percent coupon is quoted and committed on the amount left after
-- the manual discount, not on the raw subtotal.
select pg_temp.act('f8888888-8888-4888-8888-888888888801','e8888888-8888-4888-8888-888888888801');
select is((
  public.create_invoice_atomic(
    'f9999999-9999-4999-8999-999999999806',
    '18888888-8888-4888-8888-888888888888',
    'b8888888-8888-4888-8888-888888888888',
    (statement_timestamp() at time zone 'Africa/Cairo')::date,
    'pending','Percent coupon after manual discount',null,null,10,0,0,
    'd8888888-8888-4888-8888-888888888809',
    '[{"item_type":"service","description_en":"Percent coupon base","quantity":1,"unit_price":100,"insurance_covered_amount":0}]'::jsonb
  ) ->> 'total'
), '45.00', 'percent coupon applies to subtotal after the manual discount');
reset role;
select is((select discount_amount from public.coupon_redemptions
  where invoice_id=(select invoice_id from public.invoice_creation_requests
                     where request_id='f9999999-9999-4999-8999-999999999806')),
  45.00::numeric, 'percent coupon redemption matches the preview base');

-- 81: The collection RPC takes the activation branch lock before it resolves
-- a route.
select matches(
  pg_get_functiondef('public.fn_treasury_payment_collect(uuid,uuid,uuid,jsonb,text,uuid,date,uuid,text)'::regprocedure),
  'treasury-cutover:', 'collection RPC serializes route resolution with activation');

-- 82-83: The generic transfer cannot drain or fund any custody drawer.
select pg_temp.act('f8888888-8888-4888-8888-888888888804','e8888888-8888-4888-8888-888888888804');
select throws_ok($$
  select public.transfer_treasury_funds(
    'a8888888-8888-4888-8888-888888888811',
    'a8888888-8888-4888-8888-888888888801',
    5,
    'f9999999-9999-4999-8999-999999999901',
    'bypass settlement'
  )
$$, '42501', 'Custody drawer funds may move only through shift settlement',
  'generic transfer cannot drain an open custody drawer');

select throws_ok($$
  select public.transfer_treasury_funds(
    'a8888888-8888-4888-8888-888888888801',
    'a8888888-8888-4888-8888-888888888811',
    5,
    'f9999999-9999-4999-8999-999999999902',
    'bypass settlement'
  )
$$, '42501', 'Custody drawer funds may move only through shift settlement',
  'generic transfer cannot fund a custody drawer outside settlement');

-- 84-86: An active drawer with a missing cash route fails shut instead of
-- falling back to legacy direct cash.
reset role;
update public.treasury_payment_routes
   set is_active=false
 where branch_id='b8888888-8888-4888-8888-888888888888'
   and payment_method='cash'::public.payment_method;

select pg_temp.act('f8888888-8888-4888-8888-888888888801','e8888888-8888-4888-8888-888888888801');
select throws_ok($$
  select public.fn_treasury_collection_mode('b8888888-8888-4888-8888-888888888888')
$$, '23514', 'Active drawer custodian has no active cash shift route',
  'active drawer without a cash route fails closed');

select throws_ok($$
  insert into public.payments(patient_id,invoice_id,branch_id,payment_date,amount,payment_method,received_by)
  values ('18888888-8888-4888-8888-888888888888','28888888-8888-4888-8888-888888888801',
          'b8888888-8888-4888-8888-888888888888',
          (statement_timestamp() at time zone 'Africa/Cairo')::date,10,'cash',
          'f8888888-8888-4888-8888-888888888801')
$$, '42501', null,
  'direct cash cannot fall back to legacy when the drawer route is missing');

select lives_ok($$
  insert into public.payments(patient_id,invoice_id,branch_id,payment_date,amount,payment_method,received_by,reference_number)
  values ('18888888-8888-4888-8888-888888888888','28888888-8888-4888-8888-888888888801',
          'b8888888-8888-4888-8888-888888888888',
          (statement_timestamp() at time zone 'Africa/Cairo')::date,10,'card',
          'f8888888-8888-4888-8888-888888888801','CP-CARD-NO-CASH-ROUTE')
$$, 'direct card remains usable when the cash drawer route is missing');

reset role;
update public.treasury_payment_routes
   set is_active=true
 where branch_id='b8888888-8888-4888-8888-888888888888'
   and payment_method='cash'::public.payment_method;

select pg_temp.act('f8888888-8888-4888-8888-888888888801','e8888888-8888-4888-8888-888888888801');
select is(public.fn_treasury_collection_mode('b8888888-8888-4888-8888-888888888888'), 'drawer',
  'restoring the cash route returns the custodian to drawer mode');

select * from finish();
rollback;
