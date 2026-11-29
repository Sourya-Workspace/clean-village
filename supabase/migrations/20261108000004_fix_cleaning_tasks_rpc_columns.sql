-- ============================================================================
-- CleanVillage - Corrective Migration: Fix Cleaning Tasks & History RPC Columns
-- Migration: 20261108000004_fix_cleaning_tasks_rpc_columns.sql
-- ============================================================================
-- Purpose:
-- 1. Replaces `public.admin_assign_worker_task` to fix invalid column references:
--    - Uses `assigned_by` (UUID) on `public.cleaning_tasks` instead of nonexistent `updated_by`.
--    - Uses `updated_by_user_id` (UUID) on `public.complaint_history` instead of nonexistent `actor_user_id`.
--    - Supports both complaint-linked tasks (`p_complaint_id` present) and standalone tasks
--      (`p_complaint_id` NULL or empty string).
-- 2. Replaces `public.worker_update_task_progress` to fix invalid column references:
--    - Uses `acknowledged_at` instead of nonexistent `accepted_at` on `public.cleaning_tasks`.
--    - Uses `completion_remarks` (removing nonexistent `worker_notes` and `updated_by`) on `public.cleaning_tasks`.
--    - Uses `updated_by_user_id` instead of nonexistent `actor_user_id` on `public.complaint_history`.
-- 3. Preserves all existing RLS policies, security definer checks, notifications, and Green Points logic.
-- ============================================================================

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
  v_clean_complaint_id TEXT;
  v_complaint public.complaints%ROWTYPE;
  v_has_complaint BOOLEAN := false;
  v_worker public.profiles%ROWTYPE;
  v_prev_worker_id UUID := NULL;
  v_admin_name TEXT;
  v_team TEXT;
  v_location_label TEXT;
  v_priority TEXT;
BEGIN
  IF public.get_my_role() <> 'authority' THEN
    RAISE EXCEPTION 'Unauthorized: Only an Administrator can assign or modify worker tasks.';
  END IF;

  SELECT COALESCE(full_name, 'Sanitation Authority') INTO v_admin_name
  FROM public.profiles WHERE id = auth.uid();

  v_clean_complaint_id := NULLIF(TRIM(COALESCE(p_complaint_id, '')), '');

  IF v_clean_complaint_id IS NOT NULL THEN
    SELECT * INTO v_complaint
    FROM public.complaints
    WHERE id = v_clean_complaint_id
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Complaint % not found.', v_clean_complaint_id;
    END IF;

    v_has_complaint := true;
    v_prev_worker_id := v_complaint.assigned_worker_id;
    v_location_label := COALESCE(
      NULLIF(v_complaint.area, ''),
      NULLIF(v_complaint.locality, ''),
      v_complaint.village,
      'India'
    );
  ELSE
    SELECT assigned_worker_id INTO v_prev_worker_id
    FROM public.cleaning_tasks
    WHERE id = p_task_id;
    v_location_label := 'Service Area';
  END IF;

  IF p_action = 'cancel' THEN
    UPDATE public.cleaning_tasks
    SET
      status = 'Cancelled',
      updated_at = now()
    WHERE id = p_task_id
       OR (v_clean_complaint_id IS NOT NULL AND complaint_id = v_clean_complaint_id);

    IF v_has_complaint THEN
      UPDATE public.complaints
      SET
        assigned_worker_id = NULL,
        assigned_worker_name = '',
        assigned_worker_code = '',
        updated_at = now()
      WHERE id = v_clean_complaint_id;
    END IF;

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
        'Task Assignment Cancelled (' || COALESCE(v_clean_complaint_id, p_task_id) || ')',
        'Your assignment for ' || COALESCE('complaint ' || v_clean_complaint_id, 'task ' || p_task_id) || ' at ' || v_location_label || ' has been cancelled by the Administrator.',
        'worker_assignment_cancelled',
        v_clean_complaint_id,
        'notif:worker_cancel:' || COALESCE(v_clean_complaint_id, p_task_id) || ':' || v_prev_worker_id::text || ':' || extract(epoch from now())::bigint::text,
        jsonb_build_object(
          'link', '/worker/tasks',
          'complaint_id', v_clean_complaint_id,
          'task_id', p_task_id,
          'category', COALESCE(v_complaint.category, 'Sanitation'),
          'urgency', COALESCE(v_complaint.urgency, p_priority, 'Medium'),
          'location', v_location_label
        )
      )
      ON CONFLICT (idempotency_key) DO NOTHING;

      UPDATE public.profiles
      SET
        active_assignments_count = (
          SELECT COUNT(*)::integer FROM public.cleaning_tasks
          WHERE assigned_worker_id = v_prev_worker_id AND status IN ('Assigned', 'Accepted', 'In Progress')
        ),
        updated_at = now()
      WHERE id = v_prev_worker_id;
    END IF;

    RETURN jsonb_build_object(
      'success', true,
      'action', 'cancel',
      'complaint_id', v_clean_complaint_id,
      'task_id', p_task_id
    );
  END IF;

  IF p_worker_id IS NOT NULL THEN
    SELECT * INTO v_worker
    FROM public.profiles
    WHERE id = p_worker_id;

    IF NOT FOUND OR v_worker.role <> 'worker' OR v_worker.worker_approval_status <> 'approved' OR v_worker.account_active = false THEN
      RAISE EXCEPTION 'Selected worker is not an active approved sanitation worker.';
    END IF;
  END IF;

  IF NOT v_has_complaint THEN
    v_location_label := COALESCE(
      NULLIF(TRIM(v_worker.assigned_area), ''),
      NULLIF(TRIM(v_worker.village), ''),
      'Service Area'
    );
  END IF;

  v_team := COALESCE(
    NULLIF(TRIM(p_assigned_team), ''),
    NULLIF(TRIM(v_worker.assigned_team), ''),
    NULLIF(TRIM(v_complaint.assigned_team), ''),
    'Sanitation Squad'
  );

  v_priority := COALESCE(NULLIF(TRIM(p_priority), ''), v_complaint.urgency, 'Medium');
  IF v_priority NOT IN ('Low', 'Medium', 'High') THEN
    v_priority := 'Medium';
  END IF;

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
    reported_latitude,
    reported_longitude,
    area,
    priority,
    assigned_by,
    assigned_at,
    target_date,
    status,
    updated_at
  )
  VALUES (
    p_task_id,
    v_clean_complaint_id,
    p_worker_id,
    COALESCE(v_worker.full_name, ''),
    COALESCE(v_worker.worker_code, ''),
    v_team,
    COALESCE(
      NULLIF(TRIM(p_description), ''),
      CASE
        WHEN v_has_complaint THEN 'Field sanitation resolution for ' || v_complaint.title
        ELSE 'Field sanitation cleaning task ' || p_task_id
      END
    ),
    COALESCE(v_complaint.state_name, v_worker.state_name, ''),
    COALESCE(v_complaint.district_name, v_worker.district_name, ''),
    COALESCE(NULLIF(v_complaint.village_name, ''), NULLIF(v_complaint.city_name, ''), v_worker.village_name, ''),
    v_complaint.reported_latitude,
    v_complaint.reported_longitude,
    v_location_label,
    v_priority,
    auth.uid(),
    now(),
    COALESCE(p_target_date, now() + interval '48 hours'),
    'Assigned',
    now()
  )
  ON CONFLICT (id) DO UPDATE SET
    complaint_id = EXCLUDED.complaint_id,
    assigned_worker_id = EXCLUDED.assigned_worker_id,
    assigned_worker_name = EXCLUDED.assigned_worker_name,
    assigned_worker_code = EXCLUDED.assigned_worker_code,
    assigned_team = EXCLUDED.assigned_team,
    description = EXCLUDED.description,
    area = EXCLUDED.area,
    priority = EXCLUDED.priority,
    assigned_by = EXCLUDED.assigned_by,
    target_date = EXCLUDED.target_date,
    status = 'Assigned',
    updated_at = now();

  IF v_has_complaint THEN
    UPDATE public.complaints
    SET
      status = CASE WHEN status IN ('submitted', 'under_review', 'verified') THEN 'worker_assigned' ELSE status END,
      assigned_worker_id = p_worker_id,
      assigned_worker_name = COALESCE(v_worker.full_name, ''),
      assigned_worker_code = COALESCE(v_worker.worker_code, ''),
      assigned_team = v_team,
      task_id = p_task_id,
      updated_at = now()
    WHERE id = v_clean_complaint_id;

    INSERT INTO public.complaint_history (
      complaint_id,
      previous_status,
      new_status,
      updated_by_user_id,
      actor_role,
      actor_name,
      public_update_message,
      internal_admin_note
    )
    VALUES (
      v_clean_complaint_id,
      v_complaint.status,
      CASE WHEN v_complaint.status IN ('submitted', 'under_review', 'verified') THEN 'worker_assigned' ELSE v_complaint.status END,
      auth.uid(),
      'authority',
      v_admin_name,
      'Assigned cleaning task ' || p_task_id || ' to ' ||
        CASE WHEN v_worker.full_name IS NOT NULL THEN v_worker.full_name || ' (' || v_team || ')' ELSE v_team END || '.',
      'Task priority: ' || v_priority
    );
  END IF;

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
      'Task Reassigned (' || COALESCE(v_clean_complaint_id, p_task_id) || ')',
      'Task ' || p_task_id || ' (' || COALESCE(v_complaint.category, 'Sanitation') || ' at ' || v_location_label || ') has been reassigned to another worker.',
      'worker_assignment_changed',
      v_clean_complaint_id,
      'notif:worker_reassigned_away:' || COALESCE(v_clean_complaint_id, p_task_id) || ':' || v_prev_worker_id::text || ':' || extract(epoch from now())::bigint::text,
      jsonb_build_object(
        'link', '/worker/tasks',
        'complaint_id', v_clean_complaint_id,
        'task_id', p_task_id
      )
    )
    ON CONFLICT (idempotency_key) DO NOTHING;

    UPDATE public.profiles
    SET
      active_assignments_count = (
        SELECT COUNT(*)::integer FROM public.cleaning_tasks
        WHERE assigned_worker_id = v_prev_worker_id AND status IN ('Assigned', 'Accepted', 'In Progress')
      ),
      updated_at = now()
    WHERE id = v_prev_worker_id;
  END IF;

  -- Send instant targeted notification ONLY to the assigned worker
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
      'New Cleaning Task Assigned (' || COALESCE(v_clean_complaint_id, p_task_id) || ')',
      COALESCE('Complaint ' || v_clean_complaint_id, 'Task ' || p_task_id) ||
        ' • Category: ' || COALESCE(v_complaint.category, 'Sanitation') ||
        ' • Urgency: ' || v_priority ||
        ' • Location: ' || v_location_label || '. Tap to open task and start field work.',
      'worker_assigned',
      v_clean_complaint_id,
      'notif:worker_assigned:' || COALESCE(v_clean_complaint_id, p_task_id) || ':' || p_worker_id::text || ':' || p_task_id,
      jsonb_build_object(
        'link', '/worker/tasks',
        'complaint_id', v_clean_complaint_id,
        'task_id', p_task_id,
        'category', COALESCE(v_complaint.category, 'Sanitation'),
        'urgency', v_priority,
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

  -- Notify the citizen that a worker/team has been assigned (when linked to a complaint)
  IF v_has_complaint THEN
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
      'Sanitation Worker Assigned (' || v_clean_complaint_id || ')',
      'A sanitation worker (' || COALESCE(v_worker.full_name, v_team) || ') has been assigned to resolve your complaint ' || v_clean_complaint_id || ' at ' || v_location_label || '.',
      'worker_assigned',
      v_clean_complaint_id,
      'notif:citizen_worker_assigned:' || v_clean_complaint_id || ':' || p_task_id,
      jsonb_build_object(
        'link', '/citizen/complaints/' || v_clean_complaint_id,
        'complaint_id', v_clean_complaint_id,
        'task_id', p_task_id,
        'worker_name', COALESCE(v_worker.full_name, v_team)
      )
    )
    ON CONFLICT (idempotency_key) DO NOTHING;
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'complaint_id', v_clean_complaint_id,
    'task_id', p_task_id,
    'assigned_worker_id', p_worker_id,
    'assigned_worker_name', COALESCE(v_worker.full_name, ''),
    'assigned_worker_code', COALESCE(v_worker.worker_code, '')
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.admin_assign_worker_task(TEXT, TEXT, UUID, TEXT, TEXT, TIMESTAMPTZ, TEXT, TEXT) TO authenticated;

-- Fix invalid column references in `public.worker_update_task_progress`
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
  v_points_result public.green_points_transactions;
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
    acknowledged_at = CASE WHEN p_task_status = 'Accepted' AND acknowledged_at IS NULL THEN now() ELSE acknowledged_at END,
    started_at = CASE WHEN p_task_status = 'In Progress' AND started_at IS NULL THEN now() ELSE started_at END,
    completed_at = CASE WHEN p_task_status = 'Completed' THEN now() ELSE completed_at END,
    completion_remarks = COALESCE(NULLIF(TRIM(p_notes), ''), completion_remarks),
    before_photo_url = COALESCE(NULLIF(TRIM(p_before_photo_url), ''), before_photo_url),
    after_photo_url = COALESCE(NULLIF(TRIM(p_after_photo_url), ''), after_photo_url),
    updated_at = now()
  WHERE complaint_id = p_complaint_id;

  UPDATE public.complaints
  SET
    status = v_new_complaint_status,
    before_work_photo_url = COALESCE(NULLIF(TRIM(p_before_photo_url), ''), before_work_photo_url),
    after_work_photo_url = COALESCE(NULLIF(TRIM(p_after_photo_url), ''), after_work_photo_url),
    resolution_photo_url = COALESCE(NULLIF(TRIM(p_after_photo_url), ''), resolution_photo_url),
    authority_remarks = COALESCE(NULLIF(TRIM(p_notes), ''), authority_remarks),
    worker_started_at = CASE WHEN p_task_status = 'In Progress' AND worker_started_at IS NULL THEN now() ELSE worker_started_at END,
    worker_completed_at = CASE WHEN p_task_status = 'Completed' THEN now() ELSE worker_completed_at END,
    resolved_at = CASE WHEN v_new_complaint_status = 'resolved' THEN now() ELSE resolved_at END,
    updated_at = now()
  WHERE id = p_complaint_id;

  INSERT INTO public.complaint_history (
    complaint_id,
    previous_status,
    new_status,
    updated_by_user_id,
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
    v_points_result := public.award_green_points_atomic(
      v_complaint.citizen_user_id,
      10,
      'Resolved Sanitation Complaint (' || p_complaint_id || ')',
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

  PERFORM public.worker_update_duty_heartbeat(NULL, true);

  RETURN jsonb_build_object(
    'success', true,
    'complaint_id', p_complaint_id,
    'complaint_status', v_new_complaint_status,
    'task_status', p_task_status
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.worker_update_task_progress(TEXT, TEXT, TEXT, TEXT, TEXT) TO authenticated;
