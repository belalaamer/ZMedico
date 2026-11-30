-- Activation template for Mariam (EMP-0062) custody drawer at Blitz Physio Clinic.
-- DO NOT RUN on Production until:
--   1. Explicit approval is granted.
--   2. Frontend cutover hardening + migration 20261125120000 are deployed.
--   3. blitz_pilot_preflight.sql reports pilot_ready_for_activation = true
--      (especially Mohamed EMP-0067 confirmed & signed in).
--
-- SAFETY: Defaults to ROLLBACK (dry-run). Before running, replace
-- v_approval_ref with the explicit approval/ticket reference; the script refuses
-- activation without it and writes that reference to public.audit_logs in the
-- same transaction. Change the final ROLLBACK; to COMMIT; only after inspecting
-- RAISE NOTICE output and re-confirming approval.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';

DO $activate$
DECLARE
  v_branch uuid := 'd0c1a50b-8de3-4a32-9b8f-19ff6309a773';
  v_today date := (statement_timestamp() AT TIME ZONE 'Africa/Cairo')::date;
  v_cycle public.financial_cycles%rowtype;
  v_safe public.treasury%rowtype;
  v_mariam record;
  v_mohamed record;
  v_drawer public.treasury%rowtype;
  v_route public.treasury_payment_routes%rowtype;
  v_drawer_id uuid;
  v_drawer_count integer;
  v_drawer_exists boolean;
  v_route_id uuid;
  v_route_exists boolean;
  v_approval_ref text := 'REPLACE_WITH_APPROVED_TICKET';
BEGIN
  PERFORM pg_advisory_xact_lock(
    hashtextextended('treasury-cutover:' || v_branch::text, 0)
  );

  IF length(btrim(v_approval_ref)) < 8
     OR v_approval_ref LIKE 'REPLACE%' THEN
    RAISE EXCEPTION 'Refusing activation: set v_approval_ref to the explicit approval or ticket reference';
  END IF;

  -- Direct legacy inserts do not take the branch advisory lock. Block them for
  -- the duration of activation so no payment can read the old route and commit
  -- after the drawer route is live.
  LOCK TABLE public.payments IN SHARE ROW EXCLUSIVE MODE;

  IF NOT EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE version = '20261125120000') THEN
    RAISE EXCEPTION 'Refusing activation: migration 20261125120000 is not applied';
  END IF;
  IF EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE version = '20261117125700') THEN
    RAISE EXCEPTION 'Refusing activation: forbidden Gate 2 migration is present';
  END IF;
  IF to_regprocedure('public.fn_treasury_collection_mode(uuid)') IS NULL
     OR to_regprocedure('public.fn_treasury_shift_open(uuid,numeric,text)') IS NULL
     OR to_regprocedure('public.fn_treasury_shift_close(uuid,numeric,uuid,text)') IS NULL
     OR to_regprocedure('public.fn_treasury_shift_settle(uuid,text)') IS NULL
     OR to_regprocedure('public.fn_treasury_payment_collect(uuid,uuid,uuid,jsonb,text,uuid,date,uuid,text)') IS NULL
     OR to_regprocedure('public.fn_treasury_shift_close_and_settle(uuid,numeric,uuid,text,uuid)') IS NULL THEN
    RAISE EXCEPTION 'Refusing activation: one or more required treasury RPCs are missing';
  END IF;
  IF position('Only an active child cash drawer may open a shift' in
       pg_get_functiondef('public.fn_treasury_shift_open(uuid,numeric,text)'::regprocedure)) = 0
     OR position('v_shift.custodian_user_id is distinct from v_actor' in
       pg_get_functiondef('public.fn_treasury_shift_close(uuid,numeric,uuid,text)'::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'Refusing activation: deployed shift functions do not contain the cutover guards';
  END IF;
  IF position('Active drawer custodian has no active cash shift route' in
       pg_get_functiondef('public.fn_treasury_collection_mode(uuid)'::regprocedure)) = 0
     OR position('treasury-cutover:' in
       pg_get_functiondef('public.fn_treasury_payment_collect(uuid,uuid,uuid,jsonb,text,uuid,date,uuid,text)'::regprocedure)) = 0
     OR position('Custody drawer funds may move only through shift settlement' in
       pg_get_functiondef('public.transfer_treasury_funds(uuid,uuid,numeric,uuid,text)'::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'Refusing activation: collection/transfer functions do not contain the cutover guards';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
     WHERE tgrelid = 'public.treasury_shifts'::regclass
       AND tgname = 'trg_treasury_shift_close_custodian'
       AND NOT tgisinternal
       AND tgenabled = 'O'
  ) THEN
    RAISE EXCEPTION 'Refusing activation: enabled shift-close custodian trigger is missing';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies p
     WHERE p.schemaname = 'public'
       AND p.tablename = 'payments'
       AND p.policyname = 'payments_no_direct_drawer_links'
       AND p.cmd = 'INSERT'
       AND p.permissive = 'RESTRICTIVE'
       AND 'authenticated' = ANY(p.roles)
       AND p.with_check ILIKE '%payment_batch_id IS NULL%'
       AND p.with_check ILIKE '%shift_id IS NULL%'
       AND p.with_check ILIKE '%treasury_id IS NULL%'
       AND p.with_check ILIKE '%fn_treasury_custodian_has_active_drawer%'
       AND p.with_check ILIKE '%fn_treasury_collection_mode%'
       AND p.with_check ILIKE '%legacy%'
  ) THEN
    RAISE EXCEPTION 'Refusing activation: restrictive direct-payment custody policy is missing or changed';
  END IF;
  IF NOT EXISTS (
    SELECT 1
      FROM pg_index i
      JOIN pg_class c ON c.oid = i.indexrelid
     WHERE i.indrelid = 'public.treasury'::regclass
       AND c.relname = 'treasury_one_active_drawer_per_custodian'
       AND i.indisvalid AND i.indisready AND i.indislive AND i.indisunique
       AND (SELECT array_agg(a.attname::text ORDER BY k.ord)
              FROM unnest(i.indkey) WITH ORDINALITY AS k(attnum, ord)
              JOIN pg_attribute a
                ON a.attrelid = i.indrelid AND a.attnum = k.attnum)
           = ARRAY['branch_id', 'custodian_user_id']
       AND pg_get_expr(i.indpred, i.indrelid)
           = $idx1$((account_kind = 'cash'::text) AND (custodian_user_id IS NOT NULL) AND is_active AND (deleted_at IS NULL))$idx1$
  ) OR NOT EXISTS (
    SELECT 1
      FROM pg_index i
      JOIN pg_class c ON c.oid = i.indexrelid
     WHERE i.indrelid = 'public.treasury_shifts'::regclass
       AND c.relname = 'treasury_shifts_one_open_per_treasury'
       AND i.indisvalid AND i.indisready AND i.indislive AND i.indisunique
       AND (SELECT array_agg(a.attname::text ORDER BY k.ord)
              FROM unnest(i.indkey) WITH ORDINALITY AS k(attnum, ord)
              JOIN pg_attribute a
                ON a.attrelid = i.indrelid AND a.attnum = k.attnum)
           = ARRAY['treasury_id']
       AND pg_get_expr(i.indpred, i.indrelid) = $idx2$(closed_at IS NULL)$idx2$
  ) OR NOT EXISTS (
    SELECT 1
      FROM pg_index i
      JOIN pg_class c ON c.oid = i.indexrelid
     WHERE i.indrelid = 'public.treasury_shifts'::regclass
       AND c.relname = 'treasury_shifts_one_unsettled_per_custodian'
       AND i.indisvalid AND i.indisready AND i.indislive AND i.indisunique
       AND (SELECT array_agg(a.attname::text ORDER BY k.ord)
              FROM unnest(i.indkey) WITH ORDINALITY AS k(attnum, ord)
              JOIN pg_attribute a
                ON a.attrelid = i.indrelid AND a.attnum = k.attnum)
           = ARRAY['custodian_user_id']
       AND pg_get_expr(i.indpred, i.indrelid) = $idx3$(settled_at IS NULL)$idx3$
  ) THEN
    RAISE EXCEPTION 'Refusing activation: required treasury uniqueness guards are missing, invalid, non-unique, or defined on the wrong columns/predicate';
  END IF;

  IF (SELECT count(*) FROM public.staff_profiles sp
       WHERE sp.employee_id = 'EMP-0062' AND sp.deleted_at IS NULL) <> 1 THEN
    RAISE EXCEPTION 'Refusing activation: Mariam (EMP-0062) must have exactly one staff profile';
  END IF;
  SELECT sp.linked_user_id, sp.status::text AS staff_status,
         u.confirmed_at, u.last_sign_in_at, u.deleted_at
    INTO v_mariam
    FROM public.staff_profiles sp
    JOIN auth.users u ON u.id = sp.linked_user_id
   WHERE sp.employee_id = 'EMP-0062'
     AND sp.deleted_at IS NULL;
  IF v_mariam.linked_user_id IS NULL OR v_mariam.deleted_at IS NOT NULL
     OR v_mariam.confirmed_at IS NULL OR v_mariam.last_sign_in_at IS NULL THEN
    RAISE EXCEPTION 'Refusing activation: Mariam (EMP-0062) has not confirmed and signed in';
  END IF;
  IF v_mariam.staff_status <> 'active'
     OR NOT EXISTS (SELECT 1 FROM public.staff_branches sb WHERE sb.user_id = v_mariam.linked_user_id AND sb.branch_id = v_branch)
     OR NOT public.has_permission(v_mariam.linked_user_id, 'treasury.shift.use')
     OR NOT public.has_permission(v_mariam.linked_user_id, 'invoices.create')
     OR public.has_permission(v_mariam.linked_user_id, 'treasury.shift.settle') THEN
    RAISE EXCEPTION 'Refusing activation: Mariam (EMP-0062) failed role/branch/permission preconditions';
  END IF;

  IF (SELECT count(*) FROM public.staff_profiles sp
       WHERE sp.employee_id = 'EMP-0067' AND sp.deleted_at IS NULL) <> 1 THEN
    RAISE EXCEPTION 'Refusing activation: Mohamed (EMP-0067) must have exactly one staff profile';
  END IF;
  SELECT sp.linked_user_id, sp.status::text AS staff_status,
         u.confirmed_at, u.last_sign_in_at, u.deleted_at
    INTO v_mohamed
    FROM public.staff_profiles sp
    JOIN auth.users u ON u.id = sp.linked_user_id
   WHERE sp.employee_id = 'EMP-0067'
     AND sp.deleted_at IS NULL;
  IF v_mohamed.linked_user_id IS NULL OR v_mohamed.deleted_at IS NOT NULL
     OR v_mohamed.confirmed_at IS NULL OR v_mohamed.last_sign_in_at IS NULL THEN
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

  IF (SELECT count(*) FROM public.staff_profiles sp
       WHERE sp.employee_id = 'EMP-0037' AND sp.deleted_at IS NULL) <> 1
     OR EXISTS (
       SELECT 1 FROM public.staff_profiles sp
        WHERE sp.employee_id = 'EMP-0037'
          AND sp.deleted_at IS NULL
          AND sp.status <> 'suspended'::public.staff_status
     ) THEN
    RAISE EXCEPTION 'Refusing activation: EMP-0037 is missing or not suspended';
  END IF;

  IF (SELECT count(*) FROM public.financial_cycles fc
       WHERE fc.branch_id = v_branch
         AND fc.start_date <= v_today
         AND (fc.end_date IS NULL OR fc.end_date >= v_today)) <> 1 THEN
    RAISE EXCEPTION 'Refusing activation: expected exactly one financial cycle covering %', v_today;
  END IF;
  SELECT fc.* INTO v_cycle
    FROM public.financial_cycles fc
   WHERE fc.branch_id = v_branch
     AND fc.start_date <= v_today
     AND (fc.end_date IS NULL OR fc.end_date >= v_today)
   FOR UPDATE;
  IF v_cycle.end_date IS NOT NULL AND (v_cycle.end_date - v_today) < 2 THEN
    RAISE EXCEPTION 'Refusing activation: active cycle % ends within two Cairo days (%) — complete before rollover or use an approved carry-forward plan',
      v_cycle.name_en, v_cycle.end_date;
  END IF;

  IF (SELECT count(*) FROM public.treasury t
       WHERE t.branch_id = v_branch
         AND t.financial_cycle_id = v_cycle.id
         AND t.account_kind = 'cash'
         AND t.is_default
         AND t.is_active
         AND t.deleted_at IS NULL) <> 1 THEN
    RAISE EXCEPTION 'Refusing activation: expected exactly one active default Clinic Safe';
  END IF;
  SELECT t.* INTO v_safe
    FROM public.treasury t
   WHERE t.branch_id = v_branch
     AND t.financial_cycle_id = v_cycle.id
     AND t.account_kind = 'cash'
     AND t.is_default
     AND t.is_active
     AND t.deleted_at IS NULL
   FOR UPDATE;

  PERFORM t.id
    FROM public.treasury t
   WHERE t.branch_id = v_branch
     AND t.custodian_user_id IS NOT NULL
     AND t.deleted_at IS NULL
   ORDER BY t.id
   FOR UPDATE;

  IF EXISTS (
    SELECT 1 FROM public.treasury t
     WHERE t.branch_id = v_branch
       AND t.custodian_user_id IS NOT NULL
       AND t.deleted_at IS NULL
       AND t.is_active
       AND (t.custodian_user_id <> v_mariam.linked_user_id
            OR t.financial_cycle_id <> v_cycle.id)
  ) THEN
    RAISE EXCEPTION 'Refusing activation: another active custodian drawer or an out-of-cycle drawer exists';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.treasury t
     WHERE t.branch_id = v_branch
       AND t.custodian_user_id = v_mariam.linked_user_id
       AND t.deleted_at IS NULL
       AND t.financial_cycle_id <> v_cycle.id
  ) THEN
    RAISE EXCEPTION 'Refusing activation: Mariam has a drawer in another financial cycle';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.treasury_shifts s
     WHERE s.branch_id = v_branch AND s.settled_at IS NULL
  ) THEN
    RAISE EXCEPTION 'Refusing activation: unsettled shift already exists in Blitz';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.treasury_daily_closes dc
     WHERE dc.branch_id = v_branch
       AND dc.business_date >= v_today
  ) THEN
    RAISE EXCEPTION 'Refusing activation: Daily Close already exists for % or later', v_today;
  END IF;

  SELECT count(*) INTO v_drawer_count
    FROM public.treasury t
   WHERE t.branch_id = v_branch
     AND t.financial_cycle_id = v_cycle.id
     AND t.custodian_user_id = v_mariam.linked_user_id
     AND t.deleted_at IS NULL;
  IF v_drawer_count > 1 THEN
    RAISE EXCEPTION 'Refusing activation: multiple Mariam drawers exist in the covering cycle; pilot scope is ambiguous';
  END IF;
  SELECT t.* INTO v_drawer
    FROM public.treasury t
   WHERE t.branch_id = v_branch
     AND t.financial_cycle_id = v_cycle.id
     AND t.custodian_user_id = v_mariam.linked_user_id
     AND t.deleted_at IS NULL
   FOR UPDATE;
  v_drawer_exists := FOUND;
  IF v_drawer_exists THEN
    IF v_drawer.account_kind <> 'cash'
       OR v_drawer.parent_treasury_id IS DISTINCT FROM v_safe.id
       OR v_drawer.is_default
       OR v_drawer.current_balance <> 0
       OR v_drawer.non_cash_balance <> 0 THEN
      RAISE EXCEPTION 'Refusing activation: existing Mariam drawer is malformed, outside the Clinic Safe, or non-zero';
    END IF;
    v_drawer_id := v_drawer.id;
  ELSE
    v_drawer_id := gen_random_uuid();
  END IF;

  PERFORM r.id
    FROM public.treasury_payment_routes r
   WHERE r.branch_id = v_branch
   ORDER BY r.id
   FOR UPDATE;
  SELECT r.* INTO v_route
    FROM public.treasury_payment_routes r
   WHERE r.branch_id = v_branch
     AND r.financial_cycle_id = v_cycle.id
     AND r.payment_method = 'cash'::public.payment_method
   FOR UPDATE;
  v_route_exists := FOUND;
  IF v_route_exists THEN
    v_route_id := v_route.id;
  ELSE
    v_route_id := gen_random_uuid();
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.treasury_payment_routes r
     WHERE r.branch_id = v_branch
       AND r.is_active
       AND r.requires_shift
       AND (r.payment_method <> 'cash'::public.payment_method
            OR r.id IS DISTINCT FROM v_route_id)
  ) THEN
    RAISE EXCEPTION 'Refusing activation: an unexpected active shift-required route exists';
  END IF;

  -- The approval is recorded before the drawer or route is changed. Both the
  -- audit row and the activation commit together, so a failed or rolled-back
  -- activation leaves no false approval behind.
  INSERT INTO public.audit_logs (
    user_id, branch_id, action, entity_type, entity_id, new_values
  ) VALUES (
    NULL, v_branch, 'treasury_cutover_activation', 'treasury_pilot',
    v_drawer_id,
    jsonb_build_object(
      'approval_reference', btrim(v_approval_ref),
      'financial_cycle_id', v_cycle.id,
      'drawer_id', v_drawer_id,
      'safe_treasury_id', v_safe.id,
      'cash_route_id', v_route_id,
      'executed_by_role', current_user,
      'executed_at', statement_timestamp()
    )
  );

  IF v_drawer_exists THEN
    UPDATE public.treasury
       SET is_active = true, updated_at = statement_timestamp()
     WHERE id = v_drawer_id;
  ELSE
    INSERT INTO public.treasury (
      id, branch_id, financial_cycle_id, name_en, name_ar,
      current_balance, non_cash_balance, currency,
      account_kind, is_default, is_active,
      custodian_user_id, parent_treasury_id
    ) VALUES (
      v_drawer_id, v_branch, v_cycle.id, 'Mariam Cash Drawer', 'درج عهدة مريم',
      0, 0, v_safe.currency,
      'cash', false, true,
      v_mariam.linked_user_id, v_safe.id
    );
  END IF;

  IF v_route_exists THEN
    UPDATE public.treasury_payment_routes
       SET requires_shift = true,
           treasury_id = NULL,
           is_active = true,
           updated_at = statement_timestamp()
     WHERE id = v_route_id;
  ELSE
    INSERT INTO public.treasury_payment_routes (
      id, branch_id, financial_cycle_id, payment_method, treasury_id, requires_shift, is_active
    ) VALUES (
      v_route_id, v_branch, v_cycle.id, 'cash'::public.payment_method, NULL, true, true
    );
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.treasury_shifts s
     WHERE s.branch_id = v_branch AND s.settled_at IS NULL
  ) THEN
    RAISE EXCEPTION 'Refusing activation: a shift appeared while activation locks were held';
  END IF;

  RAISE NOTICE 'DRY-RUN/ACTIVATION SUMMARY: cycle=% (%) parent_safe=% mariam_drawer=% cash_route=%',
    v_cycle.id, v_cycle.name_en, v_safe.id, v_drawer_id, v_route_id;
END;
$activate$;

ROLLBACK; -- Change to COMMIT; ONLY after preflight pass + explicit approval.
