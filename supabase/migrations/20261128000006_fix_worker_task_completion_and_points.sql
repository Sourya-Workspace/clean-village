-- ============================================================================
-- CleanVillage - Additive Migration: Hardened Worker Task Completion &
--                Atomic Green Points Credit
-- Migration: 20261128000006_fix_worker_task_completion_and_points.sql
-- ============================================================================
-- Prerequisites:
--   1. Apply `20261108000004_fix_cleaning_tasks_rpc_columns.sql` first.
--   2. `20261128000005_secure_profiles_leaderboard_rls.sql` is already applied.
--   3. Apply this migration (`20261128000006_fix_worker_task_completion_and_points.sql`).
--
-- Security & Correctness Guarantees:
-- 1. Leaves `public.award_green_points_atomic` unchanged (authority / service_role only).
-- 2. Creates private helper `public.credit_complaint_resolution_points_internal(TEXT)`
--    with `SECURITY DEFINER`, `SET search_path = ''`, and `REVOKE ALL` from
--    `PUBLIC`, `anon`, and `authenticated` so it is uncallable via PostgREST.
-- 3. Uses NULL-safe `IS DISTINCT FROM` checks for worker role, approval status,
--    and active account state.
-- 4. Locks the parent complaint row (`FOR UPDATE`) and the worker's specific
--    `cleaning_tasks` row (`FOR UPDATE`, using exact `task_id` when populated or
--    `SELECT ... INTO STRICT ... FOR UPDATE` with explicit `NO_DATA_FOUND` and
--    `TOO_MANY_ROWS` handlers when `task_id` is empty).
-- 5. Enforces forward-only task and complaint status transitions, asserts exact
--    affected row counts (`ROW_COUNT = 1`), handles repeated requests idempotently,
--    and inserts `complaint_history` only when the complaint status changes.
-- 6. Credits +10 Green Points using canonical idempotency key
--    `gp:complaint_verified:<complaint_id>` and notification key
--    `notif:gp_credit:gp:complaint_verified:<complaint_id>`, matching
--    `public.transition_complaint_status` and `public.award_green_points_atomic`.
-- ============================================================================

-- 1. Private internal helper for worker complaint resolution point credit
CREATE OR REPLACE FUNCTION public.credit_complaint_resolution_points_internal(
  p_complaint_id TEXT
)
RETURNS public.green_points_transactions
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_worker_id UUID;
  v_worker public.profiles%ROWTYPE;
  v_complaint public.complaints%ROWTYPE;
  v_linked_task_id TEXT;
  v_points CONSTANT INTEGER := 10;
  v_reason TEXT;
  v_final_key TEXT;
  v_existing_tx public.green_points_transactions;
  v_new_balance INTEGER;
  v_new_tx public.green_points_transactions;
BEGIN
  v_worker_id := auth.uid();
  IF v_worker_id IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: Authentication required.';
  END IF;

  SELECT * INTO v_worker
  FROM public.profiles
  WHERE id = v_worker_id;

  IF NOT FOUND
     OR v_worker.role IS DISTINCT FROM 'worker'
     OR v_worker.worker_approval_status IS DISTINCT FROM 'approved'
     OR v_worker.account_active IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'Unauthorized: Active approved worker account required.';
  END IF;

  IF COALESCE(TRIM(p_complaint_id), '') = '' THEN
    RAISE EXCEPTION 'Complaint ID is required for resolution Green Points credit.';
  END IF;

  -- Lock complaint row to serialize concurrent Admin/Worker reward attempts
  SELECT * INTO v_complaint
  FROM public.complaints
  WHERE id = p_complaint_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Complaint % not found.', p_complaint_id;
  END IF;

  IF v_complaint.assigned_worker_id IS DISTINCT FROM v_worker_id THEN
    RAISE EXCEPTION 'Unauthorized: Worker is not assigned to complaint %.', p_complaint_id;
  END IF;

  IF v_complaint.status IS DISTINCT FROM 'resolved' THEN
    RAISE EXCEPTION 'Complaint % must be in resolved status before awarding resolution points.', p_complaint_id;
  END IF;

  v_linked_task_id := NULLIF(TRIM(COALESCE(v_complaint.task_id, '')), '');

  IF v_linked_task_id IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1
      FROM public.cleaning_tasks ct
      WHERE ct.id = v_linked_task_id
        AND ct.complaint_id = p_complaint_id
        AND ct.assigned_worker_id = v_worker_id
        AND ct.status = 'Completed'
    ) THEN
      RAISE EXCEPTION 'Completed cleaning task % not found for complaint % assigned to worker.', v_linked_task_id, p_complaint_id;
    END IF;
  ELSE
    IF NOT EXISTS (
      SELECT 1
      FROM public.cleaning_tasks ct
      WHERE ct.complaint_id = p_complaint_id
        AND ct.assigned_worker_id = v_worker_id
        AND ct.status = 'Completed'
    ) THEN
      RAISE EXCEPTION 'Completed cleaning task not found for complaint % assigned to worker.', p_complaint_id;
    END IF;
  END IF;

  -- Canonical idempotency key shared with public.transition_complaint_status
  v_final_key := 'gp:complaint_verified:' || p_complaint_id;
  v_reason := 'Verified Sanitation Complaint (' || p_complaint_id || ')';

  -- Return existing transaction without double-crediting if already awarded
  SELECT * INTO v_existing_tx
  FROM public.green_points_transactions
  WHERE idempotency_key = v_final_key;

  IF FOUND THEN
    RETURN v_existing_tx;
  END IF;

  UPDATE public.profiles
  SET
    green_points = green_points + v_points,
    total_points_earned = total_points_earned + v_points,
    updated_at = now()
  WHERE id = v_complaint.citizen_user_id
  RETURNING green_points INTO v_new_balance;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Recipient citizen profile (%) not found.', v_complaint.citizen_user_id;
  END IF;

  INSERT INTO public.green_points_transactions (
    user_id,
    complaint_id,
    transaction_type,
    points_amount,
    balance_after,
    reason,
    idempotency_key,
    authorized_by_user_id
  )
  VALUES (
    v_complaint.citizen_user_id,
    p_complaint_id,
    'credit',
    v_points,
    v_new_balance,
    v_reason,
    v_final_key,
    v_worker_id
  )
  RETURNING * INTO v_new_tx;

  INSERT INTO public.notifications (
    recipient_user_id,
    title,
    message,
    type,
    related_complaint_id,
    related_transaction_id,
    idempotency_key,
    metadata
  )
  VALUES (
    v_complaint.citizen_user_id,
    'Green Points Credited!',
    'Green Points have been credited to your account. You received ' || v_points || ' points for ' || v_reason || '. Your updated balance is ' || v_new_balance || ' points.',
    'green_points',
    p_complaint_id,
    v_new_tx.id,
    'notif:gp_credit:' || v_final_key,
    jsonb_build_object(
      'link', '/citizen/rewards',
      'points_credited', v_points,
      'updated_balance', v_new_balance,
      'reason', v_reason,
      'complaint_id', p_complaint_id
    )
  )
  ON CONFLICT (idempotency_key) DO NOTHING;

  RETURN v_new_tx;
END;
$$;

-- Block direct execution by PUBLIC, anon, and authenticated
REVOKE ALL ON FUNCTION public.credit_complaint_resolution_points_internal(TEXT) FROM PUBLIC, anon, authenticated;

-- 2. Replace worker_update_task_progress with hardened ownership, ambiguity checks & row-count assertions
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
SET search_path = ''
AS $$
DECLARE
  v_worker_id UUID;
  v_worker public.profiles%ROWTYPE;
  v_worker_name TEXT;
  v_complaint public.complaints%ROWTYPE;
  v_task public.cleaning_tasks%ROWTYPE;
  v_linked_task_id TEXT;
  v_updated_task_rows INTEGER := 0;
  v_updated_complaint_rows INTEGER := 0;
  v_old_task_status TEXT;
  v_old_complaint_status TEXT;
  v_new_complaint_status TEXT;
  v_task_status_changed BOOLEAN := false;
  v_complaint_status_changed BOOLEAN := false;
  v_admin RECORD;
  v_points_result public.green_points_transactions;
BEGIN
  v_worker_id := auth.uid();
  IF v_worker_id IS NULL THEN
    RAISE EXCEPTION 'Unauthorized: Authentication required.';
  END IF;

  IF p_task_status IS DISTINCT FROM 'Accepted'
     AND p_task_status IS DISTINCT FROM 'In Progress'
     AND p_task_status IS DISTINCT FROM 'Completed' THEN
    RAISE EXCEPTION 'Invalid task status "%". Expected Accepted, In Progress, or Completed.', p_task_status;
  END IF;

  SELECT * INTO v_worker
  FROM public.profiles
  WHERE id = v_worker_id;

  IF NOT FOUND
     OR v_worker.role IS DISTINCT FROM 'worker'
     OR v_worker.worker_approval_status IS DISTINCT FROM 'approved'
     OR v_worker.account_active IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'Unauthorized: Active approved worker account required.';
  END IF;

  v_worker_name := COALESCE(NULLIF(TRIM(v_worker.full_name), ''), 'Sanitation Worker');

  -- Lock complaint row first (serializes with public.transition_complaint_status and public.admin_assign_worker_task)
  SELECT * INTO v_complaint
  FROM public.complaints
  WHERE id = p_complaint_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Complaint % not found.', p_complaint_id;
  END IF;

  IF v_complaint.assigned_worker_id IS DISTINCT FROM v_worker_id THEN
    RAISE EXCEPTION 'Unauthorized: You can only update complaints assigned to you.';
  END IF;

  IF v_complaint.status = 'rejected' THEN
    RAISE EXCEPTION 'Cannot update worker task progress for a rejected complaint (%).', p_complaint_id;
  END IF;

  IF v_complaint.status IN ('submitted', 'under_review') THEN
    RAISE EXCEPTION 'Cannot update worker task progress while complaint % is in "%" status awaiting Administrator verification.', p_complaint_id, v_complaint.status;
  END IF;

  IF v_complaint.status NOT IN ('verified', 'worker_assigned', 'in_progress', 'resolved', 'reopened') THEN
    RAISE EXCEPTION 'Cannot update worker task progress for complaint % in status "%".', p_complaint_id, v_complaint.status;
  END IF;

  -- Unambiguous task selection & row locking
  v_linked_task_id := NULLIF(TRIM(COALESCE(v_complaint.task_id, '')), '');

  IF v_linked_task_id IS NOT NULL THEN
    SELECT * INTO v_task
    FROM public.cleaning_tasks
    WHERE id = v_linked_task_id
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Linked cleaning task % for complaint % not found.', v_linked_task_id, p_complaint_id;
    END IF;

    IF v_task.complaint_id IS DISTINCT FROM p_complaint_id THEN
      RAISE EXCEPTION 'Cleaning task % does not belong to complaint %.', v_linked_task_id, p_complaint_id;
    END IF;

    IF v_task.assigned_worker_id IS DISTINCT FROM v_worker_id THEN
      RAISE EXCEPTION 'Unauthorized: Cleaning task % is not assigned to your worker account.', v_linked_task_id;
    END IF;

    IF v_task.status = 'Cancelled' THEN
      RAISE EXCEPTION 'Cannot update cancelled cleaning task %.', v_linked_task_id;
    END IF;
  ELSE
    -- Single-statement strict lookup with row locking when complaints.task_id is empty
    BEGIN
      SELECT * INTO STRICT v_task
      FROM public.cleaning_tasks
      WHERE complaint_id = p_complaint_id
        AND assigned_worker_id = v_worker_id
        AND status <> 'Cancelled'
      FOR UPDATE;
    EXCEPTION
      WHEN NO_DATA_FOUND THEN
        RAISE EXCEPTION 'Unauthorized or missing task: No active cleaning task found for complaint % assigned to your worker account.', p_complaint_id;
      WHEN TOO_MANY_ROWS THEN
        RAISE EXCEPTION 'Ambiguous task state: Multiple active cleaning tasks found for complaint %. Please contact the Administrator.', p_complaint_id;
    END;
  END IF;

  v_old_task_status := v_task.status;
  v_old_complaint_status := v_complaint.status;

  -- Prevent completing or progressing a stale already-completed task on a reopened (or non-resolved) complaint
  IF v_old_task_status = 'Completed' AND v_old_complaint_status <> 'resolved' THEN
    RAISE EXCEPTION 'Cannot update or complete an already-completed cleaning task (%) while complaint % is in "%" status. The Administrator must reassign or reset the task first.', v_task.id, p_complaint_id, v_old_complaint_status;
  END IF;

  -- Idempotent no-op ONLY when task is already Completed, complaint is already resolved, and points_awarded is true
  IF v_old_task_status = 'Completed'
     AND p_task_status = 'Completed'
     AND v_old_complaint_status = 'resolved'
     AND v_complaint.points_awarded IS TRUE THEN
    RETURN jsonb_build_object(
      'success', true,
      'idempotent_noop', true,
      'complaint_id', p_complaint_id,
      'task_id', v_task.id,
      'complaint_status', v_old_complaint_status,
      'task_status', v_old_task_status
    );
  END IF;

  -- Prevent invalid backward task status transitions
  IF v_old_task_status = 'Completed' AND p_task_status <> 'Completed' THEN
    RAISE EXCEPTION 'Invalid task status transition from "Completed" to "%".', p_task_status;
  END IF;

  IF v_old_task_status = 'In Progress' AND p_task_status = 'Accepted' THEN
    RAISE EXCEPTION 'Invalid backward task status transition from "In Progress" to "Accepted".';
  END IF;

  IF v_old_complaint_status = 'resolved' AND p_task_status <> 'Completed' THEN
    RAISE EXCEPTION 'Cannot move resolved complaint % back to task status "%".', p_complaint_id, p_task_status;
  END IF;

  -- Determine target complaint status without regressing an in_progress or resolved complaint backward
  v_new_complaint_status := CASE
    WHEN p_task_status = 'Accepted' THEN
      CASE
        WHEN v_old_complaint_status = 'in_progress' THEN 'in_progress'
        ELSE 'worker_assigned'
      END
    WHEN p_task_status = 'In Progress' THEN 'in_progress'
    WHEN p_task_status = 'Completed' THEN 'resolved'
    ELSE v_old_complaint_status
  END;

  v_task_status_changed := (v_old_task_status IS DISTINCT FROM p_task_status);
  v_complaint_status_changed := (v_old_complaint_status IS DISTINCT FROM v_new_complaint_status);

  -- When accepting a reassigned task (status = 'Assigned') on a reopened complaint,
  -- atomically clear previous-run worker task fields and worker-generated complaint evidence
  IF p_task_status = 'Accepted'
     AND v_old_complaint_status = 'reopened'
     AND v_old_task_status = 'Assigned' THEN
    UPDATE public.cleaning_tasks
    SET
      acknowledged_at = NULL,
      started_at = NULL,
      completed_at = NULL,
      completion_remarks = NULL,
      before_photo_url = NULL,
      after_photo_url = NULL,
      updated_at = now()
    WHERE id = v_task.id
      AND complaint_id = p_complaint_id
      AND assigned_worker_id = v_worker_id;

    UPDATE public.complaints
    SET
      before_work_photo_url = NULL,
      after_work_photo_url = NULL,
      resolution_photo_url = NULL,
      worker_started_at = NULL,
      worker_completed_at = NULL,
      updated_at = now()
    WHERE id = p_complaint_id
      AND assigned_worker_id = v_worker_id;
  END IF;

  -- Update ONLY the locked task row and assert exactly 1 row was updated
  UPDATE public.cleaning_tasks
  SET
    status = p_task_status,
    acknowledged_at = CASE
      WHEN p_task_status IN ('Accepted', 'In Progress', 'Completed') AND acknowledged_at IS NULL THEN now()
      ELSE acknowledged_at
    END,
    started_at = CASE
      WHEN p_task_status IN ('In Progress', 'Completed') AND started_at IS NULL THEN now()
      ELSE started_at
    END,
    completed_at = CASE
      WHEN p_task_status = 'Completed' AND completed_at IS NULL THEN now()
      ELSE completed_at
    END,
    completion_remarks = COALESCE(NULLIF(TRIM(p_notes), ''), completion_remarks),
    before_photo_url = COALESCE(NULLIF(TRIM(p_before_photo_url), ''), before_photo_url),
    after_photo_url = COALESCE(NULLIF(TRIM(p_after_photo_url), ''), after_photo_url),
    updated_at = now()
  WHERE id = v_task.id
    AND complaint_id = p_complaint_id
    AND assigned_worker_id = v_worker_id;

  GET DIAGNOSTICS v_updated_task_rows = ROW_COUNT;
  IF v_updated_task_rows <> 1 THEN
    RAISE EXCEPTION 'Expected to update exactly 1 cleaning task row (% for complaint %), but updated %.', v_task.id, p_complaint_id, v_updated_task_rows;
  END IF;

  -- Update the locked complaint row and assert exactly 1 row was updated
  UPDATE public.complaints
  SET
    status = v_new_complaint_status,
    task_id = COALESCE(NULLIF(TRIM(task_id), ''), v_task.id),
    before_work_photo_url = COALESCE(NULLIF(TRIM(p_before_photo_url), ''), before_work_photo_url),
    after_work_photo_url = COALESCE(NULLIF(TRIM(p_after_photo_url), ''), after_work_photo_url),
    resolution_photo_url = COALESCE(NULLIF(TRIM(p_after_photo_url), ''), resolution_photo_url),
    worker_started_at = CASE
      WHEN p_task_status IN ('In Progress', 'Completed') AND worker_started_at IS NULL THEN now()
      ELSE worker_started_at
    END,
    worker_completed_at = CASE
      WHEN p_task_status = 'Completed' AND worker_completed_at IS NULL THEN now()
      ELSE worker_completed_at
    END,
    resolved_at = CASE
      WHEN v_new_complaint_status = 'resolved' AND resolved_at IS NULL THEN now()
      ELSE resolved_at
    END,
    points_awarded = CASE
      WHEN p_task_status = 'Completed' THEN true
      ELSE points_awarded
    END,
    updated_at = now()
  WHERE id = p_complaint_id
    AND assigned_worker_id = v_worker_id;

  GET DIAGNOSTICS v_updated_complaint_rows = ROW_COUNT;
  IF v_updated_complaint_rows <> 1 THEN
    RAISE EXCEPTION 'Expected to update exactly 1 complaint row (%), but updated %.', p_complaint_id, v_updated_complaint_rows;
  END IF;

  -- Insert complaint_history ONLY when the complaint status actually changes
  IF v_complaint_status_changed THEN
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
      v_old_complaint_status,
      v_new_complaint_status,
      v_worker_id,
      'worker',
      v_worker_name,
      COALESCE(
        NULLIF(TRIM(p_notes), ''),
        CASE
          WHEN p_task_status = 'In Progress' THEN 'Sanitation worker ' || v_worker_name || ' started field cleaning work.'
          WHEN p_task_status = 'Completed' THEN 'Sanitation worker ' || v_worker_name || ' completed the cleaning work and uploaded resolution evidence.'
          ELSE 'Task updated by sanitation worker.'
        END
      )
    );
  END IF;

  -- Send notifications and credit points
  IF p_task_status = 'In Progress' AND (v_task_status_changed OR v_complaint_status_changed) THEN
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
      'Sanitation worker ' || v_worker_name || ' has started cleaning work on your reported issue ' || p_complaint_id || '.',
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
        v_worker_name || ' (' || COALESCE(v_worker.worker_code, 'Worker') || ') started field work on complaint ' || p_complaint_id || '.',
        'work_started',
        p_complaint_id,
        'notif:work_started:admin:' || v_admin.id::text || ':' || p_complaint_id,
        jsonb_build_object('link', '/authority/complaints/' || p_complaint_id, 'complaint_id', p_complaint_id)
      )
      ON CONFLICT (idempotency_key) DO NOTHING;
    END LOOP;
  ELSIF p_task_status = 'Completed' THEN
    -- Credit +10 Green Points idempotently via private internal helper
    v_points_result := public.credit_complaint_resolution_points_internal(p_complaint_id);

    IF v_complaint_status_changed THEN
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
        'Sanitation worker ' || v_worker_name || ' has completed cleaning work for complaint ' || p_complaint_id || '. Thank you for helping keep your community clean!',
        'work_completed',
        p_complaint_id,
        'notif:work_completed:citizen:' || p_complaint_id,
        jsonb_build_object('link', '/citizen/complaints/' || p_complaint_id, 'complaint_id', p_complaint_id)
      )
      ON CONFLICT (idempotency_key) DO NOTHING;
    END IF;

    IF v_task_status_changed OR v_complaint_status_changed THEN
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
          v_worker_name || ' (' || COALESCE(v_worker.worker_code, 'Worker') || ') marked complaint ' || p_complaint_id || ' as completed with field evidence.',
          'work_completed',
          p_complaint_id,
          'notif:work_completed:admin:' || v_admin.id::text || ':' || p_complaint_id,
          jsonb_build_object('link', '/authority/complaints/' || p_complaint_id, 'complaint_id', p_complaint_id)
        )
        ON CONFLICT (idempotency_key) DO NOTHING;
      END LOOP;
    END IF;
  END IF;

  PERFORM public.worker_update_duty_heartbeat(NULL, true);

  RETURN jsonb_build_object(
    'success', true,
    'complaint_id', p_complaint_id,
    'task_id', v_task.id,
    'complaint_status', v_new_complaint_status,
    'task_status', p_task_status
  );
END;
$$;

REVOKE ALL ON FUNCTION public.worker_update_task_progress(TEXT, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.worker_update_task_progress(TEXT, TEXT, TEXT, TEXT, TEXT) TO authenticated;
