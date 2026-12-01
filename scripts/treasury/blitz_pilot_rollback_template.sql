-- Forward-only rollback template for the Blitz Physio Clinic drawer pilot.
-- Paste the exact cycle, drawer, and route IDs from the activation summary below.
-- Returns Mariam (EMP-0062) to legacy collection without deleting financial
-- rows, shifts, or ledger transactions. Defaults to ROLLBACK. Replace
-- v_approval_ref with the explicit rollback approval/ticket reference; the
-- script refuses rollback without it and records it in public.audit_logs in the
-- same transaction.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';

DO $rollback$
DECLARE
  v_branch uuid := 'd0c1a50b-8de3-4a32-9b8f-19ff6309a773';
  v_today date := (statement_timestamp() AT TIME ZONE 'Africa/Cairo')::date;
  v_mariam_user uuid;
  v_cycle_id uuid := NULL;
  v_drawer_id uuid := NULL;
  v_route_id uuid := NULL;
  v_drawer public.treasury%rowtype;
  v_route public.treasury_payment_routes%rowtype;
  v_routes_deactivated integer := 0;
  v_drawers_deactivated integer := 0;
  v_approval_ref text := 'REPLACE_WITH_APPROVED_ROLLBACK_TICKET';
BEGIN
  IF v_cycle_id IS NULL OR v_drawer_id IS NULL OR v_route_id IS NULL THEN
    RAISE EXCEPTION 'Refusing rollback: paste the exact cycle, drawer, and route IDs from the activation summary';
  END IF;
  IF length(btrim(v_approval_ref)) < 8
     OR v_approval_ref LIKE 'REPLACE%' THEN
    RAISE EXCEPTION 'Refusing rollback: set v_approval_ref to the explicit approval or ticket reference';
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended('treasury-cutover:' || v_branch::text, 0)
  );

  IF (SELECT count(*) FROM public.staff_profiles sp
       WHERE sp.employee_id = 'EMP-0062' AND sp.deleted_at IS NULL) <> 1 THEN
    RAISE EXCEPTION 'Refusing rollback: Mariam (EMP-0062) must have exactly one staff profile';
  END IF;
  SELECT sp.linked_user_id INTO v_mariam_user
    FROM public.staff_profiles sp
   WHERE sp.employee_id = 'EMP-0062'
     AND sp.deleted_at IS NULL;
  IF v_mariam_user IS NULL THEN
    RAISE EXCEPTION 'Refusing rollback: Mariam (EMP-0062) has no linked user';
  END IF;

  -- Open takes the drawer row lock before inserting a shift. Holding the same
  -- locks makes the checks below race-free: either open wins and rollback
  -- refuses, or rollback wins and open sees an inactive drawer.
  PERFORM t.id
    FROM public.treasury t
   WHERE t.branch_id = v_branch
     AND t.custodian_user_id IS NOT NULL
     AND t.deleted_at IS NULL
   ORDER BY t.id
   FOR UPDATE;

  SELECT t.* INTO v_drawer
    FROM public.treasury t
   WHERE t.id = v_drawer_id
     AND t.branch_id = v_branch
     AND t.financial_cycle_id = v_cycle_id
     AND t.custodian_user_id = v_mariam_user
     AND t.deleted_at IS NULL
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Refusing rollback: exact Mariam drawer was not found in the recorded branch and cycle';
  END IF;
  IF v_drawer.account_kind <> 'cash'
     OR v_drawer.parent_treasury_id IS NULL
     OR v_drawer.is_default
     OR v_drawer.current_balance <> 0
     OR v_drawer.non_cash_balance <> 0 THEN
    RAISE EXCEPTION 'Refusing rollback: exact pilot drawer is malformed or carries a non-zero balance';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.treasury_shifts s
     WHERE s.branch_id = v_branch
       AND s.settled_at IS NULL
  ) THEN
    RAISE EXCEPTION 'Refusing rollback: an unsettled shift still exists in Blitz — close and settle it first';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.treasury_daily_closes dc
     WHERE dc.branch_id = v_branch
       AND dc.business_date >= v_today
  ) THEN
    RAISE EXCEPTION 'Refusing rollback: Daily Close already exists for % or later; review the closed day before changing pilot scope', v_today;
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.treasury t
     WHERE t.branch_id = v_branch
       AND t.custodian_user_id IS NOT NULL
       AND t.deleted_at IS NULL
       AND t.is_active
       AND (t.current_balance <> 0 OR t.non_cash_balance <> 0)
  ) THEN
    RAISE EXCEPTION 'Refusing rollback: an active custody drawer still holds a non-zero balance';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.treasury t
     WHERE t.branch_id = v_branch
       AND t.custodian_user_id IS NOT NULL
       AND t.deleted_at IS NULL
       AND t.is_active
       AND t.custodian_user_id <> v_mariam_user
  ) THEN
    RAISE EXCEPTION 'Refusing rollback: another active custodian drawer exists in Blitz';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.treasury_payment_routes r
     WHERE r.branch_id = v_branch
       AND r.is_active
       AND r.requires_shift
       AND r.payment_method <> 'cash'::public.payment_method
  ) THEN
    RAISE EXCEPTION 'Refusing rollback: an unexpected active non-cash shift route exists';
  END IF;

  PERFORM r.id
    FROM public.treasury_payment_routes r
   WHERE r.branch_id = v_branch
   ORDER BY r.id
   FOR UPDATE;
  SELECT r.* INTO v_route
    FROM public.treasury_payment_routes r
   WHERE r.id = v_route_id
     AND r.branch_id = v_branch
     AND r.financial_cycle_id = v_cycle_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Refusing rollback: exact cash route was not found in the recorded branch and cycle';
  END IF;
  IF v_route.payment_method <> 'cash'::public.payment_method THEN
    RAISE EXCEPTION 'Refusing rollback: exact pilot route is not a cash route';
  END IF;
  IF (SELECT count(*) FROM public.treasury_payment_routes r
       WHERE r.branch_id = v_branch
         AND r.is_active
         AND r.requires_shift
         AND r.payment_method = 'cash'::public.payment_method) > 1
     OR EXISTS (
       SELECT 1 FROM public.treasury_payment_routes r
        WHERE r.branch_id = v_branch
          AND r.is_active
          AND r.requires_shift
          AND r.payment_method = 'cash'::public.payment_method
          AND r.id <> v_route_id
     ) THEN
    RAISE EXCEPTION 'Refusing rollback: another active cash shift route exists; recorded pilot scope is ambiguous';
  END IF;

  -- Record the approval before either pilot object is deactivated. A failed or
  -- rolled-back attempt leaves no approval record behind.
  INSERT INTO public.audit_logs (
    user_id, branch_id, action, entity_type, entity_id, new_values
  ) VALUES (
    NULL, v_branch, 'treasury_cutover_rollback', 'treasury_pilot',
    v_drawer_id,
    jsonb_build_object(
      'approval_reference', btrim(v_approval_ref),
      'financial_cycle_id', v_cycle_id,
      'drawer_id', v_drawer_id,
      'cash_route_id', v_route_id,
      'executed_by_role', current_user,
      'executed_at', statement_timestamp()
    )
  );

  UPDATE public.treasury_payment_routes r
     SET is_active = false,
         updated_at = statement_timestamp()
   WHERE r.id = v_route_id;
  GET DIAGNOSTICS v_routes_deactivated = ROW_COUNT;

  UPDATE public.treasury t
     SET is_active = false,
         updated_at = statement_timestamp()
   WHERE t.id = v_drawer_id;
  GET DIAGNOSTICS v_drawers_deactivated = ROW_COUNT;

  IF EXISTS (
    SELECT 1 FROM public.treasury_payment_routes r
     WHERE r.id = v_route_id
       AND r.is_active
       AND r.requires_shift
  ) OR EXISTS (
    SELECT 1 FROM public.treasury t
     WHERE t.id = v_drawer_id
       AND t.is_active
       AND t.deleted_at IS NULL
  ) THEN
    RAISE EXCEPTION 'Refusing rollback: exact pilot drawer or cash shift route remains active';
  END IF;

  RAISE NOTICE 'ROLLBACK SUMMARY: cycle=% drawer=% route=% deactivated_routes=% deactivated_drawers=%',
    v_cycle_id, v_drawer_id, v_route_id, v_routes_deactivated, v_drawers_deactivated;
END;
$rollback$;

ROLLBACK; -- Change to COMMIT; only for the exact recorded pilot after approval.
