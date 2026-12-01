-- The Blitz pilot started with a cash-only collection route. The desk also
-- receives card and bank-transfer payments, and fn_treasury_payment_collect
-- refuses a method with no active route. Route both non-cash methods into the
-- active bank treasury for the current cycle; cash keeps its shift-bound drawer
-- route. Nothing is routed to insurance or wallet (they are not bank receipts).
begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';

insert into public.treasury_payment_routes (
  branch_id, financial_cycle_id, payment_method, treasury_id,
  requires_shift, is_active
)
select
  'd0c1a50b-8de3-4a32-9b8f-19ff6309a773'::uuid,
  '6cd6af85-1565-441b-845e-78de64f55b3f'::uuid,
  'card'::public.payment_method,
  'ec8576f9-4eff-4214-9af3-40ab93c5624c'::uuid,
  false,
  true
where exists (
  select 1
    from public.treasury t
   where t.id = 'ec8576f9-4eff-4214-9af3-40ab93c5624c'::uuid
     and t.branch_id = 'd0c1a50b-8de3-4a32-9b8f-19ff6309a773'::uuid
     and t.financial_cycle_id = '6cd6af85-1565-441b-845e-78de64f55b3f'::uuid
     and t.account_kind = 'bank'
     and t.is_active
     and t.deleted_at is null
)
and not exists (
  select 1
    from public.treasury_payment_routes r
   where r.branch_id = 'd0c1a50b-8de3-4a32-9b8f-19ff6309a773'::uuid
     and r.financial_cycle_id = '6cd6af85-1565-441b-845e-78de64f55b3f'::uuid
     and r.payment_method = 'card'::public.payment_method
);

insert into public.treasury_payment_routes (
  branch_id, financial_cycle_id, payment_method, treasury_id,
  requires_shift, is_active
)
select
  'd0c1a50b-8de3-4a32-9b8f-19ff6309a773'::uuid,
  '6cd6af85-1565-441b-845e-78de64f55b3f'::uuid,
  'bank_transfer'::public.payment_method,
  'ec8576f9-4eff-4214-9af3-40ab93c5624c'::uuid,
  false,
  true
where exists (
  select 1
    from public.treasury t
   where t.id = 'ec8576f9-4eff-4214-9af3-40ab93c5624c'::uuid
     and t.branch_id = 'd0c1a50b-8de3-4a32-9b8f-19ff6309a773'::uuid
     and t.financial_cycle_id = '6cd6af85-1565-441b-845e-78de64f55b3f'::uuid
     and t.account_kind = 'bank'
     and t.is_active
     and t.deleted_at is null
)
and not exists (
  select 1
    from public.treasury_payment_routes r
   where r.branch_id = 'd0c1a50b-8de3-4a32-9b8f-19ff6309a773'::uuid
     and r.financial_cycle_id = '6cd6af85-1565-441b-845e-78de64f55b3f'::uuid
     and r.payment_method = 'bank_transfer'::public.payment_method
);

commit;
