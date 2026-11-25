-- Read-only post-shift verification queries for Blitz Physio Clinic first real shift.
-- Verifies zero drawer balance, immutable batch linkage, ledger parity, and legacy isolation.

BEGIN READ ONLY;

WITH params AS (
  SELECT 'd0c1a50b-8de3-4a32-9b8f-19ff6309a773'::uuid AS branch_id
),
mariam AS (
  SELECT sp.linked_user_id AS user_id
  FROM public.staff_profiles sp
  WHERE sp.employee_id = 'EMP-0062' AND sp.deleted_at IS NULL
),
drawers AS (
  SELECT t.id, t.name_en, t.current_balance, t.parent_treasury_id, t.financial_cycle_id, t.is_active
  FROM public.treasury t, params p, mariam m
  WHERE t.branch_id = p.branch_id
    AND t.custodian_user_id = m.user_id
    AND t.deleted_at IS NULL
),
shifts AS (
  SELECT
    s.id,
    s.status,
    s.opened_at,
    s.closed_at,
    s.settled_at,
    s.opening_counted,
    s.opening_book,
    s.opening_gap,
    s.inherited_counted,
    s.opening_variance,
    s.expected_closing,
    s.closing_counted,
    s.variance,
    s.settlement_tx_id,
    s.variance_tx_id
  FROM public.treasury_shifts s
  WHERE s.treasury_id IN (SELECT id FROM drawers)
  ORDER BY s.opened_at
),
shift_ledger AS (
  SELECT
    s.id AS shift_id,
    coalesce(json_agg(json_build_object(
      'tx_id', tt.id,
      'treasury_id', tt.treasury_id,
      'transaction_type', tt.transaction_type,
      'amount', tt.amount,
      'reference_type', tt.reference_type,
      'financial_cycle_id', tt.financial_cycle_id
    ) ORDER BY tt.created_at), '[]'::json) AS ledger_rows
  FROM shifts s
  LEFT JOIN public.treasury_transactions tt ON tt.reference_id = s.id
  GROUP BY s.id
),
drawer_payments AS (
  SELECT
    p.id,
    p.payment_date,
    p.payment_method,
    p.amount,
    p.shift_id,
    p.payment_batch_id,
    p.idempotency_key,
    p.financial_cycle_id
  FROM public.payments p
  WHERE p.shift_id IN (SELECT id FROM shifts)
    AND p.deleted_at IS NULL
),
legacy_colleague_payments AS (
  SELECT count(*) AS count_without_shift
  FROM public.payments p, params prm, mariam m
  WHERE p.branch_id = prm.branch_id
    AND p.received_by IS DISTINCT FROM m.user_id
    AND p.shift_id IS NULL
    AND p.deleted_at IS NULL
    AND p.created_at >= coalesce((SELECT min(opened_at) FROM shifts), now() - interval '1 day')
)
SELECT json_build_object(
  'drawers', (SELECT coalesce(json_agg(row_to_json(d)), '[]'::json) FROM drawers d),
  'all_active_drawers_zeroed', NOT EXISTS (SELECT 1 FROM drawers d WHERE d.is_active AND d.current_balance <> 0),
  'shifts', (SELECT coalesce(json_agg(row_to_json(s)), '[]'::json) FROM shifts s),
  'shift_ledger', (SELECT coalesce(json_agg(row_to_json(sl)), '[]'::json) FROM shift_ledger sl),
  'shift_payments_count', (SELECT count(*) FROM drawer_payments),
  'shift_payments_missing_batch_or_cycle', (
    SELECT count(*) FROM drawer_payments
    WHERE payment_batch_id IS NULL OR idempotency_key IS NULL OR financial_cycle_id IS NULL
  ),
  'legacy_colleague_payments_since_pilot', (SELECT count_without_shift FROM legacy_colleague_payments)
) AS verification_report;

ROLLBACK;
