-- Behavioral pgTAP regression for 20261125120000_treasury_cutover_hardening.sql
-- and PR #293 Blitz-style per-custodian cutover invariants.
-- Run only against a disposable local database, never Production.

begin;
select plan(20);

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
  ('a8888888-8888-4888-8888-888888888811','b8888888-8888-4888-8888-888888888888','Mariam Cash Drawer','درج مريم',0,0,'EGP','cash','f8888888-8888-4888-8888-888888888801','a8888888-8888-4888-8888-888888888801',true,'c8888888-8888-4888-8888-888888888888',false)
on conflict (id) do nothing;

insert into public.treasury_payment_routes(branch_id,financial_cycle_id,payment_method,treasury_id,requires_shift,is_active) values
  ('b8888888-8888-4888-8888-888888888888','c8888888-8888-4888-8888-888888888888','cash',null,true,true)
on conflict do nothing;

insert into public.patients(id,branch_id,first_name_en,phone,gender) values
  ('18888888-8888-4888-8888-888888888888','b8888888-8888-4888-8888-888888888888','Pilot Patient','01000000001','female')
on conflict (id) do nothing;

insert into public.invoices(id,branch_id,patient_id,invoice_date,subtotal,total,status,invoice_number) values
  ('28888888-8888-4888-8888-888888888801','b8888888-8888-4888-8888-888888888888','18888888-8888-4888-8888-888888888888',(statement_timestamp() at time zone 'Africa/Cairo')::date,500,500,'pending','INV-CP-1')
on conflict (id) do nothing;

-- 1-2: Per-custodian mode check
select pg_temp.act('f8888888-8888-4888-8888-888888888801','e8888888-8888-4888-8888-888888888801');
select is(public.fn_treasury_collection_mode('b8888888-8888-4888-8888-888888888888'), 'drawer',
  'activated custodian gets drawer collection mode');

select pg_temp.act('f8888888-8888-4888-8888-888888888802','e8888888-8888-4888-8888-888888888802');
select is(public.fn_treasury_collection_mode('b8888888-8888-4888-8888-888888888888'), 'legacy',
  'colleague without drawer remains on legacy collection mode');

-- 3-5: Server blocks Mariam direct cash inserts and cash wallet top-ups, while legacy colleague succeeds
select pg_temp.act('f8888888-8888-4888-8888-888888888801','e8888888-8888-4888-8888-888888888801');
select throws_ok($$
  insert into public.payments(patient_id,invoice_id,branch_id,payment_date,amount,payment_method,received_by)
  values ('18888888-8888-4888-8888-888888888888','28888888-8888-4888-8888-888888888801','b8888888-8888-4888-8888-888888888888',(statement_timestamp() at time zone 'Africa/Cairo')::date,50,'cash','f8888888-8888-4888-8888-888888888801')
$$, '42501', null, 'server trigger blocks direct cash insert by active custodian');

select throws_ok($$
  insert into public.payments(patient_id,invoice_id,branch_id,payment_date,amount,payment_method,received_by,is_wallet_topup)
  values ('18888888-8888-4888-8888-888888888888',null,'b8888888-8888-4888-8888-888888888888',(statement_timestamp() at time zone 'Africa/Cairo')::date,50,'cash','f8888888-8888-4888-8888-888888888801',true)
$$, '0A000', null, 'server trigger blocks cash wallet top-up by active custodian');

select pg_temp.act('f8888888-8888-4888-8888-888888888802','e8888888-8888-4888-8888-888888888802');
select lives_ok($$
  insert into public.payments(patient_id,invoice_id,branch_id,payment_date,amount,payment_method,received_by)
  values ('18888888-8888-4888-8888-888888888888','28888888-8888-4888-8888-888888888801','b8888888-8888-4888-8888-888888888888',(statement_timestamp() at time zone 'Africa/Cairo')::date,50,'cash','f8888888-8888-4888-8888-888888888802')
$$, 'legacy colleague can still collect cash directly into Clinic Safe');

-- 6-9: Mariam opens Shift #1, collects with idempotent replay, rejects mixed cash+wallet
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

-- 20: transfer_treasury_funds definition uses Africa/Cairo
select matches(
  pg_get_functiondef('public.transfer_treasury_funds(uuid,uuid,numeric,uuid,text)'::regprocedure),
  $$Africa/Cairo$$,
  'transfer_treasury_funds checks Africa/Cairo business date'
);

select * from finish();
rollback;
