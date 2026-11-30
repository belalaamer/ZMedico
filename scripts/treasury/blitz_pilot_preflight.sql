-- Read-only preflight check for Blitz Physio Clinic per-custodian drawer pilot.
-- Safe to run on Production: wrapped strictly in BEGIN READ ONLY; ... ROLLBACK;

BEGIN READ ONLY;

WITH params AS (
  SELECT
    'd0c1a50b-8de3-4a32-9b8f-19ff6309a773'::uuid AS branch_id,
    (statement_timestamp() AT TIME ZONE 'Africa/Cairo')::date AS cairo_today
),
migrations_check AS (
  SELECT
    coalesce(json_agg(version ORDER BY version), '[]'::json) AS applied_versions,
    exists(SELECT 1 FROM supabase_migrations.schema_migrations WHERE version = '20261125120000') AS has_cutover_hardening,
    exists(SELECT 1 FROM supabase_migrations.schema_migrations WHERE version = '20261117125700') AS has_forbidden_gate2
  FROM supabase_migrations.schema_migrations
  WHERE version IN (
    '20261117120000','20261117121000','20261117122000','20261117123000',
    '20261117124000','20261117125500','20261117125600','20261117125700',
    '20261120120000','20261120120500','20261120122000','20261120123000',
    '20261125120000'
  )
),
object_check AS (
  SELECT json_build_object(
    'fn_treasury_collection_mode', to_regprocedure('public.fn_treasury_collection_mode(uuid)')::text,
    'fn_treasury_custodian_has_active_drawer', to_regprocedure('public.fn_treasury_custodian_has_active_drawer(uuid)')::text,
    'fn_treasury_shift_open', to_regprocedure('public.fn_treasury_shift_open(uuid,numeric,text)')::text,
    'fn_treasury_shift_close', to_regprocedure('public.fn_treasury_shift_close(uuid,numeric,uuid,text)')::text,
    'fn_treasury_shift_settle', to_regprocedure('public.fn_treasury_shift_settle(uuid,text)')::text,
    'fn_treasury_payment_collect', to_regprocedure('public.fn_treasury_payment_collect(uuid,uuid,uuid,jsonb,text,uuid,date,uuid,text)')::text,
    'fn_treasury_shift_close_and_settle', to_regprocedure('public.fn_treasury_shift_close_and_settle(uuid,numeric,uuid,text,uuid)')::text,
    'transfer_treasury_funds', to_regprocedure('public.transfer_treasury_funds(uuid,uuid,numeric,uuid,text)')::text,
    'trg_treasury_shift_close_custodian', exists(
      SELECT 1 FROM pg_trigger
      WHERE tgrelid = 'public.treasury_shifts'::regclass
        AND tgname = 'trg_treasury_shift_close_custodian'
        AND NOT tgisinternal
    ),
    'payments_no_direct_drawer_links', exists(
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
    ),
    'collection_mode_fails_closed', position(
      'Active drawer custodian has no active cash shift route'
      IN pg_get_functiondef(to_regprocedure('public.fn_treasury_collection_mode(uuid)'))
    ) > 0,
    'collection_rpc_serializes_activation', position(
      'treasury-cutover:'
      IN pg_get_functiondef(to_regprocedure('public.fn_treasury_payment_collect(uuid,uuid,uuid,jsonb,text,uuid,date,uuid,text)'))
    ) > 0,
    'transfer_blocks_custody_drawers', position(
      'Custody drawer funds may move only through shift settlement'
      IN pg_get_functiondef(to_regprocedure('public.transfer_treasury_funds(uuid,uuid,numeric,uuid,text)'))
    ) > 0,
    'treasury_one_active_drawer_per_custodian', exists(
      SELECT 1 FROM pg_index i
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
    ),
    'treasury_shifts_one_open_per_treasury', exists(
      SELECT 1 FROM pg_index i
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
    ),
    'treasury_shifts_one_unsettled_per_custodian', exists(
      SELECT 1 FROM pg_index i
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
    )
  ) AS objects
),
staff_check AS (
  SELECT
    sp.employee_id,
    sp.status::text AS staff_status,
    sp.branch_id AS primary_branch_id,
    sp.linked_user_id,
    u.email,
    u.invited_at,
    u.confirmed_at,
    u.last_sign_in_at,
    u.deleted_at AS auth_deleted_at,
    (SELECT coalesce(array_agg(ur.role::text ORDER BY ur.role::text), ARRAY[]::text[])
       FROM public.user_roles ur
      WHERE ur.user_id = sp.linked_user_id) AS roles,
    exists(
      SELECT 1 FROM public.staff_branches sb, params p
       WHERE sb.user_id = sp.linked_user_id
         AND sb.branch_id = p.branch_id
    ) AS has_blitz_branch,
    CASE WHEN sp.linked_user_id IS NOT NULL THEN public.has_permission(sp.linked_user_id, 'treasury.shift.use') ELSE false END AS can_shift_use,
    CASE WHEN sp.linked_user_id IS NOT NULL THEN public.has_permission(sp.linked_user_id, 'treasury.shift.settle') ELSE false END AS can_shift_settle,
    CASE WHEN sp.linked_user_id IS NOT NULL THEN public.has_permission(sp.linked_user_id, 'treasury.tx.write') ELSE false END AS has_general_tx_write,
    CASE WHEN sp.linked_user_id IS NOT NULL THEN public.has_permission(sp.linked_user_id, 'invoices.create') ELSE false END AS can_invoices_create
  FROM public.staff_profiles sp
  LEFT JOIN auth.users u ON u.id = sp.linked_user_id
  WHERE sp.employee_id IN ('EMP-0062', 'EMP-0067', 'EMP-0037')
    AND sp.deleted_at IS NULL
),
cycle_check AS (
  SELECT
    fc.id,
    fc.name_en,
    fc.start_date,
    fc.end_date,
    (p.cairo_today BETWEEN fc.start_date AND coalesce(fc.end_date, date '9999-12-31')) AS covers_cairo_today,
    (SELECT count(*) FROM public.treasury t
      WHERE t.branch_id = fc.branch_id
        AND t.financial_cycle_id = fc.id
        AND t.deleted_at IS NULL
        AND t.is_active) AS active_treasury_count,
    (SELECT t.id FROM public.treasury t
      WHERE t.branch_id = fc.branch_id
        AND t.financial_cycle_id = fc.id
        AND t.account_kind = 'cash'
        AND t.is_default
        AND t.is_active
        AND t.deleted_at IS NULL
      LIMIT 1) AS default_cash_safe_id,
    (SELECT count(*) FROM public.treasury t
      WHERE t.branch_id = fc.branch_id
        AND t.financial_cycle_id = fc.id
        AND t.custodian_user_id IS NOT NULL
        AND t.deleted_at IS NULL) AS custodian_drawer_count
  FROM public.financial_cycles fc, params p
  WHERE fc.branch_id = p.branch_id
),
drawer_check AS (
  SELECT t.id, t.account_kind, t.parent_treasury_id, t.is_default,
         t.is_active, t.current_balance, t.non_cash_balance,
         t.financial_cycle_id, cc.default_cash_safe_id
    FROM public.treasury t
    JOIN cycle_check cc ON cc.covers_cairo_today
    JOIN staff_check sc ON sc.employee_id = 'EMP-0062'
   WHERE t.branch_id = (SELECT branch_id FROM params)
     AND t.financial_cycle_id = cc.id
     AND t.custodian_user_id = sc.linked_user_id
     AND t.deleted_at IS NULL
),
route_check AS (
  SELECT coalesce(json_agg(json_build_object(
    'id', r.id,
    'financial_cycle_id', r.financial_cycle_id,
    'payment_method', r.payment_method,
    'treasury_id', r.treasury_id,
    'requires_shift', r.requires_shift,
    'is_active', r.is_active
  )), '[]'::json) AS routes
  FROM public.treasury_payment_routes r, params p
  WHERE r.branch_id = p.branch_id
),
open_shifts_check AS (
  SELECT count(*) AS unsettled_shift_count
  FROM public.treasury_shifts s, params p
  WHERE s.branch_id = p.branch_id
    AND s.settled_at IS NULL
),
daily_close_check AS (
  SELECT max(dc.business_date) AS latest_daily_close_date
  FROM public.treasury_daily_closes dc, params p
  WHERE dc.branch_id = p.branch_id
),
blockers AS (
  SELECT array_remove(ARRAY[
    CASE WHEN NOT mc.has_cutover_hardening THEN 'Missing migration 20261125120000_treasury_cutover_hardening' END,
    CASE WHEN mc.has_forbidden_gate2 THEN 'Forbidden migration 20261117125700 detected' END,
    CASE WHEN EXISTS (
      SELECT 1 FROM jsonb_each(oc.objects::jsonb) entry
       WHERE entry.value = 'null'::jsonb OR entry.value = 'false'::jsonb
    ) THEN 'One or more required treasury functions, triggers, policies, or uniqueness guards are missing' END,
    CASE WHEN (SELECT count(*) FROM staff_check WHERE employee_id = 'EMP-0067') <> 1
      THEN 'Mohamed (EMP-0067) must have exactly one active staff profile' END,
    CASE WHEN coalesce((SELECT (confirmed_at IS NULL OR last_sign_in_at IS NULL OR auth_deleted_at IS NOT NULL) FROM staff_check WHERE employee_id = 'EMP-0067'), true)
      THEN 'Mohamed (EMP-0067) invite not accepted or never signed in' END,
    CASE WHEN coalesce((SELECT NOT (can_shift_use AND can_shift_settle AND NOT has_general_tx_write AND has_blitz_branch AND staff_status = 'active' AND NOT ('admin' = ANY(roles))) FROM staff_check WHERE employee_id = 'EMP-0067'), true)
      THEN 'Mohamed (EMP-0067) permissions, branch access, status, or non-admin role invalid' END,
    CASE WHEN (SELECT count(*) FROM staff_check WHERE employee_id = 'EMP-0062') <> 1
      THEN 'Mariam (EMP-0062) must have exactly one active staff profile' END,
    CASE WHEN coalesce((SELECT (confirmed_at IS NULL OR last_sign_in_at IS NULL OR auth_deleted_at IS NOT NULL OR staff_status <> 'active' OR NOT has_blitz_branch OR NOT can_shift_use OR NOT can_invoices_create OR can_shift_settle) FROM staff_check WHERE employee_id = 'EMP-0062'), true)
      THEN 'Mariam (EMP-0062) auth, first sign-in, status, branch access, or permissions invalid' END,
    CASE WHEN (SELECT count(*) FROM staff_check WHERE employee_id = 'EMP-0037') <> 1
      THEN 'EMP-0037 must have exactly one staff profile' END,
    CASE WHEN coalesce((SELECT staff_status <> 'suspended' FROM staff_check WHERE employee_id = 'EMP-0037'), false)
      THEN 'EMP-0037 is not suspended' END,
    CASE WHEN (SELECT count(*) FROM cycle_check WHERE covers_cairo_today AND default_cash_safe_id IS NOT NULL) <> 1
      THEN 'No single active financial cycle with default Clinic Safe covers cairo_today' END,
    CASE WHEN EXISTS (
      SELECT 1 FROM cycle_check cc, params p
       WHERE cc.covers_cairo_today
         AND (cc.end_date - p.cairo_today) < 2
    ) THEN 'Financial cycle ends in fewer than two Cairo days; complete the pilot before rollover or use an approved carry-forward plan' END,
    CASE WHEN EXISTS (
      SELECT 1 FROM public.treasury t, params p, staff_check sc
       WHERE sc.employee_id = 'EMP-0062'
         AND t.branch_id = p.branch_id
         AND t.custodian_user_id IS NOT NULL
         AND t.deleted_at IS NULL
         AND t.is_active
         AND t.custodian_user_id IS DISTINCT FROM sc.linked_user_id
    ) THEN 'Another active custodian drawer exists in Blitz; pilot isolation is not proven' END,
    CASE WHEN EXISTS (
      SELECT 1 FROM public.treasury t, params p, staff_check sc, cycle_check cc
       WHERE sc.employee_id = 'EMP-0062'
         AND cc.covers_cairo_today
         AND t.branch_id = p.branch_id
         AND t.custodian_user_id = sc.linked_user_id
         AND t.deleted_at IS NULL
         AND t.financial_cycle_id IS DISTINCT FROM cc.id
    ) THEN 'Mariam has a drawer in another financial cycle; resolve it before activation' END,
    CASE WHEN EXISTS (
      SELECT 1 FROM drawer_check
       WHERE account_kind <> 'cash'
          OR parent_treasury_id IS DISTINCT FROM default_cash_safe_id
          OR is_default
          OR current_balance <> 0
          OR non_cash_balance <> 0
    ) THEN 'Existing Mariam drawer is malformed, outside the Clinic Safe, or carries a non-zero balance' END,
    CASE WHEN (SELECT count(*) FROM drawer_check) > 1
      THEN 'Multiple Mariam drawers exist in the covering cycle; pilot scope is ambiguous' END,
    CASE WHEN EXISTS (
      SELECT 1 FROM public.treasury_payment_routes r, params p
       WHERE r.branch_id = p.branch_id
         AND r.requires_shift
         AND r.is_active
         AND r.payment_method = 'cash'::public.payment_method
         AND (
           (SELECT count(*) FROM public.treasury_payment_routes r2
             WHERE r2.branch_id = p.branch_id
               AND r2.requires_shift
               AND r2.is_active
               AND r2.payment_method = 'cash'::public.payment_method) > 1
           OR NOT EXISTS (
             SELECT 1 FROM cycle_check cc
              WHERE cc.covers_cairo_today
                AND cc.id = r.financial_cycle_id
           )
         )
    ) THEN 'Active cash shift routes are duplicated or outside the covering financial cycle' END,
    CASE WHEN EXISTS (
      SELECT 1 FROM public.treasury_payment_routes r, params p
       WHERE r.branch_id = p.branch_id
         AND r.requires_shift
         AND r.is_active
         AND r.payment_method <> 'cash'::public.payment_method
    ) THEN 'An active non-cash route requires a shift; pilot routes must be cash only' END,
    CASE WHEN (SELECT unsettled_shift_count FROM open_shifts_check) > 0
      THEN 'Existing unsettled treasury shift found in Blitz' END,
    CASE WHEN (SELECT latest_daily_close_date FROM daily_close_check) >= (SELECT cairo_today FROM params)
      THEN 'A daily close already exists for or after cairo_today' END
  ], NULL) AS reasons
  FROM migrations_check mc, object_check oc
)
SELECT json_build_object(
  'cairo_today', (SELECT cairo_today FROM params),
  'migrations', (SELECT row_to_json(mc) FROM migrations_check mc),
  'objects', (SELECT objects FROM object_check),
  'drawers', (SELECT coalesce(json_agg(row_to_json(dc) ORDER BY dc.id), '[]'::json) FROM drawer_check dc),
  'staff', (SELECT coalesce(json_agg(row_to_json(sc) ORDER BY sc.employee_id), '[]'::json) FROM staff_check sc),
  'cycles', (SELECT coalesce(json_agg(row_to_json(cc) ORDER BY cc.start_date), '[]'::json) FROM cycle_check cc),
  'routes', (SELECT routes FROM route_check),
  'unsettled_shift_count', (SELECT unsettled_shift_count FROM open_shifts_check),
  'latest_daily_close_date', (SELECT latest_daily_close_date FROM daily_close_check),
  'blocking_reasons', (SELECT reasons FROM blockers),
  'pilot_ready_for_activation', (SELECT cardinality(reasons) = 0 FROM blockers)
) AS preflight_report;

ROLLBACK;
