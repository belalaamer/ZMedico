-- Patient portal file uploads (scans/images/PDF): additive columns, narrow
-- SECURITY DEFINER RPCs, patient-scoped storage policies, staff notification.
ALTER TABLE public.patient_documents
  ADD COLUMN IF NOT EXISTS uploaded_via text NOT NULL DEFAULT 'staff'
    CHECK (uploaded_via IN ('staff','patient_portal')),
  ADD COLUMN IF NOT EXISTS review_status text NOT NULL DEFAULT 'reviewed'
    CHECK (review_status IN ('pending','reviewed')),
  ADD COLUMN IF NOT EXISTS consent_at timestamptz,
  ADD COLUMN IF NOT EXISTS reviewed_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS reviewed_at timestamptz;

CREATE INDEX IF NOT EXISTS idx_docs_pending_review
  ON public.patient_documents(review_status, created_at DESC)
  WHERE review_status = 'pending';

-- Storage: a portal patient may insert/read only under their own patient folder.
CREATE OR REPLACE FUNCTION public.storage_patient_portal_own_path(_name text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.patient_portal_accounts a
    WHERE a.auth_user_id = auth.uid() AND a.portal_enabled AND a.status = 'active'
      AND split_part(_name, '/', 1) = a.patient_id::text
  )
$$;
REVOKE EXECUTE ON FUNCTION public.storage_patient_portal_own_path(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.storage_patient_portal_own_path(text) TO authenticated, service_role;

DROP POLICY IF EXISTS patient_docs_portal_insert ON storage.objects;
CREATE POLICY patient_docs_portal_insert ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'patient-docs' AND public.storage_patient_portal_own_path(name));
DROP POLICY IF EXISTS patient_docs_portal_read ON storage.objects;
CREATE POLICY patient_docs_portal_read ON storage.objects
  FOR SELECT TO authenticated
  USING (bucket_id = 'patient-docs' AND public.storage_patient_portal_own_path(name));

-- List own uploads (portal surface only; no direct table policy for patients).
CREATE OR REPLACE FUNCTION public.patient_portal_documents()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE v_patient uuid;
BEGIN
  SELECT patient_id INTO v_patient FROM public.patient_portal_accounts
  WHERE auth_user_id = auth.uid() AND portal_enabled AND status = 'active' AND activated_at IS NOT NULL;
  IF v_patient IS NULL THEN RETURN '[]'::jsonb; END IF;
  RETURN COALESCE((SELECT jsonb_agg(row_to_json(d) ORDER BY d.created_at DESC) FROM (
    SELECT id, document_type, title_ar, title_en, file_name, file_size, file_url,
           uploaded_via, review_status, created_at
    FROM public.patient_documents WHERE patient_id = v_patient
  ) d), '[]'::jsonb);
END $$;
REVOKE EXECUTE ON FUNCTION public.patient_portal_documents() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.patient_portal_documents() TO authenticated, service_role;

-- Register an uploaded object: validates ownership, type, size and consent,
-- inserts the document as pending review and notifies branch staff.
CREATE OR REPLACE FUNCTION public.patient_portal_register_upload(
  p_path text, p_file_name text, p_file_size bigint, p_document_type text, p_consent boolean
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_acct public.patient_portal_accounts%ROWTYPE;
  v_doc public.patient_documents%ROWTYPE;
  v_name_ar text; v_name_en text;
BEGIN
  IF p_consent IS NOT TRUE THEN RAISE EXCEPTION 'consent_required'; END IF;
  SELECT * INTO v_acct FROM public.patient_portal_accounts
  WHERE auth_user_id = auth.uid() AND portal_enabled AND status = 'active' AND activated_at IS NOT NULL;
  IF v_acct.id IS NULL THEN RAISE EXCEPTION 'portal_account_inactive'; END IF;
  IF split_part(p_path, '/', 1) <> v_acct.patient_id::text OR p_path LIKE '%..%' THEN
    RAISE EXCEPTION 'invalid_path';
  END IF;
  IF p_file_size IS NULL OR p_file_size <= 0 OR p_file_size > 20971520 THEN
    RAISE EXCEPTION 'invalid_size';
  END IF;
  IF p_document_type NOT IN ('lab_result','xray','mri','ct_scan','report','other') THEN
    RAISE EXCEPTION 'invalid_type';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM storage.objects WHERE bucket_id = 'patient-docs' AND name = p_path) THEN
    RAISE EXCEPTION 'object_not_found';
  END IF;
  INSERT INTO public.patient_documents
    (patient_id, document_type, title_ar, title_en, file_url, file_name, file_size,
     uploaded_by, uploaded_via, review_status, consent_at)
  VALUES (v_acct.patient_id, p_document_type::public.document_type,
          left(p_file_name, 200), left(p_file_name, 200), p_path,
          left(p_file_name, 200), p_file_size, NULL, 'patient_portal', 'pending', now())
  RETURNING * INTO v_doc;

  SELECT COALESCE(NULLIF(trim(concat_ws(' ', first_name_ar, last_name_ar)), ''), 'مريض'),
         COALESCE(NULLIF(trim(concat_ws(' ', first_name_en, last_name_en)), ''), 'patient')
    INTO v_name_ar, v_name_en FROM public.patients WHERE id = v_acct.patient_id;

  INSERT INTO public.notifications
    (user_id, title_ar, title_en, message_ar, message_en, type, related_entity_type, related_entity_id)
  SELECT DISTINCT ur.user_id,
    'ملف جديد من بوابة المريض', 'New file from patient portal',
    'رفع المريض ' || v_name_ar || ' ملفًا جديدًا بانتظار المراجعة',
    'Patient ' || v_name_en || ' uploaded a new file awaiting review',
    'system'::public.notification_type, 'patient_document', v_doc.id
  FROM public.user_roles ur
  WHERE ur.role IN ('admin'::public.app_role, 'manager'::public.app_role,
                    'doctor'::public.app_role, 'receptionist'::public.app_role)
    AND EXISTS (SELECT 1 FROM public.staff_branches sb
                WHERE sb.user_id = ur.user_id AND sb.branch_id = v_acct.branch_id);

  RETURN jsonb_build_object('id', v_doc.id, 'review_status', v_doc.review_status);
END $$;
REVOKE EXECUTE ON FUNCTION public.patient_portal_register_upload(text,text,bigint,text,boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.patient_portal_register_upload(text,text,bigint,text,boolean) TO authenticated, service_role;
