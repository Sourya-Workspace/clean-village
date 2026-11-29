import React, { useState, useMemo } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  Wrench,
  CheckCircle2,
  Clock,
  MapPin,
  AlertTriangle,
  Camera,
  ExternalLink,
  Bell,
  ShieldCheck,
  Power,
  Play,
  CheckCheck,
  FileText,
  UserCheck,
  XCircle,
  LogOut,
  Navigation,
  Sparkles,
  Image as ImageIcon,
} from 'lucide-react';
import { useApp, computeWorkerAvailability } from '../context/AppContext';
import DashboardLayout from '../components/DashboardLayout';
import {
  StatusBadge,
  PriorityBadge as UrgencyBadge,
  normalizeComplaintStatus,
} from '../components/StatusBadge';
import LiveCameraGeotagCapture from '../components/LiveCameraGeotagCapture';
import PushNotificationSettingsCard from '../components/PushNotificationSettingsCard';

/**
 * Module 7.4: Gate component that enforces Worker Approval & Active Status.
 * - Pending workers see the Approval Pending screen.
 * - Rejected or Deactivated workers see a clear notice and are blocked from worker actions.
 */
export function WorkerApprovalGate({ children }) {
  const { currentUser, workerRegistrations, workerRegistrationRequests, logout } = useApp();
  const navigate = useNavigate();

  if (!currentUser) {
    return null;
  }

  const regList = workerRegistrations || workerRegistrationRequests || [];
  const myReg = regList.find(
    (r) =>
      r.user_id === currentUser.id ||
      r.email?.toLowerCase() === currentUser.email?.toLowerCase()
  );

  const approvalStatus =
    currentUser.workerApprovalStatus ||
    currentUser.worker_approval_status ||
    myReg?.approval_status ||
    myReg?.status ||
    (currentUser.role === 'worker' ? 'approved' : 'not_applicable');

  if (approvalStatus === 'pending') {
    return (
      <div className="min-h-[80vh] flex items-center justify-center px-4 py-12 bg-stone-50">
        <div className="max-w-lg w-full bg-white rounded-3xl border border-amber-200 shadow-lg p-6 sm:p-8 text-center">
          <div className="w-16 h-16 rounded-2xl bg-amber-100 text-amber-700 flex items-center justify-center mx-auto mb-4">
            <Clock className="w-8 h-8" />
          </div>
          <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold bg-amber-100 text-amber-800 border border-amber-200 mb-3">
            PENDING ADMINISTRATOR APPROVAL
          </span>
          <h1 className="text-2xl font-extrabold text-stone-900 mb-2">
            Worker Registration Under Review
          </h1>
          <p className="text-sm text-stone-600 leading-relaxed mb-6">
            Your worker registration has been submitted successfully. Please wait for administrator approval before accessing the Sanitation Worker Dashboard.
          </p>

          <div className="bg-stone-50 rounded-2xl p-4 border border-stone-200 text-left space-y-2 text-xs text-stone-700 mb-6">
            <div className="flex justify-between gap-2">
              <span className="text-stone-500 font-medium">Applicant Name:</span>
              <span className="font-bold text-stone-900">{currentUser.fullName}</span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-stone-500 font-medium">Email:</span>
              <span className="font-semibold text-stone-800">{currentUser.email}</span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-stone-500 font-medium">Preferred Team:</span>
              <span className="font-semibold text-emerald-800">
                {myReg?.preferred_team || currentUser.assignedTeam || 'General Sanitation Squad'}
              </span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-stone-500 font-medium">Working Area:</span>
              <span className="font-semibold text-stone-800">
                {myReg?.working_area || currentUser.assignedArea || currentUser.village}
              </span>
            </div>
          </div>

          <div className="flex flex-col sm:flex-row gap-3 justify-center">
            <button
              type="button"
              onClick={async () => {
                await logout();
                navigate('/login');
              }}
              className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl bg-stone-900 hover:bg-stone-800 text-white text-sm font-bold transition"
            >
              <LogOut className="w-4 h-4" /> Sign Out
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (
    approvalStatus === 'rejected' ||
    approvalStatus === 'deactivated' ||
    currentUser.accountActive === false
  ) {
    return (
      <div className="min-h-[80vh] flex items-center justify-center px-4 py-12 bg-stone-50">
        <div className="max-w-lg w-full bg-white rounded-3xl border border-red-200 shadow-lg p-6 sm:p-8 text-center">
          <div className="w-16 h-16 rounded-2xl bg-red-100 text-red-700 flex items-center justify-center mx-auto mb-4">
            <XCircle className="w-8 h-8" />
          </div>
          <h1 className="text-2xl font-extrabold text-stone-900 mb-2">
            {approvalStatus === 'rejected'
              ? 'Worker Application Not Approved'
              : 'Worker Account Deactivated'}
          </h1>
          <p className="text-sm text-stone-600 leading-relaxed mb-4">
            {approvalStatus === 'rejected'
              ? `Your worker registration could not be approved.${
                  currentUser.workerRejectionReason || myReg?.rejection_reason
                    ? ` Reason: ${currentUser.workerRejectionReason || myReg?.rejection_reason}`
                    : ''
                }`
              : 'Your sanitation worker account has been deactivated by the Administrator. Please contact your sanitation supervisor for assistance.'}
          </p>
          <button
            type="button"
            onClick={async () => {
              await logout();
              navigate('/login');
            }}
            className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl bg-red-600 hover:bg-red-700 text-white text-sm font-bold transition"
          >
            <LogOut className="w-4 h-4" /> Return to Login
          </button>
        </div>
      </div>
    );
  }

  return children;
}

function getGoogleMapsUrl(complaint, task) {
  const lat =
    complaint?.reported_latitude ??
    complaint?.coordinates?.lat ??
    task?.reported_latitude;
  const lng =
    complaint?.reported_longitude ??
    complaint?.coordinates?.lng ??
    task?.reported_longitude;
  if (typeof lat === 'number' && typeof lng === 'number') {
    return `https://www.google.com/maps/search/?api=1&query=${lat},${lng}`;
  }
  const query = encodeURIComponent(
    complaint?.area || task?.area || complaint?.village || 'India'
  );
  return `https://www.google.com/maps/search/?api=1&query=${query}`;
}

/**
 * Interactive Task Action Modal for Worker:
 * Allows uploading Before-Work photo, After-Work photo (via Live Camera + GPS or Gallery),
 * entering field notes, and transitioning task to In Progress or Completed.
 */
function WorkerTaskUpdateModal({ task, complaint, initialAction, onClose, onSaved }) {
  const { workerUpdateTaskProgress } = useApp();
  const [targetStatus, setTargetStatus] = useState(
    initialAction || (task?.status === 'Assigned' ? 'In Progress' : 'Completed')
  );
  const [notes, setNotes] = useState(task?.workerNotes || task?.completionRemarks || '');
  const [beforePhotoData, setBeforePhotoData] = useState(null);
  const [afterPhotoData, setAfterPhotoData] = useState(null);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  const complaintId = complaint?.id || task?.complaintId || task?.complaint_id || null;
  const taskId = task?.id || complaint?.taskId || null;
  const headerRefId = complaintId || taskId;

  const handleSubmit = async (e) => {
    e.preventDefault();
    setErrorMsg('');

    if (targetStatus === 'Completed' && !notes.trim()) {
      setErrorMsg('Please enter field completion remarks before marking the work as Completed.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await workerUpdateTaskProgress(complaintId || taskId, {
        taskId,
        taskStatus: targetStatus,
        notes: notes.trim(),
        beforePhotoUrl:
          beforePhotoData?.photoUrl ||
          beforePhotoData?.dataUrl ||
          complaint?.before_work_photo_url ||
          complaint?.beforeWorkPhotoUrl ||
          task?.beforePhotoUrl ||
          task?.before_photo_url ||
          '',
        beforePhotoBlob: beforePhotoData?.photoBlob || beforePhotoData?.blob || null,
        beforePhotoMeta: beforePhotoData
          ? {
              captureSource: beforePhotoData.captureSource,
              cameraFacingMode: beforePhotoData.cameraFacingMode,
              gpsLatitude: beforePhotoData.gpsLatitude,
              gpsLongitude: beforePhotoData.gpsLongitude,
              gpsAccuracyMeters: beforePhotoData.gpsAccuracyMeters,
              capturedAt: beforePhotoData.capturedAt,
              mimeType: beforePhotoData.mimeType,
              fileSizeBytes: beforePhotoData.fileSizeBytes,
            }
          : {},
        afterPhotoUrl:
          afterPhotoData?.photoUrl ||
          afterPhotoData?.dataUrl ||
          complaint?.after_work_photo_url ||
          complaint?.afterWorkPhotoUrl ||
          task?.afterPhotoUrl ||
          task?.after_photo_url ||
          '',
        afterPhotoBlob: afterPhotoData?.photoBlob || afterPhotoData?.blob || null,
        afterPhotoMeta: afterPhotoData
          ? {
              captureSource: afterPhotoData.captureSource,
              cameraFacingMode: afterPhotoData.cameraFacingMode,
              gpsLatitude: afterPhotoData.gpsLatitude,
              gpsLongitude: afterPhotoData.gpsLongitude,
              gpsAccuracyMeters: afterPhotoData.gpsAccuracyMeters,
              capturedAt: afterPhotoData.capturedAt,
              mimeType: afterPhotoData.mimeType,
              fileSizeBytes: afterPhotoData.fileSizeBytes,
            }
          : {},
      });

      if (!res || !res.success) {
        setErrorMsg(res?.error || 'Could not update task progress.');
        return;
      }

      if (onSaved) onSaved();
      onClose();
    } catch (err) {
      setErrorMsg(err?.message || 'Could not update task progress.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-stone-950/70 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 overflow-y-auto">
      <div className="bg-white rounded-3xl max-w-2xl w-full border border-stone-200 shadow-2xl overflow-hidden my-6 max-h-[92vh] flex flex-col">
        <div className="px-5 py-4 bg-emerald-950 text-white flex items-center justify-between">
          <div>
            <span className="text-[11px] font-bold uppercase tracking-wider text-emerald-300">
              Field Sanitation Execution • {headerRefId}
            </span>
            <h3 className="text-lg font-extrabold">
              {targetStatus === 'In Progress'
                ? 'Start Cleaning Work & Upload Before Photo'
                : 'Complete Work & Upload After-Cleaning Photo'}
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="px-3 py-1.5 rounded-xl bg-white/10 hover:bg-white/20 text-xs font-bold"
          >
            Close
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-5 overflow-y-auto">
          {errorMsg && (
            <div className="p-3.5 rounded-xl bg-red-50 border border-red-200 text-xs font-semibold text-red-700 flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}

          {/* Action Selector */}
          <div className="grid grid-cols-2 gap-2.5">
            <button
              type="button"
              onClick={() => setTargetStatus('In Progress')}
              className={`p-3 rounded-xl border text-left transition ${
                targetStatus === 'In Progress'
                  ? 'border-emerald-600 bg-emerald-50/80 text-emerald-950'
                  : 'border-stone-200 bg-stone-50 text-stone-600'
              }`}
            >
              <div className="flex items-center gap-2 font-bold text-xs">
                <Play className="w-4 h-4 text-emerald-600" />
                Start Work (In Progress)
              </div>
              <p className="text-[11px] text-stone-500 mt-0.5">
                Notify citizen & admin that field cleaning has started
              </p>
            </button>

            <button
              type="button"
              onClick={() => setTargetStatus('Completed')}
              className={`p-3 rounded-xl border text-left transition ${
                targetStatus === 'Completed'
                  ? 'border-emerald-600 bg-emerald-50/80 text-emerald-950'
                  : 'border-stone-200 bg-stone-50 text-stone-600'
              }`}
            >
              <div className="flex items-center gap-2 font-bold text-xs">
                <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                Mark Work Completed
              </div>
              <p className="text-[11px] text-stone-500 mt-0.5">
                Upload resolution proof & resolve complaint
              </p>
            </button>
          </div>

          {/* Before Work Photo */}
          {targetStatus === 'In Progress' && (
            <div>
              <LiveCameraGeotagCapture
                label="Before-Work Field Photo (Live Camera + GPS Recommended)"
                value={beforePhotoData}
                onChange={(photo) => setBeforePhotoData(photo)}
              />
            </div>
          )}

          {/* After Work Photo */}
          {targetStatus === 'Completed' && (
            <div>
              <LiveCameraGeotagCapture
                label="After-Cleaning Resolution Photo (Live Camera + GPS Recommended)"
                value={afterPhotoData}
                onChange={(photo) => setAfterPhotoData(photo)}
              />
            </div>
          )}

          {/* Field Notes */}
          <div>
            <label className="block text-xs font-bold text-stone-700 uppercase tracking-wider mb-1.5">
              {targetStatus === 'Completed'
                ? 'Work Completion Summary & Sanitization Notes *'
                : 'Field Inspection / Start Notes (Optional)'}
            </label>
            <textarea
              rows={3}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder={
                targetStatus === 'Completed'
                  ? 'Describe the waste cleared, vehicles/tools used, and bleaching/lime sanitization performed...'
                  : 'Reached site with sanitation equipment, beginning clearance...'
              }
              className="w-full px-3.5 py-2.5 rounded-xl border border-stone-300 text-sm focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500"
            />
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2.5 pt-2 border-t border-stone-200">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2.5 rounded-xl border border-stone-300 text-stone-700 text-xs font-bold hover:bg-stone-100"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shadow-sm transition disabled:opacity-50"
            >
              <CheckCheck className="w-4 h-4" />
              {submitting
                ? 'Saving Field Update...'
                : targetStatus === 'Completed'
                ? 'Submit Proof & Mark Work Completed'
                : 'Confirm Work Started'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

/**
 * Module 7.5: Primary Sanitation Worker Dashboard (`/worker/dashboard`)
 */
export function WorkerDashboardPage() {
  const {
    currentUser,
    complaints,
    tasks,
    myNotifications,
    unreadNotificationCount,
    toggleWorkerDutyStatus,
    workerUpdateTaskProgress,
  } = useApp();

  const [togglingDuty, setTogglingDuty] = useState(false);
  const [modalState, setModalState] = useState(null); // { complaint, task, action }

  const availability = useMemo(
    () => computeWorkerAvailability(currentUser, tasks, complaints),
    [currentUser, tasks, complaints]
  );

  const myTasks = useMemo(() => {
    if (!currentUser) return [];
    return tasks.filter(
      (t) =>
        t.assigned_worker_id === currentUser.id ||
        t.assignedWorkerId === currentUser.id ||
        (currentUser.assignedTeam && t.assignedTeam === currentUser.assignedTeam)
    );
  }, [tasks, currentUser]);

  const myStandaloneTasks = useMemo(() => {
    if (!currentUser) return [];
    return tasks.filter(
      (t) =>
        (t.assigned_worker_id === currentUser.id ||
          t.assignedWorkerId === currentUser.id) &&
        !(t.complaintId || t.complaint_id) &&
        t.status !== 'Cancelled'
    );
  }, [tasks, currentUser]);

  const activeStandaloneTasks = useMemo(
    () =>
      myStandaloneTasks.filter((t) =>
        ['Assigned', 'Accepted', 'In Progress'].includes(t.status)
      ),
    [myStandaloneTasks]
  );

  const completedStandaloneTasks = useMemo(
    () => myStandaloneTasks.filter((t) => t.status === 'Completed'),
    [myStandaloneTasks]
  );

  const activeComplaints = useMemo(
    () =>
      complaints.filter((c) =>
        ['verified', 'worker_assigned', 'in_progress', 'reopened'].includes(
          normalizeComplaintStatus(c.status)
        )
      ),
    [complaints]
  );

  const completedComplaints = useMemo(
    () =>
      complaints.filter((c) => normalizeComplaintStatus(c.status) === 'resolved'),
    [complaints]
  );

  const totalActiveAssignmentsCount =
    activeComplaints.length + activeStandaloneTasks.length;

  const totalInProgressCount =
    activeComplaints.filter(
      (c) => normalizeComplaintStatus(c.status) === 'in_progress'
    ).length +
    activeStandaloneTasks.filter((t) => t.status === 'In Progress').length;

  const totalCompletedTasksCount =
    completedComplaints.length + completedStandaloneTasks.length;

  const isOnDuty =
    currentUser?.dutyStatus !== 'off_duty' && currentUser?.duty_status !== 'off_duty';

  const handleToggleDuty = async () => {
    setTogglingDuty(true);
    await toggleWorkerDutyStatus(isOnDuty ? 'off_duty' : 'on_duty');
    setTogglingDuty(false);
  };

  const handleAcknowledge = async (refId, standaloneTaskId = null) => {
    await workerUpdateTaskProgress(refId, {
      taskId: standaloneTaskId,
      taskStatus: 'Accepted',
      notes: `Task acknowledged by ${currentUser?.fullName} (${
        currentUser?.workerCode || 'Worker'
      }).`,
    });
  };

  return (
    <WorkerApprovalGate>
      <DashboardLayout role="worker">
        <div className="space-y-6">
          {/* Worker Identity & On-Duty / Off-Duty Banner */}
          <div className="bg-gradient-to-br from-emerald-950 via-emerald-900 to-teal-950 rounded-3xl p-5 sm:p-7 text-white shadow-lg border border-emerald-800/60">
            <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-5">
              <div className="space-y-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-extrabold bg-emerald-500/20 text-emerald-200 border border-emerald-400/30">
                    <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
                    Worker ID: {currentUser?.workerCode || 'WRK-APPROVED'}
                  </span>
                  <span
                    className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-extrabold border ${
                      availability.category === 'available'
                        ? 'bg-emerald-500/25 text-emerald-200 border-emerald-400/40'
                        : availability.category === 'working'
                        ? 'bg-amber-500/25 text-amber-200 border-amber-400/40'
                        : 'bg-stone-500/30 text-stone-200 border-stone-400/30'
                    }`}
                  >
                    <span
                      className={`w-2 h-2 rounded-full ${
                        availability.category === 'available'
                          ? 'bg-emerald-400 animate-pulse'
                          : availability.category === 'working'
                          ? 'bg-amber-400 animate-pulse'
                          : 'bg-stone-400'
                      }`}
                    />
                    {availability.label}
                  </span>
                </div>

                <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight">
                  Welcome, {currentUser?.fullName}
                </h1>
                <p className="text-xs sm:text-sm text-emerald-100/90 flex flex-wrap items-center gap-x-4 gap-y-1">
                  <span className="inline-flex items-center gap-1.5">
                    <Wrench className="w-4 h-4 text-emerald-300" />
                    <strong>Team:</strong> {currentUser?.assignedTeam || 'Sanitation Squad'}
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <MapPin className="w-4 h-4 text-emerald-300" />
                    <strong>Assigned Area:</strong>{' '}
                    {currentUser?.assignedArea || currentUser?.village || 'India'}
                  </span>
                </p>
              </div>

              {/* Go On Duty / Go Off Duty Controls */}
              <div className="bg-white/10 backdrop-blur-xs rounded-2xl p-4 border border-white/15 flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
                <div className="text-left">
                  <div className="text-[11px] font-bold uppercase tracking-wider text-emerald-200">
                    Field Duty Availability
                  </div>
                  <div className="text-sm font-bold text-white">
                    {isOnDuty ? 'Currently On-Duty' : 'Currently Off-Duty'}
                  </div>
                </div>
                <button
                  type="button"
                  disabled={togglingDuty}
                  onClick={handleToggleDuty}
                  className={`inline-flex items-center justify-center gap-2 px-5 py-3 rounded-xl text-xs font-extrabold shadow-md transition ${
                    isOnDuty
                      ? 'bg-amber-500 hover:bg-amber-600 text-stone-950'
                      : 'bg-emerald-500 hover:bg-emerald-400 text-stone-950'
                  }`}
                >
                  <Power className="w-4 h-4" />
                  {togglingDuty
                    ? 'Updating...'
                    : isOnDuty
                    ? 'Go Off Duty'
                    : 'Go On Duty'}
                </button>
              </div>
            </div>
          </div>

          {/* KPI Summary Cards */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5 sm:gap-4">
            <div className="bg-white rounded-2xl p-4 sm:p-5 border border-stone-200/80 shadow-xs">
              <div className="flex items-center justify-between mb-2">
                <span className="text-xs font-bold text-stone-500">Active Assignments</span>
                <div className="w-9 h-9 rounded-xl bg-amber-50 text-amber-700 flex items-center justify-center">
                  <Wrench className="w-4 h-4" />
                </div>
              </div>
              <div className="text-2xl sm:text-3xl font-extrabold text-stone-900">
                {totalActiveAssignmentsCount}
              </div>
              <p className="text-[11px] text-stone-500 mt-1">
                Awaiting start or completion
              </p>
            </div>

            <div className="bg-white rounded-2xl p-4 sm:p-5 border border-stone-200/80 shadow-xs">
              <div className="flex items-center justify-between mb-2">
                <span className="text-xs font-bold text-stone-500">In Progress Now</span>
                <div className="w-9 h-9 rounded-xl bg-blue-50 text-blue-700 flex items-center justify-center">
                  <Play className="w-4 h-4" />
                </div>
              </div>
              <div className="text-2xl sm:text-3xl font-extrabold text-stone-900">
                {totalInProgressCount}
              </div>
              <p className="text-[11px] text-stone-500 mt-1">
                Field cleaning underway
              </p>
            </div>

            <div className="bg-white rounded-2xl p-4 sm:p-5 border border-stone-200/80 shadow-xs">
              <div className="flex items-center justify-between mb-2">
                <span className="text-xs font-bold text-stone-500">Completed Tasks</span>
                <div className="w-9 h-9 rounded-xl bg-emerald-50 text-emerald-700 flex items-center justify-center">
                  <CheckCircle2 className="w-4 h-4" />
                </div>
              </div>
              <div className="text-2xl sm:text-3xl font-extrabold text-stone-900">
                {totalCompletedTasksCount}
              </div>
              <p className="text-[11px] text-stone-500 mt-1">
                Verified & resolved issues
              </p>
            </div>

            <div className="bg-white rounded-2xl p-4 sm:p-5 border border-stone-200/80 shadow-xs">
              <div className="flex items-center justify-between mb-2">
                <span className="text-xs font-bold text-stone-500">Unread Alerts</span>
                <div className="w-9 h-9 rounded-xl bg-purple-50 text-purple-700 flex items-center justify-center">
                  <Bell className="w-4 h-4" />
                </div>
              </div>
              <div className="text-2xl sm:text-3xl font-extrabold text-stone-900">
                {unreadNotificationCount}
              </div>
              <p className="text-[11px] text-stone-500 mt-1">
                Instant assignment notifications
              </p>
            </div>
          </div>

          {/* Assigned Complaints & Active Field Tasks */}
          <div className="bg-white rounded-3xl border border-stone-200/90 shadow-xs overflow-hidden">
            <div className="px-5 py-4 border-b border-stone-200 flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-base sm:text-lg font-extrabold text-stone-900">
                  Assigned Sanitation Complaints & Active Tasks ({totalActiveAssignmentsCount})
                </h2>
                <p className="text-xs text-stone-500">
                  Acknowledge tasks, navigate via Google Maps, capture live before/after photos, and mark work completed.
                </p>
              </div>
              <Link
                to="/worker/tasks"
                className="text-xs font-bold text-emerald-700 hover:text-emerald-800"
              >
                View All Tasks & History →
              </Link>
            </div>

            {totalActiveAssignmentsCount === 0 ? (
              <div className="p-8 text-center">
                <CheckCircle2 className="w-10 h-10 text-emerald-600 mx-auto mb-2 opacity-80" />
                <p className="text-sm font-bold text-stone-800">
                  No Pending Field Assignments Right Now
                </p>
                <p className="text-xs text-stone-500 mt-1">
                  Stay On-Duty to receive instant push notifications when the Administrator assigns a task.
                </p>
              </div>
            ) : (
              <div className="divide-y divide-stone-200">
                {activeComplaints.map((c) => {
                  const relatedTask = myTasks.find((t) => t.complaintId === c.id);
                  const canonicalSt = normalizeComplaintStatus(c.status);
                  const mapsUrl = getGoogleMapsUrl(c, relatedTask);

                  return (
                    <div key={c.id} className="p-4 sm:p-5 hover:bg-stone-50/70 transition">
                      <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
                        <div className="space-y-2 flex-1 min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono text-xs font-extrabold px-2.5 py-1 rounded-lg bg-stone-900 text-white">
                              {c.id}
                            </span>
                            {relatedTask && (
                              <span className="font-mono text-[11px] font-bold px-2 py-0.5 rounded-md bg-emerald-50 text-emerald-800 border border-emerald-200">
                                {relatedTask.id} ({relatedTask.status})
                              </span>
                            )}
                            <StatusBadge status={c.status} />
                            <UrgencyBadge urgency={c.urgency} />
                            <span className="text-xs font-semibold text-stone-600 bg-stone-100 px-2.5 py-0.5 rounded-md">
                              {c.category}
                            </span>
                          </div>

                          <h3 className="text-base font-extrabold text-stone-900">
                            {c.title}
                          </h3>
                          <p className="text-xs text-stone-600 leading-relaxed">
                            {c.description}
                          </p>

                          <div className="flex flex-wrap items-center gap-3 text-xs text-stone-600 pt-1">
                            <span className="inline-flex items-center gap-1 font-medium">
                              <MapPin className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                              {c.area || c.locality || c.village}
                            </span>
                            {c.reported_latitude && c.reported_longitude && (
                              <span className="font-mono text-[11px] text-emerald-800 bg-emerald-50 px-2 py-0.5 rounded-md border border-emerald-200">
                                GPS: {Number(c.reported_latitude).toFixed(5)},{' '}
                                {Number(c.reported_longitude).toFixed(5)}
                              </span>
                            )}
                          </div>
                        </div>

                        {/* Citizen Photo Thumbnail */}
                        {c.photoUrl && (
                          <div className="w-full sm:w-36 h-28 rounded-xl overflow-hidden border border-stone-200 shrink-0 bg-stone-100">
                            <img
                              src={c.photoUrl}
                              alt={c.title}
                              className="w-full h-full object-cover"
                            />
                          </div>
                        )}
                      </div>

                      {/* Worker Action Bar */}
                      <div className="mt-4 pt-3 border-t border-stone-200/80 flex flex-wrap items-center justify-between gap-2.5">
                        <a
                          href={mapsUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-stone-100 hover:bg-stone-200 text-stone-800 text-xs font-bold transition"
                        >
                          <Navigation className="w-3.5 h-3.5 text-emerald-700" />
                          Open Location in Google Maps
                          <ExternalLink className="w-3 h-3 opacity-60" />
                        </a>

                        <div className="flex flex-wrap items-center gap-2">
                          {relatedTask?.status === 'Assigned' && (
                            <button
                              type="button"
                              onClick={() => handleAcknowledge(c.id)}
                              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-emerald-300 bg-emerald-50 hover:bg-emerald-100 text-emerald-900 text-xs font-bold transition"
                            >
                              <UserCheck className="w-3.5 h-3.5" />
                              Acknowledge Task
                            </button>
                          )}

                          {canonicalSt !== 'in_progress' && (
                            <button
                              type="button"
                              onClick={() =>
                                setModalState({
                                  complaint: c,
                                  task: relatedTask,
                                  action: 'In Progress',
                                })
                              }
                              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold shadow-xs transition"
                            >
                              <Play className="w-3.5 h-3.5" />
                              Start Work & Before Photo
                            </button>
                          )}

                          <button
                            type="button"
                            onClick={() =>
                              setModalState({
                                complaint: c,
                                task: relatedTask,
                                action: 'Completed',
                              })
                            }
                            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shadow-xs transition"
                          >
                            <Camera className="w-3.5 h-3.5" />
                            Upload After Photo & Complete
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}

                {activeStandaloneTasks.map((t) => {
                  const mapsUrl = getGoogleMapsUrl(null, t);

                  return (
                    <div key={t.id} className="p-4 sm:p-5 hover:bg-stone-50/70 transition">
                      <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
                        <div className="space-y-2 flex-1 min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono text-xs font-extrabold px-2.5 py-1 rounded-lg bg-stone-900 text-white">
                              {t.id}
                            </span>
                            <StatusBadge status={t.status} />
                            <UrgencyBadge urgency={t.priority} />
                            <span className="text-xs font-semibold text-stone-600 bg-stone-100 px-2.5 py-0.5 rounded-md">
                              Standalone Cleaning Task
                            </span>
                          </div>

                          <h3 className="text-base font-extrabold text-stone-900">
                            {t.description}
                          </h3>
                          <p className="text-xs text-stone-600 leading-relaxed">
                            Assigned Squad: {t.assignedTeam || t.assigned_team}
                          </p>

                          <div className="flex flex-wrap items-center gap-3 text-xs text-stone-600 pt-1">
                            <span className="inline-flex items-center gap-1 font-medium">
                              <MapPin className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                              {t.area}
                            </span>
                            {t.reported_latitude && t.reported_longitude && (
                              <span className="font-mono text-[11px] text-emerald-800 bg-emerald-50 px-2 py-0.5 rounded-md border border-emerald-200">
                                GPS: {Number(t.reported_latitude).toFixed(5)},{' '}
                                {Number(t.reported_longitude).toFixed(5)}
                              </span>
                            )}
                          </div>
                        </div>

                        {t.beforePhotoUrl && (
                          <div className="w-full sm:w-36 h-28 rounded-xl overflow-hidden border border-stone-200 shrink-0 bg-stone-100">
                            <img
                              src={t.beforePhotoUrl}
                              alt={t.description}
                              className="w-full h-full object-cover"
                            />
                          </div>
                        )}
                      </div>

                      {/* Worker Action Bar */}
                      <div className="mt-4 pt-3 border-t border-stone-200/80 flex flex-wrap items-center justify-between gap-2.5">
                        <a
                          href={mapsUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-stone-100 hover:bg-stone-200 text-stone-800 text-xs font-bold transition"
                        >
                          <Navigation className="w-3.5 h-3.5 text-emerald-700" />
                          Open Location in Google Maps
                          <ExternalLink className="w-3 h-3 opacity-60" />
                        </a>

                        <div className="flex flex-wrap items-center gap-2">
                          {t.status === 'Assigned' && (
                            <button
                              type="button"
                              onClick={() => handleAcknowledge(t.id, t.id)}
                              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-emerald-300 bg-emerald-50 hover:bg-emerald-100 text-emerald-900 text-xs font-bold transition"
                            >
                              <UserCheck className="w-3.5 h-3.5" />
                              Acknowledge Task
                            </button>
                          )}

                          {t.status !== 'In Progress' && (
                            <button
                              type="button"
                              onClick={() =>
                                setModalState({
                                  complaint: null,
                                  task: t,
                                  action: 'In Progress',
                                })
                              }
                              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold shadow-xs transition"
                            >
                              <Play className="w-3.5 h-3.5" />
                              Start Work & Before Photo
                            </button>
                          )}

                          <button
                            type="button"
                            onClick={() =>
                              setModalState({
                                complaint: null,
                                task: t,
                                action: 'Completed',
                              })
                            }
                            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shadow-xs transition"
                          >
                            <Camera className="w-3.5 h-3.5" />
                            Upload After Photo & Complete
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Recent Worker Notifications & Work History Grid */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {/* Assignment Notifications */}
            <div className="bg-white rounded-3xl border border-stone-200/90 shadow-xs p-5">
              <div className="flex items-center justify-between mb-4">
                <h3 className="text-base font-extrabold text-stone-900 flex items-center gap-2">
                  <Bell className="w-4 h-4 text-emerald-700" />
                  Recent Assignment Notifications
                </h3>
                <Link
                  to="/worker/notifications"
                  className="text-xs font-bold text-emerald-700 hover:underline"
                >
                  View All
                </Link>
              </div>
              {myNotifications.length === 0 ? (
                <p className="text-xs text-stone-500 py-6 text-center">
                  No notifications received yet.
                </p>
              ) : (
                <div className="space-y-2.5">
                  {myNotifications.slice(0, 4).map((n) => (
                    <div
                      key={n.id}
                      className={`p-3.5 rounded-2xl border text-xs ${
                        n.is_read || n.read
                          ? 'bg-stone-50 border-stone-200 text-stone-600'
                          : 'bg-emerald-50/70 border-emerald-200 text-stone-900'
                      }`}
                    >
                      <div className="font-bold text-stone-900">{n.title}</div>
                      <p className="text-stone-600 mt-0.5 leading-relaxed">{n.message}</p>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Completed Work History */}
            <div className="bg-white rounded-3xl border border-stone-200/90 shadow-xs p-5">
              <div className="flex items-center justify-between mb-4">
                <h3 className="text-base font-extrabold text-stone-900 flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 text-emerald-700" />
                  Completed Work History ({totalCompletedTasksCount})
                </h3>
              </div>
              {totalCompletedTasksCount === 0 ? (
                <p className="text-xs text-stone-500 py-6 text-center">
                  Completed field tasks will appear here with before/after photo evidence.
                </p>
              ) : (
                <div className="space-y-2.5">
                  {completedComplaints.slice(0, 4).map((c) => (
                    <div
                      key={c.id}
                      className="p-3.5 rounded-2xl border border-stone-200 bg-stone-50/70 flex items-center justify-between gap-3"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-[11px] font-bold text-emerald-800">
                            {c.id}
                          </span>
                          <StatusBadge status={c.status} />
                        </div>
                        <div className="text-xs font-bold text-stone-900 truncate mt-1">
                          {c.title}
                        </div>
                        <div className="text-[11px] text-stone-500 truncate">
                          {c.area}
                        </div>
                      </div>
                      {(c.afterWorkPhotoUrl || c.resolutionPhotoUrl) && (
                        <img
                          src={c.afterWorkPhotoUrl || c.resolutionPhotoUrl}
                          alt="After work"
                          className="w-14 h-14 rounded-xl object-cover border border-emerald-200 shrink-0"
                        />
                      )}
                    </div>
                  ))}
                  {completedStandaloneTasks
                    .slice(0, Math.max(0, 4 - completedComplaints.length))
                    .map((t) => (
                      <div
                        key={t.id}
                        className="p-3.5 rounded-2xl border border-stone-200 bg-stone-50/70 flex items-center justify-between gap-3"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="font-mono text-[11px] font-bold text-emerald-800">
                              {t.id}
                            </span>
                            <StatusBadge status={t.status} />
                          </div>
                          <div className="text-xs font-bold text-stone-900 truncate mt-1">
                            {t.description}
                          </div>
                          <div className="text-[11px] text-stone-500 truncate">
                            {t.area}
                          </div>
                        </div>
                        {t.afterPhotoUrl && (
                          <img
                            src={t.afterPhotoUrl}
                            alt="After work"
                            className="w-14 h-14 rounded-xl object-cover border border-emerald-200 shrink-0"
                          />
                        )}
                      </div>
                    ))}
                </div>
              )}
            </div>
          </div>
        </div>

        {modalState && (
          <WorkerTaskUpdateModal
            complaint={modalState.complaint}
            task={modalState.task}
            initialAction={modalState.action}
            onClose={() => setModalState(null)}
          />
        )}
      </DashboardLayout>
    </WorkerApprovalGate>
  );
}

/**
 * Dedicated Worker Tasks & Before/After Evidence Page (`/worker/tasks`)
 */
export function WorkerTasksPage() {
  const { currentUser, complaints, tasks, workerUpdateTaskProgress } = useApp();
  const [filterTab, setFilterTab] = useState('active');
  const [modalState, setModalState] = useState(null);

  const myStandaloneTasks = useMemo(() => {
    if (!currentUser) return [];
    return tasks.filter(
      (t) =>
        (t.assigned_worker_id === currentUser.id ||
          t.assignedWorkerId === currentUser.id) &&
        !(t.complaintId || t.complaint_id) &&
        t.status !== 'Cancelled'
    );
  }, [tasks, currentUser]);

  const activeStandaloneTasks = useMemo(
    () =>
      myStandaloneTasks.filter((t) =>
        ['Assigned', 'Accepted', 'In Progress'].includes(t.status)
      ),
    [myStandaloneTasks]
  );

  const completedStandaloneTasks = useMemo(
    () => myStandaloneTasks.filter((t) => t.status === 'Completed'),
    [myStandaloneTasks]
  );

  const filteredComplaints = useMemo(() => {
    if (filterTab === 'completed') {
      return complaints.filter((c) => normalizeComplaintStatus(c.status) === 'resolved');
    }
    return complaints.filter((c) => normalizeComplaintStatus(c.status) !== 'resolved');
  }, [complaints, filterTab]);

  const filteredStandaloneTasks =
    filterTab === 'completed' ? completedStandaloneTasks : activeStandaloneTasks;

  const activeTabCount =
    complaints.filter((c) => normalizeComplaintStatus(c.status) !== 'resolved').length +
    activeStandaloneTasks.length;

  const completedTabCount =
    complaints.filter((c) => normalizeComplaintStatus(c.status) === 'resolved').length +
    completedStandaloneTasks.length;

  return (
    <WorkerApprovalGate>
      <DashboardLayout role="worker">
        <div className="space-y-6">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div>
              <h1 className="text-2xl font-extrabold text-stone-900">
                My Field Sanitation Tasks
              </h1>
              <p className="text-xs sm:text-sm text-stone-600">
                Worker ID: <strong>{currentUser?.workerCode || 'WRK'}</strong> • Team:{' '}
                <strong>{currentUser?.assignedTeam || 'Sanitation Squad'}</strong>
              </p>
            </div>

            <div className="inline-flex rounded-xl bg-stone-200/80 p-1 self-start">
              <button
                type="button"
                onClick={() => setFilterTab('active')}
                className={`px-4 py-2 rounded-lg text-xs font-bold transition ${
                  filterTab === 'active'
                    ? 'bg-white text-stone-900 shadow-xs'
                    : 'text-stone-600 hover:text-stone-900'
                }`}
              >
                Active Tasks ({activeTabCount})
              </button>
              <button
                type="button"
                onClick={() => setFilterTab('completed')}
                className={`px-4 py-2 rounded-lg text-xs font-bold transition ${
                  filterTab === 'completed'
                    ? 'bg-white text-stone-900 shadow-xs'
                    : 'text-stone-600 hover:text-stone-900'
                }`}
              >
                Completed History ({completedTabCount})
              </button>
            </div>
          </div>

          {filteredComplaints.length === 0 && filteredStandaloneTasks.length === 0 ? (
            <div className="bg-white rounded-3xl border border-stone-200 p-10 text-center">
              <Wrench className="w-10 h-10 text-stone-400 mx-auto mb-2" />
              <p className="text-sm font-bold text-stone-800">
                No {filterTab === 'completed' ? 'completed' : 'active'} tasks found.
              </p>
            </div>
          ) : (
            <div className="space-y-4">
              {filteredComplaints.map((c) => {
                const relatedTask = tasks.find((t) => t.complaintId === c.id);
                const canonicalSt = normalizeComplaintStatus(c.status);
                const mapsUrl = getGoogleMapsUrl(c, relatedTask);

                return (
                  <div
                    key={c.id}
                    className="bg-white rounded-3xl border border-stone-200 p-5 shadow-xs space-y-4"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-xs font-extrabold px-2.5 py-1 rounded-lg bg-stone-900 text-white">
                          {c.id}
                        </span>
                        <StatusBadge status={c.status} />
                        <UrgencyBadge urgency={c.urgency} />
                        <span className="text-xs font-bold text-emerald-800 bg-emerald-50 px-2.5 py-0.5 rounded-md border border-emerald-200">
                          {c.category}
                        </span>
                      </div>
                      <a
                        href={mapsUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-50 hover:bg-emerald-100 text-emerald-900 text-xs font-bold border border-emerald-200"
                      >
                        <Navigation className="w-3.5 h-3.5" />
                        Open in Google Maps
                      </a>
                    </div>

                    <div>
                      <h3 className="text-base font-extrabold text-stone-900">{c.title}</h3>
                      <p className="text-xs text-stone-600 mt-1">{c.description}</p>
                      <p className="text-xs text-stone-500 mt-2 flex items-center gap-1.5">
                        <MapPin className="w-3.5 h-3.5 text-emerald-700" />
                        {c.area}
                      </p>
                    </div>

                    {/* Before / After Photos Grid */}
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2">
                      {c.photoUrl && (
                        <div className="rounded-2xl border border-stone-200 overflow-hidden bg-stone-50">
                          <div className="px-3 py-1.5 bg-stone-100 text-[11px] font-bold text-stone-700">
                            1. Citizen Reported Photo
                          </div>
                          <img
                            src={c.photoUrl}
                            alt="Reported issue"
                            className="w-full h-36 object-cover"
                          />
                        </div>
                      )}
                      {(c.beforeWorkPhotoUrl || relatedTask?.beforePhotoUrl) && (
                        <div className="rounded-2xl border border-blue-200 overflow-hidden bg-blue-50/30">
                          <div className="px-3 py-1.5 bg-blue-100/80 text-[11px] font-bold text-blue-900">
                            2. Worker Before-Cleaning Photo
                          </div>
                          <img
                            src={c.beforeWorkPhotoUrl || relatedTask?.beforePhotoUrl}
                            alt="Before work"
                            className="w-full h-36 object-cover"
                          />
                        </div>
                      )}
                      {(c.afterWorkPhotoUrl ||
                        c.resolutionPhotoUrl ||
                        relatedTask?.afterPhotoUrl) && (
                        <div className="rounded-2xl border border-emerald-200 overflow-hidden bg-emerald-50/30">
                          <div className="px-3 py-1.5 bg-emerald-100/80 text-[11px] font-bold text-emerald-900">
                            3. Worker After-Cleaning Photo
                          </div>
                          <img
                            src={
                              c.afterWorkPhotoUrl ||
                              c.resolutionPhotoUrl ||
                              relatedTask?.afterPhotoUrl
                            }
                            alt="After work"
                            className="w-full h-36 object-cover"
                          />
                        </div>
                      )}
                    </div>

                    {canonicalSt !== 'resolved' && (
                      <div className="pt-3 border-t border-stone-200 flex flex-wrap justify-end gap-2">
                        {relatedTask?.status === 'Assigned' && (
                          <button
                            type="button"
                            onClick={() =>
                              workerUpdateTaskProgress(c.id, {
                                taskStatus: 'Accepted',
                                notes: `Task acknowledged by ${currentUser?.fullName}.`,
                              })
                            }
                            className="px-3.5 py-2 rounded-xl border border-stone-300 text-xs font-bold text-stone-800 hover:bg-stone-100"
                          >
                            Acknowledge Assignment
                          </button>
                        )}
                        {canonicalSt !== 'in_progress' && (
                          <button
                            type="button"
                            onClick={() =>
                              setModalState({
                                complaint: c,
                                task: relatedTask,
                                action: 'In Progress',
                              })
                            }
                            className="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold"
                          >
                            Start Work & Upload Before Photo
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() =>
                            setModalState({
                              complaint: c,
                              task: relatedTask,
                              action: 'Completed',
                            })
                          }
                          className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold"
                        >
                          Upload After Photo & Mark Completed
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}

              {filteredStandaloneTasks.map((t) => {
                const mapsUrl = getGoogleMapsUrl(null, t);

                return (
                  <div
                    key={t.id}
                    className="bg-white rounded-3xl border border-stone-200 p-5 shadow-xs space-y-4"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-xs font-extrabold px-2.5 py-1 rounded-lg bg-stone-900 text-white">
                          {t.id}
                        </span>
                        <StatusBadge status={t.status} />
                        <UrgencyBadge urgency={t.priority} />
                        <span className="text-xs font-bold text-emerald-800 bg-emerald-50 px-2.5 py-0.5 rounded-md border border-emerald-200">
                          Standalone Cleaning Task
                        </span>
                      </div>
                      <a
                        href={mapsUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-50 hover:bg-emerald-100 text-emerald-900 text-xs font-bold border border-emerald-200"
                      >
                        <Navigation className="w-3.5 h-3.5" />
                        Open in Google Maps
                      </a>
                    </div>

                    <div>
                      <h3 className="text-base font-extrabold text-stone-900">{t.description}</h3>
                      <p className="text-xs text-stone-600 mt-1">
                        Assigned Squad: {t.assignedTeam || t.assigned_team}
                      </p>
                      <p className="text-xs text-stone-500 mt-2 flex items-center gap-1.5">
                        <MapPin className="w-3.5 h-3.5 text-emerald-700" />
                        {t.area}
                      </p>
                    </div>

                    {(t.beforePhotoUrl || t.afterPhotoUrl) && (
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2">
                        {t.beforePhotoUrl && (
                          <div className="rounded-2xl border border-blue-200 overflow-hidden bg-blue-50/30">
                            <div className="px-3 py-1.5 bg-blue-100/80 text-[11px] font-bold text-blue-900">
                              Worker Before-Cleaning Photo
                            </div>
                            <img
                              src={t.beforePhotoUrl}
                              alt="Before work"
                              className="w-full h-36 object-cover"
                            />
                          </div>
                        )}
                        {t.afterPhotoUrl && (
                          <div className="rounded-2xl border border-emerald-200 overflow-hidden bg-emerald-50/30">
                            <div className="px-3 py-1.5 bg-emerald-100/80 text-[11px] font-bold text-emerald-900">
                              Worker After-Cleaning Photo
                            </div>
                            <img
                              src={t.afterPhotoUrl}
                              alt="After work"
                              className="w-full h-36 object-cover"
                            />
                          </div>
                        )}
                      </div>
                    )}

                    {t.status !== 'Completed' && (
                      <div className="pt-3 border-t border-stone-200 flex flex-wrap justify-end gap-2">
                        {t.status === 'Assigned' && (
                          <button
                            type="button"
                            onClick={() =>
                              workerUpdateTaskProgress(t.id, {
                                taskId: t.id,
                                taskStatus: 'Accepted',
                                notes: `Task acknowledged by ${currentUser?.fullName}.`,
                              })
                            }
                            className="px-3.5 py-2 rounded-xl border border-stone-300 text-xs font-bold text-stone-800 hover:bg-stone-100"
                          >
                            Acknowledge Assignment
                          </button>
                        )}
                        {t.status !== 'In Progress' && (
                          <button
                            type="button"
                            onClick={() =>
                              setModalState({
                                complaint: null,
                                task: t,
                                action: 'In Progress',
                              })
                            }
                            className="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold"
                          >
                            Start Work & Upload Before Photo
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() =>
                            setModalState({
                              complaint: null,
                              task: t,
                              action: 'Completed',
                            })
                          }
                          className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold"
                        >
                          Upload After Photo & Mark Completed
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {modalState && (
          <WorkerTaskUpdateModal
            complaint={modalState.complaint}
            task={modalState.task}
            initialAction={modalState.action}
            onClose={() => setModalState(null)}
          />
        )}
      </DashboardLayout>
    </WorkerApprovalGate>
  );
}

/**
 * Worker Notifications Page (`/worker/notifications`)
 */
export function WorkerNotificationsPage() {
  const { myNotifications, markNotificationRead, markAllNotificationsRead } = useApp();
  const navigate = useNavigate();

  return (
    <WorkerApprovalGate>
      <DashboardLayout role="worker">
        <div className="space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h1 className="text-2xl font-extrabold text-stone-900">
                Worker Assignment & Task Notifications
              </h1>
              <p className="text-xs sm:text-sm text-stone-600">
                Instant alerts for new cleaning assignments, reassignments, and status updates.
              </p>
            </div>
            {myNotifications.length > 0 && (
              <button
                type="button"
                onClick={markAllNotificationsRead}
                className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold"
              >
                Mark All Read
              </button>
            )}
          </div>

          <div className="bg-white rounded-3xl border border-stone-200 divide-y divide-stone-200 overflow-hidden">
            {myNotifications.length === 0 ? (
              <div className="p-10 text-center text-sm text-stone-500">
                No worker notifications yet.
              </div>
            ) : (
              myNotifications.map((n) => {
                const isRead = Boolean(n.is_read ?? n.read);
                return (
                  <div
                    key={n.id}
                    className={`p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                      isRead ? 'bg-white' : 'bg-emerald-50/60'
                    }`}
                  >
                    <div className="space-y-1">
                      <div className="flex items-center gap-2">
                        {!isRead && (
                          <span className="w-2 h-2 rounded-full bg-emerald-600 shrink-0" />
                        )}
                        <span className="text-sm font-extrabold text-stone-900">
                          {n.title}
                        </span>
                      </div>
                      <p className="text-xs text-stone-600 leading-relaxed">{n.message}</p>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => {
                          markNotificationRead(n.id);
                          navigate(n.metadata?.link || '/worker/tasks');
                        }}
                        className="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold"
                      >
                        Open Task
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      </DashboardLayout>
    </WorkerApprovalGate>
  );
}

/**
 * Worker Profile & Mobile Push Settings Page (`/worker/profile`)
 */
export function WorkerProfilePage() {
  const { currentUser, updateProfile } = useApp();

  return (
    <WorkerApprovalGate>
      <DashboardLayout role="worker">
        <div className="space-y-6 max-w-4xl">
          <div>
            <h1 className="text-2xl font-extrabold text-stone-900">
              Sanitation Worker Profile & Push Notification Settings
            </h1>
            <p className="text-xs sm:text-sm text-stone-600">
              Manage your worker contact details and mobile push notification preferences.
            </p>
          </div>

          <div className="bg-white rounded-3xl border border-stone-200 p-6 shadow-xs grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
            <div>
              <span className="text-xs font-bold text-stone-500 uppercase">Full Name</span>
              <div className="font-extrabold text-stone-900 mt-0.5">
                {currentUser?.fullName}
              </div>
            </div>
            <div>
              <span className="text-xs font-bold text-stone-500 uppercase">Worker ID</span>
              <div className="font-mono font-extrabold text-emerald-800 mt-0.5">
                {currentUser?.workerCode || 'WRK-APPROVED'}
              </div>
            </div>
            <div>
              <span className="text-xs font-bold text-stone-500 uppercase">Assigned Team</span>
              <div className="font-bold text-stone-800 mt-0.5">
                {currentUser?.assignedTeam || 'General Sanitation Squad'}
              </div>
            </div>
            <div>
              <span className="text-xs font-bold text-stone-500 uppercase">Assigned Area</span>
              <div className="font-bold text-stone-800 mt-0.5">
                {currentUser?.assignedArea || currentUser?.village || 'India'}
              </div>
            </div>
            <div>
              <span className="text-xs font-bold text-stone-500 uppercase">Email</span>
              <div className="font-medium text-stone-700 mt-0.5">{currentUser?.email}</div>
            </div>
            <div>
              <span className="text-xs font-bold text-stone-500 uppercase">Mobile</span>
              <div className="font-medium text-stone-700 mt-0.5">
                {currentUser?.mobile || 'Not specified'}
              </div>
            </div>
          </div>

          <PushNotificationSettingsCard
            user={currentUser}
            onUpdatePrefs={(nextPrefs) => updateProfile({ notificationPrefs: nextPrefs })}
          />
        </div>
      </DashboardLayout>
    </WorkerApprovalGate>
  );
}
