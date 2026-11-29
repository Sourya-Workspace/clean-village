-- ============================================================================
-- CleanVillage - Additive Migration: Award +10 Green Points on Verification
--                AND +10 Green Points on Resolution (Stage-Specific Idempotency)
-- Migration: 20261129000008_award_points_on_resolution_only.sql
-- ============================================================================
-- Purpose:
-- 1. Updates `public.transition_complaint_status` to award stage-specific
--    Green Points rewards without verification suppressing resolution:
--      - `verified`: Awards +10 Green Points once per complaint using canonical
--        key `gp:complaint_verified:<complaint_id>` and reason
--        `Verified Sanitation Complaint (<complaint_id>)`.
--      - `resolved`: Awards +10 additional Green Points once per complaint using
--        canonical key `gp:complaint_resolved:<complaint_id>` and reason
--        `Resolved Sanitation Complaint (<complaint_id>)`.
--      - Maximum total per complaint across verification + resolution: 20 points.
--      - Reopening and re-verifying or re-resolving never duplicates either
--        stage's reward.
-- 2. Updates `public.credit_complaint_resolution_points_internal` (invoked when
--    an assigned worker completes a complaint-linked cleaning task) to award
--    the +10 resolution reward using canonical key
--    `gp:complaint_resolved:<complaint_id>` and reason
--    `Resolved Sanitation Complaint (<complaint_id>)`.
-- 3. Historical Resolution Idempotency Compatibility:
--    - Both Admin resolution (`transition_complaint_status`) and Worker task
--      completion (`credit_complaint_resolution_points_internal`) check for:
--        a) Canonical resolution key `gp:complaint_resolved:<complaint_id>`, OR
--        b) Any legacy transaction recorded under `gp:complaint_verified:<complaint_id>`
--           whose reason explicitly identifies it as a resolution reward
--           (`gpt.reason ILIKE 'Resolved Sanitation Complaint%'` or
--           `gpt.reason ILIKE 'Sanitation Issue Resolved%'`).
--    - Does NOT classify a transaction as a resolution reward based on author
--      role. Normal verification transactions (`gp:complaint_verified:<id>`
--      with reason `'Verified Sanitation Complaint ...'`) are recognized
--      strictly as verification rewards and NEVER suppress the +10 resolution
--      reward.
-- 4. Preserves all SECURITY DEFINER, `SET search_path = ''`, REVOKE/GRANT
--    protections, row locking (`FOR UPDATE`), ownership checks, and historical
--    transactions. Leaves `trg_on_complaint_status_reward` dropped.
-- ============================================================================

-- 1. Update private worker helper to credit +10 resolution Green Points using
--    canonical resolution key `gp:complaint_resolved:<complaint_id>` with
--    historical resolution transaction compatibility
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

  -- Canonical resolution idempotency key shared with public.transition_complaint_status
  v_final_key := 'gp:complaint_resolved:' || p_complaint_id;
  v_reason := 'Resolved Sanitation Complaint (' || p_complaint_id || ')';

  -- Return existing resolution transaction without double-crediting if already awarded:
  -- 1) Canonical `gp:complaint_resolved:<complaint_id>` transaction, OR
  -- 2) Legacy transaction recorded under `gp:complaint_verified:<complaint_id>` whose
  --    reason explicitly identifies it as a resolution reward
  SELECT gpt.* INTO v_existing_tx
  FROM public.green_points_transactions gpt
  WHERE gpt.idempotency_key = v_final_key
     OR (
       gpt.idempotency_key = 'gp:complaint_verified:' || p_complaint_id
       AND (
         gpt.reason ILIKE 'Resolved Sanitation Complaint%'
         OR gpt.reason ILIKE 'Sanitation Issue Resolved%'
       )
     )
  ORDER BY gpt.created_at ASC
  LIMIT 1;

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

REVOKE ALL ON FUNCTION public.credit_complaint_resolution_points_internal(TEXT) FROM PUBLIC, anon, authenticated;

-- 2. Update public.transition_complaint_status to award +10 on verified
--    (`gp:complaint_verified:<complaint_id>`) AND +10 on resolved
--    (`gp:complaint_resolved:<complaint_id>`) with historical resolution compatibility
CREATE OR REPLACE FUNCTION public.transition_complaint_status(
  p_complaint_id TEXT,
  p_new_status TEXT,
  p_public_message TEXT DEFAULT '',
  p_internal_note TEXT DEFAULT NULL,
  p_assigned_team TEXT DEFAULT NULL,
  p_rejection_reason TEXT DEFAULT NULL,
  p_resolution_photo_url TEXT DEFAULT NULL
)
RETURNS public.complaints
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_caller_role TEXT;
  v_caller_name TEXT;
  v_complaint public.complaints;
  v_old_status TEXT;
  v_valid_transition BOOLEAN := false;
  v_notif_title TEXT;
  v_notif_message TEXT;
  v_public_note TEXT;
  v_history_id UUID;
BEGIN
  SELECT role, full_name INTO v_caller_role, v_caller_name
  FROM public.profiles
  WHERE id = auth.uid();

  IF v_caller_role IS DISTINCT FROM 'authority' AND v_caller_role IS DISTINCT FROM 'worker' THEN
    RAISE EXCEPTION 'Unauthorized: Citizens cannot directly change complaint lifecycle statuses.';
  END IF;

  SELECT * INTO v_complaint
  FROM public.complaints
  WHERE id = p_complaint_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Complaint % not found.', p_complaint_id;
  END IF;

  v_old_status := v_complaint.status;

  IF v_old_status = p_new_status THEN
    RETURN v_complaint;
  END IF;

  -- Workers can only move assigned complaints to in_progress
  IF v_caller_role = 'worker' THEN
    IF v_complaint.assigned_worker_id IS DISTINCT FROM auth.uid() OR p_new_status <> 'in_progress' THEN
      RAISE EXCEPTION 'Workers may only mark their own assigned complaints as in_progress.';
    END IF;
  END IF;

  -- Validate permitted status transitions
  IF v_old_status = 'submitted' AND p_new_status IN ('under_review', 'verified', 'rejected') THEN
    v_valid_transition := true;
  ELSIF v_old_status = 'under_review' AND p_new_status IN ('verified', 'worker_assigned', 'rejected') THEN
    v_valid_transition := true;
  ELSIF v_old_status = 'verified' AND p_new_status IN ('worker_assigned', 'in_progress', 'resolved', 'rejected') THEN
    v_valid_transition := true;
  ELSIF v_old_status = 'worker_assigned' AND p_new_status IN ('in_progress', 'resolved') THEN
    v_valid_transition := true;
  ELSIF v_old_status = 'in_progress' AND p_new_status IN ('resolved') THEN
    v_valid_transition := true;
  ELSIF v_old_status = 'resolved' AND p_new_status IN ('reopened') THEN
    v_valid_transition := true;
  ELSIF v_old_status = 'rejected' AND p_new_status IN ('reopened', 'under_review', 'verified') THEN
    v_valid_transition := true;
  ELSIF v_old_status = 'reopened' AND p_new_status IN ('under_review', 'verified', 'worker_assigned', 'in_progress', 'resolved', 'rejected') THEN
    v_valid_transition := true;
  END IF;

  IF NOT v_valid_transition THEN
    RAISE EXCEPTION 'Invalid status transition from "%" to "%".', v_old_status, p_new_status;
  END IF;

  IF p_new_status = 'rejected' AND COALESCE(TRIM(p_rejection_reason), TRIM(p_public_message), '') = '' THEN
    RAISE EXCEPTION 'A rejection explanation is required when marking a complaint as Not Approved.';
  END IF;

  -- Build readable public update message (never includes p_internal_note)
  v_public_note := COALESCE(
    NULLIF(TRIM(p_public_message), ''),
    CASE p_new_status
      WHEN 'under_review' THEN 'Your complaint is now under verification by the CleanVillage team.'
      WHEN 'verified' THEN 'Complaint verified by the sanitation authority.'
      WHEN 'worker_assigned' THEN 'Sanitation worker/team (' || COALESCE(NULLIF(TRIM(p_assigned_team), ''), 'Sanitation Squad') || ') assigned.'
      WHEN 'in_progress' THEN 'Cleaning work has started at the reported location.'
      WHEN 'resolved' THEN 'Sanitation issue has been cleaned and marked as resolved.'
      WHEN 'reopened' THEN 'Complaint has been reopened for further attention.'
      WHEN 'rejected' THEN 'Complaint could not be approved: ' || COALESCE(NULLIF(TRIM(p_rejection_reason), ''), 'See review explanation.')
      ELSE 'Status updated to ' || p_new_status
    END
  );

  -- Update complaint record
  UPDATE public.complaints
  SET
    status = p_new_status,
    assigned_team = COALESCE(NULLIF(TRIM(p_assigned_team), ''), assigned_team),
    authority_remarks = CASE
      WHEN NULLIF(TRIM(p_public_message), '') IS NOT NULL THEN TRIM(p_public_message)
      ELSE authority_remarks
    END,
    rejection_reason = CASE
      WHEN p_new_status = 'rejected' THEN COALESCE(NULLIF(TRIM(p_rejection_reason), ''), TRIM(p_public_message))
      ELSE rejection_reason
    END,
    resolution_photo_url = COALESCE(NULLIF(TRIM(p_resolution_photo_url), ''), resolution_photo_url),
    points_awarded = CASE
      WHEN p_new_status IN ('verified', 'resolved') THEN true
      ELSE points_awarded
    END,
    resolved_at = CASE
      WHEN p_new_status = 'resolved' THEN now()
      ELSE resolved_at
    END,
    updated_at = now()
  WHERE id = p_complaint_id
  RETURNING * INTO v_complaint;

  -- Insert complaint history entry (separating public_update_message and internal_admin_note)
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
    p_complaint_id,
    v_old_status,
    p_new_status,
    auth.uid(),
    v_caller_role,
    COALESCE(NULLIF(TRIM(v_caller_name), ''), 'Sanitation Authority'),
    v_public_note,
    NULLIF(TRIM(p_internal_note), '')
  )
  RETURNING id INTO v_history_id;

  -- Build citizen status notification
  CASE p_new_status
    WHEN 'under_review' THEN
      v_notif_title := 'Complaint Under Verification';
      v_notif_message := 'Your complaint ' || p_complaint_id || ' is being reviewed by the CleanVillage team.';
    WHEN 'verified' THEN
      v_notif_title := 'Complaint Verified';
      v_notif_message := 'Your complaint ' || p_complaint_id || ' has been verified. The next steps will be updated as work progresses.';
    WHEN 'worker_assigned' THEN
      v_notif_title := 'Cleaning Team Assigned';
      v_notif_message := 'A sanitation worker has been assigned to your complaint ' || p_complaint_id || '.';
    WHEN 'in_progress' THEN
      v_notif_title := 'Cleaning Work Started';
      v_notif_message := 'Work on your reported sanitation issue ' || p_complaint_id || ' is now in progress.';
    WHEN 'resolved' THEN
      v_notif_title := 'Complaint Resolved';
      v_notif_message := 'The sanitation issue you reported under complaint ' || p_complaint_id || ' has been marked as resolved. Please review the latest status in your CleanVillage account.';
    WHEN 'reopened' THEN
      v_notif_title := 'Complaint Reopened';
      v_notif_message := 'Your complaint ' || p_complaint_id || ' has been reopened for further attention.';
    WHEN 'rejected' THEN
      v_notif_title := 'Complaint Update';
      v_notif_message := 'Your complaint ' || p_complaint_id || ' could not be approved at this stage. Please check the complaint details for the review explanation, if available.';
    ELSE
      v_notif_title := 'Complaint Status Updated';
      v_notif_message := 'Your complaint ' || p_complaint_id || ' status is now ' || p_new_status || '.';
  END CASE;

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
    v_notif_title,
    v_notif_message,
    'complaint_status',
    p_complaint_id,
    'notif:status:' || p_complaint_id || ':' || v_history_id::text,
    jsonb_build_object(
      'link', '/citizen/complaints/' || p_complaint_id,
      'complaint_id', p_complaint_id,
      'previous_status', v_old_status,
      'new_status', p_new_status
    )
  )
  ON CONFLICT (idempotency_key) DO NOTHING;

  -- Award stage-specific +10 Green Points:
  -- 1) Verified: +10 pts with canonical key `gp:complaint_verified:<complaint_id>`
  -- 2) Resolved: +10 pts with canonical key `gp:complaint_resolved:<complaint_id>`
  --    (unless a canonical resolution transaction OR a legacy transaction recorded
  --    under `gp:complaint_verified:<complaint_id>` with a resolution reason exists)
  IF p_new_status = 'verified' THEN
    IF NOT EXISTS (
      SELECT 1
      FROM public.green_points_transactions gpt
      WHERE gpt.idempotency_key = 'gp:complaint_verified:' || p_complaint_id
    ) THEN
      PERFORM public.award_green_points_atomic(
        v_complaint.citizen_user_id,
        10,
        'Verified Sanitation Complaint (' || p_complaint_id || ')',
        p_complaint_id,
        'gp:complaint_verified:' || p_complaint_id
      );
    END IF;
  ELSIF p_new_status = 'resolved' THEN
    IF NOT EXISTS (
      SELECT 1
      FROM public.green_points_transactions gpt
      WHERE gpt.idempotency_key = 'gp:complaint_resolved:' || p_complaint_id
         OR (
           gpt.idempotency_key = 'gp:complaint_verified:' || p_complaint_id
           AND (
             gpt.reason ILIKE 'Resolved Sanitation Complaint%'
             OR gpt.reason ILIKE 'Sanitation Issue Resolved%'
           )
         )
    ) THEN
      PERFORM public.award_green_points_atomic(
        v_complaint.citizen_user_id,
        10,
        'Resolved Sanitation Complaint (' || p_complaint_id || ')',
        p_complaint_id,
        'gp:complaint_resolved:' || p_complaint_id
      );
    END IF;
  END IF;

  RETURN v_complaint;
END;
$$;

REVOKE ALL ON FUNCTION public.transition_complaint_status(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.transition_complaint_status(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT) TO authenticated, service_role;
