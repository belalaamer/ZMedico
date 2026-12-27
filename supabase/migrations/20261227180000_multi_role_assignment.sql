-- Multi-role assignment for User Management.
--
-- user_roles already supports several roles per account (unique(user_id,
-- role)) and every permission check is has_role() existence, so one person
-- can be e.g. manager AND doctor. The old settings_assign_user_role RPC
-- deletes all rows and inserts exactly one, so editing such an account in
-- User Management silently dropped the extra role. This additive RPC takes
-- the full role set instead, with the same guards as the single-role RPC:
-- active session, admin actor, branch scope for plain admins, and
-- system_owner grant/removal restricted to a system_owner (the last
-- system_owner can never be demoted). The single-role RPC stays untouched
-- for its other callers.
CREATE OR REPLACE FUNCTION public.settings_assign_user_roles(
  _target_user_id uuid,
  _new_roles public.app_role[],
  _branch_id uuid DEFAULT NULL::uuid
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_actor        uuid := auth.uid();
  v_prev_roles   public.app_role[];
  v_new_roles    public.app_role[];
  v_prev_branch  uuid;
  v_prev_emp     text;
  v_emp_code     text;
  v_next         bigint;
  v_scope_branch uuid;
  v_owner_count  integer;
BEGIN
  IF current_setting('role', true) IS DISTINCT FROM 'authenticated'
     OR NOT zmedico_security.session_is_active() THEN
    RAISE EXCEPTION 'an active authenticated session is required' USING ERRCODE = '42501';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(20781001, 1);

  IF NOT zmedico_security.session_is_active() THEN
    RAISE EXCEPTION 'an active authenticated session is required' USING ERRCODE = '42501';
  END IF;
  IF v_actor IS NULL OR NOT public.has_role(v_actor, 'admin') THEN
    RAISE EXCEPTION 'not authorized to assign user roles' USING ERRCODE = '42501';
  END IF;

  IF _target_user_id IS NULL THEN
    RAISE EXCEPTION 'target user id is required' USING ERRCODE = '22004';
  END IF;

  SELECT COALESCE(array_agg(DISTINCT r), ARRAY[]::public.app_role[])
    INTO v_new_roles
  FROM unnest(COALESCE(_new_roles, ARRAY[]::public.app_role[])) AS r
  WHERE r IS NOT NULL;

  SELECT COALESCE(array_agg(ur.role ORDER BY ur.role::text), ARRAY[]::public.app_role[])
    INTO v_prev_roles
  FROM public.user_roles ur
  WHERE ur.user_id = _target_user_id;

  IF 'system_owner'::public.app_role = ANY (v_prev_roles)
     AND NOT public.has_role(v_actor, 'system_owner') THEN
    RAISE EXCEPTION 'only the System Owner may modify another System Owner'
      USING ERRCODE = '42501';
  END IF;

  IF 'system_owner'::public.app_role = ANY (v_prev_roles)
     AND NOT ('system_owner'::public.app_role = ANY (v_new_roles)) THEN
    SELECT count(*)::integer INTO v_owner_count
    FROM public.user_roles
    WHERE role = 'system_owner'::public.app_role;

    IF v_owner_count <= 1 THEN
      RAISE EXCEPTION 'the last System Owner cannot be demoted or cleared'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  SELECT sb.branch_id INTO v_prev_branch
  FROM public.staff_branches sb
  WHERE sb.user_id = _target_user_id
  LIMIT 1;

  SELECT sp.employee_id INTO v_prev_emp
  FROM public.staff_profiles sp
  WHERE sp.id = _target_user_id OR sp.linked_user_id = _target_user_id
  LIMIT 1;

  v_scope_branch := COALESCE(_branch_id, v_prev_branch);

  IF EXISTS (
       SELECT 1 FROM unnest(v_new_roles) AS r
       WHERE r <> 'system_owner'::public.app_role
     )
     AND v_scope_branch IS NULL THEN
    RAISE EXCEPTION 'a branch is required to assign these roles: pass _branch_id or link the user to a branch first'
      USING ERRCODE = '23514';
  END IF;

  IF public.has_role(v_actor, 'system_owner') THEN
    NULL;
  ELSE
    IF 'system_owner'::public.app_role = ANY (v_new_roles) THEN
      RAISE EXCEPTION 'only the System Owner may grant the system_owner role'
        USING ERRCODE = '42501';
    END IF;

    IF v_scope_branch IS NULL OR NOT public.user_has_branch_access(v_scope_branch) THEN
      RAISE EXCEPTION 'target branch is outside the caller scope'
        USING ERRCODE = '42501';
    END IF;

    IF NOT EXISTS (
      SELECT 1
      FROM public.staff_branches
      WHERE user_id = _target_user_id
        AND branch_id = v_scope_branch
    ) THEN
      RAISE EXCEPTION 'target user is not assigned to the caller branch'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  DELETE FROM public.user_roles
  WHERE user_id = _target_user_id;

  INSERT INTO public.user_roles (user_id, role)
  SELECT _target_user_id, r FROM unnest(v_new_roles) AS r;

  IF _branch_id IS NOT NULL THEN
    v_emp_code := v_prev_emp;

    IF v_emp_code IS NULL THEN
      INSERT INTO public.employee_id_counter (id, last_value)
      VALUES (1, 1)
      ON CONFLICT (id) DO UPDATE
        SET last_value = public.employee_id_counter.last_value + 1
      RETURNING last_value INTO v_next;

      v_emp_code := 'EMP-' || lpad(v_next::text, 4, '0');
    END IF;

    INSERT INTO public.staff_profiles (id, branch_id, employee_id)
    VALUES (_target_user_id, _branch_id, v_emp_code)
    ON CONFLICT (id) DO UPDATE
      SET branch_id = EXCLUDED.branch_id,
          employee_id = COALESCE(public.staff_profiles.employee_id, EXCLUDED.employee_id);
  END IF;

  INSERT INTO public.audit_logs (
    user_id, branch_id, action, entity_type, entity_id, old_values, new_values
  ) VALUES (
    v_actor,
    COALESCE(_branch_id, v_prev_branch),
    CASE
      WHEN cardinality(v_new_roles) = 0 THEN 'user_role_cleared'
      WHEN cardinality(v_prev_roles) = 0 THEN 'user_role_assigned'
      WHEN v_prev_roles IS DISTINCT FROM v_new_roles THEN 'user_role_changed'
      ELSE 'user_role_reaffirmed'
    END,
    'user_role_assignment',
    _target_user_id,
    jsonb_build_object(
      'roles', COALESCE((SELECT jsonb_agg(r::text) FROM unnest(v_prev_roles) AS r), '[]'::jsonb),
      'branch_id', v_prev_branch,
      'employee_id', v_prev_emp
    ),
    jsonb_build_object(
      'roles', COALESCE((SELECT jsonb_agg(r::text) FROM unnest(v_new_roles) AS r), '[]'::jsonb),
      'branch_id', COALESCE(_branch_id, v_prev_branch),
      'employee_id', COALESCE(
        (SELECT employee_id FROM public.staff_profiles WHERE id = _target_user_id),
        v_prev_emp
      )
    )
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.settings_assign_user_roles(uuid, public.app_role[], uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.settings_assign_user_roles(uuid, public.app_role[], uuid) TO authenticated, service_role;
