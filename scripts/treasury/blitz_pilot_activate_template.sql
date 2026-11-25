-- Activation template for Mariam (EMP-0062) custody drawer at Blitz Physio Clinic.
-- DO NOT RUN on Production until:
--   1. Explicit approval is granted.
--   2. Frontend cutover hardening + migration 20261125120000 are deployed.
--   3. blitz_pilot_preflight.sql reports pilot_ready_for_activation = true
--      (especially Mohamed EMP-0067 confirmed & signed in).
--
-- SAFETY: Defaults to ROLLBACK (dry-run). Change the final ROLLBACK; to COMMIT;
-- only after inspecting RAISE NOTICE output and re-confirming approval.

BEGIN;

DO $activate$
DECLARE
  v_branch uuid := 'd0c1a50b-8de3-4a32-9b8f-19ff6309a773';
  v_today date := (statement_timestamp() AT TIME ZONE 'Africa/Cairo')::date;
  v_cycle record;
  v_safe_id uuid;
  v_mariam record;
  v_mohamed record;
  v_drawer_id uuid;
  v_route_id uuid;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.payments'::regclass AND tgname = 'aaa_trg_payment_drawer_cash_guard' AND NOT tgisinternal) THEN
    RAISE EXCEPTION 'Refusing activation: migration 20261125120000 (aaa_trg_payment_drawer_cash_guard) is not applied';
  END IF;

  -- Verify Mariam (EMP-0062)
  SELECT sp.linked_user_id, sp.status::text AS staff_status, u.confirmed_at, u.deleted_at
    INTO v_mariam
    FROM public.staff_profiles sp
    JOIN auth.users u ON u.id = sp.linked_user_id
   WHERE sp.employee_id = 'EMP-0062'
     AND sp.deleted_at IS NULL;

  IF NOT FOUND OR v_mariam.linked_user_id IS NULL OR v_mariam.deleted_at IS NOT NULL OR v_mariam.confirmed_at IS NULL THEN
    RAISE EXCEPTION 'Refusing activation: Mariam (EMP-0062) is missing or auth account is not active';
  END IF;
  IF v_mariam.staff_status <> 'active'
     OR NOT EXISTS (SELECT 1 FROM public.staff_branches sb WHERE sb.user_id = v_mariam.linked_user_id AND sb.branch_id = v_branch)
     OR NOT public.has_permission(v_mariam.linked_user_id, 'treasury.shift.use')
     OR NOT public.has_permission(v_mariam.linked_user_id, 'invoices.create')
     OR public.has_permission(v_mariam.linked_user_id, 'treasury.shift.settle') THEN
    RAISE EXCEPTION 'Refusing activation: Mariam (EMP-0062) failed role/branch/permission preconditions';
  END IF;

  -- Verify Mohamed (EMP-0067) is fully onboarded and strictly separated
  SELECT sp.linked_user_id, sp.status::text AS staff_status, u.confirmed_at, u.last_sign_in_at, u.deleted_at
    INTO v_mohamed
    FROM public.staff_profiles sp
    JOIN auth.users u ON u.id = sp.linked_user_id
   WHERE sp.employee_id = 'EMP-0067'
     AND sp.deleted_at IS NULL;

  IF NOT FOUND OR v_mohamed.linked_user_id IS NULL OR v_mohamed.deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'Refusing activation: Mohamed (EMP-0067) is missing or deleted';
  END IF;
  IF v_mohamed.confirmed_at IS NULL OR v_mohamed.last_sign_in_at IS NULL THEN
    RAISE EXCEPTION 'Refusing activation: Mohamed (EMP-0067) has not accepted invite and signed in yet';
  END IF;
  IF v_mohamed.staff_status <> 'active'
     OR NOT EXISTS (SELECT 1 FROM public.staff_branches sb WHERE sb.user_id = v_mohamed.linked_user_id AND sb.branch_id = v_branch)
     OR NOT public.has_permission(v_mohamed.linked_user_id, 'treasury.shift.use')
     OR NOT public.has_permission(v_mohamed.linked_user_id, 'treasury.shift.settle')
     OR public.has_permission(v_mohamed.linked_user_id, 'treasury.tx.write')
     OR public.has_role(v_mohamed.linked_user_id, 'admin'::public.app_role) THEN
    RAISE EXCEPTION 'Refusing activation: Mohamed (EMP-0067) failed accountant/settlement boundary preconditions';
  END IF;

  -- Guard EMP-0037 remains retired
  IF EXISTS (
    SELECT 1 FROM public.staff_profiles sp
     WHERE sp.employee_id = 'EMP-0037'
       AND sp.deleted_at IS NULL
       AND sp.status <> 'suspended'::public.staff_status
  ) THEN
    RAISE EXCEPTION 'Refusing activation: EMP-0037 is not suspended';
  END IF;

  -- Resolve active cycle for Cairo business date
  SELECT fc.id, fc.name_en, fc.start_date, fc.end_date
    INTO v_cycle
    FROM public.financial_cycles fc
   WHERE fc.branch_id = v_branch
     AND fc.start_date <= v_today
     AND (fc.end_date IS NULL OR fc.end_date >= v_today)
   ORDER BY fc.start_date DESC
   LIMIT 1;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Refusing activation: no financial cycle covers % for Blitz', v_today;
  END IF;

  -- Prevent activating in last 2 days before scheduled cycle rollover unless deliberate
  IF v_cycle.end_date IS NOT NULL AND (v_cycle.end_date - v_today) < 1 THEN
    RAISE EXCEPTION 'Refusing activation: active cycle % ends today (%) — activate on the next cycle (%)',
      v_cycle.name_en, v_cycle.end_date, v_cycle.end_date + 1;
  END IF;

  SELECT t.id INTO v_safe_id
    FROM public.treasury t
   WHERE t.branch_id = v_branch
     AND t.financial_cycle_id = v_cycle.id
     AND t.account_kind = 'cash'
     AND t.is_default
     AND t.is_active
     AND t.deleted_at IS NULL
   LIMIT 1;

  IF v_safe_id IS NULL THEN
    RAISE EXCEPTION 'Refusing activation: default Clinic Safe missing for cycle %', v_cycle.name_en;
  END IF;

  IF EXISTS (SELECT 1 FROM public.treasury_shifts s WHERE s.branch_id = v_branch AND s.settled_at IS NULL) THEN
    RAISE EXCEPTION 'Refusing activation: unsettled shift already exists in Blitz';
  END IF;

  -- Create Mariam custody drawer for the active cycle if not already present
  SELECT t.id INTO v_drawer_id
    FROM public.treasury t
   WHERE t.branch_id = v_branch
     AND t.financial_cycle_id = v_cycle.id
     AND t.custodian_user_id = v_mariam.linked_user_id
     AND t.deleted_at IS NULL;

  IF v_drawer_id IS NULL THEN
    INSERT INTO public.treasury (
      branch_id, financial_cycle_id, name_en, name_ar,
      current_balance, non_cash_balance, currency,
      account_kind, is_default, is_active,
      custodian_user_id, parent_treasury_id
    ) VALUES (
      v_branch, v_cycle.id, 'Mariam Cash Drawer', 'درج عهدة مريم',
      0, 0, 'EGP',
      'cash', false, true,
      v_mariam.linked_user_id, v_safe_id
    )
    RETURNING id INTO v_drawer_id;
  ELSE
    UPDATE public.treasury
       SET is_active = true,
           parent_treasury_id = v_safe_id
     WHERE id = v_drawer_id;
  END IF;

  -- Create or activate cycle-scoped cash route requiring shift (leaves non-custodians legacy)
  SELECT r.id INTO v_route_id
    FROM public.treasury_payment_routes r
   WHERE r.branch_id = v_branch
     AND r.financial_cycle_id = v_cycle.id
     AND r.payment_method = 'cash'::public.payment_method;

  IF v_route_id IS NULL THEN
    INSERT INTO public.treasury_payment_routes (
      branch_id, financial_cycle_id, payment_method, treasury_id, requires_shift, is_active
    ) VALUES (
      v_branch, v_cycle.id, 'cash'::public.payment_method, NULL, true, true
    )
    RETURNING id INTO v_route_id;
  ELSE
    UPDATE public.treasury_payment_routes
       SET requires_shift = true,
           treasury_id = NULL,
           is_active = true
     WHERE id = v_route_id;
  END IF;

  RAISE NOTICE 'DRY-RUN/ACTIVATION SUMMARY: cycle=% (%) parent_safe=% mariam_drawer=% cash_route=%',
    v_cycle.id, v_cycle.name_en, v_safe_id, v_drawer_id, v_route_id;
END;
$activate$;

ROLLBACK; -- Change to COMMIT; ONLY after preflight pass + explicit approval.
