-- Forward-only rollback template for Blitz Physio Clinic drawer pilot.
-- Safely returns Mariam (EMP-0062) to legacy collection without deleting any
-- financial row, shift, or ledger transaction.
-- Refuses to run if any shift in Blitz is still open or closed_pending_settlement.
--
-- SAFETY: Defaults to ROLLBACK. Change final ROLLBACK; to COMMIT; only after verifying.

BEGIN;

DO $rollback$
DECLARE
  v_branch uuid := 'd0c1a50b-8de3-4a32-9b8f-19ff6309a773';
  v_mariam_user uuid;
  v_routes_deactivated integer := 0;
  v_drawers_deactivated integer := 0;
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.treasury_shifts s
     WHERE s.branch_id = v_branch
       AND s.settled_at IS NULL
  ) THEN
    RAISE EXCEPTION 'Refusing rollback: an unsettled shift still exists in Blitz — close and settle it first';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.treasury t
     WHERE t.branch_id = v_branch
       AND t.custodian_user_id IS NOT NULL
       AND t.deleted_at IS NULL
       AND t.current_balance <> 0
  ) THEN
    RAISE EXCEPTION 'Refusing rollback: a custody drawer still holds non-zero balance';
  END IF;

  SELECT sp.linked_user_id INTO v_mariam_user
    FROM public.staff_profiles sp
   WHERE sp.employee_id = 'EMP-0062'
     AND sp.deleted_at IS NULL;

  UPDATE public.treasury_payment_routes r
     SET is_active = false,
         updated_at = statement_timestamp()
   WHERE r.branch_id = v_branch
     AND r.payment_method = 'cash'::public.payment_method
     AND r.requires_shift = true
     AND r.is_active = true;
  GET DIAGNOSTICS v_routes_deactivated = ROW_COUNT;

  IF v_mariam_user IS NOT NULL THEN
    UPDATE public.treasury t
       SET is_active = false,
           updated_at = statement_timestamp()
     WHERE t.branch_id = v_branch
       AND t.custodian_user_id = v_mariam_user
       AND t.is_active = true
       AND t.deleted_at IS NULL;
    GET DIAGNOSTICS v_drawers_deactivated = ROW_COUNT;
  END IF;

  RAISE NOTICE 'ROLLBACK SUMMARY: deactivated_routes=% deactivated_drawers=%',
    v_routes_deactivated, v_drawers_deactivated;
END;
$rollback$;

ROLLBACK; -- Change to COMMIT; when executing an approved rollback.
