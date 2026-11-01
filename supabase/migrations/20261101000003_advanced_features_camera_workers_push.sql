-- ============================================================================
-- CleanVillage - Advanced Features Additive Migration
-- Migration: 20261101000003_advanced_features_camera_workers_push.sql
-- ============================================================================
-- Preserves all existing tables, records, foreign keys, RLS policies, and
-- Green Points / notification workflows. Adds support for:
-- 1. Live Camera Photography & GPS Geotagging metadata (`photo_capture_metadata`
--    + additive columns on `public.complaints`).
-- 2. Dual Worker Account Creation & Approval System (`worker_registration_requests`
--    + additive worker columns on `public.profiles`).
-- 3. Admin Worker Availability Dashboard & Heartbeat tracking.
-- 4. Cleaning Tasks & Instant Worker Assignment Notifications (`public.cleaning_tasks`).
-- 5. Web Push Subscriptions (`public.push_subscriptions`) & expanded notification types.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. ADDITIVE COLUMNS ON public.profiles FOR WORKER ACCOUNTS & AVAILABILITY
-- ----------------------------------------------------------------------------
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS worker_code TEXT UNIQUE,
  ADD COLUMN IF NOT EXISTS assigned_team TEXT DEFAULT '',
  ADD COLUMN IF NOT EXISTS assigned_area TEXT DEFAULT '',
  ADD COLUMN IF NOT EXISTS worker_approval_status TEXT NOT NULL DEFAULT 'not_applicable'
    CHECK (worker_approval_status IN ('not_applicable', 'pending', 'approved', 'rejected', 'deactivated')),
  ADD COLUMN IF NOT EXISTS worker_rejection_reason TEXT DEFAULT '',
  ADD COLUMN IF NOT EXISTS account_active BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS duty_status TEXT NOT NULL DEFAULT 'off_duty'
    CHECK (duty_status IN ('on_duty', 'working', 'off_duty')),
  ADD COLUMN IF NOT EXISTS last_active_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS last_heartbeat_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS active_assignments_count INTEGER NOT NULL DEFAULT 0 CHECK (active_assignments_count >= 0);

CREATE INDEX IF NOT EXISTS idx_profiles_worker_approval
  ON public.profiles(role, worker_approval_status, duty_status);

-- ----------------------------------------------------------------------------
-- 2. ADDITIVE COLUMNS ON public.complaints FOR LIVE CAMERA & WORKER PHOTOS
-- ----------------------------------------------------------------------------
ALTER TABLE public.complaints
  ADD COLUMN IF NOT EXISTS photo_capture_source TEXT NOT NULL DEFAULT 'none'
    CHECK (photo_capture_source IN ('none', 'live_camera_gps', 'live_camera_no_gps', 'gallery_upload')),
  ADD COLUMN IF NOT EXISTS photo_gps_latitude DOUBLE PRECISION
    CHECK (photo_gps_latitude IS NULL OR (photo_gps_latitude >= -90 AND photo_gps_latitude <= 90)),
  ADD COLUMN IF NOT EXISTS photo_gps_longitude DOUBLE PRECISION
    CHECK (photo_gps_longitude IS NULL OR (photo_gps_longitude >= -180 AND photo_gps_longitude <= 180)),
  ADD COLUMN IF NOT EXISTS photo_gps_accuracy_meters DOUBLE PRECISION
    CHECK (photo_gps_accuracy_meters IS NULL OR photo_gps_accuracy_meters >= 0),
  ADD COLUMN IF NOT EXISTS photo_captured_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS assigned_worker_name TEXT DEFAULT '',
  ADD COLUMN IF NOT EXISTS assigned_worker_code TEXT DEFAULT '',
  ADD COLUMN IF NOT EXISTS before_work_photo_url TEXT DEFAULT '',
  ADD COLUMN IF NOT EXISTS after_work_photo_url TEXT DEFAULT '',
  ADD COLUMN IF NOT EXISTS worker_started_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS worker_completed_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_complaints_assigned_worker_id
  ON public.complaints(assigned_worker_id);

-- ----------------------------------------------------------------------------
-- 3. PHOTO CAPTURE METADATA TABLE (Feature 1)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.photo_capture_metadata (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  complaint_id TEXT NOT NULL REFERENCES public.complaints(id) ON DELETE CASCADE,
  uploaded_by_user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  photo_role TEXT NOT NULL DEFAULT 'complaint_evidence'
    CHECK (photo_role IN ('complaint_evidence', 'before_work', 'after_work', 'resolution_evidence')),
  capture_source TEXT NOT NULL
    CHECK (capture_source IN ('live_camera_gps', 'live_camera_no_gps', 'gallery_upload')),
  camera_facing_mode TEXT DEFAULT '',
  gps_latitude DOUBLE PRECISION
    CHECK (gps_latitude IS NULL OR (gps_latitude >= -90 AND gps_latitude <= 90)),
  gps_longitude DOUBLE PRECISION
    CHECK (gps_longitude IS NULL OR (gps_longitude >= -180 AND gps_longitude <= 180)),
  gps_accuracy_meters DOUBLE PRECISION
    CHECK (gps_accuracy_meters IS NULL OR gps_accuracy_meters >= 0),
  captured_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  storage_bucket TEXT DEFAULT 'complaint-evidence',
  storage_path TEXT DEFAULT '',
  mime_type TEXT DEFAULT 'image/jpeg',
  file_size_bytes INTEGER CHECK (file_size_bytes IS NULL OR (file_size_bytes > 0 AND file_size_bytes <= 5242880)),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_photo_metadata_complaint_id
  ON public.photo_capture_metadata(complaint_id);

ALTER TABLE public.photo_capture_metadata ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users insert own photo metadata" ON public.photo_capture_metadata;
CREATE POLICY "Users insert own photo metadata"
  ON public.photo_capture_metadata FOR INSERT
  TO authenticated
  WITH CHECK (
    uploaded_by_user_id = auth.uid()
    AND EXISTS (
      SELECT 1 FROM public.complaints c
      WHERE c.id = photo_capture_metadata.complaint_id
        AND (
          c.citizen_user_id = auth.uid()
          OR c.assigned_worker_id = auth.uid()
          OR public.get_my_role() = 'authority'
        )
    )
  );

DROP POLICY IF EXISTS "Authorized users view photo metadata" ON public.photo_capture_metadata;
CREATE POLICY "Authorized users view photo metadata"
  ON public.photo_capture_metadata FOR SELECT
  TO authenticated
  USING (
    uploaded_by_user_id = auth.uid()
    OR public.get_my_role() = 'authority'
    OR EXISTS (
      SELECT 1 FROM public.complaints c
      WHERE c.id = photo_capture_metadata.complaint_id
        AND (c.citizen_user_id = auth.uid() OR c.assigned_worker_id = auth.uid())
    )
  );

-- ----------------------------------------------------------------------------
-- 4. WORKER REGISTRATION REQUESTS TABLE (Feature 7)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.worker_registration_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL UNIQUE REFERENCES public.profiles(id) ON DELETE CASCADE,
  full_name TEXT NOT NULL,
  email TEXT NOT NULL,
  mobile TEXT NOT NULL,
  preferred_team TEXT NOT NULL,
  working_area TEXT NOT NULL,
  state_name TEXT DEFAULT '',
  district_name TEXT DEFAULT '',
  village_name TEXT DEFAULT '',
  approval_status TEXT NOT NULL DEFAULT 'pending'
    CHECK (approval_status IN ('pending', 'approved', 'rejected')),
  worker_code TEXT UNIQUE,
  rejection_reason TEXT DEFAULT '',
  reviewed_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  reviewed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_worker_reg_status
  ON public.worker_registration_requests(approval_status, created_at DESC);

ALTER TABLE public.worker_registration_requests ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Workers view own registration request; Admin views all" ON public.worker_registration_requests;
CREATE POLICY "Workers view own registration request; Admin views all"
  ON public.worker_registration_requests FOR SELECT
  TO authenticated
  USING (user_id = auth.uid() OR public.get_my_role() = 'authority');

DROP POLICY IF EXISTS "Users can submit own pending worker registration request" ON public.worker_registration_requests;
CREATE POLICY "Users can submit own pending worker registration request"
  ON public.worker_registration_requests FOR INSERT
  TO authenticated
  WITH CHECK (
    user_id = auth.uid()
    AND approval_status = 'pending'
    AND worker_code IS NULL
    AND reviewed_by IS NULL
  );

DROP POLICY IF EXISTS "Only authority can update worker registration requests" ON public.worker_registration_requests;
CREATE POLICY "Only authority can update worker registration requests"
  ON public.worker_registration_requests FOR UPDATE
  TO authenticated
  USING (public.get_my_role() = 'authority')
  WITH CHECK (public.get_my_role() = 'authority');

-- ----------------------------------------------------------------------------
-- 5. CLEANING TASKS TABLE (Features 3, 4, 7.5)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.cleaning_tasks (
  id TEXT PRIMARY KEY,
  complaint_id TEXT REFERENCES public.complaints(id) ON DELETE CASCADE,
  assigned_worker_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  assigned_worker_name TEXT DEFAULT '',
  assigned_worker_code TEXT DEFAULT '',
  assigned_team TEXT NOT NULL,
  description TEXT NOT NULL,
  area TEXT NOT NULL,
  state_name TEXT DEFAULT '',
  district_name TEXT DEFAULT '',
  city_or_village TEXT DEFAULT '',
  reported_latitude DOUBLE PRECISION,
  reported_longitude DOUBLE PRECISION,
  priority TEXT NOT NULL DEFAULT 'Medium' CHECK (priority IN ('Low', 'Medium', 'High')),
  status TEXT NOT NULL DEFAULT 'Assigned'
    CHECK (status IN ('Assigned', 'Accepted', 'In Progress', 'Completed', 'Cancelled')),
  before_photo_url TEXT DEFAULT '',
  after_photo_url TEXT DEFAULT '',
  completion_remarks TEXT DEFAULT '',
  assigned_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  assigned_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  acknowledged_at TIMESTAMPTZ,
  started_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  target_date TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_cleaning_tasks_worker
  ON public.cleaning_tasks(assigned_worker_id, status);
CREATE INDEX IF NOT EXISTS idx_cleaning_tasks_complaint
  ON public.cleaning_tasks(complaint_id);

ALTER TABLE public.cleaning_tasks ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Workers view own tasks; Admin views all; Citizen views linked complaint task" ON public.cleaning_tasks;
CREATE POLICY "Workers view own tasks; Admin views all; Citizen views linked complaint task"
  ON public.cleaning_tasks FOR SELECT
  TO authenticated
  USING (
    public.get_my_role() = 'authority'
    OR (public.get_my_role() = 'worker' AND assigned_worker_id = auth.uid())
    OR EXISTS (
      SELECT 1 FROM public.complaints c
      WHERE c.id = cleaning_tasks.complaint_id
        AND c.citizen_user_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS "Only authority can insert cleaning tasks" ON public.cleaning_tasks;
CREATE POLICY "Only authority can insert cleaning tasks"
  ON public.cleaning_tasks FOR INSERT
  TO authenticated
  WITH CHECK (public.get_my_role() = 'authority');

DROP POLICY IF EXISTS "Authority or assigned worker can update cleaning task" ON public.cleaning_tasks;
CREATE POLICY "Authority or assigned worker can update cleaning task"
  ON public.cleaning_tasks FOR UPDATE
  TO authenticated
  USING (
    public.get_my_role() = 'authority'
    OR (public.get_my_role() = 'worker' AND assigned_worker_id = auth.uid())
  )
  WITH CHECK (
    public.get_my_role() = 'authority'
    OR (public.get_my_role() = 'worker' AND assigned_worker_id = auth.uid())
  );

-- ----------------------------------------------------------------------------
-- 6. EXPAND NOTIFICATIONS TYPE CONSTRAINT & ADD PUSH SUBSCRIPTIONS (Feature 2)
-- ----------------------------------------------------------------------------
ALTER TABLE public.notifications
  DROP CONSTRAINT IF EXISTS notifications_type_check;

ALTER TABLE public.notifications
  ADD CONSTRAINT notifications_type_check CHECK (
    type IN (
      'complaint_submitted',
      'complaint_status',
      'green_points',
      'admin_new_complaint',
      'location_review',
      'reward',
      'system',
      'worker_assigned',
      'work_started',
      'work_completed',
      'worker_registration_submitted',
      'worker_registration_approved',
      'worker_registration_rejected',
      'worker_assignment_changed',
      'worker_assignment_cancelled'
    )
  );

CREATE TABLE IF NOT EXISTS public.push_subscriptions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  endpoint TEXT NOT NULL,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  user_agent TEXT DEFAULT '',
  enabled BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, endpoint)
);

CREATE INDEX IF NOT EXISTS idx_push_subscriptions_user_id
  ON public.push_subscriptions(user_id)
  WHERE enabled = true;

ALTER TABLE public.push_subscriptions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users manage only their own push subscriptions" ON public.push_subscriptions;
CREATE POLICY "Users manage only their own push subscriptions"
  ON public.push_subscriptions FOR ALL
  TO authenticated
  USING (user_id = auth.uid())
  WITH CHECK (user_id = auth.uid());

-- ----------------------------------------------------------------------------
-- 7. UPDATE handle_new_auth_user() TO SUPPORT WORKER SELF-REGISTRATION SAFELY
-- ----------------------------------------------------------------------------
-- Security Rule: Never allows self-registration to assign role='worker' or role='authority'.
-- If registration_type = 'worker_self_register', role remains 'citizen' with
-- worker_approval_status = 'pending', creates a worker_registration_requests row,
-- and alerts the Administrator.
CREATE OR REPLACE FUNCTION public.handle_new_auth_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_reg_type TEXT;
  v_full_name TEXT;
  v_mobile TEXT;
  v_pref_team TEXT;
  v_work_area TEXT;
  v_state TEXT;
  v_district TEXT;
  v_village TEXT;
  v_admin RECORD;
BEGIN
  v_reg_type := COALESCE(NEW.raw_user_meta_data->>'registration_type', 'citizen');
  v_full_name := COALESCE(NEW.raw_user_meta_data->>'full_name', split_part(NEW.email, '@', 1));
  v_mobile := COALESCE(NEW.raw_user_meta_data->>'mobile', '');
  v_pref_team := COALESCE(NEW.raw_user_meta_data->>'preferred_team', '');
  v_work_area := COALESCE(NEW.raw_user_meta_data->>'working_area', COALESCE(NEW.raw_user_meta_data->>'village', 'India'));
  v_state := COALESCE(NEW.raw_user_meta_data->>'state_name', '');
  v_district := COALESCE(NEW.raw_user_meta_data->>'district_name', '');
  v_village := COALESCE(NEW.raw_user_meta_data->>'village_name', '');

  INSERT INTO public.profiles (
    id,
    email,
    full_name,
    mobile,
    role,
    state_name,
    district_name,
    city_name,
    village_name,
    locality,
    household_area,
    village,
    assigned_team,
    assigned_area,
    worker_approval_status
  )
  VALUES (
    NEW.id,
    LOWER(TRIM(NEW.email)),
    v_full_name,
    v_mobile,
    'citizen', -- Strictly citizen until approved by Administrator or provisioned via Admin API
    v_state,
    v_district,
    COALESCE(NEW.raw_user_meta_data->>'city_name', ''),
    v_village,
    COALESCE(NEW.raw_user_meta_data->>'household_area', ''),
    COALESCE(NEW.raw_user_meta_data->>'household_area', ''),
    COALESCE(NEW.raw_user_meta_data->>'village', 'India'),
    CASE WHEN v_reg_type = 'worker_self_register' THEN v_pref_team ELSE '' END,
    CASE WHEN v_reg_type = 'worker_self_register' THEN v_work_area ELSE '' END,
    CASE WHEN v_reg_type = 'worker_self_register' THEN 'pending' ELSE 'not_applicable' END
  )
  ON CONFLICT (id) DO NOTHING;

  IF v_reg_type = 'worker_self_register' THEN
    INSERT INTO public.worker_registration_requests (
      user_id,
      full_name,
      email,
      mobile,
      preferred_team,
      working_area,
      state_name,
      district_name,
      village_name,
      approval_status
    )
    VALUES (
      NEW.id,
      v_full_name,
      LOWER(TRIM(NEW.email)),
      v_mobile,
      COALESCE(NULLIF(v_pref_team, ''), 'General Sanitation Squad'),
      COALESCE(NULLIF(v_work_area, ''), 'All India'),
      v_state,
      v_district,
      v_village,
      'pending'
    )
    ON CONFLICT (user_id) DO NOTHING;

    -- Notify all administrators of the new pending worker registration
    FOR v_admin IN SELECT id FROM public.profiles WHERE role = 'authority' LOOP
      INSERT INTO public.notifications (
        recipient_user_id,
        title,
        message,
        type,
        idempotency_key,
        metadata
      )
      VALUES (
        v_admin.id,
        'New Worker Registration Submitted',
        'Worker applicant ' || v_full_name || ' (' || LOWER(TRIM(NEW.email)) || ') applied for ' ||
          COALESCE(NULLIF(v_pref_team, ''), 'Sanitation Squad') || ' in ' || COALESCE(NULLIF(v_work_area, ''), 'India') || '.',
        'worker_registration_submitted',
        'notif:worker_reg_submitted:admin:' || v_admin.id::text || ':' || NEW.id::text,
        jsonb_build_object(
          'link', '/authority/workers',
          'applicant_user_id', NEW.id,
          'applicant_name', v_full_name,
          'preferred_team', v_pref_team,
          'working_area', v_work_area
        )
      )
      ON CONFLICT (idempotency_key) DO NOTHING;
    END LOOP;
  END IF;

  RETURN NEW;
END;
$$;

-- ----------------------------------------------------------------------------
-- 8. TRUSTED SERVER-SIDE RPCs FOR WORKER APPROVAL, AVAILABILITY & ASSIGNMENTS
-- ----------------------------------------------------------------------------

-- 8.1 Admin Approve or Reject Worker Registration
CREATE OR REPLACE FUNCTION public.admin_review_worker_registration(
  p_request_id UUID,
  p_decision TEXT,
  p_worker_code TEXT DEFAULT NULL,
  p_assigned_team TEXT DEFAULT NULL,
  p_assigned_area TEXT DEFAULT NULL,
  p_rejection_reason TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_req public.worker_registration_requests%ROWTYPE;
  v_worker_code TEXT;
  v_team TEXT;
  v_area TEXT;
BEGIN
  IF public.get_my_role() <> 'authority' THEN
    RAISE EXCEPTION 'Unauthorized: Only an Administrator can approve or reject worker registrations.';
  END IF;

  SELECT * INTO v_req
  FROM public.worker_registration_requests
  WHERE id = p_request_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Worker registration request not found.';
  END IF;

  IF v_req.approval_status = 'approved' AND p_decision = 'approved' THEN
    RAISE EXCEPTION 'This worker registration has already been approved.';
  END IF;

  IF p_decision = 'approved' THEN
    v_worker_code := COALESCE(
      NULLIF(TRIM(p_worker_code), ''),
      v_req.worker_code,
      'WRK-' || to_char(now(), 'YYYY') || '-' || upper(substr(replace(v_req.id::text, '-', ''), 1, 6))
    );
    v_team := COALESCE(NULLIF(TRIM(p_assigned_team), ''), v_req.preferred_team, 'General Sanitation Squad');
    v_area := COALESCE(NULLIF(TRIM(p_assigned_area), ''), v_req.working_area, 'India');

    UPDATE public.worker_registration_requests
    SET
      approval_status = 'approved',
      worker_code = v_worker_code,
      preferred_team = v_team,
      working_area = v_area,
      rejection_reason = '',
      reviewed_by = auth.uid(),
      reviewed_at = now(),
      updated_at = now()
    WHERE id = p_request_id;

    UPDATE public.profiles
    SET
      role = 'worker',
      worker_code = v_worker_code,
      assigned_team = v_team,
      assigned_area = v_area,
      worker_approval_status = 'approved',
      worker_rejection_reason = '',
      account_active = true,
      duty_status = 'off_duty',
      updated_at = now()
    WHERE id = v_req.user_id;

    INSERT INTO public.notifications (
      recipient_user_id,
      title,
      message,
      type,
      idempotency_key,
      metadata
    )
    VALUES (
      v_req.user_id,
      'Worker Registration Approved!',
      'Your CleanVillage sanitation worker account has been approved! Worker ID: ' || v_worker_code ||
        ' • Team: ' || v_team || ' • Area: ' || v_area || '. You can now access the Worker Dashboard.',
      'worker_registration_approved',
      'notif:worker_reg_approved:' || v_req.user_id::text,
      jsonb_build_object(
        'link', '/worker/dashboard',
        'worker_code', v_worker_code,
        'assigned_team', v_team,
        'assigned_area', v_area
      )
    )
    ON CONFLICT (idempotency_key) DO NOTHING;

    RETURN jsonb_build_object(
      'success', true,
      'status', 'approved',
      'worker_code', v_worker_code,
      'user_id', v_req.user_id
    );
  ELSIF p_decision = 'rejected' THEN
    IF COALESCE(TRIM(p_rejection_reason), '') = '' THEN
      RAISE EXCEPTION 'A rejection reason is required when rejecting a worker registration.';
    END IF;

    UPDATE public.worker_registration_requests
    SET
      approval_status = 'rejected',
      rejection_reason = TRIM(p_rejection_reason),
      reviewed_by = auth.uid(),
      reviewed_at = now(),
      updated_at = now()
    WHERE id = p_request_id;

    UPDATE public.profiles
    SET
      role = 'citizen',
      worker_approval_status = 'rejected',
      worker_rejection_reason = TRIM(p_rejection_reason),
      account_active = false,
      duty_status = 'off_duty',
      updated_at = now()
    WHERE id = v_req.user_id;

    INSERT INTO public.notifications (
      recipient_user_id,
      title,
      message,
      type,
      idempotency_key,
      metadata
    )
    VALUES (
      v_req.user_id,
      'Worker Registration Update',
      'Your worker registration application was not approved. Reason: ' || TRIM(p_rejection_reason),
      'worker_registration_rejected',
      'notif:worker_reg_rejected:' || v_req.user_id::text || ':' || extract(epoch from now())::bigint::text,
      jsonb_build_object(
        'link', '/login',
        'reason', TRIM(p_rejection_reason)
      )
    )
    ON CONFLICT (idempotency_key) DO NOTHING;

    RETURN jsonb_build_object(
      'success', true,
      'status', 'rejected',
      'user_id', v_req.user_id
    );
  ELSE
    RAISE EXCEPTION 'Invalid decision "%". Expected "approved" or "rejected".', p_decision;
  END IF;
END;
$$;

GRANT EXECUTE ON FUNCTION public.admin_review_worker_registration(UUID, TEXT, TEXT, TEXT, TEXT, TEXT) TO authenticated;

-- 8.2 Admin Update Worker Account Status / Team / Working Area
CREATE OR REPLACE FUNCTION public.admin_manage_worker_account(
  p_worker_id UUID,
  p_account_active BOOLEAN,
  p_assigned_team TEXT DEFAULT NULL,
  p_assigned_area TEXT DEFAULT NULL,
  p_worker_code TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_profile public.profiles%ROWTYPE;
BEGIN
  IF public.get_my_role() <> 'authority' THEN
    RAISE EXCEPTION 'Unauthorized: Only an Administrator can manage worker accounts.';
  END IF;

  SELECT * INTO v_profile FROM public.profiles WHERE id = p_worker_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Worker profile not found.';
  END IF;

  UPDATE public.profiles
  SET
    role = 'worker',
    account_active = COALESCE(p_account_active, account_active),
    worker_approval_status = CASE
      WHEN COALESCE(p_account_active, account_active) = false THEN 'deactivated'
      ELSE 'approved'
    END,
    duty_status = CASE
      WHEN COALESCE(p_account_active, account_active) = false THEN 'off_duty'
      ELSE duty_status
    END,
    assigned_team = COALESCE(NULLIF(TRIM(p_assigned_team), ''), assigned_team),
    assigned_area = COALESCE(NULLIF(TRIM(p_assigned_area), ''), assigned_area),
    worker_code = COALESCE(NULLIF(TRIM(p_worker_code), ''), worker_code),
    updated_at = now()
  WHERE id = p_worker_id
  RETURNING * INTO v_profile;

  RETURN jsonb_build_object(
    'success', true,
    'worker_id', v_profile.id,
    'account_active', v_profile.account_active,
    'worker_approval_status', v_profile.worker_approval_status
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.admin_manage_worker_account(UUID, BOOLEAN, TEXT, TEXT, TEXT) TO authenticated;

-- 8.3 Worker On-Duty / Off-Duty Toggle & Heartbeat
CREATE OR REPLACE FUNCTION public.worker_update_duty_heartbeat(
  p_duty_status TEXT DEFAULT NULL,
  p_is_heartbeat_only BOOLEAN DEFAULT false
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_profile public.profiles%ROWTYPE;
  v_active_count INTEGER;
  v_next_duty TEXT;
BEGIN
  SELECT * INTO v_profile
  FROM public.profiles
  WHERE id = auth.uid()
  FOR UPDATE;

  IF NOT FOUND OR v_profile.role <> 'worker' OR v_profile.worker_approval_status <> 'approved' OR v_profile.account_active = false THEN
    RAISE EXCEPTION 'Unauthorized: Active approved worker account required.';
  END IF;

  SELECT COUNT(*)::integer INTO v_active_count
  FROM public.cleaning_tasks
  WHERE assigned_worker_id = auth.uid()
    AND status IN ('Assigned', 'Accepted', 'In Progress');

  IF p_is_heartbeat_only THEN
    v_next_duty := CASE
      WHEN v_profile.duty_status = 'off_duty' THEN 'off_duty'
      WHEN v_active_count > 0 THEN 'working'
      ELSE 'on_duty'
    END;
  ELSE
    IF p_duty_status NOT IN ('on_duty', 'off_duty', 'working') THEN
      RAISE EXCEPTION 'Invalid duty status "%".', p_duty_status;
    END IF;
    v_next_duty := CASE
      WHEN p_duty_status = 'off_duty' THEN 'off_duty'
      WHEN v_active_count > 0 THEN 'working'
      ELSE 'on_duty'
    END;
  END IF;

  UPDATE public.profiles
  SET
    duty_status = v_next_duty,
    active_assignments_count = v_active_count,
    last_active_at = now(),
    last_heartbeat_at = now(),
    updated_at = now()
  WHERE id = auth.uid()
  RETURNING * INTO v_profile;

  RETURN jsonb_build_object(
    'success', true,
    'duty_status', v_profile.duty_status,
    'active_assignments_count', v_profile.active_assignments_count,
    'last_heartbeat_at', v_profile.last_heartbeat_at
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.worker_update_duty_heartbeat(TEXT, BOOLEAN) TO authenticated;

-- 8.4 Admin Assign / Reassign / Cancel Worker Task with Instant Targeted Notifications
CREATE OR REPLACE FUNCTION public.admin_assign_worker_task(
  p_complaint_id TEXT,
  p_task_id TEXT,
  p_worker_id UUID DEFAULT NULL,
  p_assigned_team TEXT DEFAULT NULL,
  p_priority TEXT DEFAULT 'Medium',
  p_target_date TIMESTAMPTZ DEFAULT NULL,
  p_description TEXT DEFAULT NULL,
  p_action TEXT DEFAULT 'assign' -- 'assign', 'reassign', 'cancel'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_complaint public.complaints%ROWTYPE;
  v_worker public.profiles%ROWTYPE;
  v_prev_worker_id UUID;
  v_admin_name TEXT;
  v_team TEXT;
  v_location_label TEXT;
BEGIN
  IF public.get_my_role() <> 'authority' THEN
    RAISE EXCEPTION 'Unauthorized: Only an Administrator can assign or modify worker tasks.';
  END IF;

  SELECT COALESCE(full_name, 'Sanitation Authority') INTO v_admin_name
  FROM public.profiles WHERE id = auth.uid();

  SELECT * INTO v_complaint
  FROM public.complaints
  WHERE id = p_complaint_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Complaint % not found.', p_complaint_id;
  END IF;

  v_prev_worker_id := v_complaint.assigned_worker_id;
  v_location_label := COALESCE(NULLIF(v_complaint.area, ''), NULLIF(v_complaint.locality, ''), v_complaint.village, 'India');

  IF p_action = 'cancel' THEN
    UPDATE public.cleaning_tasks
    SET
      status = 'Cancelled',
      updated_by = v_admin_name,
      updated_at = now()
    WHERE id = p_task_id OR complaint_id = p_complaint_id;

    UPDATE public.complaints
    SET
      assigned_worker_id = NULL,
      assigned_worker_name = '',
      updated_at = now()
    WHERE id = p_complaint_id;

    IF v_prev_worker_id IS NOT NULL THEN
      INSERT INTO public.notifications (
        recipient_user_id,
        title,
        message,
        type,
        related_complaint_id,
        idempotency_key,
        metadata
      )
      VALUES (
        v_prev_worker_id,
        'Task Assignment Cancelled (' || p_complaint_id || ')',
        'Your assignment for complaint ' || p_complaint_id || ' (' || v_complaint.category || ' at ' || v_location_label || ') has been cancelled by the Administrator.',
        'worker_assignment_cancelled',
        p_complaint_id,
        'notif:worker_cancel:' || p_complaint_id || ':' || v_prev_worker_id::text || ':' || extract(epoch from now())::bigint::text,
        jsonb_build_object(
          'link', '/worker/tasks',
          'complaint_id', p_complaint_id,
          'task_id', p_task_id,
          'category', v_complaint.category,
          'urgency', v_complaint.urgency,
          'location', v_location_label
        )
      )
      ON CONFLICT (idempotency_key) DO NOTHING;
    END IF;

    RETURN jsonb_build_object('success', true, 'action', 'cancel', 'complaint_id', p_complaint_id);
  END IF;

  IF p_worker_id IS NOT NULL THEN
    SELECT * INTO v_worker
    FROM public.profiles
    WHERE id = p_worker_id;

    IF NOT FOUND OR v_worker.role <> 'worker' OR v_worker.worker_approval_status <> 'approved' OR v_worker.account_active = false THEN
      RAISE EXCEPTION 'Selected worker is not an active approved sanitation worker.';
    END IF;
  END IF;

  v_team := COALESCE(NULLIF(TRIM(p_assigned_team), ''), v_worker.assigned_team, v_complaint.assigned_team, 'Sanitation Squad');

  INSERT INTO public.cleaning_tasks (
    id,
    complaint_id,
    assigned_worker_id,
    assigned_worker_name,
    assigned_worker_code,
    assigned_team,
    description,
    state_name,
    district_name,
    city_or_village,
    area,
    priority,
    assigned_at,
    target_date,
    status,
    updated_by,
    updated_at
  )
  VALUES (
    p_task_id,
    p_complaint_id,
    p_worker_id,
    COALESCE(v_worker.full_name, ''),
    COALESCE(v_worker.worker_code, ''),
    v_team,
    COALESCE(NULLIF(TRIM(p_description), ''), 'Field sanitation resolution for ' || v_complaint.title),
    v_complaint.state_name,
    v_complaint.district_name,
    COALESCE(NULLIF(v_complaint.village_name, ''), v_complaint.city_name),
    v_location_label,
    COALESCE(p_priority, v_complaint.urgency, 'Medium'),
    now(),
    COALESCE(p_target_date, now() + interval '24 hours'),
    'Assigned',
    v_admin_name,
    now()
  )
  ON CONFLICT (id) DO UPDATE SET
    assigned_worker_id = EXCLUDED.assigned_worker_id,
    assigned_worker_name = EXCLUDED.assigned_worker_name,
    assigned_worker_code = EXCLUDED.assigned_worker_code,
    assigned_team = EXCLUDED.assigned_team,
    description = EXCLUDED.description,
    priority = EXCLUDED.priority,
    target_date = EXCLUDED.target_date,
    status = 'Assigned',
    updated_by = EXCLUDED.updated_by,
    updated_at = now();

  UPDATE public.complaints
  SET
    status = CASE WHEN status IN ('submitted', 'under_review', 'verified') THEN 'worker_assigned' ELSE status END,
    assigned_worker_id = p_worker_id,
    assigned_worker_name = COALESCE(v_worker.full_name, ''),
    assigned_team = v_team,
    task_id = p_task_id,
    updated_at = now()
  WHERE id = p_complaint_id;

  INSERT INTO public.complaint_history (
    complaint_id,
    previous_status,
    new_status,
    actor_user_id,
    actor_role,
    actor_name,
    public_update_message,
    internal_admin_note
  )
  VALUES (
    p_complaint_id,
    v_complaint.status,
    CASE WHEN v_complaint.status IN ('submitted', 'under_review', 'verified') THEN 'worker_assigned' ELSE v_complaint.status END,
    auth.uid(),
    'authority',
    v_admin_name,
    'Assigned cleaning task ' || p_task_id || ' to ' ||
      CASE WHEN v_worker.full_name IS NOT NULL THEN v_worker.full_name || ' (' || v_team || ')' ELSE v_team END || '.',
    'Task priority: ' || COALESCE(p_priority, v_complaint.urgency, 'Medium')
  );

  -- If reassigned away from a previous worker, notify the previous worker
  IF v_prev_worker_id IS NOT NULL AND v_prev_worker_id IS DISTINCT FROM p_worker_id THEN
    INSERT INTO public.notifications (
      recipient_user_id,
      title,
      message,
      type,
      related_complaint_id,
      idempotency_key,
      metadata
    )
    VALUES (
      v_prev_worker_id,
      'Task Reassigned (' || p_complaint_id || ')',
      'Complaint ' || p_complaint_id || ' (' || v_complaint.category || ' at ' || v_location_label || ') has been reassigned to another worker.',
      'worker_assignment_changed',
      p_complaint_id,
      'notif:worker_reassigned_away:' || p_complaint_id || ':' || v_prev_worker_id::text || ':' || extract(epoch from now())::bigint::text,
      jsonb_build_object(
        'link', '/worker/tasks',
        'complaint_id', p_complaint_id,
        'task_id', p_task_id
      )
    )
    ON CONFLICT (idempotency_key) DO NOTHING;
  END IF;

  -- Send instant targeted notification to the assigned worker
  IF p_worker_id IS NOT NULL THEN
    INSERT INTO public.notifications (
      recipient_user_id,
      title,
      message,
      type,
      related_complaint_id,
      idempotency_key,
      metadata
    )
    VALUES (
      p_worker_id,
      'New Cleaning Task Assigned (' || p_complaint_id || ')',
      'Complaint ' || p_complaint_id || ' • Category: ' || v_complaint.category ||
        ' • Urgency: ' || COALESCE(p_priority, v_complaint.urgency, 'Medium') ||
        ' • Location: ' || v_location_label || '. Tap to open task and start field work.',
      'worker_assigned',
      p_complaint_id,
      'notif:worker_assigned:' || p_complaint_id || ':' || p_worker_id::text || ':' || p_task_id,
      jsonb_build_object(
        'link', '/worker/tasks',
        'complaint_id', p_complaint_id,
        'task_id', p_task_id,
        'category', v_complaint.category,
        'urgency', COALESCE(p_priority, v_complaint.urgency, 'Medium'),
        'location', v_location_label,
        'assigned_at', now()
      )
    )
    ON CONFLICT (idempotency_key) DO NOTHING;

    UPDATE public.profiles
    SET
      active_assignments_count = (
        SELECT COUNT(*)::integer FROM public.cleaning_tasks
        WHERE assigned_worker_id = p_worker_id AND status IN ('Assigned', 'Accepted', 'In Progress')
      ),
      duty_status = CASE WHEN duty_status = 'on_duty' THEN 'working' ELSE duty_status END,
      updated_at = now()
    WHERE id = p_worker_id;
  END IF;

  -- Notify the citizen that a worker/team has been assigned
  INSERT INTO public.notifications (
    recipient_user_id,
    title,
    message,
    type,
    related_complaint_id,
    idempotency_key,
    metadata
  )
  VALUES (
    v_complaint.citizen_user_id,
    'Sanitation Worker Assigned (' || p_complaint_id || ')',
    'A sanitation worker (' || COALESCE(v_worker.full_name, v_team) || ') has been assigned to resolve your complaint ' || p_complaint_id || ' at ' || v_location_label || '.',
    'worker_assigned',
    p_complaint_id,
    'notif:citizen_worker_assigned:' || p_complaint_id || ':' || p_task_id,
    jsonb_build_object(
      'link', '/citizen/complaints/' || p_complaint_id,
      'complaint_id', p_complaint_id,
      'task_id', p_task_id,
      'worker_name', COALESCE(v_worker.full_name, v_team)
    )
  )
  ON CONFLICT (idempotency_key) DO NOTHING;

  RETURN jsonb_build_object(
    'success', true,
    'complaint_id', p_complaint_id,
    'task_id', p_task_id,
    'assigned_worker_id', p_worker_id,
    'assigned_worker_name', COALESCE(v_worker.full_name, '')
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.admin_assign_worker_task(TEXT, TEXT, UUID, TEXT, TEXT, TIMESTAMPTZ, TEXT, TEXT) TO authenticated;

-- 8.5 Worker Update Task Progress, Upload Before/After Photos & Complete Work
CREATE OR REPLACE FUNCTION public.worker_update_task_progress(
  p_complaint_id TEXT,
  p_task_status TEXT, -- 'Accepted', 'In Progress', 'Completed'
  p_notes TEXT DEFAULT NULL,
  p_before_photo_url TEXT DEFAULT NULL,
  p_after_photo_url TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_worker public.profiles%ROWTYPE;
  v_complaint public.complaints%ROWTYPE;
  v_new_complaint_status TEXT;
  v_admin RECORD;
  v_points_result JSONB := NULL;
BEGIN
  SELECT * INTO v_worker
  FROM public.profiles
  WHERE id = auth.uid();

  IF NOT FOUND OR v_worker.role <> 'worker' OR v_worker.worker_approval_status <> 'approved' OR v_worker.account_active = false THEN
    RAISE EXCEPTION 'Unauthorized: Active approved worker account required.';
  END IF;

  SELECT * INTO v_complaint
  FROM public.complaints
  WHERE id = p_complaint_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Complaint % not found.', p_complaint_id;
  END IF;

  IF v_complaint.assigned_worker_id IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'Unauthorized: You can only update complaints assigned to you.';
  END IF;

  v_new_complaint_status := CASE
    WHEN p_task_status = 'Accepted' THEN 'worker_assigned'
    WHEN p_task_status = 'In Progress' THEN 'in_progress'
    WHEN p_task_status = 'Completed' THEN 'resolved'
    ELSE v_complaint.status
  END;

  UPDATE public.cleaning_tasks
  SET
    status = p_task_status,
    accepted_at = CASE WHEN p_task_status = 'Accepted' AND accepted_at IS NULL THEN now() ELSE accepted_at END,
    started_at = CASE WHEN p_task_status = 'In Progress' AND started_at IS NULL THEN now() ELSE started_at END,
    completed_at = CASE WHEN p_task_status = 'Completed' THEN now() ELSE completed_at END,
    completion_remarks = COALESCE(NULLIF(TRIM(p_notes), ''), completion_remarks),
    worker_notes = COALESCE(NULLIF(TRIM(p_notes), ''), worker_notes),
    before_photo_url = COALESCE(NULLIF(TRIM(p_before_photo_url), ''), before_photo_url),
    after_photo_url = COALESCE(NULLIF(TRIM(p_after_photo_url), ''), after_photo_url),
    updated_by = v_worker.full_name || ' (' || COALESCE(v_worker.worker_code, 'Worker') || ')',
    updated_at = now()
  WHERE complaint_id = p_complaint_id;

  UPDATE public.complaints
  SET
    status = v_new_complaint_status,
    before_work_photo_url = COALESCE(NULLIF(TRIM(p_before_photo_url), ''), before_work_photo_url),
    after_work_photo_url = COALESCE(NULLIF(TRIM(p_after_photo_url), ''), after_work_photo_url),
    resolution_photo_url = COALESCE(NULLIF(TRIM(p_after_photo_url), ''), resolution_photo_url),
    authority_remarks = COALESCE(NULLIF(TRIM(p_notes), ''), authority_remarks),
    resolved_at = CASE WHEN v_new_complaint_status = 'resolved' THEN now() ELSE resolved_at END,
    updated_at = now()
  WHERE id = p_complaint_id;

  INSERT INTO public.complaint_history (
    complaint_id,
    previous_status,
    new_status,
    actor_user_id,
    actor_role,
    actor_name,
    public_update_message
  )
  VALUES (
    p_complaint_id,
    v_complaint.status,
    v_new_complaint_status,
    auth.uid(),
    'worker',
    v_worker.full_name,
    COALESCE(
      NULLIF(TRIM(p_notes), ''),
      CASE
        WHEN p_task_status = 'Accepted' THEN 'Sanitation worker ' || v_worker.full_name || ' acknowledged the assignment.'
        WHEN p_task_status = 'In Progress' THEN 'Sanitation worker ' || v_worker.full_name || ' started field cleaning work.'
        WHEN p_task_status = 'Completed' THEN 'Sanitation worker ' || v_worker.full_name || ' completed the cleaning work and uploaded resolution evidence.'
        ELSE 'Task updated by sanitation worker.'
      END
    )
  );

  IF p_task_status = 'In Progress' THEN
    INSERT INTO public.notifications (
      recipient_user_id,
      title,
      message,
      type,
      related_complaint_id,
      idempotency_key,
      metadata
    )
    VALUES (
      v_complaint.citizen_user_id,
      'Cleaning Work Started (' || p_complaint_id || ')',
      'Sanitation worker ' || v_worker.full_name || ' has started cleaning work on your reported issue ' || p_complaint_id || '.',
      'work_started',
      p_complaint_id,
      'notif:work_started:citizen:' || p_complaint_id,
      jsonb_build_object('link', '/citizen/complaints/' || p_complaint_id, 'complaint_id', p_complaint_id)
    )
    ON CONFLICT (idempotency_key) DO NOTHING;

    FOR v_admin IN SELECT id FROM public.profiles WHERE role = 'authority' LOOP
      INSERT INTO public.notifications (
        recipient_user_id,
        title,
        message,
        type,
        related_complaint_id,
        idempotency_key,
        metadata
      )
      VALUES (
        v_admin.id,
        'Worker Started Task (' || p_complaint_id || ')',
        v_worker.full_name || ' (' || COALESCE(v_worker.worker_code, 'Worker') || ') started field work on complaint ' || p_complaint_id || '.',
        'work_started',
        p_complaint_id,
        'notif:work_started:admin:' || v_admin.id::text || ':' || p_complaint_id,
        jsonb_build_object('link', '/authority/complaints/' || p_complaint_id, 'complaint_id', p_complaint_id)
      )
      ON CONFLICT (idempotency_key) DO NOTHING;
    END LOOP;
  ELSIF p_task_status = 'Completed' THEN
    -- Award Citizen Resolution Green Points (+15 pts) idempotently using existing atomic function
    v_points_result := public.award_green_points_atomic(
      v_complaint.citizen_user_id,
      15,
      'Sanitation Issue Resolved (' || p_complaint_id || ': ' || v_complaint.category || ')',
      p_complaint_id,
      'gp:complaint_resolved:' || p_complaint_id
    );

    UPDATE public.complaints SET points_awarded = true WHERE id = p_complaint_id;

    INSERT INTO public.notifications (
      recipient_user_id,
      title,
      message,
      type,
      related_complaint_id,
      idempotency_key,
      metadata
    )
    VALUES (
      v_complaint.citizen_user_id,
      'Complaint Resolved & Work Completed (' || p_complaint_id || ')',
      'Sanitation worker ' || v_worker.full_name || ' has completed cleaning work for complaint ' || p_complaint_id || '. Thank you for helping keep your community clean!',
      'work_completed',
      p_complaint_id,
      'notif:work_completed:citizen:' || p_complaint_id,
      jsonb_build_object('link', '/citizen/complaints/' || p_complaint_id, 'complaint_id', p_complaint_id)
    )
    ON CONFLICT (idempotency_key) DO NOTHING;

    FOR v_admin IN SELECT id FROM public.profiles WHERE role = 'authority' LOOP
      INSERT INTO public.notifications (
        recipient_user_id,
        title,
        message,
        type,
        related_complaint_id,
        idempotency_key,
        metadata
      )
      VALUES (
        v_admin.id,
        'Worker Completed Task (' || p_complaint_id || ')',
        v_worker.full_name || ' (' || COALESCE(v_worker.worker_code, 'Worker') || ') marked complaint ' || p_complaint_id || ' as completed with field evidence.',
        'work_completed',
        p_complaint_id,
        'notif:work_completed:admin:' || v_admin.id::text || ':' || p_complaint_id,
        jsonb_build_object('link', '/authority/complaints/' || p_complaint_id, 'complaint_id', p_complaint_id)
      )
      ON CONFLICT (idempotency_key) DO NOTHING;
    END LOOP;
  END IF;

  -- Refresh worker's active assignment count and duty status
  PERFORM public.worker_update_duty_heartbeat(NULL, true);

  RETURN jsonb_build_object(
    'success', true,
    'complaint_id', p_complaint_id,
    'complaint_status', v_new_complaint_status,
    'task_status', p_task_status,
    'points_award', v_points_result
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.worker_update_task_progress(TEXT, TEXT, TEXT, TEXT, TEXT) TO authenticated;

-- 8.6 Allow approved workers to upload before/after work photos to complaint-evidence bucket
DROP POLICY IF EXISTS "Workers upload before and after photos" ON storage.objects;
CREATE POLICY "Workers upload before and after photos"
  ON storage.objects FOR INSERT
  TO authenticated
  WITH CHECK (
    bucket_id = 'complaint-evidence'
    AND (storage.foldername(name))[1] = auth.uid()::text
  );

-- ----------------------------------------------------------------------------
-- 9. ADD NEW TABLES TO SUPABASE REALTIME PUBLICATION
-- ----------------------------------------------------------------------------
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    BEGIN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.profiles;
    EXCEPTION WHEN duplicate_object THEN NULL;
    END;
    BEGIN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.worker_registration_requests;
    EXCEPTION WHEN duplicate_object THEN NULL;
    END;
    BEGIN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.cleaning_tasks;
    EXCEPTION WHEN duplicate_object THEN NULL;
    END;
  END IF;
END $$;
