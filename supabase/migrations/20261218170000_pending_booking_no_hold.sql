-- Pending public-booking requests optionally do NOT hold the slot.
--
-- Flag: appointment_settings.pending_booking_holds_slot, default true =
-- today's behaviour (pending reserves capacity until it expires after
-- booking_request_hold_minutes). A branch that sets it false gets:
--   * pending requests consume no doctor/room/branch capacity, so the slot
--     stays visible and bookable by everyone else (anti-spam: fake requests
--     cannot lock the schedule);
--   * pending requests never auto-expire (booking_request_expires_at NULL),
--     so a night-time request survives until reception reviews it;
--   * capacity is consumed only when reception confirms; confirm re-checks
--     capacity against confirmed appointments, so the first confirmation
--     wins and a later overlapping confirmation gets slot_unavailable.
-- Additive only: one new settings column (default keeps current behaviour)
-- plus CREATE OR REPLACE of the existing booking functions with the flag
-- threaded through. No data is rewritten.

ALTER TABLE public.appointment_settings
  ADD COLUMN IF NOT EXISTS pending_booking_holds_slot boolean NOT NULL DEFAULT true;

COMMENT ON COLUMN public.appointment_settings.pending_booking_holds_slot IS
  'true (default): pending public booking requests reserve capacity until expiry. false: pending requests hold nothing and never auto-expire; capacity is consumed only on staff confirmation.';

CREATE OR REPLACE FUNCTION public.public_booking_slots_for_tenant(p_tenant_id uuid, p_branch_id uuid, p_service_id uuid, p_date date, p_doctor_id uuid DEFAULT NULL::uuid)
 RETURNS TABLE(slot_start timestamp with time zone, slot_end timestamp with time zone, available boolean)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_settings public.appointment_settings%ROWTYPE;
  v_branch public.branches%ROWTYPE;
  v_duration integer;
  v_service_name text;
  v_service_kind text := 'service';
  v_start timestamp;
  v_end timestamp;
  v_slot timestamp;
  v_slot_end timestamptz;
  v_count integer;
  v_resource_count integer;
  v_resource public.booking_resources%ROWTYPE;
  v_has_doctor_assignments boolean := false;
  v_doctor_available boolean;
  v_resource_available boolean;
BEGIN
  SELECT * INTO v_branch
  FROM public.branches
  WHERE id = p_branch_id AND tenant_id = p_tenant_id AND is_active = true;
  IF NOT FOUND OR NOT public.tenant_has_active_subscription(p_tenant_id) THEN RETURN; END IF;

  SELECT * INTO v_settings
  FROM public.appointment_settings
  WHERE branch_id = p_branch_id
  LIMIT 1;

  IF COALESCE(v_settings.allow_online_booking, true) = false THEN RETURN; END IF;
  IF p_date < (now() AT TIME ZONE 'Africa/Cairo')::date
     OR p_date > (now() AT TIME ZONE 'Africa/Cairo')::date + COALESCE(v_settings.max_future_booking_days, 30) THEN RETURN; END IF;
  IF NOT (EXTRACT(DOW FROM p_date)::integer = ANY(COALESCE(v_branch.working_days, ARRAY[0,1,2,3,4,5,6]))) THEN RETURN; END IF;

  SELECT s.default_duration_minutes, s.name_en
    INTO v_duration, v_service_name
  FROM public.services s
  WHERE s.id = p_service_id
    AND s.tenant_id = p_tenant_id
    AND s.is_active = true
    AND s.deleted_at IS NULL
    AND s.available_online = true
  LIMIT 1;

  IF v_service_name IS NULL THEN RETURN; END IF;

  IF p_doctor_id IS NOT NULL
     AND NOT public.doctor_service_assignment_allowed(p_doctor_id, p_branch_id, p_service_id, v_service_kind) THEN
    RETURN;
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM public.doctor_service_assignments dsa
    WHERE dsa.branch_id = p_branch_id
      AND dsa.service_id = p_service_id
      AND dsa.service_kind = v_service_kind
  ) INTO v_has_doctor_assignments;

  SELECT count(*)::integer INTO v_resource_count
  FROM public.booking_resources r
  WHERE r.branch_id = p_branch_id AND r.is_active = true;

  v_duration := GREATEST(COALESCE(v_duration, COALESCE(v_settings.slot_duration_minutes, 30)), 5);
  v_start := p_date + COALESCE(v_branch.working_hours_start, '09:00'::time);
  v_end := p_date + COALESCE(v_branch.working_hours_end, '21:00'::time);

  -- The step is the selected service duration, not the branch default slot
  -- duration. This prevents a 45-minute branch setting from forcing every
  -- service to appear at 45-minute increments.
  FOR v_slot IN
    SELECT gs
    FROM generate_series(
      v_start,
      v_end - make_interval(mins => v_duration),
      make_interval(mins => v_duration + GREATEST(COALESCE(v_settings.buffer_minutes, 0), 0))
    ) gs
  LOOP
    slot_start := v_slot AT TIME ZONE 'Africa/Cairo';
    v_slot_end := slot_start + make_interval(mins => v_duration);
    slot_end := v_slot_end;

    v_doctor_available := true;
    IF p_doctor_id IS NOT NULL THEN
      SELECT count(*)::integer INTO v_count
      FROM public.appointments a
      WHERE a.branch_id = p_branch_id
        AND a.doctor_id = p_doctor_id
        AND a.deleted_at IS NULL
        AND a.status::text NOT IN ('cancelled', 'no_show')
        AND (a.booking_request_status <> 'pending' OR (COALESCE(v_settings.pending_booking_holds_slot, true) AND (a.booking_request_expires_at IS NULL OR a.booking_request_expires_at > now())))
        AND a.scheduled_at < v_slot_end
        AND a.scheduled_at + make_interval(mins => COALESCE(a.duration_minutes, 30)) > slot_start;
      v_doctor_available := v_count = 0;
    ELSIF v_has_doctor_assignments THEN
      -- Any available doctor means any doctor explicitly assigned to this
      -- service, not an unassigned doctor from the whole branch.
      SELECT EXISTS (
        SELECT 1
        FROM public.doctor_service_assignments dsa
        JOIN public.staff_branches sb ON sb.user_id = dsa.doctor_id AND sb.branch_id = p_branch_id
        JOIN public.user_roles ur ON ur.user_id = dsa.doctor_id AND ur.role = 'doctor'::public.app_role
        WHERE dsa.branch_id = p_branch_id
          AND dsa.service_id = p_service_id
          AND dsa.service_kind = v_service_kind
          AND NOT EXISTS (
            SELECT 1
            FROM public.appointments a
            WHERE a.branch_id = p_branch_id
              AND a.doctor_id = dsa.doctor_id
              AND a.deleted_at IS NULL
              AND a.status::text NOT IN ('cancelled', 'no_show')
              AND (a.booking_request_status <> 'pending' OR (COALESCE(v_settings.pending_booking_holds_slot, true) AND (a.booking_request_expires_at IS NULL OR a.booking_request_expires_at > now())))
              AND a.scheduled_at < v_slot_end
              AND a.scheduled_at + make_interval(mins => COALESCE(a.duration_minutes, 30)) > slot_start
          )
      ) INTO v_doctor_available;
    END IF;

    v_resource_available := true;
    IF v_resource_count > 0 THEN
      v_resource_available := false;
      FOR v_resource IN
        SELECT r.*
        FROM public.booking_resources r
        WHERE r.branch_id = p_branch_id
          AND r.is_active = true
          AND public.booking_resource_is_eligible(r.id, p_service_id, v_service_kind)
        ORDER BY r.display_order, r.name_en, r.id
      LOOP
        SELECT count(*)::integer INTO v_count
        FROM public.appointments a
        WHERE a.branch_id = p_branch_id
          AND (a.resource_id = v_resource.id OR (a.resource_id IS NULL AND lower(trim(COALESCE(a.room, ''))) IN (lower(v_resource.name_en), lower(v_resource.name_ar))))
          AND a.deleted_at IS NULL
          AND a.status::text NOT IN ('cancelled', 'no_show')
          AND (a.booking_request_status <> 'pending' OR (COALESCE(v_settings.pending_booking_holds_slot, true) AND (a.booking_request_expires_at IS NULL OR a.booking_request_expires_at > now())))
          AND a.scheduled_at < v_slot_end
          AND a.scheduled_at + make_interval(mins => COALESCE(a.duration_minutes, 30)) > slot_start;
        IF v_count < v_resource.capacity THEN
          v_resource_available := true;
          EXIT;
        END IF;
      END LOOP;
    END IF;

    IF v_resource_count > 0 THEN
      available := v_doctor_available
        AND v_resource_available
        AND slot_start >= now() + make_interval(hours => COALESCE(v_settings.min_advance_booking_hours, 1));
    ELSIF v_has_doctor_assignments OR p_doctor_id IS NOT NULL THEN
      available := v_doctor_available
        AND slot_start >= now() + make_interval(hours => COALESCE(v_settings.min_advance_booking_hours, 1));
    ELSE
      SELECT count(*)::integer INTO v_count
      FROM public.appointments a
      WHERE a.branch_id = p_branch_id
        AND a.deleted_at IS NULL
        AND a.status::text NOT IN ('cancelled', 'no_show')
        AND (a.booking_request_status <> 'pending' OR (COALESCE(v_settings.pending_booking_holds_slot, true) AND (a.booking_request_expires_at IS NULL OR a.booking_request_expires_at > now())))
        AND a.scheduled_at < v_slot_end
        AND a.scheduled_at + make_interval(mins => COALESCE(a.duration_minutes, 30)) > slot_start;
      available := slot_start >= now() + make_interval(hours => COALESCE(v_settings.min_advance_booking_hours, 1))
        AND v_count < COALESCE(v_settings.max_appointments_per_slot, 1);
    END IF;
    RETURN NEXT;
  END LOOP;
END;
$function$;

CREATE OR REPLACE FUNCTION public._create_booking_for_patient(p_tenant_id uuid, p_branch_id uuid, p_service_id uuid, p_slot_start timestamp with time zone, p_patient_id uuid, p_doctor_id uuid DEFAULT NULL::uuid, p_complaint text DEFAULT NULL::text, p_source text DEFAULT 'public_booking'::text, p_metadata jsonb DEFAULT '{}'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_branch public.branches%ROWTYPE;
  v_settings public.appointment_settings%ROWTYPE;
  v_appointment_id uuid;
  v_status public.appointment_status;
  v_booking_request_status text;
  v_booking_request_expires_at timestamptz;
  v_duration integer;
  v_service_name text;
  v_service_name_ar text;
  v_service_kind text := 'service';
  v_effective_doctor_id uuid := p_doctor_id;
  v_has_doctor_assignments boolean := false;
  v_reference text;
  v_resource public.booking_resources%ROWTYPE;
  v_resource_count integer;
  v_count integer;
  v_candidate_doctor_id uuid;
BEGIN
  IF NOT public.tenant_has_active_subscription(p_tenant_id) THEN RAISE EXCEPTION 'tenant_subscription_inactive'; END IF;

  SELECT * INTO v_branch
  FROM public.branches
  WHERE id = p_branch_id AND tenant_id = p_tenant_id AND is_active = true;
  IF NOT FOUND THEN RAISE EXCEPTION 'branch_unavailable'; END IF;

  SELECT * INTO v_settings FROM public.appointment_settings WHERE branch_id = p_branch_id LIMIT 1;
  IF COALESCE(v_settings.allow_online_booking, true) = false THEN RAISE EXCEPTION 'online_booking_disabled'; END IF;

  SELECT s.default_duration_minutes, s.name_en, s.name_ar
    INTO v_duration, v_service_name, v_service_name_ar
  FROM public.services s
  WHERE s.id = p_service_id AND s.tenant_id = p_tenant_id AND s.is_active = true AND s.deleted_at IS NULL AND s.available_online = true
  LIMIT 1;
  IF v_service_name IS NULL THEN RAISE EXCEPTION 'service_unavailable'; END IF;
  v_duration := GREATEST(COALESCE(v_duration, COALESCE(v_settings.slot_duration_minutes, 30)), 5);

  IF p_doctor_id IS NOT NULL AND NOT public.doctor_service_assignment_allowed(p_doctor_id, p_branch_id, p_service_id, v_service_kind) THEN
    RAISE EXCEPTION 'doctor_unavailable';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(p_branch_id::text || ':' || p_slot_start::text || ':' || p_service_id::text, 0));

  SELECT EXISTS (
    SELECT 1 FROM public.doctor_service_assignments dsa
    WHERE dsa.branch_id = p_branch_id AND dsa.service_id = p_service_id AND dsa.service_kind = v_service_kind
  ) INTO v_has_doctor_assignments;

  IF p_doctor_id IS NULL AND v_has_doctor_assignments THEN
    FOR v_candidate_doctor_id IN
      SELECT dsa.doctor_id
      FROM public.doctor_service_assignments dsa
      JOIN public.staff_branches sb ON sb.user_id = dsa.doctor_id AND sb.branch_id = p_branch_id
      JOIN public.user_roles ur ON ur.user_id = dsa.doctor_id AND ur.role = 'doctor'::public.app_role
      WHERE dsa.branch_id = p_branch_id AND dsa.service_id = p_service_id AND dsa.service_kind = v_service_kind
      ORDER BY dsa.doctor_id
    LOOP
      IF EXISTS (
        SELECT 1 FROM public.public_booking_slots_for_tenant(
          p_tenant_id, p_branch_id, p_service_id, (p_slot_start AT TIME ZONE 'Africa/Cairo')::date, v_candidate_doctor_id
        ) WHERE slot_start = p_slot_start AND available = true
      ) THEN
        v_effective_doctor_id := v_candidate_doctor_id;
        EXIT;
      END IF;
    END LOOP;
    IF v_effective_doctor_id IS NULL THEN RAISE EXCEPTION 'slot_unavailable'; END IF;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.public_booking_slots_for_tenant(
      p_tenant_id, p_branch_id, p_service_id, (p_slot_start AT TIME ZONE 'Africa/Cairo')::date, v_effective_doctor_id
    ) WHERE slot_start = p_slot_start AND available = true
  ) THEN RAISE EXCEPTION 'slot_unavailable'; END IF;

  SELECT count(*)::integer INTO v_resource_count
  FROM public.booking_resources r WHERE r.branch_id = p_branch_id AND r.is_active = true;
  IF v_resource_count > 0 THEN
    FOR v_resource IN
      SELECT r.* FROM public.booking_resources r
      WHERE r.branch_id = p_branch_id AND r.is_active = true
        AND public.booking_resource_is_eligible(r.id, p_service_id, v_service_kind)
      ORDER BY r.display_order, r.name_en, r.id
    LOOP
      SELECT count(*)::integer INTO v_count
      FROM public.appointments a
      WHERE a.branch_id = p_branch_id
        AND (a.resource_id = v_resource.id OR (a.resource_id IS NULL AND lower(trim(COALESCE(a.room, ''))) IN (lower(v_resource.name_en), lower(v_resource.name_ar))))
        AND a.deleted_at IS NULL
        AND a.status::text NOT IN ('cancelled', 'no_show')
        AND (a.booking_request_status <> 'pending' OR (COALESCE(v_settings.pending_booking_holds_slot, true) AND (a.booking_request_expires_at IS NULL OR a.booking_request_expires_at > now())))
        AND a.scheduled_at < p_slot_start + make_interval(mins => v_duration)
        AND a.scheduled_at + make_interval(mins => COALESCE(a.duration_minutes, 30)) > p_slot_start;
      IF v_count < v_resource.capacity THEN EXIT; END IF;
      v_resource.id := NULL;
    END LOOP;
    IF v_resource.id IS NULL THEN RAISE EXCEPTION 'slot_unavailable'; END IF;
  END IF;

  v_status := CASE WHEN COALESCE(v_settings.require_confirmation, true)
    THEN 'scheduled'::public.appointment_status ELSE 'confirmed'::public.appointment_status END;

  IF v_status = 'scheduled'::public.appointment_status THEN
    v_booking_request_status := 'pending';
    -- No-hold mode: the request never reserves capacity and never
    -- auto-expires; it waits until reception confirms or rejects it.
    v_booking_request_expires_at := CASE
      WHEN COALESCE(v_settings.pending_booking_holds_slot, true)
        THEN now() + make_interval(mins => COALESCE(v_settings.booking_request_hold_minutes, 15))
      ELSE NULL
    END;
  ELSE
    v_booking_request_status := 'not_applicable';
    v_booking_request_expires_at := NULL;
  END IF;

  v_reference := 'BZ-' || to_char(now() AT TIME ZONE 'Africa/Cairo', 'YYYY') || '-' || lpad(nextval('public.public_booking_reference_seq')::text, 6, '0');
  INSERT INTO public.appointments (
    patient_id, doctor_id, branch_id, resource_id, room, scheduled_at, duration_minutes,
    status, procedure, notes, booking_source, public_booking_reference,
    public_booking_created_at, public_booking_metadata,
    booking_request_status, booking_request_expires_at
  ) VALUES (
    p_patient_id, v_effective_doctor_id, p_branch_id, v_resource.id,
    NULLIF(COALESCE(v_resource.name_en, ''), ''), p_slot_start, v_duration, v_status,
    v_service_name, NULLIF(trim(coalesce(p_complaint,'')), ''), NULLIF(trim(coalesce(p_source,'')), ''),
    v_reference, now(), COALESCE(p_metadata, '{}'::jsonb) || jsonb_build_object(
      'resource_name_en', v_resource.name_en, 'resource_name_ar', v_resource.name_ar
    ),
    v_booking_request_status, v_booking_request_expires_at
  ) RETURNING id INTO v_appointment_id;

  RETURN jsonb_build_object(
    'booking_reference', v_reference, 'appointment_id', v_appointment_id, 'patient_id', p_patient_id,
    'scheduled_at', p_slot_start, 'status', v_status, 'service_name_en', v_service_name,
    'service_name_ar', COALESCE(v_service_name_ar, v_service_name),
    'branch_name_en', v_branch.name_en, 'branch_name_ar', v_branch.name_ar,
    'doctor_id', v_effective_doctor_id,
    'resource_name_en', v_resource.name_en, 'resource_name_ar', v_resource.name_ar,
    'booking_request_status', v_booking_request_status
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.confirm_public_booking(p_appointment_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_appt public.appointments%ROWTYPE;
  v_settings public.appointment_settings%ROWTYPE;
  v_conflict boolean := false;
  v_overlap_count integer := 0;
  v_capacity integer := 1;
BEGIN
  SELECT * INTO v_appt
    FROM public.appointments
   WHERE id = p_appointment_id
     AND deleted_at IS NULL
   FOR UPDATE;
  IF NOT FOUND OR v_appt.booking_request_status <> 'pending' THEN
    RAISE EXCEPTION 'booking_request_not_pending';
  END IF;
  IF NOT (
    public.has_role(auth.uid(), 'system_owner'::public.app_role)
    OR (
      public.has_permission(auth.uid(), 'appointments.edit'::text)
      AND public.user_has_branch_access(v_appt.branch_id)
    )
  ) THEN
    RAISE EXCEPTION 'booking_confirmation_forbidden';
  END IF;
  IF v_appt.booking_request_expires_at IS NOT NULL
     AND v_appt.booking_request_expires_at <= now() THEN
    UPDATE public.appointments
       SET status = 'cancelled',
           booking_request_status = 'expired',
           updated_at = now()
     WHERE id = v_appt.id;
    UPDATE public.reminders SET status = 'cancelled'
     WHERE appointment_id = v_appt.id AND status = 'pending';
    RAISE EXCEPTION 'booking_request_expired';
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended(
      v_appt.branch_id::text || ':' || v_appt.scheduled_at::text || ':' ||
      COALESCE(v_appt.service_id::text, ''), 0
    )
  );
  SELECT * INTO v_settings
    FROM public.appointment_settings
   WHERE branch_id = v_appt.branch_id
   LIMIT 1;

  IF v_appt.resource_id IS NOT NULL THEN
    SELECT COALESCE(r.capacity, 1) INTO v_capacity
      FROM public.booking_resources r WHERE r.id = v_appt.resource_id;
    SELECT count(*)::integer INTO v_overlap_count
      FROM public.appointments a
     WHERE a.id <> v_appt.id
       AND a.branch_id = v_appt.branch_id
       AND a.resource_id = v_appt.resource_id
       AND a.deleted_at IS NULL
       AND a.status::text NOT IN ('cancelled', 'no_show')
       AND (
         a.booking_request_status <> 'pending'
         OR (COALESCE(v_settings.pending_booking_holds_slot, true)
             AND (a.booking_request_expires_at IS NULL
                  OR a.booking_request_expires_at > now()))
       )
       AND a.scheduled_at < v_appt.scheduled_at + make_interval(mins => COALESCE(v_appt.duration_minutes, 30))
       AND a.scheduled_at + make_interval(mins => COALESCE(a.duration_minutes, 30)) > v_appt.scheduled_at;
  ELSIF v_appt.doctor_id IS NOT NULL THEN
    v_capacity := 1;
    SELECT count(*)::integer INTO v_overlap_count
      FROM public.appointments a
     WHERE a.id <> v_appt.id
       AND a.branch_id = v_appt.branch_id
       AND a.doctor_id = v_appt.doctor_id
       AND a.deleted_at IS NULL
       AND a.status::text NOT IN ('cancelled', 'no_show')
       AND (
         a.booking_request_status <> 'pending'
         OR (COALESCE(v_settings.pending_booking_holds_slot, true)
             AND (a.booking_request_expires_at IS NULL
                  OR a.booking_request_expires_at > now()))
       )
       AND a.scheduled_at < v_appt.scheduled_at + make_interval(mins => COALESCE(v_appt.duration_minutes, 30))
       AND a.scheduled_at + make_interval(mins => COALESCE(a.duration_minutes, 30)) > v_appt.scheduled_at;
  ELSE
    v_capacity := COALESCE(v_settings.max_appointments_per_slot, 1);
    SELECT count(*)::integer INTO v_overlap_count
      FROM public.appointments a
     WHERE a.id <> v_appt.id
       AND a.branch_id = v_appt.branch_id
       AND a.deleted_at IS NULL
       AND a.status::text NOT IN ('cancelled', 'no_show')
       AND (
         a.booking_request_status <> 'pending'
         OR (COALESCE(v_settings.pending_booking_holds_slot, true)
             AND (a.booking_request_expires_at IS NULL
                  OR a.booking_request_expires_at > now()))
       )
       AND a.scheduled_at < v_appt.scheduled_at + make_interval(mins => COALESCE(v_appt.duration_minutes, 30))
       AND a.scheduled_at + make_interval(mins => COALESCE(a.duration_minutes, 30)) > v_appt.scheduled_at;
  END IF;

  v_conflict := v_overlap_count >= GREATEST(v_capacity, 1);
  IF v_conflict THEN RAISE EXCEPTION 'slot_unavailable'; END IF;

  UPDATE public.appointments
     SET status = 'confirmed',
         booking_request_status = 'confirmed',
         booking_request_expires_at = NULL,
         booking_confirmed_at = now(),
         booking_confirmed_by = auth.uid(),
         updated_at = now()
   WHERE id = v_appt.id;
  PERFORM public.ensure_appointment_reminders(v_appt.id);
  RETURN jsonb_build_object(
    'appointment_id', v_appt.id,
    'booking_request_status', 'confirmed'
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.expire_public_booking_requests(p_branch_id uuid)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_count integer;
BEGIN
  IF auth.uid() IS NULL OR NOT (
    public.has_role(auth.uid(), 'system_owner'::public.app_role)
    OR (
      public.has_permission(auth.uid(), 'appointments.edit'::text)
      AND public.user_has_branch_access(p_branch_id)
    )
  ) THEN
    RAISE EXCEPTION 'booking_request_expiry_forbidden';
  END IF;

  UPDATE public.appointments
     SET status = 'cancelled'::public.appointment_status,
         booking_request_status = 'expired',
         updated_at = now()
   WHERE branch_id = p_branch_id
     AND deleted_at IS NULL
     AND booking_request_status = 'pending'
     AND booking_request_expires_at IS NOT NULL
     AND booking_request_expires_at <= now()
     AND COALESCE((SELECT s.pending_booking_holds_slot
                     FROM public.appointment_settings s
                    WHERE s.branch_id = p_branch_id LIMIT 1), true);
  GET DIAGNOSTICS v_count = ROW_COUNT;

  UPDATE public.reminders r
     SET status = 'cancelled'
   WHERE r.status = 'pending'
     AND r.appointment_id IN (
       SELECT a.id
         FROM public.appointments a
        WHERE a.branch_id = p_branch_id
          AND a.booking_request_status = 'expired'
          AND a.status = 'cancelled'::public.appointment_status
     );
  RETURN v_count;
END;
$$;

CREATE OR REPLACE FUNCTION public.cron_expire_public_booking_requests()
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_branch record;
  v_total integer := 0;
  v_count integer;
BEGIN
  FOR v_branch IN SELECT id FROM public.branches LOOP
    UPDATE public.appointments
       SET status = 'cancelled'::public.appointment_status,
           booking_request_status = 'expired',
           updated_at = now()
     WHERE branch_id = v_branch.id
       AND deleted_at IS NULL
       AND booking_request_status = 'pending'
       AND booking_request_expires_at IS NOT NULL
       AND booking_request_expires_at <= now()
       AND COALESCE((SELECT s.pending_booking_holds_slot
                       FROM public.appointment_settings s
                      WHERE s.branch_id = v_branch.id LIMIT 1), true);
    GET DIAGNOSTICS v_count = ROW_COUNT;
    v_total := v_total + v_count;

    UPDATE public.reminders r
       SET status = 'cancelled'
     WHERE r.status = 'pending'
       AND r.appointment_id IN (
         SELECT a.id
           FROM public.appointments a
          WHERE a.branch_id = v_branch.id
            AND a.booking_request_status = 'expired'
            AND a.status = 'cancelled'::public.appointment_status
       );
  END LOOP;
  RETURN v_total;
END;
$$;

CREATE OR REPLACE FUNCTION public.enforce_booking_resource_capacity()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public AS $$
DECLARE
  v_resource public.booking_resources%ROWTYPE;
  v_count integer;
  v_pending_holds_slot boolean;
BEGIN
  IF NEW.status::text IN ('cancelled', 'no_show') THEN
    RETURN NEW;
  END IF;

  SELECT COALESCE(s.pending_booking_holds_slot, true)
    INTO v_pending_holds_slot
    FROM public.appointment_settings s
   WHERE s.branch_id = NEW.branch_id
   LIMIT 1;
  v_pending_holds_slot := COALESCE(v_pending_holds_slot, true);

  -- No-hold mode: a pending request consumes no room capacity. Capacity is
  -- only consumed when reception confirms it (status leaves pending), and
  -- the first confirmation wins against later ones.
  IF NEW.booking_request_status = 'pending' AND NOT v_pending_holds_slot THEN
    IF NEW.resource_id IS NOT NULL AND NULLIF(trim(NEW.room), '') IS NULL THEN
      SELECT r.name_en INTO NEW.room
        FROM public.booking_resources r
       WHERE r.id = NEW.resource_id AND r.branch_id = NEW.branch_id;
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.resource_id IS NULL AND NULLIF(trim(NEW.room), '') IS NOT NULL THEN
    SELECT r.* INTO v_resource
    FROM public.booking_resources r
    WHERE r.branch_id = NEW.branch_id
      AND r.is_active = true
      AND (lower(r.name_en) = lower(trim(NEW.room)) OR lower(r.name_ar) = lower(trim(NEW.room)))
    ORDER BY r.display_order, r.name_en
    LIMIT 1;
    IF FOUND THEN NEW.resource_id := v_resource.id; END IF;
  END IF;

  IF NEW.resource_id IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT r.* INTO v_resource
  FROM public.booking_resources r
  WHERE r.id = NEW.resource_id AND r.branch_id = NEW.branch_id AND r.is_active = true;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'resource_unavailable';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(v_resource.id::text, 0));

  SELECT count(*)::integer INTO v_count
  FROM public.appointments a
  WHERE a.id <> COALESCE(NEW.id, '00000000-0000-0000-0000-000000000000'::uuid)
    AND a.branch_id = NEW.branch_id
    AND a.deleted_at IS NULL
    AND a.status::text NOT IN ('cancelled','no_show')
    AND (a.booking_request_status <> 'pending'
         OR (v_pending_holds_slot
             AND (a.booking_request_expires_at IS NULL
                  OR a.booking_request_expires_at > now())))
    AND a.scheduled_at < NEW.scheduled_at + make_interval(mins => COALESCE(NEW.duration_minutes, 30))
    AND a.scheduled_at + make_interval(mins => COALESCE(a.duration_minutes, 30)) > NEW.scheduled_at
    AND (
      a.resource_id = NEW.resource_id
      OR (a.resource_id IS NULL AND lower(trim(COALESCE(a.room, ''))) IN (lower(v_resource.name_en), lower(v_resource.name_ar)))
    );

  IF v_count >= v_resource.capacity THEN
    RAISE EXCEPTION 'resource_capacity_exceeded';
  END IF;

  IF NULLIF(trim(NEW.room), '') IS NULL THEN
    NEW.room := v_resource.name_en;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_enforce_booking_resource_capacity ON public.appointments;
CREATE TRIGGER trg_enforce_booking_resource_capacity
BEFORE INSERT OR UPDATE OF resource_id, room, scheduled_at, duration_minutes, status
ON public.appointments
FOR EACH ROW EXECUTE FUNCTION public.enforce_booking_resource_capacity();

REVOKE ALL ON FUNCTION public.enforce_booking_resource_capacity() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.expire_public_booking_requests(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.confirm_public_booking(uuid) TO authenticated;
