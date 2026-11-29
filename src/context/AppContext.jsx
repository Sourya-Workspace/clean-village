import React, {
  createContext,
  useContext,
  useState,
  useEffect,
  useRef,
  useMemo,
} from "react";
import { isFirebaseConfigured } from "../services/firebase";
import { supabase, isSupabaseConfigured } from "../services/supabase";
import {
  isValidCoordinatePair,
  formatLocationLabel,
} from "../services/geocoding";
import {
  ensureServiceWorkerRegistered,
  deliverAppNotification,
} from "../services/pushNotifications";
import {
  normalizeComplaintStatus,
  getStatusBadgeLabel,
  getPermittedNextStatuses,
} from "../components/StatusBadge";
import {
  INITIAL_USERS,
  INITIAL_WORKER_REGISTRATIONS,
  INITIAL_COMPLAINTS,
  INITIAL_TASKS,
  INITIAL_SCHEDULES,
  INITIAL_REWARDS,
  INITIAL_REDEMPTIONS,
  INITIAL_POINT_TRANSACTIONS,
  INITIAL_ACTIVITIES,
  INITIAL_NOTIFICATIONS,
  SANITATION_TIPS,
} from "../data/seedData";

const AppContext = createContext(null);

const STORAGE_KEYS = {
  USERS: "cv_csp_users_v4",
  WORKER_REGISTRATIONS: "cv_csp_worker_regs_v4",
  CURRENT_USER: "cv_csp_current_user_v4",
  COMPLAINTS: "cv_csp_complaints_v4",
  COMPLAINT_HISTORY: "cv_csp_complaint_history_v4",
  TASKS: "cv_csp_tasks_v4",
  SCHEDULES: "cv_csp_schedules_v4",
  REWARDS: "cv_csp_rewards_v4",
  REDEMPTIONS: "cv_csp_redemptions_v4",
  TRANSACTIONS: "cv_csp_transactions_v4",
  ACTIVITIES: "cv_csp_activities_v4",
  NOTIFICATIONS: "cv_csp_notifications_v4",
  SLA_HOURS: "cv_csp_sla_hours_v4",
  SELECTED_LOCATION: "cv_selected_india_location_v1",
};

export const WORKER_HEARTBEAT_TIMEOUT_MS = 3 * 60 * 1000; // 3 minutes

/**
 * Normalizes a user/worker profile record from Supabase or Demo Storage.
 */
function normalizeUserProfile(p) {
  if (!p) return null;
  const role = p.role || "citizen";
  const workerApprovalStatus =
    p.worker_approval_status ||
    p.workerApprovalStatus ||
    (role === "worker" ? "approved" : "not_applicable");
  const accountActive = p.account_active ?? p.accountActive ?? true;
  const dutyStatus = p.duty_status || p.dutyStatus || "off_duty";
  const assignedTeam = p.assigned_team ?? p.assignedTeam ?? "";
  const assignedArea =
    p.assigned_area ?? p.assignedArea ?? p.village ?? "India";
  const workerCode = p.worker_code ?? p.workerCode ?? "";

  return {
    ...p,
    id: p.id,
    fullName: p.full_name || p.fullName || p.email?.split("@")[0] || "User",
    email: p.email || "",
    mobile: p.mobile || "",
    role,
    worker_code: workerCode,
    workerCode,
    worker_team: assignedTeam,
    assigned_team: assignedTeam,
    assignedTeam,
    working_area: assignedArea,
    assigned_area: assignedArea,
    assignedArea,
    worker_approval_status: workerApprovalStatus,
    workerApprovalStatus,
    worker_rejection_reason:
      p.worker_rejection_reason ?? p.workerRejectionReason ?? "",
    workerRejectionReason:
      p.worker_rejection_reason ?? p.workerRejectionReason ?? "",
    account_active: Boolean(accountActive),
    accountActive: Boolean(accountActive),
    duty_status: dutyStatus,
    dutyStatus,
    active_assignments_count: Number(
      p.active_assignments_count ?? p.activeAssignmentsCount ?? 0,
    ),
    activeAssignmentsCount: Number(
      p.active_assignments_count ?? p.activeAssignmentsCount ?? 0,
    ),
    last_active_at:
      p.last_active_at || p.lastActiveAt || p.updated_at || p.joinedAt || null,
    last_heartbeat_at:
      p.last_heartbeat_at || p.lastHeartbeatAt || p.last_active_at || null,
    state_name: p.state_name || "",
    district_name: p.district_name || "",
    city_name: p.city_name || "",
    village_name: p.village_name || "",
    locality: p.locality || "",
    householdArea: p.household_area ?? p.householdArea ?? "",
    village: p.village || "India",
    greenPoints: Number(p.green_points ?? p.greenPoints ?? 0),
    totalPointsEarned: Number(
      p.total_points_earned ?? p.totalPointsEarned ?? 0,
    ),
    totalPointsRedeemed: Number(
      p.total_points_redeemed ?? p.totalPointsRedeemed ?? 0,
    ),
    optInLeaderboard: p.opt_in_leaderboard ?? p.optInLeaderboard ?? true,
    notificationPrefs: p.notification_prefs || p.notificationPrefs || {},
    joinedAt: p.created_at || p.joinedAt || new Date().toISOString(),
  };
}

/**
 * Computes the real-time availability category for an approved worker:
 * - 'available': On-duty, active heartbeat, 0 active tasks
 * - 'working': On-duty/Working with >= 1 active assigned task
 * - 'off_duty': Explicitly marked Off-Duty by the worker
 * - 'offline': Heartbeat expired (> 3 mins) while not off-duty, or account deactivated
 */
export function computeWorkerAvailability(
  worker,
  tasksList = [],
  complaintsList = [],
) {
  if (!worker)
    return { category: "offline", label: "Offline", activeTasks: [] };
  const activeTasks = tasksList.filter(
    (t) =>
      (t.assigned_worker_id === worker.id ||
        t.assignedWorkerId === worker.id ||
        (t.assigned_worker_code &&
          t.assigned_worker_code === worker.workerCode)) &&
      ["Assigned", "Accepted", "In Progress"].includes(t.status),
  );
  const activeComplaints = complaintsList.filter(
    (c) =>
      (c.assigned_worker_id === worker.id ||
        c.assignedWorkerId === worker.id) &&
      ["worker_assigned", "in_progress"].includes(
        normalizeComplaintStatus(c.status),
      ),
  );
  const workloadCount = Math.max(
    activeTasks.length,
    activeComplaints.length,
    Number(worker.activeAssignmentsCount || 0),
  );

  if (
    worker.accountActive === false ||
    worker.workerApprovalStatus === "deactivated"
  ) {
    return {
      category: "offline",
      label: "Deactivated / Offline",
      workloadCount,
      activeTasks,
      activeComplaints,
    };
  }

  const duty = worker.duty_status || worker.dutyStatus || "off_duty";
  if (duty === "off_duty") {
    return {
      category: "off_duty",
      label: "Off-Duty",
      workloadCount,
      activeTasks,
      activeComplaints,
    };
  }

  const lastBeat = worker.last_heartbeat_at || worker.last_active_at;
  const beatAgeMs = lastBeat
    ? Date.now() - new Date(lastBeat).getTime()
    : Infinity;
  const isHeartbeatExpired = beatAgeMs > WORKER_HEARTBEAT_TIMEOUT_MS;

  if (isHeartbeatExpired) {
    return {
      category: "offline",
      label: "Offline",
      workloadCount,
      activeTasks,
      activeComplaints,
    };
  }

  if (workloadCount > 0 || duty === "working") {
    return {
      category: "working",
      label: "Working on Task",
      workloadCount: Math.max(1, workloadCount),
      activeTasks,
      activeComplaints,
    };
  }

  return {
    category: "available",
    label: "Available (On-Duty)",
    workloadCount: 0,
    activeTasks,
    activeComplaints,
  };
}

/**
 * Safely normalizes any complaint record from Supabase or Demo Storage
 * without inventing fabricated GPS coordinates.
 */
function normalizeComplaintRecord(c) {
  const rawLat = c.reported_latitude ?? c.coordinates?.lat ?? null;
  const rawLng = c.reported_longitude ?? c.coordinates?.lng ?? null;
  const validCoords = isValidCoordinatePair(rawLat, rawLng);
  const canonicalStatus = normalizeComplaintStatus(c.status);
  const ownerId = c.citizen_user_id || c.userId;
  const ownerName = c.citizen_name || c.userName || "Citizen";
  const submittedAt =
    c.submitted_at || c.submittedAt || new Date().toISOString();
  const updatedAt = c.updated_at || c.updatedAt || submittedAt;
  const assignedWorkerId = c.assigned_worker_id ?? c.assignedWorkerId ?? null;
  const assignedWorkerName =
    c.assigned_worker_name ?? c.assignedWorkerName ?? "";
  const photoCaptureSource =
    c.photo_capture_source ?? c.photoCaptureSource ?? "not_provided";

  return {
    ...c,
    id: c.id,
    userId: ownerId,
    citizen_user_id: ownerId,
    userName: ownerName,
    citizen_name: ownerName,
    citizenRegisteredLocality:
      c.citizen_registered_locality || c.citizenRegisteredLocality || "",
    status: canonicalStatus,
    state_name: c.state_name || "",
    district_name: c.district_name || "",
    city_name: c.city_name || "",
    village_name:
      c.village_name || (c.village ? c.village.split(",")[0].trim() : ""),
    locality: c.locality || (c.area ? c.area.split(",")[0].trim() : ""),
    landmark: c.landmark || "",
    reported_latitude: validCoords ? Number(rawLat) : null,
    reported_longitude: validCoords ? Number(rawLng) : null,
    coordinates: validCoords
      ? { lat: Number(rawLat), lng: Number(rawLng) }
      : null,
    location_capture_method:
      c.location_capture_method ||
      (validCoords ? "map_confirmed" : "manual_entry"),
    location_confirmation_status:
      c.location_confirmation_status ||
      (validCoords
        ? "Confirmed Map Location"
        : "Manually Entered Address (No Map Coordinates)"),
    location_review_status: c.location_review_status || "Not Reviewed",
    location_review_note: c.location_review_note || "",
    location_reviewed_by: c.location_reviewed_by || "",
    location_reviewed_at: c.location_reviewed_at || null,
    assignedTeam: c.assigned_team ?? c.assignedTeam ?? "",
    assigned_worker_id: assignedWorkerId,
    assigned_worker_user_id: assignedWorkerId,
    assignedWorkerId,
    assigned_worker_name: assignedWorkerName,
    assignedWorkerName,
    assigned_worker_code: c.assigned_worker_code ?? c.assignedWorkerCode ?? "",
    assignedWorkerCode: c.assigned_worker_code ?? c.assignedWorkerCode ?? "",
    taskId: c.task_id ?? c.taskId ?? "",
    authorityRemarks: c.authority_remarks ?? c.authorityRemarks ?? "",
    rejectionReason: c.rejection_reason ?? c.rejectionReason ?? "",
    photoUrl: c.photo_url ?? c.photoUrl ?? "",
    resolutionPhotoUrl: c.resolution_photo_url ?? c.resolutionPhotoUrl ?? "",
    beforeWorkPhotoUrl: c.before_work_photo_url ?? c.beforeWorkPhotoUrl ?? "",
    afterWorkPhotoUrl: c.after_work_photo_url ?? c.afterWorkPhotoUrl ?? "",
    photo_capture_source: photoCaptureSource,
    photoCaptureSource,
    photo_gps_latitude: c.photo_gps_latitude ?? c.photoGpsLatitude ?? null,
    photo_gps_longitude: c.photo_gps_longitude ?? c.photoGpsLongitude ?? null,
    photo_gps_accuracy_meters:
      c.photo_gps_accuracy_meters ?? c.photoGpsAccuracyMeters ?? null,
    photo_captured_at: c.photo_captured_at ?? c.photoCapturedAt ?? null,
    pointsAwarded: Boolean(c.points_awarded ?? c.pointsAwarded),
    submittedAt,
    submitted_at: submittedAt,
    updatedAt,
    updated_at: updatedAt,
    resolvedAt: c.resolved_at ?? c.resolvedAt ?? null,
    history: Array.isArray(c.history) ? c.history : [],
    timeline: Array.isArray(c.timeline) ? c.timeline : [],
  };
}

function buildInitialHistoryFromComplaints(complaintsList) {
  const all = [];
  for (const c of complaintsList) {
    if (Array.isArray(c.history) && c.history.length > 0) {
      all.push(...c.history);
    } else if (Array.isArray(c.timeline)) {
      c.timeline.forEach((t, idx) => {
        all.push({
          id: `HIST-${c.id}-${idx + 1}`,
          complaint_id: c.id,
          previous_status:
            idx === 0
              ? null
              : normalizeComplaintStatus(c.timeline[idx - 1].status),
          new_status: normalizeComplaintStatus(t.status),
          updated_by_user_id: null,
          actor_role: idx === 0 ? "citizen" : "authority",
          actor_name: t.actor || "CleanVillage System",
          public_update_message:
            t.note || `Status updated to ${getStatusBadgeLabel(t.status)}.`,
          internal_admin_note: null,
          created_at: t.timestamp || c.submittedAt,
        });
      });
    }
  }
  return all;
}

function loadFromStorage(key, fallback, migrator = null) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    if (Array.isArray(fallback) && !Array.isArray(parsed)) {
      return fallback;
    }
    if (migrator && Array.isArray(parsed)) {
      return parsed.map(migrator);
    }
    return parsed;
  } catch {
    return fallback;
  }
}

const BASE64_IMAGE_DATA_URL_REGEX = /^data:image\/[a-zA-Z0-9.+-]+;base64,/i;

function isBase64ImageDataUrl(value) {
  return (
    typeof value === "string" &&
    BASE64_IMAGE_DATA_URL_REGEX.test(value.trim())
  );
}

const COMPLAINT_PHOTO_FIELDS = [
  "photoUrl",
  "photo_url",
  "beforeWorkPhotoUrl",
  "before_work_photo_url",
  "afterWorkPhotoUrl",
  "after_work_photo_url",
  "resolutionPhotoUrl",
  "resolution_photo_url",
];

const TASK_PHOTO_FIELDS = [
  "beforePhotoUrl",
  "before_photo_url",
  "afterPhotoUrl",
  "after_photo_url",
];

function stripBase64PhotoFieldsFromList(list, photoFields) {
  if (!Array.isArray(list)) return list;
  return list.map((item) => {
    if (!item || typeof item !== "object") return item;
    let cloned = null;
    for (const field of photoFields) {
      if (isBase64ImageDataUrl(item[field])) {
        if (!cloned) cloned = { ...item };
        cloned[field] = "";
      }
    }
    return cloned || item;
  });
}

function sanitizeValueForLocalStorage(key, value, forceStripBase64 = false) {
  const shouldStripBase64 = isSupabaseConfigured || forceStripBase64;
  if (!shouldStripBase64) return value;

  if (key === STORAGE_KEYS.COMPLAINTS) {
    return stripBase64PhotoFieldsFromList(value, COMPLAINT_PHOTO_FIELDS);
  }
  if (key === STORAGE_KEYS.TASKS) {
    return stripBase64PhotoFieldsFromList(value, TASK_PHOTO_FIELDS);
  }
  return value;
}

function isQuotaExceededStorageError(err) {
  if (!err) return false;
  const name = String(err.name || "");
  const code = Number(err.code);
  const message = String(err.message || "").toLowerCase();
  return (
    name === "QuotaExceededError" ||
    name === "NS_ERROR_DOM_QUOTA_REACHED" ||
    code === 22 ||
    code === 1014 ||
    message.includes("quota") ||
    message.includes("exceeded the quota")
  );
}

const lastAttemptedSerializedByKey = new Map();
const warnedStorageQuotaKeys = new Set();

function saveToStorage(key, value) {
  let serialized;
  try {
    const sanitized = sanitizeValueForLocalStorage(key, value, false);
    serialized = JSON.stringify(sanitized);
  } catch (serializeErr) {
    if (!warnedStorageQuotaKeys.has(key)) {
      warnedStorageQuotaKeys.add(key);
      console.warn(
        `[CleanVillage] Unable to serialize "${key}" for localStorage (${
          serializeErr?.name || "SerializationError"
        }). Continuing safely with in-memory${
          isSupabaseConfigured ? " and Supabase" : ""
        } state.`,
      );
    }
    return false;
  }

  if (lastAttemptedSerializedByKey.get(key) === serialized) {
    return true;
  }

  lastAttemptedSerializedByKey.set(key, serialized);

  try {
    localStorage.setItem(key, serialized);
    warnedStorageQuotaKeys.delete(key);
    return true;
  } catch (err) {
    // In Demo/Offline Mode (!isSupabaseConfigured), attempt the base64-stripped fallback
    // ONLY when the original localStorage write failed due to a quota-exceeded error.
    if (
      !isSupabaseConfigured &&
      isQuotaExceededStorageError(err) &&
      (key === STORAGE_KEYS.COMPLAINTS || key === STORAGE_KEYS.TASKS)
    ) {
      try {
        const strippedFallback = sanitizeValueForLocalStorage(key, value, true);
        const fallbackSerialized = JSON.stringify(strippedFallback);
        localStorage.setItem(key, fallbackSerialized);
      } catch {
        // Ignore secondary quota error; descriptive warning logged below
      }
    }

    if (!warnedStorageQuotaKeys.has(key)) {
      warnedStorageQuotaKeys.add(key);
      console.warn(
        `[CleanVillage] Browser localStorage write failed for "${key}" (${
          err?.name || "StorageError"
        }). Continuing safely with in-memory${
          isSupabaseConfigured ? " and Supabase" : ""
        } state.`,
      );
    }
    return false;
  }
}

function removeFromStorage(key) {
  try {
    lastAttemptedSerializedByKey.delete(key);
    warnedStorageQuotaKeys.delete(key);
    localStorage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}

/**
 * Generates exact notification title and message for a complaint lifecycle status change.
 */
export function buildStatusNotificationContent(complaintId, rawNewStatus) {
  const status = normalizeComplaintStatus(rawNewStatus);
  switch (status) {
    case "submitted":
      return {
        title: "Complaint Submitted",
        message: `Your sanitation complaint has been submitted successfully. Complaint ID: ${complaintId}. We will notify you when its status changes.`,
        type: "complaint_submitted",
      };
    case "under_review":
      return {
        title: "Complaint Under Verification",
        message: `Your complaint ${complaintId} is being reviewed by the CleanVillage team.`,
        type: "complaint_status",
      };
    case "verified":
      return {
        title: "Complaint Verified",
        message: `Your complaint ${complaintId} has been verified. The next steps will be updated as work progresses.`,
        type: "complaint_status",
      };
    case "worker_assigned":
      return {
        title: "Cleaning Team Assigned",
        message: `A sanitation worker has been assigned to your complaint ${complaintId}.`,
        type: "complaint_status",
      };
    case "in_progress":
      return {
        title: "Cleaning Work Started",
        message: `Work on your reported sanitation issue ${complaintId} is now in progress.`,
        type: "complaint_status",
      };
    case "resolved":
      return {
        title: "Complaint Resolved",
        message: `The sanitation issue you reported under complaint ${complaintId} has been marked as resolved. Please review the latest status in your CleanVillage account.`,
        type: "complaint_status",
      };
    case "reopened":
      return {
        title: "Complaint Reopened",
        message: `Your complaint ${complaintId} has been reopened for further attention.`,
        type: "complaint_status",
      };
    case "rejected":
      return {
        title: "Complaint Update",
        message: `Your complaint ${complaintId} could not be approved at this stage. Please check the complaint details for the review explanation, if available.`,
        type: "complaint_status",
      };
    default:
      return {
        title: "Complaint Status Updated",
        message: `Your complaint ${complaintId} status is now ${getStatusBadgeLabel(status)}.`,
        type: "complaint_status",
      };
  }
}

export function normalizeWorkerRegistrationRecord(r) {
  if (!r) return r;
  const canonicalApprovalStatus = r.approval_status || r.status || "pending";
  return {
    ...r,
    approval_status: canonicalApprovalStatus,
    status: canonicalApprovalStatus,
  };
}

export function AppProvider({ children }) {
  const [users, setUsers] = useState(() =>
    loadFromStorage(STORAGE_KEYS.USERS, INITIAL_USERS, normalizeUserProfile),
  );
  const [workerRegistrations, setWorkerRegistrations] = useState(() =>
    loadFromStorage(
      STORAGE_KEYS.WORKER_REGISTRATIONS,
      INITIAL_WORKER_REGISTRATIONS,
      normalizeWorkerRegistrationRecord,
    ),
  );
  // Never trust a cached localStorage user ID as proof of Supabase authentication
  const [currentUserId, setCurrentUserId] = useState(() =>
    isSupabaseConfigured
      ? null
      : loadFromStorage(STORAGE_KEYS.CURRENT_USER, null),
  );
  const [allComplaintsState, setAllComplaintsState] = useState(() =>
    loadFromStorage(
      STORAGE_KEYS.COMPLAINTS,
      INITIAL_COMPLAINTS,
      normalizeComplaintRecord,
    ),
  );
  const [complaintHistory, setComplaintHistory] = useState(() =>
    loadFromStorage(
      STORAGE_KEYS.COMPLAINT_HISTORY,
      buildInitialHistoryFromComplaints(INITIAL_COMPLAINTS),
    ),
  );
  const [tasks, setTasks] = useState(() =>
    loadFromStorage(STORAGE_KEYS.TASKS, INITIAL_TASKS),
  );
  const [schedules, setSchedules] = useState(() =>
    loadFromStorage(STORAGE_KEYS.SCHEDULES, INITIAL_SCHEDULES),
  );
  const [rewards, setRewards] = useState(() =>
    loadFromStorage(STORAGE_KEYS.REWARDS, INITIAL_REWARDS),
  );
  const [redemptions, setRedemptions] = useState(() =>
    loadFromStorage(STORAGE_KEYS.REDEMPTIONS, INITIAL_REDEMPTIONS),
  );
  const [pointTransactions, setPointTransactions] = useState(() =>
    loadFromStorage(STORAGE_KEYS.TRANSACTIONS, INITIAL_POINT_TRANSACTIONS),
  );
  const [activities, setActivities] = useState(() =>
    loadFromStorage(STORAGE_KEYS.ACTIVITIES, INITIAL_ACTIVITIES),
  );
  const [notifications, setNotifications] = useState(() =>
    loadFromStorage(STORAGE_KEYS.NOTIFICATIONS, INITIAL_NOTIFICATIONS),
  );
  const [slaTargetHours, setSlaTargetHours] = useState(() =>
    loadFromStorage(
      STORAGE_KEYS.SLA_HOURS,
      Number(import.meta.env.VITE_SLA_TARGET_HOURS) || 48,
    ),
  );
  const [selectedLocation, setSelectedLocationState] = useState(() =>
    loadFromStorage(STORAGE_KEYS.SELECTED_LOCATION, null),
  );
  const [isLocationModalOpen, setIsLocationModalOpen] = useState(false);
  const [toast, setToast] = useState(null);
  const [popupAlert, setPopupAlert] = useState(null);
  const [authLoading, setAuthLoading] = useState(isSupabaseConfigured);

  // Track shown notification toast/popup IDs so the same alert is never displayed repeatedly
  const shownNotificationToastIds = useRef(new Set());
  const shownPopupAlertIds = useRef(new Set());
  const broadcastChannelRef = useRef(null);

  // Register Service Worker on startup for PWA + Push Notifications
  useEffect(() => {
    ensureServiceWorkerRegistered();
  }, []);

  const showToast = (message, type = "success", dedupeKey = null) => {
    if (dedupeKey && shownNotificationToastIds.current.has(dedupeKey)) {
      return;
    }
    if (dedupeKey) {
      shownNotificationToastIds.current.add(dedupeKey);
    }
    const id = Date.now();
    setToast({ message, type, id });
    setTimeout(() => {
      setToast((prev) => (prev && Date.now() - prev.id >= 3800 ? null : prev));
    }, 4000);
  };

  const dismissPopupAlert = () => {
    setPopupAlert(null);
  };

  const triggerMobilePopupAlert = (notif, userPrefs = {}) => {
    if (!notif) return;
    const dedupeKey =
      notif.idempotency_key ||
      notif.id ||
      `popup:${notif.title}:${notif.message}`;
    if (shownPopupAlertIds.current.has(dedupeKey)) {
      return;
    }
    shownPopupAlertIds.current.add(dedupeKey);

    setPopupAlert({
      ...notif,
      _popupTimestamp: Date.now(),
    });

    deliverAppNotification(notif, userPrefs);
  };

  // Persist local state when in Demo Mode (or as cache)
  useEffect(() => {
    saveToStorage(STORAGE_KEYS.USERS, users);
  }, [users]);

  useEffect(() => {
    saveToStorage(STORAGE_KEYS.WORKER_REGISTRATIONS, workerRegistrations);
  }, [workerRegistrations]);

  useEffect(() => {
    if (isSupabaseConfigured) {
      removeFromStorage(STORAGE_KEYS.CURRENT_USER);
    } else {
      saveToStorage(STORAGE_KEYS.CURRENT_USER, currentUserId);
    }
  }, [currentUserId]);

  useEffect(() => {
    saveToStorage(STORAGE_KEYS.COMPLAINTS, allComplaintsState);
  }, [allComplaintsState]);

  useEffect(() => {
    saveToStorage(STORAGE_KEYS.COMPLAINT_HISTORY, complaintHistory);
  }, [complaintHistory]);

  useEffect(() => {
    saveToStorage(STORAGE_KEYS.TASKS, tasks);
  }, [tasks]);

  useEffect(() => {
    saveToStorage(STORAGE_KEYS.SCHEDULES, schedules);
  }, [schedules]);

  useEffect(() => {
    saveToStorage(STORAGE_KEYS.REWARDS, rewards);
  }, [rewards]);

  useEffect(() => {
    saveToStorage(STORAGE_KEYS.REDEMPTIONS, redemptions);
  }, [redemptions]);

  useEffect(() => {
    saveToStorage(STORAGE_KEYS.TRANSACTIONS, pointTransactions);
  }, [pointTransactions]);

  useEffect(() => {
    saveToStorage(STORAGE_KEYS.ACTIVITIES, activities);
  }, [activities]);

  useEffect(() => {
    saveToStorage(STORAGE_KEYS.NOTIFICATIONS, notifications);
  }, [notifications]);

  useEffect(() => {
    saveToStorage(STORAGE_KEYS.SLA_HOURS, slaTargetHours);
  }, [slaTargetHours]);

  useEffect(() => {
    saveToStorage(STORAGE_KEYS.SELECTED_LOCATION, selectedLocation);
  }, [selectedLocation]);

  const currentUser = useMemo(
    () => users.find((u) => u.id === currentUserId) || null,
    [users, currentUserId],
  );

  // Cross-tab real-time synchronization channel
  useEffect(() => {
    if (typeof BroadcastChannel !== "undefined") {
      const bc = new BroadcastChannel("cleanvillage_realtime_sync_v4");
      broadcastChannelRef.current = bc;
      bc.onmessage = (event) => {
        const msg = event.data;
        if (!msg) return;
        if (msg.type === "SYNC_STATE") {
          setAllComplaintsState(
            loadFromStorage(
              STORAGE_KEYS.COMPLAINTS,
              INITIAL_COMPLAINTS,
              normalizeComplaintRecord,
            ),
          );
          setComplaintHistory(
            loadFromStorage(
              STORAGE_KEYS.COMPLAINT_HISTORY,
              buildInitialHistoryFromComplaints(INITIAL_COMPLAINTS),
            ),
          );
          setTasks(loadFromStorage(STORAGE_KEYS.TASKS, INITIAL_TASKS));
          setWorkerRegistrations(
            loadFromStorage(
              STORAGE_KEYS.WORKER_REGISTRATIONS,
              INITIAL_WORKER_REGISTRATIONS,
              normalizeWorkerRegistrationRecord,
            ),
          );
          setNotifications(
            loadFromStorage(STORAGE_KEYS.NOTIFICATIONS, INITIAL_NOTIFICATIONS),
          );
          setPointTransactions(
            loadFromStorage(
              STORAGE_KEYS.TRANSACTIONS,
              INITIAL_POINT_TRANSACTIONS,
            ),
          );
          setUsers(
            loadFromStorage(
              STORAGE_KEYS.USERS,
              INITIAL_USERS,
              normalizeUserProfile,
            ),
          );
          if (
            msg.toastForUserId &&
            currentUser &&
            msg.toastForUserId === currentUser.id &&
            msg.toastMessage
          ) {
            if (msg.notifObject) {
              triggerMobilePopupAlert(
                msg.notifObject,
                currentUser.notificationPrefs,
              );
            } else {
              showToast(
                msg.toastMessage,
                msg.toastType || "info",
                msg.dedupeKey,
              );
            }
          }
        }
      };
      return () => bc.close();
    }
  }, [currentUser]);

  const broadcastRealtimeSync = (payload = {}) => {
    if (broadcastChannelRef.current) {
      try {
        broadcastChannelRef.current.postMessage({
          type: "SYNC_STATE",
          ...payload,
        });
      } catch {
        // Ignore broadcast errors
      }
    }
  };

  // ==========================================================================
  // SUPABASE SESSION, PROFILE, ROLE-SCOPED QUERIES & REALTIME SUBSCRIPTIONS
  // ==========================================================================
  const fetchAuthorizedSupabaseData = async (authUser) => {
    if (!isSupabaseConfigured || !authUser?.id) return;

    // 1. Load authenticated user's profile & role from public.profiles
    const { data: profileRow } = await supabase
      .from("profiles")
      .select("*")
      .eq("id", authUser.id)
      .maybeSingle();

    const metaRegType = authUser.user_metadata?.registration_type;
    const mappedUser = profileRow
      ? normalizeUserProfile(profileRow)
      : normalizeUserProfile({
          id: authUser.id,
          fullName:
            authUser.user_metadata?.full_name ||
            authUser.email?.split("@")[0] ||
            "Citizen",
          email: authUser.email,
          mobile: authUser.user_metadata?.mobile || "",
          role: "citizen",
          assigned_team: authUser.user_metadata?.preferred_team || "",
          assigned_area: authUser.user_metadata?.working_area || "India",
          worker_approval_status:
            metaRegType === "worker_self_register"
              ? "pending"
              : "not_applicable",
          greenPoints: 0,
          totalPointsEarned: 0,
          totalPointsRedeemed: 0,
          village: authUser.user_metadata?.village || "India",
        });

    if (mappedUser.role === "authority") {
      const { data: allProfileRows } = await supabase
        .from("profiles")
        .select("*")
        .order("created_at", { ascending: false });
      if (Array.isArray(allProfileRows) && allProfileRows.length > 0) {
        setUsers(allProfileRows.map(normalizeUserProfile));
      } else {
        setUsers((prev) => {
          const others = prev.filter((u) => u.id !== mappedUser.id);
          return [mappedUser, ...others];
        });
      }

      const { data: workerRegRows, error: workerRegError } = await supabase
        .from("worker_registration_requests")
        .select("*")
        .order("created_at", { ascending: false });
      if (workerRegError) {
        console.error(
          "[CleanVillage] Failed to fetch worker_registration_requests for authority:",
          workerRegError.message,
        );
      } else if (Array.isArray(workerRegRows)) {
        setWorkerRegistrations(
          workerRegRows.map(normalizeWorkerRegistrationRecord),
        );
      }
    } else {
      let mergedNonAdminUsers = null;
      try {
        const { data: leaderboardRows, error: leaderboardError } =
          await supabase.rpc("get_public_leaderboard", {});
        if (!leaderboardError && Array.isArray(leaderboardRows)) {
          const seenIds = new Set([mappedUser.id]);
          const sanitizedLeaderboardUsers = [];
          for (const row of leaderboardRows) {
            if (!row || !row.id || seenIds.has(row.id)) continue;
            seenIds.add(row.id);
            const normalizedRow = normalizeUserProfile({
              ...row,
              role: "citizen",
              opt_in_leaderboard: true,
            });
            if (normalizedRow) {
              sanitizedLeaderboardUsers.push(normalizedRow);
            }
          }
          mergedNonAdminUsers = [mappedUser, ...sanitizedLeaderboardUsers];
        }
      } catch {
        // Fallback gracefully if get_public_leaderboard RPC is not yet deployed remotely
      }

      if (mergedNonAdminUsers) {
        setUsers(mergedNonAdminUsers);
      } else {
        setUsers([mappedUser]);
      }

      if (
        mappedUser.workerApprovalStatus !== "not_applicable" ||
        mappedUser.role === "worker"
      ) {
        const { data: myRegRows, error: myRegError } = await supabase
          .from("worker_registration_requests")
          .select("*")
          .eq("user_id", mappedUser.id);
        if (myRegError) {
          console.error(
            "[CleanVillage] Failed to fetch user worker_registration_requests:",
            myRegError.message,
          );
        } else if (Array.isArray(myRegRows) && myRegRows.length > 0) {
          setWorkerRegistrations(
            myRegRows.map(normalizeWorkerRegistrationRecord),
          );
        }
      }
    }

    setCurrentUserId(mappedUser.id);

    // 2. Role-Scoped Complaint Query (Mandatory Privacy Enforcement)
    let complaintsQuery = supabase
      .from("complaints")
      .select("*")
      .order("submitted_at", { ascending: false });

    if (mappedUser.role === "worker") {
      complaintsQuery = complaintsQuery.eq("assigned_worker_id", mappedUser.id);
    } else if (mappedUser.role !== "authority") {
      // Citizens strictly fetch ONLY their own complaints
      complaintsQuery = complaintsQuery.eq("citizen_user_id", mappedUser.id);
    }

    const { data: dbComplaints } = await complaintsQuery;
    if (Array.isArray(dbComplaints)) {
      setAllComplaintsState(dbComplaints.map(normalizeComplaintRecord));
    }

    // 2b. Role-Scoped Cleaning Tasks Query (for Admin and Workers)
    if (mappedUser.role === "authority" || mappedUser.role === "worker") {
      let tasksQuery = supabase
        .from("cleaning_tasks")
        .select("*")
        .order("assigned_at", { ascending: false });
      if (mappedUser.role === "worker") {
        tasksQuery = tasksQuery.eq("assigned_worker_id", mappedUser.id);
      }
      const { data: dbTasks } = await tasksQuery;
      if (Array.isArray(dbTasks)) {
        setTasks(
          dbTasks.map((t) => ({
            ...t,
            id: t.id,
            complaintId: t.complaint_id || "",
            assignedWorkerId: t.assigned_worker_id || null,
            assignedWorkerUserId: t.assigned_worker_id || null,
            assignedWorkerName: t.assigned_worker_name || "",
            assignedWorkerCode: t.assigned_worker_code || "",
            assignedTeam: t.assigned_team,
            assignedAt: t.assigned_at,
            targetDate: t.target_date || t.assigned_at,
            acknowledgedAt: t.acknowledged_at || null,
            acceptedAt: t.acknowledged_at || t.accepted_at || null,
            startedAt: t.started_at,
            completedAt: t.completed_at,
            completionRemarks: t.completion_remarks || "",
            workerNotes: t.completion_remarks || t.worker_notes || "",
            beforePhotoUrl: t.before_photo_url || "",
            afterPhotoUrl: t.after_photo_url || "",
            assignedBy: t.assigned_by || null,
            updatedBy: t.assigned_by || t.updated_by || "",
          })),
        );
      }
    }

    // 3. Role-Scoped Complaint History Query (Citizens use citizen_complaint_timeline view without internal_admin_note)
    const historyTable =
      mappedUser.role === "authority"
        ? "complaint_history"
        : "citizen_complaint_timeline";
    const { data: dbHistory } = await supabase
      .from(historyTable)
      .select("*")
      .order("created_at", { ascending: true });
    if (Array.isArray(dbHistory)) {
      setComplaintHistory(dbHistory);
    }

    // 4. Recipient-Scoped Notifications Query
    const { data: dbNotifs } = await supabase
      .from("notifications")
      .select("*")
      .eq("recipient_user_id", mappedUser.id)
      .order("created_at", { ascending: false });
    if (Array.isArray(dbNotifs)) {
      setNotifications(
        dbNotifs.map((n) => ({
          ...n,
          userId: n.recipient_user_id,
          read: Boolean(n.is_read),
          createdAt: n.created_at,
          link:
            n.metadata?.link ||
            (mappedUser.role === "worker"
              ? "/worker/dashboard"
              : mappedUser.role === "authority"
                ? "/authority/dashboard"
                : "/citizen/dashboard"),
        })),
      );
    }

    // 5. User-Scoped Green Points Transactions Query
    let txQuery = supabase
      .from("green_points_transactions")
      .select("*")
      .order("created_at", { ascending: false });
    if (mappedUser.role !== "authority") {
      txQuery = txQuery.eq("user_id", mappedUser.id);
    }
    const { data: dbTx } = await txQuery;
    if (Array.isArray(dbTx)) {
      setPointTransactions(
        dbTx.map((t) => ({
          ...t,
          userId: t.user_id,
          type: t.transaction_type === "credit" ? "EARNED" : "REDEEMED",
          points: t.points_amount,
          referenceId: t.complaint_id || t.idempotency_key,
          createdAt: t.created_at,
        })),
      );
    }
  };

  useEffect(() => {
    if (!isSupabaseConfigured) {
      setAuthLoading(false);
      return;
    }

    let mounted = true;
    supabase.auth.getSession().then(({ data }) => {
      if (!mounted) return;
      const activeSession = data?.session;
      if (activeSession?.access_token && activeSession?.user?.id) {
        fetchAuthorizedSupabaseData(activeSession.user).finally(() => {
          if (mounted) setAuthLoading(false);
        });
      } else {
        setCurrentUserId(null);
        setAuthLoading(false);
      }
    });

    const { data: sub } = supabase.auth.onAuthStateChange((event, session) => {
      if (
        (event === "SIGNED_IN" || event === "TOKEN_REFRESHED") &&
        session?.access_token &&
        session?.user?.id
      ) {
        fetchAuthorizedSupabaseData(session.user);
      } else if (
        event === "SIGNED_OUT" ||
        !session?.access_token ||
        !session?.user?.id
      ) {
        setCurrentUserId(null);
      }
    });

    return () => {
      mounted = false;
      sub?.subscription?.unsubscribe();
    };
  }, []);

  // Subscribe to Supabase Realtime for live notifications, complaint updates, worker availability, and profile balance changes
  useEffect(() => {
    if (!isSupabaseConfigured || !currentUser?.id) return;

    const channel = supabase
      .channel(`user-live-updates-${currentUser.id}`)
      .on(
        "postgres_changes",
        {
          event: "INSERT",
          schema: "public",
          table: "notifications",
          filter: `recipient_user_id=eq.${currentUser.id}`,
        },
        (payload) => {
          if (!payload.new) return;
          const n = {
            ...payload.new,
            userId: payload.new.recipient_user_id,
            read: Boolean(payload.new.is_read),
            createdAt: payload.new.created_at,
            link:
              payload.new.metadata?.link ||
              (currentUser.role === "worker"
                ? "/worker/tasks"
                : currentUser.role === "authority"
                  ? "/authority/dashboard"
                  : "/citizen/dashboard"),
          };
          setNotifications((prev) => {
            if (prev.some((existing) => existing.id === n.id)) return prev;
            return [n, ...prev];
          });
          triggerMobilePopupAlert(n, currentUser.notificationPrefs);
          showToast(`${n.title}: ${n.message}`, "info", `notif-toast-${n.id}`);
          fetchAuthorizedSupabaseData(currentUser);
        },
      )
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "profiles",
          filter:
            currentUser.role === "authority"
              ? undefined
              : `id=eq.${currentUser.id}`,
        },
        () => {
          fetchAuthorizedSupabaseData(currentUser);
        },
      )
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "complaints",
          filter:
            currentUser.role === "authority"
              ? undefined
              : currentUser.role === "worker"
                ? `assigned_worker_id=eq.${currentUser.id}`
                : `citizen_user_id=eq.${currentUser.id}`,
        },
        () => {
          fetchAuthorizedSupabaseData(currentUser);
        },
      )
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "cleaning_tasks",
          filter:
            currentUser.role === "authority"
              ? undefined
              : currentUser.role === "worker"
                ? `assigned_worker_id=eq.${currentUser.id}`
                : undefined,
        },
        () => {
          if (
            currentUser.role === "authority" ||
            currentUser.role === "worker"
          ) {
            fetchAuthorizedSupabaseData(currentUser);
          }
        },
      )
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "worker_registration_requests",
        },
        () => {
          if (
            currentUser.role === "authority" ||
            currentUser.workerApprovalStatus !== "not_applicable"
          ) {
            fetchAuthorizedSupabaseData(currentUser);
          }
        },
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [currentUser?.id, currentUser?.role]);

  // Worker Heartbeat Interval (Updates worker's last_heartbeat_at every 45s while active)
  useEffect(() => {
    if (
      !currentUser ||
      currentUser.role !== "worker" ||
      currentUser.workerApprovalStatus !== "approved" ||
      currentUser.accountActive === false
    ) {
      return;
    }

    const sendHeartbeat = async () => {
      const nowIso = new Date().toISOString();
      setUsers((prev) =>
        prev.map((u) =>
          u.id === currentUser.id
            ? { ...u, last_heartbeat_at: nowIso, last_active_at: nowIso }
            : u,
        ),
      );
      if (isSupabaseConfigured) {
        await supabase
          .rpc("worker_update_duty_heartbeat", {
            p_duty_status: null,
            p_is_heartbeat_only: true,
          })
          .catch(() => {});
      }
    };

    sendHeartbeat();
    const interval = setInterval(sendHeartbeat, 45000);
    return () => clearInterval(interval);
  }, [
    currentUser?.id,
    currentUser?.role,
    currentUser?.workerApprovalStatus,
    currentUser?.accountActive,
  ]);

  // ==========================================================================
  // STRICT CITIZEN vs ADMINISTRATOR vs WORKER DATA SEPARATION
  // ==========================================================================
  /**
   * `complaints` exposed to the UI is strictly scoped by role:
   * - If logged in as a citizen, ONLY returns complaints owned by `currentUser.id`.
   * - If logged in as an approved worker, ONLY returns complaints assigned to `currentUser.id`.
   * - If logged in as an authorized administrator, returns all complaints within scope.
   */
  const complaints = useMemo(() => {
    if (!currentUser) return [];
    if (currentUser.role === "authority") {
      return allComplaintsState;
    }
    if (currentUser.role === "worker") {
      return allComplaintsState.filter(
        (c) =>
          c.assigned_worker_id === currentUser.id ||
          c.assignedWorkerId === currentUser.id ||
          (currentUser.assignedTeam &&
            c.assignedTeam === currentUser.assignedTeam),
      );
    }
    return allComplaintsState.filter(
      (c) =>
        c.citizen_user_id === currentUser.id || c.userId === currentUser.id,
    );
  }, [allComplaintsState, currentUser]);

  /**
   * Public Aggregate Statistics (Safe for Homepage / Community Impact page
   * without leaking any citizen's private complaint details, photos, or identity).
   */
  const publicAggregateStats = useMemo(() => {
    const total = allComplaintsState.length;
    const resolved = allComplaintsState.filter(
      (c) => normalizeComplaintStatus(c.status) === "resolved",
    ).length;
    const inProgress = allComplaintsState.filter((c) =>
      ["under_review", "verified", "worker_assigned", "in_progress"].includes(
        normalizeComplaintStatus(c.status),
      ),
    ).length;
    return { total, resolved, inProgress };
  }, [allComplaintsState]);

  /**
   * Authorized Complaint Lookup by ID:
   * Enforces that Citizen B can NEVER access Citizen A's complaint by guessing a URL or ID!
   */
  const getAuthorizedComplaintById = (complaintId) => {
    if (!currentUser || !complaintId) {
      return { complaint: null, unauthorized: true };
    }
    const target = allComplaintsState.find((c) => c.id === complaintId);
    if (!target) {
      return { complaint: null, unauthorized: false };
    }
    if (currentUser.role === "authority") {
      return { complaint: target, unauthorized: false };
    }
    if (
      currentUser.role === "worker" &&
      (target.assigned_worker_id === currentUser.id ||
        target.assignedWorkerId === currentUser.id ||
        (currentUser.assignedTeam &&
          target.assignedTeam === currentUser.assignedTeam))
    ) {
      return { complaint: target, unauthorized: false };
    }
    if (
      target.citizen_user_id !== currentUser.id &&
      target.userId !== currentUser.id
    ) {
      return { complaint: null, unauthorized: true };
    }
    return { complaint: target, unauthorized: false };
  };

  /**
   * Returns complaint history entries for a complaint, stripping `internal_admin_note`
   * whenever the viewer is not an authorized administrator.
   */
  const getComplaintHistoryForViewer = (complaintId) => {
    const { complaint, unauthorized } = getAuthorizedComplaintById(complaintId);
    if (!complaint || unauthorized) return [];

    const fromTable = complaintHistory.filter(
      (h) => h.complaint_id === complaintId,
    );
    const sourceList =
      fromTable.length > 0
        ? fromTable
        : Array.isArray(complaint.history) && complaint.history.length > 0
          ? complaint.history
          : [];

    if (currentUser?.role === "authority") {
      return sourceList;
    }
    // Strip internal_admin_note for non-administrators
    return sourceList.map((entry) => ({
      ...entry,
      internal_admin_note: null,
      internalNote: null,
    }));
  };

  /**
   * Strict Recipient-Scoped Notifications for the currently authenticated user.
   */
  const myNotifications = useMemo(() => {
    if (!currentUser) return [];
    return notifications
      .filter((n) => {
        const recipientId = n.recipient_user_id || n.userId;
        if (recipientId === currentUser.id) return true;
        if (
          !isSupabaseConfigured &&
          currentUser.role === "authority" &&
          n.targetRole === "authority"
        ) {
          return true;
        }
        return false;
      })
      .sort(
        (a, b) =>
          new Date(b.created_at || b.createdAt).getTime() -
          new Date(a.created_at || a.createdAt).getTime(),
      );
  }, [notifications, currentUser]);

  const unreadNotificationCount = useMemo(
    () => myNotifications.filter((n) => !(n.is_read ?? n.read)).length,
    [myNotifications],
  );

  const setSelectedLocation = (loc) => {
    setSelectedLocationState(loc);
    if (loc) {
      showToast(`Location set to: ${formatLocationLabel(loc)}`, "info");
    }
  };

  const clearSelectedLocation = () => {
    setSelectedLocationState(null);
    showToast("Location filter cleared (Showing All India).", "info");
  };

  const matchesLocationFilter = (record, filterLoc = selectedLocation) => {
    if (!filterLoc) return true;
    const recState = (record.state_name || "").toLowerCase();
    const recDistrict = (record.district_name || "").toLowerCase();
    const recPlace = (
      record.city_or_village ||
      record.village_name ||
      record.city_name ||
      record.village ||
      record.area ||
      record.location ||
      ""
    ).toLowerCase();
    const combinedText = `${recState} ${recDistrict} ${recPlace} ${(record.locality || "").toLowerCase()} ${(
      record.area || ""
    ).toLowerCase()}`;

    const filterState = (filterLoc.stateName || "").toLowerCase();
    const filterDistrict = (filterLoc.districtName || "").toLowerCase();
    const filterCityVillage = (
      filterLoc.cityOrVillage ||
      filterLoc.villageName ||
      filterLoc.cityName ||
      ""
    ).toLowerCase();

    if (filterCityVillage) return combinedText.includes(filterCityVillage);
    if (filterDistrict) return combinedText.includes(filterDistrict);
    if (filterState) return combinedText.includes(filterState);
    return true;
  };

  const isComplaintOverdue = (complaint) => {
    if (!complaint) return false;
    const status = normalizeComplaintStatus(complaint.status);
    if (status === "resolved" || status === "rejected") return false;
    const submittedTime = new Date(
      complaint.submittedAt || complaint.submitted_at,
    ).getTime();
    const elapsedHours = (Date.now() - submittedTime) / (1000 * 60 * 60);
    return elapsedHours > slaTargetHours;
  };

  const isValidGmail = (email) =>
    /^[a-zA-Z0-9._%+-]+@gmail\.com$/i.test((email || "").trim());
  const isValidEmail = (email) =>
    /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/i.test(
      (email || "").trim(),
    );

  // ==========================================================================
  // PERSISTENT IDEMPOTENT NOTIFICATION HELPER + MOBILE PUSH POPUP TRIGGER
  // ==========================================================================
  const createPersistentNotification = ({
    recipientUserId,
    targetRole = "citizen",
    title,
    message,
    type = "complaint_status",
    relatedComplaintId = null,
    relatedTransactionId = null,
    idempotencyKey = null,
    metadata = {},
    triggerToast = false,
  }) => {
    if (!recipientUserId) return null;
    const finalKey =
      idempotencyKey ||
      `notif:${recipientUserId}:${type}:${relatedComplaintId || ""}:${title}:${Date.now()}`;

    let createdNotif = null;
    setNotifications((prev) => {
      if (
        idempotencyKey &&
        prev.some((n) => n.idempotency_key === idempotencyKey)
      ) {
        return prev;
      }
      const nowIso = new Date().toISOString();
      createdNotif = {
        id: `NOTIF-${Date.now()}-${Math.floor(Math.random() * 10000)}`,
        recipient_user_id: recipientUserId,
        userId: recipientUserId,
        targetRole,
        title,
        message,
        type,
        related_complaint_id: relatedComplaintId,
        related_transaction_id: relatedTransactionId,
        idempotency_key: finalKey,
        is_read: false,
        read: false,
        created_at: nowIso,
        createdAt: nowIso,
        read_at: null,
        metadata,
        link: metadata?.link || "/",
      };
      return [createdNotif, ...prev];
    });

    if (currentUser && currentUser.id === recipientUserId && createdNotif) {
      triggerMobilePopupAlert(createdNotif, currentUser.notificationPrefs);
      if (triggerToast) {
        showToast(`${title}: ${message}`, "info", finalKey);
      }
    }

    return createdNotif;
  };

  const markNotificationRead = async (notifId) => {
    const nowIso = new Date().toISOString();
    setNotifications((prev) =>
      prev.map((n) =>
        n.id === notifId &&
        (n.recipient_user_id === currentUser?.id ||
          n.userId === currentUser?.id ||
          (currentUser?.role === "authority" && n.targetRole === "authority"))
          ? { ...n, is_read: true, read: true, read_at: nowIso }
          : n,
      ),
    );
    if (isSupabaseConfigured && currentUser) {
      await supabase
        .from("notifications")
        .update({ is_read: true, read_at: nowIso })
        .eq("id", notifId)
        .eq("recipient_user_id", currentUser.id);
    }
  };

  const markAllNotificationsRead = async () => {
    if (!currentUser) return;
    const nowIso = new Date().toISOString();
    setNotifications((prev) =>
      prev.map((n) =>
        n.recipient_user_id === currentUser.id ||
        n.userId === currentUser.id ||
        (currentUser.role === "authority" && n.targetRole === "authority")
          ? { ...n, is_read: true, read: true, read_at: nowIso }
          : n,
      ),
    );
    if (isSupabaseConfigured) {
      await supabase
        .from("notifications")
        .update({ is_read: true, read_at: nowIso })
        .eq("recipient_user_id", currentUser.id)
        .eq("is_read", false);
    }
    showToast("All notifications marked as read.", "info");
  };

  const clearReadNotifications = () => {
    if (!currentUser) return;
    setNotifications((prev) =>
      prev.filter((n) => {
        const isMine =
          n.recipient_user_id === currentUser.id ||
          n.userId === currentUser.id ||
          (currentUser.role === "authority" && n.targetRole === "authority");
        if (!isMine) return true;
        return !(n.is_read ?? n.read);
      }),
    );
    showToast("Cleared read notifications from your view.", "info");
  };

  // ==========================================================================
  // AUTHENTICATION (Citizen, Administrator & Sanitation Worker)
  // ==========================================================================
  const login = async (email, password, expectedTab = "citizen") => {
    const cleanEmail = (email || "").trim().toLowerCase();
    if (expectedTab === "citizen" && !isValidGmail(cleanEmail)) {
      return {
        success: false,
        error:
          "Email ID must be a valid @gmail.com address (e.g., xxxxxx@gmail.com).",
      };
    }
    if (!isValidEmail(cleanEmail)) {
      return {
        success: false,
        error: "Please enter a valid email address.",
      };
    }

    if (isSupabaseConfigured) {
      const { data, error } = await supabase.auth.signInWithPassword({
        email: cleanEmail,
        password,
      });
      if (error || !data?.session?.access_token || !data?.session?.user?.id) {
        setCurrentUserId(null);
        return {
          success: false,
          error: error?.message || "Invalid email or password.",
        };
      }

      const authUser = data.session.user;

      const { data: profile } = await supabase
        .from("profiles")
        .select("*")
        .eq("id", authUser.id)
        .maybeSingle();

      const actualRole = profile?.role || "citizen";
      const workerApprovalStatus =
        profile?.worker_approval_status ||
        (authUser.user_metadata?.registration_type === "worker_self_register"
          ? "pending"
          : actualRole === "worker"
            ? "approved"
            : "not_applicable");
      const accountActive = profile?.account_active ?? true;

      if (expectedTab === "admin" && actualRole !== "authority") {
        await supabase.auth.signOut();
        setCurrentUserId(null);
        return {
          success: false,
          error:
            "Unauthorized: This account does not have Administrator privileges. Only the provisioned Administrator account may sign in here.",
        };
      }

      // Check pending / rejected / deactivated worker status (Module 7.4)
      if (
        expectedTab === "worker" ||
        actualRole === "worker" ||
        workerApprovalStatus === "pending" ||
        workerApprovalStatus === "rejected" ||
        workerApprovalStatus === "deactivated"
      ) {
        if (workerApprovalStatus === "pending") {
          await fetchAuthorizedSupabaseData(authUser);
          return {
            success: true,
            workerStatus: "pending",
            user: {
              id: authUser.id,
              email: cleanEmail,
              fullName: profile?.full_name || cleanEmail,
              role: "citizen",
              workerApprovalStatus: "pending",
            },
          };
        }
        if (workerApprovalStatus === "rejected") {
          await supabase.auth.signOut();
          setCurrentUserId(null);
          return {
            success: false,
            workerStatus: "rejected",
            error: `Your worker registration application was not approved.${
              profile?.worker_rejection_reason
                ? ` Reason: ${profile.worker_rejection_reason}`
                : ""
            }`,
          };
        }
        if (!accountActive || workerApprovalStatus === "deactivated") {
          await supabase.auth.signOut();
          setCurrentUserId(null);
          return {
            success: false,
            workerStatus: "deactivated",
            error:
              "Your sanitation worker account is currently deactivated. Please contact the Administrator.",
          };
        }
        if (expectedTab === "worker" && actualRole !== "worker") {
          await supabase.auth.signOut();
          setCurrentUserId(null);
          return {
            success: false,
            error:
              "This account is not registered as an approved Sanitation Worker. Use Citizen Login or apply via Worker Registration.",
          };
        }
      }

      await fetchAuthorizedSupabaseData(authUser);
      showToast(`Signed in as ${profile?.full_name || cleanEmail}`, "success");
      return {
        success: true,
        user: {
          id: authUser.id,
          email: cleanEmail,
          fullName: profile?.full_name || cleanEmail,
          role: actualRole,
          workerApprovalStatus,
        },
      };
    }

    // Local Demo Mode fallback when Supabase environment variables are not yet configured
    const user = users.find((u) => u.email.toLowerCase() === cleanEmail);
    if (!user) {
      const pendingReg = workerRegistrations.find(
        (r) => r.email?.toLowerCase() === cleanEmail,
      );
      if (pendingReg) {
        if (pendingReg.approval_status === "pending") {
          return {
            success: false,
            workerStatus: "pending",
            error:
              "Your worker registration has been submitted and is currently awaiting administrator approval.",
          };
        }
        if (pendingReg.approval_status === "rejected") {
          return {
            success: false,
            workerStatus: "rejected",
            error: `Your worker registration was rejected.${
              pendingReg.rejection_reason
                ? ` Reason: ${pendingReg.rejection_reason}`
                : ""
            }`,
          };
        }
      }
      return {
        success: false,
        error:
          "No account found with this email address in Demo Mode. Connect Supabase in .env for shared cross-device accounts, or register a new account.",
      };
    }

    if (expectedTab === "admin" && user.role !== "authority") {
      return {
        success: false,
        error:
          "Unauthorized: Only the provisioned Administrator account can access the Admin portal.",
      };
    }

    if (user.passwordHash && user.passwordHash !== `demo_hashed_${password}`) {
      return {
        success: false,
        error: "Incorrect password for this account.",
      };
    }

    if (user.workerApprovalStatus === "rejected") {
      return {
        success: false,
        workerStatus: "rejected",
        error: `Your worker registration was rejected.${
          user.workerRejectionReason
            ? ` Reason: ${user.workerRejectionReason}`
            : ""
        }`,
      };
    }

    if (
      user.accountActive === false ||
      user.workerApprovalStatus === "deactivated"
    ) {
      return {
        success: false,
        workerStatus: "deactivated",
        error: "Your worker account has been deactivated by the Administrator.",
      };
    }

    if (
      expectedTab === "worker" &&
      user.role !== "worker" &&
      user.workerApprovalStatus !== "pending"
    ) {
      return {
        success: false,
        error: "This account is not an approved Sanitation Worker account.",
      };
    }

    setCurrentUserId(user.id);
    showToast(`Welcome back, ${user.fullName}!`, "success");
    return { success: true, user };
  };

  const quickDemoLogin = (role, demoUserId = null) => {
    if (isSupabaseConfigured) {
      showToast(
        "Live Supabase mode is active. Please sign in with your real Supabase credentials.",
        "warning",
      );
      return null;
    }
    const target = demoUserId
      ? users.find((u) => u.id === demoUserId)
      : role === "authority"
        ? users.find((u) => u.role === "authority")
        : role === "worker"
          ? users.find(
              (u) =>
                u.role === "worker" && u.workerApprovalStatus === "approved",
            )
          : users.find((u) => u.role === "citizen");

    if (target) {
      setCurrentUserId(target.id);
      const roleLabel =
        target.role === "authority"
          ? "Administrator"
          : target.role === "worker"
            ? "Sanitation Worker"
            : "Citizen";
      showToast(
        `Demo Mode: Switched to ${roleLabel} (${target.fullName})`,
        "info",
      );
      return target;
    }
    return null;
  };

  const registerCitizen = async (payload) => {
    const {
      fullName,
      email,
      mobile,
      password,
      householdArea,
      village,
      stateName = "",
      districtName = "",
      cityOrVillage = "",
      consent,
    } = payload;
    const cleanEmail = (email || "").trim().toLowerCase();

    if (!isValidGmail(cleanEmail)) {
      return {
        success: false,
        error:
          "You must provide a valid @gmail.com email address (e.g., xxxxxx@gmail.com).",
      };
    }
    if (!password || password.length < 6) {
      return {
        success: false,
        error:
          "You must create a password of at least 6 characters during citizen signup.",
      };
    }
    if (!consent) {
      return {
        success: false,
        error: "You must accept the Privacy Policy to register.",
      };
    }

    const formattedVillage =
      [cityOrVillage || village, districtName, stateName]
        .filter(Boolean)
        .join(", ") || "India";

    if (isSupabaseConfigured) {
      const { data, error } = await supabase.auth.signUp({
        email: cleanEmail,
        password,
        options: {
          data: {
            full_name: fullName.trim(),
            mobile: mobile.trim(),
            state_name: stateName.trim(),
            district_name: districtName.trim(),
            city_name: cityOrVillage.trim(),
            village_name: (cityOrVillage || village || "").trim(),
            household_area: householdArea.trim(),
            village: formattedVillage,
          },
        },
      });

      if (error) {
        return { success: false, error: error.message };
      }

      const activeSession = data?.session;
      const hasValidSession = Boolean(
        activeSession?.access_token && activeSession?.user?.id,
      );

      if (!hasValidSession) {
        // When email confirmation is enabled, Supabase returns data.user with data.session === null.
        // Never treat the user as logged in until they confirm their email and sign in.
        setCurrentUserId(null);
        const confirmationMessage = `Registration successful for ${cleanEmail}! Please check your email inbox and click the confirmation link, then sign in with your password.`;
        showToast(confirmationMessage, "info");
        return {
          success: true,
          requiresEmailConfirmation: true,
          message: confirmationMessage,
          user: null,
        };
      }

      await fetchAuthorizedSupabaseData(activeSession.user);
      showToast(
        `Citizen account (${cleanEmail}) registered in Supabase!`,
        "success",
      );
      return {
        success: true,
        requiresEmailConfirmation: false,
        user: {
          id: activeSession.user.id,
          email: cleanEmail,
          fullName: fullName.trim(),
          role: "citizen",
        },
      };
    }

    // Demo Mode registration
    if (users.some((u) => u.email.toLowerCase() === cleanEmail)) {
      return {
        success: false,
        error: "An account with this @gmail.com address already exists.",
      };
    }

    const newUser = {
      id: `user-citizen-${Date.now()}`,
      fullName: fullName.trim(),
      email: cleanEmail,
      mobile: mobile.trim(),
      passwordHash: `demo_hashed_${password}`,
      role: "citizen", // Never promotes any signup to authority
      state_name: stateName.trim(),
      district_name: districtName.trim(),
      city_name: cityOrVillage.trim(),
      village_name: (cityOrVillage || village || "").trim(),
      locality: householdArea.trim(),
      householdArea: householdArea.trim(),
      village: formattedVillage,
      greenPoints: 0,
      totalPointsEarned: 0,
      totalPointsRedeemed: 0,
      optInLeaderboard: true,
      notificationPrefs: {
        complaintUpdates: true,
        collectionReminders: true,
        cleanlinessDrives: true,
        rewardAlerts: true,
      },
      joinedAt: new Date().toISOString(),
    };

    setUsers((prev) => [...prev, newUser]);
    setCurrentUserId(newUser.id);
    createPersistentNotification({
      recipientUserId: newUser.id,
      targetRole: "citizen",
      title: "Welcome to CleanVillage!",
      message:
        "Your citizen account has been created. Report sanitation issues or join cleanliness drives to earn Green Points.",
      type: "system",
      idempotencyKey: `notif:welcome:${newUser.id}`,
      metadata: { link: "/citizen/dashboard" },
    });
    showToast(`Citizen account (${cleanEmail}) registered!`, "success");
    return { success: true, user: newUser };
  };

  const requestPasswordReset = async (email) => {
    const cleanEmail = (email || "").trim().toLowerCase();
    if (!isValidGmail(cleanEmail)) {
      return {
        success: false,
        error: "Please enter a valid @gmail.com email address.",
      };
    }
    const { error } = await supabase.auth.resetPasswordForEmail(cleanEmail, {
      redirectTo: `${window.location.origin}/login`,
    });
    if (error) {
      return { success: false, error: error.message };
    }
    showToast(`Password reset instructions sent to ${cleanEmail}.`, "info");
    return { success: true };
  };

  // ==========================================================================
  // MODULE 7.1, 7.2, 7.3 & 7.4: DUAL WORKER ACCOUNT CREATION & APPROVAL SYSTEM
  // ==========================================================================
  const registerWorker = async (payload) => {
    const {
      fullName,
      email,
      mobile,
      password,
      confirmPassword,
      preferredTeam = "",
      workingArea = "",
      stateName = "",
      districtName = "",
      cityOrVillage = "",
    } = payload;

    const cleanEmail = (email || "").trim().toLowerCase();
    if (!fullName || !fullName.trim()) {
      return { success: false, error: "Full name is required." };
    }
    if (!isValidEmail(cleanEmail)) {
      return { success: false, error: "Please enter a valid email address." };
    }
    if (!mobile || !/^[6-9]\d{9}$/.test(mobile.trim())) {
      return {
        success: false,
        error: "Please enter a valid 10-digit Indian mobile number.",
      };
    }
    if (!password || password.length < 6) {
      return {
        success: false,
        error: "Password must be at least 6 characters long.",
      };
    }
    if (confirmPassword !== undefined && password !== confirmPassword) {
      return {
        success: false,
        error: "Password and Confirm Password do not match.",
      };
    }

    const formattedArea =
      workingArea.trim() ||
      [cityOrVillage, districtName, stateName].filter(Boolean).join(", ") ||
      "India";
    const exactSuccessMessage =
      "Your worker registration has been submitted successfully. Please wait for administrator approval.";

    if (isSupabaseConfigured) {
      const { data, error } = await supabase.auth.signUp({
        email: cleanEmail,
        password,
        options: {
          data: {
            registration_type: "worker_self_register",
            full_name: fullName.trim(),
            mobile: mobile.trim(),
            preferred_team: preferredTeam.trim() || "General Sanitation Squad",
            working_area: formattedArea,
            state_name: stateName.trim(),
            district_name: districtName.trim(),
            city_name: cityOrVillage.trim(),
            village_name: cityOrVillage.trim(),
            village: formattedArea,
          },
        },
      });

      if (error) {
        return { success: false, error: error.message };
      }

      // Ensure a pending worker registration row exists even if DB trigger wasn't updated yet
      if (data?.user?.id && data?.session?.access_token) {
        await supabase
          .from("worker_registration_requests")
          .upsert(
            {
              user_id: data.user.id,
              full_name: fullName.trim(),
              email: cleanEmail,
              mobile: mobile.trim(),
              preferred_team:
                preferredTeam.trim() || "General Sanitation Squad",
              working_area: formattedArea,
              state_name: stateName.trim(),
              district_name: districtName.trim(),
              village_name: cityOrVillage.trim(),
              approval_status: "pending",
            },
            { onConflict: "user_id" },
          )
          .catch(() => {});

        await supabase
          .from("profiles")
          .update({
            assigned_team: preferredTeam.trim() || "General Sanitation Squad",
            assigned_area: formattedArea,
            worker_approval_status: "pending",
          })
          .eq("id", data.user.id)
          .catch(() => {});

        // Sign out pending worker so they cannot access worker routes before approval
        await supabase.auth.signOut().catch(() => {});
        setCurrentUserId(null);
      }

      showToast(exactSuccessMessage, "info");
      return {
        success: true,
        pendingApproval: true,
        message: exactSuccessMessage,
      };
    }

    // Demo Mode Worker Self-Registration
    if (
      users.some((u) => u.email.toLowerCase() === cleanEmail) ||
      workerRegistrations.some((r) => r.email?.toLowerCase() === cleanEmail)
    ) {
      return {
        success: false,
        error:
          "An account or pending worker registration with this email already exists.",
      };
    }

    const nowIso = new Date().toISOString();
    const newUserId = `user-worker-pending-${Date.now()}`;
    const newReq = normalizeWorkerRegistrationRecord({
      id: `WREQ-2026-${workerRegistrations.length + 1}`,
      user_id: newUserId,
      full_name: fullName.trim(),
      email: cleanEmail,
      mobile: mobile.trim(),
      preferred_team: preferredTeam.trim() || "General Sanitation Squad",
      working_area: formattedArea,
      state_name: stateName.trim(),
      district_name: districtName.trim(),
      village_name: cityOrVillage.trim(),
      approval_status: "pending",
      rejection_reason: "",
      worker_code: null,
      created_at: nowIso,
    });

    const newPendingUser = normalizeUserProfile({
      id: newUserId,
      fullName: fullName.trim(),
      email: cleanEmail,
      mobile: mobile.trim(),
      passwordHash: `demo_hashed_${password}`,
      role: "citizen", // Never grants worker or authority role on self-registration!
      assigned_team: preferredTeam.trim() || "General Sanitation Squad",
      assigned_area: formattedArea,
      worker_approval_status: "pending",
      account_active: true,
      duty_status: "off_duty",
      state_name: stateName.trim(),
      district_name: districtName.trim(),
      village_name: cityOrVillage.trim(),
      village: formattedArea,
      joinedAt: nowIso,
    });

    setWorkerRegistrations((prev) => [newReq, ...prev]);
    setUsers((prev) => [newPendingUser, ...prev]);

    // Notify Administrators of New Worker Registration Submitted
    const adminUsers = users.filter((u) => u.role === "authority");
    for (const admin of adminUsers) {
      const notif = createPersistentNotification({
        recipientUserId: admin.id,
        targetRole: "authority",
        title: "New Worker Registration Submitted",
        message: `Worker applicant ${fullName.trim()} (${cleanEmail}) applied for ${
          preferredTeam || "Sanitation Squad"
        } in ${formattedArea}.`,
        type: "worker_registration_submitted",
        idempotencyKey: `notif:worker_reg_submitted:${admin.id}:${newReq.id}`,
        metadata: {
          link: "/authority/workers",
          request_id: newReq.id,
          applicant_name: fullName.trim(),
        },
      });
      broadcastRealtimeSync({
        toastForUserId: admin.id,
        toastMessage: `New Worker Registration: ${fullName.trim()} (${formattedArea})`,
        toastType: "info",
        dedupeKey: `worker-reg-${newReq.id}`,
        notifObject: notif,
      });
    }

    showToast(exactSuccessMessage, "info");
    return {
      success: true,
      pendingApproval: true,
      message: exactSuccessMessage,
    };
  };

  // Module 7.1: Admin Directly Creates Approved Worker Account
  const adminCreateWorker = async (payload) => {
    if (!currentUser || currentUser.role !== "authority") {
      return {
        success: false,
        error:
          "Unauthorized: Only an Administrator can create worker accounts.",
      };
    }

    const {
      fullName,
      email,
      mobile,
      workerCode,
      assignedTeam,
      assignedArea,
      initialPassword,
      accountActive = true,
    } = payload;

    const cleanEmail = (email || "").trim().toLowerCase();
    if (
      !fullName?.trim() ||
      !isValidEmail(cleanEmail) ||
      !initialPassword ||
      initialPassword.length < 6
    ) {
      return {
        success: false,
        error:
          "Full name, valid email, and password (minimum 6 characters) are required.",
      };
    }

    const finalWorkerCode =
      (workerCode || "").trim() ||
      `WRK-${new Date().getFullYear()}-${String(1000 + users.filter((u) => u.role === "worker").length + 1)}`;

    if (isSupabaseConfigured) {
      const { data: fnData, error: fnError } = await supabase.functions.invoke(
        "admin-create-worker",
        {
          body: {
            fullName: fullName.trim(),
            email: cleanEmail,
            mobile: (mobile || "").trim(),
            workerCode: finalWorkerCode,
            assignedTeam: (assignedTeam || "General Sanitation Squad").trim(),
            assignedArea: (assignedArea || "All India").trim(),
            initialPassword,
            accountActive,
          },
        },
      );

      if (!fnError && fnData?.success) {
        await fetchAuthorizedSupabaseData(currentUser);
        showToast(
          `Worker account created & approved for ${fullName.trim()} (${finalWorkerCode})!`,
          "success",
        );
        return {
          success: true,
          worker: fnData.worker,
        };
      }

      return {
        success: false,
        error:
          fnError?.message ||
          fnData?.error ||
          'Edge Function "admin-create-worker" is not deployed yet. You can run "npm run provision:worker" in terminal or have the worker self-register and approve them here.',
      };
    }

    // Demo Mode Admin Worker Creation
    if (users.some((u) => u.email.toLowerCase() === cleanEmail)) {
      return {
        success: false,
        error: "A user with this email address already exists.",
      };
    }

    const nowIso = new Date().toISOString();
    const newWorker = normalizeUserProfile({
      id: `user-worker-${Date.now()}`,
      fullName: fullName.trim(),
      email: cleanEmail,
      mobile: (mobile || "").trim(),
      passwordHash: `demo_hashed_${password}`,
      role: "worker",
      worker_code: finalWorkerCode,
      assigned_team: (assignedTeam || "General Sanitation Squad").trim(),
      assigned_area: (assignedArea || "All India").trim(),
      worker_approval_status: accountActive ? "approved" : "deactivated",
      account_active: Boolean(accountActive),
      duty_status: "off_duty",
      active_assignments_count: 0,
      last_active_at: nowIso,
      last_heartbeat_at: nowIso,
      village: (assignedArea || "All India").trim(),
      joinedAt: nowIso,
    });

    setUsers((prev) => [newWorker, ...prev]);

    createPersistentNotification({
      recipientUserId: newWorker.id,
      targetRole: "worker",
      title: "Worker Account Provisioned & Approved",
      message: `Welcome ${newWorker.fullName}! Your Worker ID is ${finalWorkerCode} (${newWorker.assignedTeam} • ${newWorker.assignedArea}).`,
      type: "worker_registration_approved",
      idempotencyKey: `notif:worker_provisioned:${newWorker.id}`,
      metadata: { link: "/worker/dashboard", worker_code: finalWorkerCode },
    });

    showToast(
      `Approved Worker Account created for ${newWorker.fullName} (${finalWorkerCode})!`,
      "success",
    );
    return { success: true, worker: newWorker };
  };

  // Module 7.3: Admin Approve or Reject Pending Worker Registration
  const reviewWorkerRegistration = async (
    requestId,
    {
      decision,
      workerCode = "",
      assignedTeam = "",
      assignedArea = "",
      workingArea = "",
      rejectionReason = "",
    },
  ) => {
    if (!currentUser || currentUser.role !== "authority") {
      return {
        success: false,
        error:
          "Unauthorized: Only an Administrator can approve or reject worker registrations.",
      };
    }

    const targetReq = workerRegistrations.find((r) => r.id === requestId);
    if (!targetReq) {
      return {
        success: false,
        error: "Worker registration request not found.",
      };
    }

    if (decision === "rejected" && !rejectionReason.trim()) {
      return {
        success: false,
        error: "Please provide a clear rejection reason.",
      };
    }

    const generatedCode =
      workerCode.trim() ||
      targetReq.worker_code ||
      `WRK-${new Date().getFullYear()}-${String(1000 + users.filter((u) => u.role === "worker").length + 1)}`;
    const finalTeam =
      assignedTeam.trim() ||
      targetReq.preferred_team ||
      "General Sanitation Squad";
    const finalArea =
      (assignedArea || workingArea).trim() ||
      targetReq.working_area ||
      "India";

    if (isSupabaseConfigured) {
      const { error } = await supabase.rpc("admin_review_worker_registration", {
        p_request_id: requestId,
        p_decision: decision,
        p_worker_code: generatedCode,
        p_assigned_team: finalTeam,
        p_assigned_area: finalArea,
        p_rejection_reason: rejectionReason.trim() || null,
      });

      if (error) {
        return { success: false, error: error.message };
      }

      await fetchAuthorizedSupabaseData(currentUser);
      showToast(
        decision === "approved"
          ? `Approved worker ${targetReq.full_name} (${generatedCode})!`
          : `Rejected worker registration for ${targetReq.full_name}.`,
        decision === "approved" ? "success" : "info",
      );
      return { success: true, workerCode: generatedCode };
    }

    // Demo Mode Worker Review
    const nowIso = new Date().toISOString();
    setWorkerRegistrations((prev) =>
      prev.map((r) =>
        r.id === requestId
          ? normalizeWorkerRegistrationRecord({
              ...r,
              approval_status: decision,
              worker_code: decision === "approved" ? generatedCode : null,
              preferred_team: finalTeam,
              working_area: finalArea,
              rejection_reason:
                decision === "rejected" ? rejectionReason.trim() : "",
              reviewed_by: currentUser.id,
              reviewed_at: nowIso,
            })
          : r,
      ),
    );

    setUsers((prev) => {
      const exists = prev.some((u) => u.id === targetReq.user_id);
      if (exists) {
        return prev.map((u) => {
          if (u.id !== targetReq.user_id) return u;
          return normalizeUserProfile({
            ...u,
            role: decision === "approved" ? "worker" : "citizen",
            worker_code: decision === "approved" ? generatedCode : "",
            assigned_team: finalTeam,
            assigned_area: finalArea,
            worker_approval_status: decision,
            worker_rejection_reason:
              decision === "rejected" ? rejectionReason.trim() : "",
            account_active: decision === "approved",
            duty_status: "off_duty",
            last_active_at: nowIso,
            last_heartbeat_at: nowIso,
          });
        });
      }
      if (decision === "approved") {
        const createdWorker = normalizeUserProfile({
          id: targetReq.user_id,
          fullName: targetReq.full_name,
          email: targetReq.email,
          mobile: targetReq.mobile,
          passwordHash: "demo_hashed_Worker@123",
          role: "worker",
          worker_code: generatedCode,
          assigned_team: finalTeam,
          assigned_area: finalArea,
          worker_approval_status: "approved",
          account_active: true,
          duty_status: "on_duty",
          last_active_at: nowIso,
          last_heartbeat_at: nowIso,
          village: finalArea,
          joinedAt: nowIso,
        });
        return [createdWorker, ...prev];
      }
      return prev;
    });

    const notif = createPersistentNotification({
      recipientUserId: targetReq.user_id,
      targetRole: "worker",
      title:
        decision === "approved"
          ? "Worker Registration Approved!"
          : "Worker Registration Update",
      message:
        decision === "approved"
          ? `Your CleanVillage sanitation worker account has been approved! Worker ID: ${generatedCode} • Team: ${finalTeam} • Area: ${finalArea}.`
          : `Your worker registration application was not approved. Reason: ${rejectionReason.trim()}`,
      type:
        decision === "approved"
          ? "worker_registration_approved"
          : "worker_registration_rejected",
      idempotencyKey: `notif:worker_review:${requestId}:${decision}`,
      metadata: {
        link: decision === "approved" ? "/worker/dashboard" : "/login",
        worker_code: generatedCode,
      },
    });

    broadcastRealtimeSync({
      toastForUserId: targetReq.user_id,
      toastMessage: `${notif.title}: ${notif.message}`,
      toastType: decision === "approved" ? "success" : "error",
      dedupeKey: `worker-review-${requestId}-${decision}`,
      notifObject: notif,
    });

    showToast(
      decision === "approved"
        ? `Approved worker ${targetReq.full_name} (${generatedCode})!`
        : `Rejected worker application for ${targetReq.full_name}.`,
      decision === "approved" ? "success" : "info",
    );
    return { success: true, workerCode: generatedCode };
  };

  // Admin: Activate/Deactivate Worker or Update Team & Area
  const manageWorkerAccount = async (
    workerId,
    { accountActive, assignedTeam, assignedArea, workerCode },
  ) => {
    if (!currentUser || currentUser.role !== "authority") {
      return { success: false, error: "Unauthorized action." };
    }

    if (isSupabaseConfigured) {
      const { error } = await supabase.rpc("admin_manage_worker_account", {
        p_worker_id: workerId,
        p_account_active: accountActive,
        p_assigned_team: assignedTeam || null,
        p_assigned_area: assignedArea || null,
        p_worker_code: workerCode || null,
      });
      if (error) {
        return { success: false, error: error.message };
      }
      await fetchAuthorizedSupabaseData(currentUser);
      showToast("Worker account updated successfully.", "success");
      return { success: true };
    }

    setUsers((prev) =>
      prev.map((u) => {
        if (u.id !== workerId) return u;
        const nextActive =
          accountActive !== undefined
            ? Boolean(accountActive)
            : u.accountActive;
        return normalizeUserProfile({
          ...u,
          account_active: nextActive,
          worker_approval_status: nextActive ? "approved" : "deactivated",
          duty_status: nextActive ? u.dutyStatus : "off_duty",
          assigned_team:
            assignedTeam !== undefined ? assignedTeam : u.assignedTeam,
          assigned_area:
            assignedArea !== undefined ? assignedArea : u.assignedArea,
          worker_code: workerCode !== undefined ? workerCode : u.workerCode,
        });
      }),
    );
    showToast("Worker account settings updated.", "success");
    return { success: true };
  };

  const sendWorkerPasswordReset = async (workerEmail) => {
    if (!currentUser || currentUser.role !== "authority") {
      return { success: false, error: "Unauthorized action." };
    }
    const cleanEmail = (workerEmail || "").trim().toLowerCase();
    if (!isValidEmail(cleanEmail)) {
      return { success: false, error: "Invalid worker email address." };
    }
    if (isSupabaseConfigured) {
      const { error } = await supabase.auth.resetPasswordForEmail(cleanEmail, {
        redirectTo: `${window.location.origin}/login`,
      });
      if (error) return { success: false, error: error.message };
    }
    showToast(`Password reset email sent to ${cleanEmail}.`, "info");
    return { success: true };
  };

  // ==========================================================================
  // PART 5: WORKER ON-DUTY / OFF-DUTY TOGGLE & AVAILABILITY DASHBOARD ENGINE
  // ==========================================================================
  const toggleWorkerDutyStatus = async (targetDutyStatus) => {
    if (!currentUser || currentUser.role !== "worker") {
      return {
        success: false,
        error: "Only an approved sanitation worker can change duty status.",
      };
    }
    const nowIso = new Date().toISOString();
    const myActiveTasks = tasks.filter(
      (t) =>
        (t.assigned_worker_id === currentUser.id ||
          t.assignedWorkerId === currentUser.id) &&
        ["Assigned", "Accepted", "In Progress"].includes(t.status),
    );
    const effectiveDuty =
      targetDutyStatus === "off_duty"
        ? "off_duty"
        : myActiveTasks.length > 0
          ? "working"
          : "on_duty";

    if (isSupabaseConfigured) {
      const { error } = await supabase.rpc("worker_update_duty_heartbeat", {
        p_duty_status: effectiveDuty,
        p_is_heartbeat_only: false,
      });
      if (error) {
        return { success: false, error: error.message };
      }
      await fetchAuthorizedSupabaseData(currentUser);
    } else {
      setUsers((prev) =>
        prev.map((u) =>
          u.id === currentUser.id
            ? normalizeUserProfile({
                ...u,
                duty_status: effectiveDuty,
                active_assignments_count: myActiveTasks.length,
                last_active_at: nowIso,
                last_heartbeat_at: nowIso,
              })
            : u,
        ),
      );
      broadcastRealtimeSync({});
    }

    showToast(
      effectiveDuty === "off_duty"
        ? "You are now marked Off-Duty."
        : "You are now On-Duty and visible as Available to the Administrator.",
      "success",
    );
    return { success: true, dutyStatus: effectiveDuty };
  };

  /**
   * Computed list of approved workers enriched with their real-time availability category
   * ('available', 'working', 'off_duty', 'offline'), current assignment, and workload.
   */
  const approvedWorkersWithAvailability = useMemo(() => {
    return users
      .filter(
        (u) =>
          u.role === "worker" ||
          u.workerApprovalStatus === "approved" ||
          u.workerApprovalStatus === "deactivated",
      )
      .map((w) => {
        const availability = computeWorkerAvailability(
          w,
          tasks,
          allComplaintsState,
        );
        const linkedTaskWithComplaint = availability.activeTasks?.find(
          (t) => t.complaintId || t.complaint_id,
        );
        const currentAssignedComplaintId =
          availability.activeComplaints?.[0]?.id ||
          linkedTaskWithComplaint?.complaintId ||
          linkedTaskWithComplaint?.complaint_id ||
          null;
        return {
          ...w,
          worker_code: w.workerCode || w.worker_code || "",
          worker_team: w.assignedTeam || w.assigned_team || "",
          working_area: w.assignedArea || w.assigned_area || w.village || "",
          computedAvailability: availability.category,
          availabilityCategory: availability.category,
          availabilityLabel: availability.label,
          workloadCount: availability.workloadCount,
          active_workload_count: availability.workloadCount,
          current_assigned_complaint_id: currentAssignedComplaintId,
          activeTasks: availability.activeTasks,
          activeComplaints: availability.activeComplaints,
        };
      });
  }, [users, tasks, allComplaintsState]);

  // ==========================================================================
  // PART 3: SUPABASE STORAGE EVIDENCE PHOTO UPLOAD HELPER
  // ==========================================================================
  const evidenceUploadCacheRef = useRef(new Map());

  const uploadEvidencePhoto = async ({
    photoBlob,
    fallbackDataUrl = "",
    userId,
    role = "citizen",
    photoRole = "",
    complaintId = null,
    taskId = null,
    captureSource = "gallery_upload",
    cameraFacingMode = "",
    gpsLatitude = null,
    gpsLongitude = null,
    gpsAccuracyMeters = null,
    capturedAt = null,
    mimeType = "",
    fileSizeBytes = null,
  }) => {
    let finalPhotoUrl = fallbackDataUrl || "";
    let storagePath = "";

    const validPhotoRoles = [
      "complaint_evidence",
      "before_work",
      "after_work",
      "resolution_evidence",
    ];
    const resolvedPhotoRole = validPhotoRoles.includes(photoRole)
      ? photoRole
      : role === "worker"
        ? "before_work"
        : "complaint_evidence";

    const validCaptureSources = [
      "live_camera_gps",
      "live_camera_no_gps",
      "gallery_upload",
    ];
    const resolvedCaptureSource = validCaptureSources.includes(captureSource)
      ? captureSource
      : "gallery_upload";

    const hasValidGps = isValidCoordinatePair(gpsLatitude, gpsLongitude);
    const normalizedLat = hasValidGps ? Number(gpsLatitude) : null;
    const normalizedLng = hasValidGps ? Number(gpsLongitude) : null;
    const normalizedAccuracy =
      gpsAccuracyMeters !== null &&
      gpsAccuracyMeters !== undefined &&
      gpsAccuracyMeters !== "" &&
      Number.isFinite(Number(gpsAccuracyMeters)) &&
      Number(gpsAccuracyMeters) >= 0
        ? Number(gpsAccuracyMeters)
        : null;
    const normalizedCapturedAt = capturedAt || new Date().toISOString();
    const resolvedMimeType =
      photoBlob?.type || mimeType || "image/jpeg";
    const resolvedFileSize =
      fileSizeBytes !== null &&
      fileSizeBytes !== undefined &&
      Number.isFinite(Number(fileSizeBytes))
        ? Number(fileSizeBytes)
        : typeof photoBlob?.size === "number"
          ? photoBlob.size
          : null;

    const blobSignature = photoBlob
      ? `${photoBlob.size || 0}:${photoBlob.type || ""}`
      : `${finalPhotoUrl.length}`;
    const dedupeKey = `${userId || "anon"}:${complaintId || ""}:${taskId || ""}:${resolvedPhotoRole}:${capturedAt || ""}:${blobSignature}`;

    if (
      (capturedAt || photoBlob) &&
      evidenceUploadCacheRef.current.has(dedupeKey)
    ) {
      return evidenceUploadCacheRef.current.get(dedupeKey);
    }

    if (isSupabaseConfigured && photoBlob && userId) {
      try {
        const ext = resolvedMimeType.includes("png") ? "png" : "jpg";
        const refPrefix = String(complaintId || taskId || "evidence").replace(
          /[^a-zA-Z0-9_-]/g,
          "_",
        );
        const captureStamp = capturedAt
          ? new Date(capturedAt).getTime() || Date.now()
          : Date.now();
        const fileName = `${userId}/${refPrefix}-${resolvedPhotoRole}-${captureStamp}.${ext}`;
        const { data: uploadData, error: uploadError } = await supabase.storage
          .from("complaint-evidence")
          .upload(fileName, photoBlob, {
            contentType: resolvedMimeType,
            upsert: true,
          });

        if (!uploadError && uploadData?.path) {
          storagePath = uploadData.path;
          if (!finalPhotoUrl) {
            const { data: signedUrlData, error: signedUrlError } =
              await supabase.storage
                .from("complaint-evidence")
                .createSignedUrl(uploadData.path, 60 * 60 * 24 * 7);
            if (!signedUrlError && signedUrlData?.signedUrl) {
              finalPhotoUrl = signedUrlData.signedUrl;
            }
          }
        }
      } catch {
        // Gracefully fall back to dataUrl if storage upload encounters a network/bucket issue
      }

      // Record photo capture metadata in public.photo_capture_metadata when linked to a complaint
      // (photo_capture_metadata.complaint_id is NOT NULL REFERENCES public.complaints(id))
      if (finalPhotoUrl && complaintId) {
        try {
          await supabase.from("photo_capture_metadata").insert({
            complaint_id: complaintId,
            uploaded_by_user_id: userId,
            photo_role: resolvedPhotoRole,
            capture_source: resolvedCaptureSource,
            camera_facing_mode: cameraFacingMode || "",
            gps_latitude: normalizedLat,
            gps_longitude: normalizedLng,
            gps_accuracy_meters: normalizedAccuracy,
            captured_at: normalizedCapturedAt,
            storage_bucket: "complaint-evidence",
            storage_path: storagePath || "",
            mime_type: resolvedMimeType,
            file_size_bytes: resolvedFileSize,
          });
        } catch {
          // Ignore non-fatal metadata logging errors without breaking photo persistence
        }
      }
    }

    const result = {
      photoUrl: finalPhotoUrl,
      storagePath,
      gpsLatitude: normalizedLat,
      gpsLongitude: normalizedLng,
      gpsAccuracyMeters: normalizedAccuracy,
      capturedAt: normalizedCapturedAt,
    };

    if (finalPhotoUrl && (capturedAt || photoBlob)) {
      evidenceUploadCacheRef.current.set(dedupeKey, result);
    }

    return result;
  };

  const logout = async () => {
    if (isSupabaseConfigured) {
      await supabase.auth.signOut();
    }
    setCurrentUserId(null);
    showToast("You have been signed out safely.", "info");
  };

  const updateProfile = async (updates) => {
    if (!currentUser) return { success: false, error: "Not authenticated" };
    const safeUpdates = {
      fullName: updates.fullName ?? currentUser.fullName,
      mobile: updates.mobile ?? currentUser.mobile,
      state_name: updates.state_name ?? currentUser.state_name,
      district_name: updates.district_name ?? currentUser.district_name,
      village_name: updates.village_name ?? currentUser.village_name,
      householdArea: updates.householdArea ?? currentUser.householdArea,
      village: updates.village ?? currentUser.village,
      optInLeaderboard:
        typeof updates.optInLeaderboard === "boolean"
          ? updates.optInLeaderboard
          : currentUser.optInLeaderboard,
      notificationPrefs:
        updates.notificationPrefs || currentUser.notificationPrefs,
    };

    if (isSupabaseConfigured) {
      const { error } = await supabase
        .from("profiles")
        .update({
          full_name: safeUpdates.fullName,
          mobile: safeUpdates.mobile,
          state_name: safeUpdates.state_name,
          district_name: safeUpdates.district_name,
          village_name: safeUpdates.village_name,
          household_area: safeUpdates.householdArea,
          village: safeUpdates.village,
          opt_in_leaderboard: safeUpdates.optInLeaderboard,
          notification_prefs: safeUpdates.notificationPrefs,
          updated_at: new Date().toISOString(),
        })
        .eq("id", currentUser.id);
      if (error) return { success: false, error: error.message };
    }

    setUsers((prev) =>
      prev.map((u) => (u.id === currentUser.id ? { ...u, ...safeUpdates } : u)),
    );
    showToast("Profile settings updated successfully.", "success");
    return { success: true };
  };

  // ==========================================================================
  // GREEN POINTS ATOMIC TRANSACTION & CREDIT NOTIFICATION (Section 4)
  // ==========================================================================
  const awardGreenPointsOnce = ({
    userId,
    points,
    reason,
    referenceId,
    complaintId = null,
    idempotencyKey: explicitKey = null,
  }) => {
    if (!userId || !points || points <= 0) {
      return {
        awarded: false,
        alreadyAwarded: false,
        error:
          "Valid recipient userId and positive points amount are required.",
      };
    }

    const idempotencyKey =
      explicitKey ||
      (referenceId && String(referenceId).startsWith("gp:")
        ? String(referenceId)
        : `gp:${userId}:${referenceId || complaintId || reason}`);

    const existingTx = pointTransactions.find(
      (tx) =>
        tx.idempotency_key === idempotencyKey ||
        (referenceId &&
          tx.userId === userId &&
          tx.referenceId === referenceId &&
          tx.type === "EARNED"),
    );

    if (existingTx) {
      return { awarded: false, alreadyAwarded: true, transaction: existingTx };
    }

    const targetUser = users.find((u) => u.id === userId);
    if (!targetUser) {
      return {
        awarded: false,
        alreadyAwarded: false,
        error: `Recipient user profile (${userId}) not found; Green Points were not credited.`,
      };
    }

    const currentBalance = targetUser.greenPoints || 0;
    const updatedBalance = currentBalance + points;
    const nowIso = new Date().toISOString();

    const tx = {
      id: `TX-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
      user_id: userId,
      userId,
      complaint_id: complaintId,
      transaction_type: "credit",
      type: "EARNED",
      points_amount: points,
      points,
      balance_after: updatedBalance,
      reason,
      referenceId: referenceId || complaintId,
      idempotency_key: idempotencyKey,
      authorized_by_user_id: currentUser?.id || null,
      created_at: nowIso,
      createdAt: nowIso,
    };

    setPointTransactions((prev) => [tx, ...prev]);
    setUsers((prev) =>
      prev.map((u) =>
        u.id === userId
          ? {
              ...u,
              greenPoints: updatedBalance,
              totalPointsEarned: (u.totalPointsEarned || 0) + points,
            }
          : u,
      ),
    );

    // Send Required Green Points Credited! Notification ONLY after balance & transaction succeed
    createPersistentNotification({
      recipientUserId: userId,
      targetRole: "citizen",
      title: "Green Points Credited!",
      message: `Green Points have been credited to your account. You received ${points} points for ${reason}. Your updated balance is ${updatedBalance} points.`,
      type: "green_points",
      relatedComplaintId: complaintId,
      relatedTransactionId: tx.id,
      idempotencyKey: `notif:gp_credit:${idempotencyKey}`,
      metadata: {
        link: "/citizen/rewards",
        points_credited: points,
        updated_balance: updatedBalance,
        reason,
        complaint_id: complaintId,
      },
      triggerToast: true,
    });

    return {
      awarded: true,
      alreadyAwarded: false,
      transaction: tx,
      updatedBalance,
    };
  };

  // ==========================================================================
  // COMPLAINT SUBMISSION, LIFECYCLE TRANSITIONS & NOTIFICATIONS (Sections 2, 3, 5, 7)
  // ==========================================================================
  const generateComplaintId = (existingList = []) => {
    const existingIds = new Set(
      (Array.isArray(existingList) ? existingList : [])
        .map((item) => item?.id)
        .filter(Boolean),
    );
    const year = new Date().getFullYear() || 2026;
    const alphabet = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";

    for (let attempt = 0; attempt < 10; attempt += 1) {
      const timeSegment = (Date.now() % 1679616)
        .toString(36)
        .toUpperCase()
        .padStart(4, "0");
      const randomBytes = new Uint8Array(4);
      if (
        typeof crypto !== "undefined" &&
        typeof crypto.getRandomValues === "function"
      ) {
        crypto.getRandomValues(randomBytes);
      } else {
        for (let i = 0; i < 4; i += 1) {
          randomBytes[i] = Math.floor(Math.random() * 256);
        }
      }
      let randomSegment = "";
      for (let i = 0; i < 4; i += 1) {
        randomSegment += alphabet[randomBytes[i] % alphabet.length];
      }
      const candidate = `CV-${year}-${timeSegment}${randomSegment}`;
      if (!existingIds.has(candidate)) {
        return candidate;
      }
    }

    return `CV-${year}-${Date.now().toString(36).toUpperCase()}`;
  };

  const findSimilarComplaints = (areaText, category) => {
    if (!areaText || !category) return [];
    const cleanArea = areaText.trim().toLowerCase();
    if (cleanArea.length < 3) return [];
    return complaints.filter((c) => {
      const st = normalizeComplaintStatus(c.status);
      return (
        (c.area.toLowerCase().includes(cleanArea) ||
          (c.village_name && c.village_name.toLowerCase() === cleanArea)) &&
        c.category.toLowerCase() === category.toLowerCase() &&
        st !== "resolved" &&
        st !== "rejected"
      );
    });
  };

  const submitComplaint = async (data) => {
    let verifiedCitizenId = currentUser?.id || null;
    let citizenFullName = currentUser?.fullName || "Citizen";
    let citizenHouseholdArea = currentUser?.householdArea || "";
    let citizenVillage = currentUser?.village || "India";
    let citizenEmail = currentUser?.email || "";

    if (isSupabaseConfigured) {
      const { data: sessionData, error: sessionError } =
        await supabase.auth.getSession();
      const activeSession = sessionData?.session;
      const sessionUser = activeSession?.user;

      if (
        sessionError ||
        !activeSession ||
        !activeSession.access_token ||
        !sessionUser?.id
      ) {
        setCurrentUserId(null);
        const expiredMessage =
          "Your login session has expired. Please sign in again.";
        showToast(expiredMessage, "error");
        return {
          success: false,
          error: expiredMessage,
        };
      }

      verifiedCitizenId = sessionUser.id;
      citizenEmail = sessionUser.email || currentUser?.email || "";
      citizenFullName =
        currentUser?.id === sessionUser.id && currentUser?.fullName
          ? currentUser.fullName
          : sessionUser.user_metadata?.full_name ||
            citizenEmail.split("@")[0] ||
            "Citizen";
      citizenHouseholdArea =
        currentUser?.id === sessionUser.id
          ? currentUser?.householdArea || ""
          : sessionUser.user_metadata?.household_area || "";
      citizenVillage =
        currentUser?.id === sessionUser.id
          ? currentUser?.village || "India"
          : sessionUser.user_metadata?.village || "India";
    } else if (!currentUser?.id) {
      return {
        success: false,
        error:
          "Authentication required: Please sign in with your citizen account to submit a complaint.",
      };
    }

    const newId = generateComplaintId(allComplaintsState);
    const nowIso = new Date().toISOString();

    const resolvedInputPhotoUrl = (
      data.photoUrl ||
      data.dataUrl ||
      ""
    ).trim();
    const resolvedInputPhotoBlob = data.photoBlob || data.blob || null;

    const photoCaptureSource =
      data.photo_capture_source ||
      data.photoCaptureSource ||
      (resolvedInputPhotoUrl ? "gallery_upload" : "none");
    const photoGpsLat =
      data.photo_gps_latitude ?? data.photoGpsLatitude ?? null;
    const photoGpsLng =
      data.photo_gps_longitude ?? data.photoGpsLongitude ?? null;
    const photoGpsAccuracy =
      data.photo_gps_accuracy_meters ?? data.photoGpsAccuracyMeters ?? null;
    const photoCapturedAt =
      data.photo_captured_at || data.photoCapturedAt || null;

    const rawLat =
      data.reported_latitude ?? data.coordinates?.lat ?? photoGpsLat ?? null;
    const rawLng =
      data.reported_longitude ?? data.coordinates?.lng ?? photoGpsLng ?? null;
    const hasValidCoords = isValidCoordinatePair(rawLat, rawLng);

    const stateName = (data.state_name || data.stateName || "").trim();
    const districtName = (data.district_name || data.districtName || "").trim();
    const cityOrVillage = (
      data.village_name ||
      data.city_name ||
      data.cityOrVillage ||
      data.village ||
      ""
    ).trim();
    const locality = (data.locality || data.area || "").trim();
    const landmark = (data.landmark || "").trim();

    const fullReadableArea = [
      locality,
      landmark,
      cityOrVillage,
      districtName,
      stateName,
    ]
      .filter(Boolean)
      .join(", ");

    const captureMethod = hasValidCoords
      ? data.location_capture_method === "gps" ||
        photoCaptureSource === "live_camera_gps"
        ? "gps"
        : "map_confirmed"
      : "manual_entry";

    const confirmationStatus =
      photoCaptureSource === "live_camera_gps" && hasValidCoords
        ? `Live Camera Photo + Verified GPS (${
            photoGpsAccuracy ? `±${Math.round(photoGpsAccuracy)}m` : "Confirmed"
          })`
        : captureMethod === "gps"
          ? "GPS Coordinates Confirmed"
          : captureMethod === "map_confirmed"
            ? "Confirmed Map Location"
            : "Manually Entered Address (No Map Coordinates)";

    // Upload camera/gallery Blob to Supabase Storage if available, or use dataUrl
    let uploadedPhotoUrl = resolvedInputPhotoUrl;
    let uploadedPhotoStoragePath = "";
    if (resolvedInputPhotoBlob && isSupabaseConfigured) {
      const uploadRes = await uploadEvidencePhoto({
        photoBlob: resolvedInputPhotoBlob,
        fallbackDataUrl: uploadedPhotoUrl,
        userId: verifiedCitizenId,
        role: "citizen",
        photoRole: "complaint_evidence",
        complaintId: newId,
        captureSource: photoCaptureSource,
        gpsLatitude: isValidCoordinatePair(photoGpsLat, photoGpsLng)
          ? Number(photoGpsLat)
          : null,
        gpsLongitude: isValidCoordinatePair(photoGpsLat, photoGpsLng)
          ? Number(photoGpsLng)
          : null,
        gpsAccuracyMeters: photoGpsAccuracy ? Number(photoGpsAccuracy) : null,
        capturedAt: photoCapturedAt,
      });
      uploadedPhotoUrl = uploadRes.photoUrl || uploadedPhotoUrl;
      uploadedPhotoStoragePath = uploadRes.storagePath || "";
    }

    const initialHistoryEntry = {
      id: `HIST-${newId}-1`,
      complaint_id: newId,
      previous_status: null,
      new_status: "submitted",
      updated_by_user_id: verifiedCitizenId,
      actor_role: "citizen",
      actor_name: citizenFullName,
      public_update_message: `Complaint submitted (${confirmationStatus}).`,
      internal_admin_note: null,
      created_at: nowIso,
    };

    const newComplaint = normalizeComplaintRecord({
      id: newId,
      userId: verifiedCitizenId,
      citizen_user_id: verifiedCitizenId,
      userName: citizenFullName,
      citizen_name: citizenFullName,
      citizenRegisteredLocality:
        `${citizenHouseholdArea}, ${citizenVillage}`.replace(/^,\s*/, ""),
      title: data.title.trim(),
      category: data.category,
      description: data.description.trim(),
      state_name: stateName,
      district_name: districtName,
      city_name: cityOrVillage,
      village_name: cityOrVillage,
      locality,
      landmark,
      village:
        [cityOrVillage, districtName, stateName].filter(Boolean).join(", ") ||
        "India",
      area: fullReadableArea || locality || cityOrVillage,
      reported_latitude: hasValidCoords ? Number(rawLat) : null,
      reported_longitude: hasValidCoords ? Number(rawLng) : null,
      coordinates: hasValidCoords
        ? { lat: Number(rawLat), lng: Number(rawLng) }
        : null,
      location_capture_method: captureMethod,
      location_confirmation_status: confirmationStatus,
      location_review_status: "Not Reviewed",
      location_review_note: "",
      location_reviewed_by: "",
      location_reviewed_at: null,
      urgency: data.urgency || "Medium",
      status: "submitted",
      assignedTeam: "",
      taskId: "",
      authorityRemarks: "",
      rejectionReason: "",
      photoUrl: uploadedPhotoUrl,
      photo_storage_path: uploadedPhotoStoragePath,
      resolutionPhotoUrl: "",
      photo_capture_source: photoCaptureSource,
      photo_gps_latitude: isValidCoordinatePair(photoGpsLat, photoGpsLng)
        ? Number(photoGpsLat)
        : null,
      photo_gps_longitude: isValidCoordinatePair(photoGpsLat, photoGpsLng)
        ? Number(photoGpsLng)
        : null,
      photo_gps_accuracy_meters: photoGpsAccuracy
        ? Number(photoGpsAccuracy)
        : null,
      photo_captured_at: photoCapturedAt,
      pointsAwarded: false,
      submittedAt: nowIso,
      updatedAt: nowIso,
      resolvedAt: null,
      history: [initialHistoryEntry],
      timeline: [
        {
          status: "submitted",
          timestamp: nowIso,
          actor: `${citizenFullName} (Citizen)`,
          note: `Complaint submitted (${confirmationStatus}).`,
        },
      ],
    });

    if (isSupabaseConfigured) {
      const baseInsertPayload = {
        id: newComplaint.id,
        citizen_user_id: verifiedCitizenId,
        citizen_name: citizenFullName,
        citizen_registered_locality: newComplaint.citizenRegisteredLocality,
        title: newComplaint.title,
        category: newComplaint.category,
        description: newComplaint.description,
        urgency: newComplaint.urgency,
        status: "submitted",
        points_awarded: false,
        state_name: newComplaint.state_name,
        district_name: newComplaint.district_name,
        city_name: newComplaint.city_name,
        village_name: newComplaint.village_name,
        locality: newComplaint.locality,
        landmark: newComplaint.landmark,
        village: newComplaint.village,
        area: newComplaint.area,
        reported_latitude: newComplaint.reported_latitude,
        reported_longitude: newComplaint.reported_longitude,
        location_capture_method: newComplaint.location_capture_method,
        location_confirmation_status: newComplaint.location_confirmation_status,
        photo_url: newComplaint.photoUrl,
        photo_storage_path: uploadedPhotoStoragePath,
      };

      const extendedInsertPayload = {
        ...baseInsertPayload,
        photo_capture_source: newComplaint.photo_capture_source,
        photo_gps_latitude: newComplaint.photo_gps_latitude,
        photo_gps_longitude: newComplaint.photo_gps_longitude,
        photo_gps_accuracy_meters: newComplaint.photo_gps_accuracy_meters,
        photo_captured_at: newComplaint.photo_captured_at,
      };

      let { error } = await supabase
        .from("complaints")
        .insert(extendedInsertPayload);
      if (error && error.message && error.message.includes("photo_")) {
        // Fallback if migration 20261101000003 has not been executed on the remote Supabase DB yet
        const fallbackRes = await supabase
          .from("complaints")
          .insert(baseInsertPayload);
        error = fallbackRes.error;
      }

      if (error) {
        return { success: false, error: error.message };
      }
      await fetchAuthorizedSupabaseData({
        id: verifiedCitizenId,
        email: citizenEmail,
        user_metadata: { full_name: citizenFullName },
      });
      showToast(`Complaint ${newId} submitted!`, "success");
      return { success: true, complaint: newComplaint };
    }

    // Update state atomically in local/demo store
    setAllComplaintsState((prev) => [newComplaint, ...prev]);
    setComplaintHistory((prev) => [...prev, initialHistoryEntry]);

    // 1. Citizen Notification: Complaint Submitted
    const citizenNotif = buildStatusNotificationContent(newId, "submitted");
    createPersistentNotification({
      recipientUserId: currentUser.id,
      targetRole: "citizen",
      title: citizenNotif.title,
      message: citizenNotif.message,
      type: citizenNotif.type,
      relatedComplaintId: newId,
      idempotencyKey: `notif:complaint_submitted:citizen:${newId}`,
      metadata: {
        link: `/citizen/complaints/${newId}`,
        complaint_id: newId,
        status: "submitted",
      },
      triggerToast: true,
    });

    // 2. Administrator Notification(s): Notify every authorized administrator
    const adminUsers = users.filter((u) => u.role === "authority");
    for (const admin of adminUsers) {
      const adminNotif = createPersistentNotification({
        recipientUserId: admin.id,
        targetRole: "authority",
        title: "New Sanitation Complaint Received",
        message: `A new complaint ${newId} has been submitted. Category: ${newComplaint.category}. Location: ${newComplaint.area}.`,
        type: "admin_new_complaint",
        relatedComplaintId: newId,
        idempotencyKey: `notif:complaint_submitted:admin:${admin.id}:${newId}`,
        metadata: {
          link: `/authority/complaints/${newId}`,
          complaint_id: newId,
          category: newComplaint.category,
          location: newComplaint.area,
        },
      });
      broadcastRealtimeSync({
        toastForUserId: admin.id,
        toastMessage: `New Sanitation Complaint Received: ${newId} (${newComplaint.category})`,
        toastType: "warning",
        dedupeKey: `admin-new-${newId}`,
        notifObject: adminNotif,
      });
    }

    return { success: true, complaint: newComplaint };
  };

  /**
   * Authorized Complaint Status Update (Enforces role checks, permitted transitions,
   * separates public_update_message from internal_admin_note, and triggers notifications).
   */
  const updateComplaintStatus = async (
    complaintId,
    {
      newStatus: rawNewStatus,
      remarks = "",
      internalNote = "",
      rejectionReason = "",
      resolutionPhotoUrl = "",
      assignedTeam = "",
      expectedOldStatus = null,
    },
  ) => {
    if (
      !currentUser ||
      (currentUser.role !== "authority" && currentUser.role !== "worker")
    ) {
      return {
        success: false,
        error:
          "Unauthorized: Citizens cannot directly modify complaint statuses.",
      };
    }

    const complaint = allComplaintsState.find((c) => c.id === complaintId);
    if (!complaint) return { success: false, error: "Complaint not found." };

    const oldStatus = normalizeComplaintStatus(
      expectedOldStatus || complaint.status,
    );
    const targetStatus = normalizeComplaintStatus(rawNewStatus);

    if (oldStatus === targetStatus) {
      return {
        success: false,
        error: `Complaint ${complaintId} is already in "${getStatusBadgeLabel(targetStatus)}" status.`,
      };
    }

    const permitted = getPermittedNextStatuses(oldStatus, currentUser.role);
    if (!permitted.includes(targetStatus)) {
      return {
        success: false,
        error: `Invalid status transition from "${getStatusBadgeLabel(
          oldStatus,
        )}" to "${getStatusBadgeLabel(targetStatus)}".`,
      };
    }

    if (
      targetStatus === "rejected" &&
      !rejectionReason.trim() &&
      !remarks.trim()
    ) {
      return {
        success: false,
        error:
          "A clear review explanation is required when marking a complaint as Not Approved.",
      };
    }

    if (isSupabaseConfigured) {
      const { error } = await supabase.rpc("transition_complaint_status", {
        p_complaint_id: complaintId,
        p_new_status: targetStatus,
        p_public_message: remarks,
        p_internal_note: internalNote || null,
        p_assigned_team: assignedTeam || null,
        p_rejection_reason: rejectionReason || null,
        p_resolution_photo_url: resolutionPhotoUrl || null,
      });
      if (error) {
        return { success: false, error: error.message };
      }
      await fetchAuthorizedSupabaseData(currentUser);
      showToast(
        `Complaint ${complaintId} updated to ${getStatusBadgeLabel(targetStatus)}.`,
        "success",
      );
      return { success: true };
    }

    const nowIso = new Date().toISOString();
    let pointsResult = { awarded: false };

    if (targetStatus === "verified") {
      pointsResult = awardGreenPointsOnce({
        userId: complaint.citizen_user_id || complaint.userId,
        points: 10,
        reason: `Verified Sanitation Complaint (${complaint.id})`,
        referenceId: `gp:complaint_verified:${complaint.id}`,
        idempotencyKey: `gp:complaint_verified:${complaint.id}`,
        complaintId: complaint.id,
      });
    } else if (targetStatus === "resolved") {
      pointsResult = awardGreenPointsOnce({
        userId: complaint.citizen_user_id || complaint.userId,
        points: 10,
        reason: `Resolved Sanitation Complaint (${complaint.id})`,
        referenceId: `gp:complaint_resolved:${complaint.id}`,
        idempotencyKey: `gp:complaint_resolved:${complaint.id}`,
        complaintId: complaint.id,
      });
    }

    const publicMessage =
      remarks.trim() ||
      (targetStatus === "under_review"
        ? `Your complaint ${complaint.id} is being reviewed by the CleanVillage team.`
        : targetStatus === "verified"
          ? `Complaint verified by the sanitation authority.${
              pointsResult.awarded ? " +10 Green Points credited." : ""
            }`
          : targetStatus === "worker_assigned"
            ? `Sanitation team (${
                assignedTeam || complaint.assignedTeam || "Sanitation Squad"
              }) has been assigned.`
            : targetStatus === "in_progress"
              ? `Cleaning work on ${complaint.id} is now in progress.`
              : targetStatus === "resolved"
                ? `Sanitation issue ${complaint.id} has been cleaned and marked as resolved.${
                    pointsResult.awarded ? " +10 Green Points credited." : ""
                  }`
                : targetStatus === "reopened"
                  ? `Complaint ${complaint.id} has been reopened for further attention.`
                  : targetStatus === "rejected"
                    ? `Not Approved: ${rejectionReason || remarks}`
                    : `Status updated to ${getStatusBadgeLabel(targetStatus)}.`);

    const historyEntry = {
      id: `HIST-${complaint.id}-${Date.now()}`,
      complaint_id: complaint.id,
      previous_status: oldStatus,
      new_status: targetStatus,
      updated_by_user_id: currentUser.id,
      actor_role: currentUser.role,
      actor_name: currentUser.fullName,
      public_update_message: publicMessage,
      internal_admin_note: internalNote.trim() ? internalNote.trim() : null,
      created_at: nowIso,
    };

    setComplaintHistory((prev) => [...prev, historyEntry]);

    setAllComplaintsState((prev) =>
      prev.map((c) => {
        if (c.id !== complaintId) return c;
        return normalizeComplaintRecord({
          ...c,
          status: targetStatus,
          authorityRemarks: remarks.trim()
            ? remarks.trim()
            : c.authorityRemarks,
          rejectionReason:
            targetStatus === "rejected"
              ? rejectionReason.trim() || remarks.trim()
              : c.rejectionReason,
          assignedTeam: assignedTeam || c.assignedTeam,
          resolutionPhotoUrl: resolutionPhotoUrl || c.resolutionPhotoUrl,
          pointsAwarded: c.pointsAwarded || pointsResult.awarded,
          updatedAt: nowIso,
          resolvedAt: targetStatus === "resolved" ? nowIso : c.resolvedAt,
          history: [...(c.history || []), historyEntry],
          timeline: [
            ...(c.timeline || []),
            {
              status: targetStatus,
              timestamp: nowIso,
              actor: currentUser.fullName,
              note: publicMessage,
            },
          ],
        });
      }),
    );

    if (targetStatus === "resolved" && complaint.taskId) {
      setTasks((prev) =>
        prev.map((t) =>
          t.id === complaint.taskId
            ? {
                ...t,
                status: "Completed",
                completedAt: nowIso,
                completionRemarks:
                  remarks ||
                  t.completionRemarks ||
                  "Marked completed upon complaint resolution.",
                afterPhotoUrl: resolutionPhotoUrl || t.afterPhotoUrl,
              }
            : t,
        ),
      );
    }

    // Create exact Citizen Status Notification
    const notifContent = buildStatusNotificationContent(
      complaint.id,
      targetStatus,
    );
    const citizenOwnerId = complaint.citizen_user_id || complaint.userId;

    const citizenNotif = createPersistentNotification({
      recipientUserId: citizenOwnerId,
      targetRole: "citizen",
      title: notifContent.title,
      message: notifContent.message,
      type: notifContent.type,
      relatedComplaintId: complaint.id,
      idempotencyKey: `notif:status:${complaint.id}:${historyEntry.id}`,
      metadata: {
        link: `/citizen/complaints/${complaint.id}`,
        complaint_id: complaint.id,
        previous_status: oldStatus,
        new_status: targetStatus,
      },
    });

    broadcastRealtimeSync({
      toastForUserId: citizenOwnerId,
      toastMessage: `${notifContent.title}: ${notifContent.message}`,
      toastType: targetStatus === "rejected" ? "error" : "info",
      dedupeKey: `notif:status:${complaint.id}:${historyEntry.id}`,
      notifObject: citizenNotif,
    });

    showToast(
      `Complaint ${complaint.id} updated to "${getStatusBadgeLabel(targetStatus)}".`,
      "success",
    );
    return { success: true };
  };

  // Authority: Record Human Location Review Outcome
  const updateComplaintLocationReview = (
    complaintId,
    { reviewStatus, reviewNote },
  ) => {
    if (!currentUser || currentUser.role !== "authority") {
      return {
        success: false,
        error:
          "Unauthorized: Only the Administrator can record location reviews.",
      };
    }
    const target = allComplaintsState.find((c) => c.id === complaintId);
    if (!target) return { success: false, error: "Complaint not found." };

    const nowIso = new Date().toISOString();

    setAllComplaintsState((prev) =>
      prev.map((c) => {
        if (c.id !== complaintId) return c;
        return {
          ...c,
          location_review_status: reviewStatus,
          location_review_note: reviewNote || "",
          location_reviewed_by: currentUser.fullName,
          location_reviewed_at: nowIso,
          updatedAt: nowIso,
        };
      }),
    );

    if (reviewStatus === "Needs Clarification") {
      const citizenOwnerId = target.citizen_user_id || target.userId;
      createPersistentNotification({
        recipientUserId: citizenOwnerId,
        targetRole: "citizen",
        title: `Location Clarification Requested for ${target.id}`,
        message:
          reviewNote ||
          "The administrator requested additional landmark/location details for your report.",
        type: "location_review",
        relatedComplaintId: target.id,
        idempotencyKey: `notif:loc_review:${target.id}:${nowIso}`,
        metadata: {
          link: `/citizen/complaints/${target.id}`,
          complaint_id: target.id,
        },
      });
    }

    showToast(
      `Location review status updated to "${reviewStatus}".`,
      "success",
    );
    return { success: true };
  };

  // Resubmit a Rejected Complaint (Citizen Correction)
  const resubmitRejectedComplaint = (complaintId, updatedFields) => {
    const target = allComplaintsState.find((c) => c.id === complaintId);
    if (!target) return { success: false, error: "Complaint not found." };
    if (
      !currentUser ||
      (target.citizen_user_id !== currentUser.id &&
        target.userId !== currentUser.id)
    ) {
      return {
        success: false,
        error: "Unauthorized: You can only update your own complaints.",
      };
    }
    if (normalizeComplaintStatus(target.status) !== "rejected") {
      return {
        success: false,
        error:
          "Only complaints marked Not Approved can be corrected and reopened.",
      };
    }

    const nowIso = new Date().toISOString();
    const historyEntry = {
      id: `HIST-${complaintId}-${Date.now()}`,
      complaint_id: complaintId,
      previous_status: "rejected",
      new_status: "reopened",
      updated_by_user_id: currentUser.id,
      actor_role: "citizen",
      actor_name: currentUser.fullName,
      public_update_message:
        "Citizen provided updated details and reopened the complaint for verification.",
      internal_admin_note: null,
      created_at: nowIso,
    };

    setComplaintHistory((prev) => [...prev, historyEntry]);
    setAllComplaintsState((prev) =>
      prev.map((c) => {
        if (c.id !== complaintId) return c;
        return normalizeComplaintRecord({
          ...c,
          title: updatedFields.title || c.title,
          description: updatedFields.description || c.description,
          area: updatedFields.area || c.area,
          photoUrl: updatedFields.photoUrl || c.photoUrl,
          status: "reopened",
          rejectionReason: "",
          updatedAt: nowIso,
          history: [...(c.history || []), historyEntry],
          timeline: [
            ...(c.timeline || []),
            {
              status: "reopened",
              timestamp: nowIso,
              actor: `${currentUser.fullName} (Citizen)`,
              note: "Citizen corrected details and reopened complaint for verification.",
            },
          ],
        });
      }),
    );

    showToast(`Complaint ${complaintId} reopened for verification.`, "success");
    return { success: true };
  };

  // ==========================================================================
  // PART 6 & MODULE 7.5: INSTANT WORKER TASK ASSIGNMENT, REASSIGNMENT & PROGRESS
  // ==========================================================================
  const assignCleaningTask = async (payload) => {
    if (!currentUser || currentUser.role !== "authority") {
      return { success: false, error: "Unauthorized action." };
    }
    const {
      complaintId,
      assignedWorkerId = null,
      assignedWorkerUserId = null,
      assignedTeam,
      description,
      area,
      priority,
      targetDate,
      action = "assign",
    } = payload || {};

    const cleanComplaintId = (complaintId || "").trim() || null;
    const effectiveWorkerId =
      (assignedWorkerId || assignedWorkerUserId || "").trim() || null;

    const existingTask = cleanComplaintId
      ? tasks.find(
          (t) =>
            (t.complaintId === cleanComplaintId ||
              t.complaint_id === cleanComplaintId) &&
            t.status !== "Cancelled",
        )
      : null;

    const existingIds = new Set(tasks.map((t) => String(t.id || "")));
    let nextNum =
      tasks.reduce((maxN, t) => {
        const match = String(t.id || "").match(/^TASK-2026-(\d+)$/);
        return match ? Math.max(maxN, Number(match[1])) : maxN;
      }, 100 + tasks.length) + 1;
    while (existingIds.has(`TASK-2026-${nextNum}`)) {
      nextNum += 1;
    }
    const taskId = existingTask?.id || `TASK-2026-${nextNum}`;
    const nowIso = new Date().toISOString();

    const relatedComplaint = cleanComplaintId
      ? allComplaintsState.find((c) => c.id === cleanComplaintId)
      : null;
    const workerObj = effectiveWorkerId
      ? users.find((u) => u.id === effectiveWorkerId)
      : null;
    const workerName = workerObj?.fullName || "";
    const workerCode = workerObj?.workerCode || workerObj?.worker_code || "";
    const effectiveTeam =
      assignedTeam ||
      workerObj?.assignedTeam ||
      workerObj?.worker_team ||
      relatedComplaint?.assignedTeam ||
      "Sanitation Squad";
    const previousWorkerId =
      relatedComplaint?.assigned_worker_id ||
      relatedComplaint?.assignedWorkerId ||
      existingTask?.assignedWorkerId ||
      existingTask?.assigned_worker_id ||
      null;

    const locationLabel =
      (area || "").trim() ||
      relatedComplaint?.area ||
      relatedComplaint?.locality ||
      workerObj?.working_area ||
      workerObj?.assignedArea ||
      "Service Area";
    const urgencyLabel = priority || relatedComplaint?.urgency || "Medium";
    const effectiveTargetDate =
      targetDate || new Date(Date.now() + 48 * 3600 * 1000).toISOString();
    const taskDescription =
      (description || "").trim() ||
      (relatedComplaint
        ? `Field sanitation task for ${relatedComplaint.title || cleanComplaintId}`
        : `Field sanitation cleaning task (${taskId})`);

    const newTask = {
      id: taskId,
      complaintId: cleanComplaintId || "",
      complaint_id: cleanComplaintId,
      assignedWorkerId: effectiveWorkerId,
      assignedWorkerUserId: effectiveWorkerId,
      assigned_worker_id: effectiveWorkerId,
      assignedWorkerName: workerName,
      assigned_worker_name: workerName,
      assignedWorkerCode: workerCode,
      assigned_worker_code: workerCode,
      assignedTeam: effectiveTeam,
      assigned_team: effectiveTeam,
      description: taskDescription,
      state_name: relatedComplaint?.state_name || "",
      district_name: relatedComplaint?.district_name || "",
      city_or_village:
        relatedComplaint?.village_name || relatedComplaint?.city_name || "",
      area: locationLabel,
      priority: urgencyLabel,
      assignedAt: existingTask?.assignedAt || nowIso,
      targetDate: effectiveTargetDate,
      completedAt: null,
      status: "Assigned",
      completionRemarks: "",
      beforePhotoUrl: relatedComplaint?.photoUrl || "",
      afterPhotoUrl: "",
      assignedBy: currentUser.id,
      updatedBy: currentUser.fullName,
    };

    const dispatchWorkerAssignmentNotifications = () => {
      if (previousWorkerId && previousWorkerId !== effectiveWorkerId) {
        const prevNotif = createPersistentNotification({
          recipientUserId: previousWorkerId,
          targetRole: "worker",
          title: `Task Reassigned (${cleanComplaintId || taskId})`,
          message: `Task ${taskId} (${relatedComplaint?.category || "Sanitation"} at ${locationLabel}) has been reassigned by the Administrator.`,
          type: "worker_assignment_changed",
          relatedComplaintId: cleanComplaintId,
          idempotencyKey: `notif:worker_reassigned_away:${taskId}:${previousWorkerId}:${Date.now()}`,
          metadata: {
            link: "/worker/tasks",
            complaint_id: cleanComplaintId,
            task_id: taskId,
            category: relatedComplaint?.category || "Sanitation",
            urgency: urgencyLabel,
            location: locationLabel,
          },
        });
        broadcastRealtimeSync({
          toastForUserId: previousWorkerId,
          toastMessage: `${prevNotif.title}: ${prevNotif.message}`,
          toastType: "warning",
          dedupeKey: prevNotif.idempotency_key,
          notifObject: prevNotif,
        });
      }

      if (effectiveWorkerId && workerObj) {
        const workerNotif = createPersistentNotification({
          recipientUserId: effectiveWorkerId,
          targetRole: "worker",
          title: `New Cleaning Task Assigned (${cleanComplaintId || taskId})`,
          message: `${cleanComplaintId ? `Complaint ${cleanComplaintId}` : `Task ${taskId}`} • Category: ${
            relatedComplaint?.category || "Sanitation"
          } • Urgency: ${urgencyLabel} • Location: ${locationLabel}. Tap to open task.`,
          type: "worker_assigned",
          relatedComplaintId: cleanComplaintId,
          idempotencyKey: `notif:worker_assigned:${taskId}:${effectiveWorkerId}`,
          metadata: {
            link: "/worker/tasks",
            complaint_id: cleanComplaintId,
            task_id: taskId,
            category: relatedComplaint?.category || "Sanitation",
            urgency: urgencyLabel,
            location: locationLabel,
            assigned_at: nowIso,
          },
        });

        broadcastRealtimeSync({
          toastForUserId: effectiveWorkerId,
          toastMessage: `${workerNotif.title}: ${workerNotif.message}`,
          toastType: "info",
          dedupeKey: workerNotif.idempotency_key,
          notifObject: workerNotif,
        });
      }
    };

    if (isSupabaseConfigured) {
      try {
        if (cleanComplaintId) {
          // First ensure complaint is verified if still submitted/under_review so citizen gets +10 verification points
          if (relatedComplaint) {
            const currentSt = normalizeComplaintStatus(relatedComplaint.status);
            if (currentSt === "submitted" || currentSt === "under_review") {
              const verifyRes = await updateComplaintStatus(cleanComplaintId, {
                newStatus: "verified",
                remarks: `Verified prior to assigning task ${taskId}.`,
                assignedTeam: effectiveTeam,
                expectedOldStatus: currentSt,
              });
              if (!verifyRes.success) {
                showToast(
                  verifyRes.error || "Failed to verify complaint.",
                  "error",
                );
                return verifyRes;
              }
            }
          }

          const { data: rpcData, error: rpcError } = await supabase.rpc(
            "admin_assign_worker_task",
            {
              p_complaint_id: cleanComplaintId,
              p_task_id: taskId,
              p_worker_id: effectiveWorkerId,
              p_assigned_team: effectiveTeam,
              p_priority: urgencyLabel,
              p_target_date: effectiveTargetDate,
              p_description: taskDescription,
              p_action: action,
            },
          );

          if (!rpcError && rpcData?.success) {
            dispatchWorkerAssignmentNotifications();
            await fetchAuthorizedSupabaseData(currentUser);
            showToast(
              workerObj
                ? `Task ${taskId} assigned to ${workerObj.fullName} (${workerCode || effectiveTeam})!`
                : `Cleaning Task ${taskId} assigned to ${effectiveTeam}.`,
              "success",
            );
            return {
              success: true,
              task: { ...newTask, id: rpcData.task_id || taskId },
            };
          }

          const finalErr =
            rpcError?.message ||
            rpcData?.error ||
            "Failed to persist complaint-linked cleaning task in Supabase.";
          showToast(finalErr, "error");
          return { success: false, error: finalErr };
        }

        // Direct Supabase persistence into public.cleaning_tasks (strictly for standalone tasks where cleanComplaintId is null)
        const taskDbPayload = {
          id: taskId,
          complaint_id: cleanComplaintId,
          assigned_worker_id: effectiveWorkerId,
          assigned_worker_name: workerName,
          assigned_worker_code: workerCode,
          assigned_team: effectiveTeam,
          description: taskDescription,
          area: locationLabel,
          state_name: relatedComplaint?.state_name || null,
          district_name: relatedComplaint?.district_name || null,
          city_or_village:
            relatedComplaint?.village_name ||
            relatedComplaint?.city_name ||
            null,
          reported_latitude: relatedComplaint?.reported_latitude ?? null,
          reported_longitude: relatedComplaint?.reported_longitude ?? null,
          priority: urgencyLabel,
          status: "Assigned",
          before_photo_url: relatedComplaint?.photoUrl || null,
          assigned_by: currentUser.id,
          assigned_at: existingTask?.assignedAt || nowIso,
          target_date: effectiveTargetDate,
          updated_at: nowIso,
        };

        const { data: savedTaskRow, error: taskDbError } = await supabase
          .from("cleaning_tasks")
          .insert(taskDbPayload, { upsert: true })
          .select("*")
          .single();

        if (taskDbError || !savedTaskRow) {
          const dbErrMsg =
            taskDbError?.message ||
            "Failed to save task in public.cleaning_tasks.";
          showToast(dbErrMsg, "error");
          return { success: false, error: dbErrMsg };
        }

        dispatchWorkerAssignmentNotifications();
        await fetchAuthorizedSupabaseData(currentUser);
        showToast(
          workerObj
            ? `Cleaning Task ${savedTaskRow.id || taskId} assigned to ${workerObj.fullName} (${workerCode || effectiveTeam}).`
            : `Cleaning Task ${savedTaskRow.id || taskId} assigned to ${effectiveTeam}.`,
          "success",
        );
        return {
          success: true,
          task: { ...newTask, id: savedTaskRow.id || taskId },
        };
      } catch (err) {
        const unexpectedErr =
          err?.message ||
          "An unexpected error occurred while saving the cleaning task.";
        showToast(unexpectedErr, "error");
        return { success: false, error: unexpectedErr };
      }
    }

    // Demo Mode Only (when Supabase is not configured)
    if (relatedComplaint) {
      let currentSt = normalizeComplaintStatus(relatedComplaint.status);
      if (currentSt === "submitted" || currentSt === "under_review") {
        const verifyRes = await updateComplaintStatus(cleanComplaintId, {
          newStatus: "verified",
          remarks: `Verified prior to assigning task ${taskId}.`,
          assignedTeam: effectiveTeam,
          expectedOldStatus: currentSt,
        });
        if (!verifyRes.success) {
          return verifyRes;
        }
        currentSt = "verified";
      }
      if (currentSt !== "worker_assigned") {
        const assignRes = await updateComplaintStatus(cleanComplaintId, {
          newStatus: "worker_assigned",
          remarks: workerObj
            ? `Sanitation worker ${workerObj.fullName} (${effectiveTeam}) assigned under task ${taskId}.`
            : `Sanitation team (${effectiveTeam}) assigned under task ${taskId}.`,
          assignedTeam: effectiveTeam,
          expectedOldStatus: currentSt,
        });
        if (!assignRes.success) {
          return assignRes;
        }
      }
    }

    setTasks((prev) => {
      const filtered = prev.filter((t) => t.id !== taskId);
      return [newTask, ...filtered];
    });

    if (cleanComplaintId) {
      setAllComplaintsState((prev) =>
        prev.map((c) =>
          c.id === cleanComplaintId
            ? normalizeComplaintRecord({
                ...c,
                assignedTeam: effectiveTeam,
                assigned_worker_id: effectiveWorkerId,
                assigned_worker_user_id: effectiveWorkerId,
                assignedWorkerId: effectiveWorkerId,
                assigned_worker_name: workerName,
                assignedWorkerName: workerName,
                assigned_worker_code: workerCode,
                assignedWorkerCode: workerCode,
                taskId,
              })
            : c,
        ),
      );
    }

    if (effectiveWorkerId && workerObj) {
      setUsers((prev) =>
        prev.map((u) =>
          u.id === effectiveWorkerId
            ? normalizeUserProfile({
                ...u,
                duty_status:
                  u.dutyStatus === "off_duty" ? "off_duty" : "working",
                active_assignments_count: (u.activeAssignmentsCount || 0) + 1,
              })
            : u,
        ),
      );
    }

    dispatchWorkerAssignmentNotifications();

    showToast(
      workerObj
        ? `Cleaning Task ${taskId} assigned to ${workerObj.fullName} (${workerCode || effectiveTeam}).`
        : `Cleaning Task ${taskId} assigned to ${effectiveTeam}.`,
      "success",
    );
    return { success: true, task: newTask };
  };

  // Authority: Cancel a Worker Assignment
  const cancelCleaningTask = async (taskId, reason = "") => {
    if (!currentUser || currentUser.role !== "authority") {
      return { success: false, error: "Unauthorized action." };
    }
    const targetTask = tasks.find((t) => t.id === taskId);
    if (!targetTask) return { success: false, error: "Task not found." };

    const cleanComplaintId =
      (targetTask.complaintId || targetTask.complaint_id || "").trim() || null;
    const prevWorkerId =
      targetTask.assignedWorkerId || targetTask.assigned_worker_id || null;
    const nowIso = new Date().toISOString();

    if (isSupabaseConfigured) {
      const { data: rpcData, error: rpcError } = await supabase.rpc(
        "admin_assign_worker_task",
        {
          p_complaint_id: cleanComplaintId,
          p_task_id: taskId,
          p_description: reason || targetTask.description || null,
          p_action: "cancel",
        },
      );

      if (rpcError) {
        const { error: directErr } = await supabase
          .from("cleaning_tasks")
          .update({
            status: "Cancelled",
            completion_remarks:
              reason ||
              targetTask.completionRemarks ||
              "Task cancelled by Administrator.",
            updated_at: nowIso,
          })
          .eq("id", taskId);

        if (directErr) {
          showToast(directErr.message, "error");
          return { success: false, error: directErr.message };
        }

        if (cleanComplaintId) {
          const { error: compErr } = await supabase
            .from("complaints")
            .update({
              assigned_worker_id: null,
              assigned_worker_name: "",
              assigned_worker_code: "",
              task_id: "",
              updated_at: nowIso,
            })
            .eq("id", cleanComplaintId);
          if (compErr) {
            showToast(compErr.message, "error");
            return { success: false, error: compErr.message };
          }
        }
      } else if (!rpcData?.success) {
        const msg = "Failed to cancel task assignment.";
        showToast(msg, "error");
        return { success: false, error: msg };
      }

      if (prevWorkerId) {
        const cancelNotif = createPersistentNotification({
          recipientUserId: prevWorkerId,
          targetRole: "worker",
          title: `Task Assignment Cancelled (${cleanComplaintId || taskId})`,
          message: `Your assignment for ${cleanComplaintId || taskId} at ${targetTask.area} has been cancelled by the Administrator.`,
          type: "worker_assignment_cancelled",
          relatedComplaintId: cleanComplaintId,
          idempotencyKey: `notif:worker_cancel:${taskId}:${prevWorkerId}:${Date.now()}`,
          metadata: {
            link: "/worker/tasks",
            complaint_id: cleanComplaintId,
            task_id: taskId,
          },
        });
        broadcastRealtimeSync({
          toastForUserId: prevWorkerId,
          toastMessage: `${cancelNotif.title}: ${cancelNotif.message}`,
          toastType: "warning",
          dedupeKey: cancelNotif.idempotency_key,
          notifObject: cancelNotif,
        });
      }

      await fetchAuthorizedSupabaseData(currentUser);
      showToast(`Task ${taskId} assignment cancelled.`, "info");
      return { success: true };
    }

    setTasks((prev) =>
      prev.map((t) => (t.id === taskId ? { ...t, status: "Cancelled" } : t)),
    );

    if (prevWorkerId) {
      const cancelNotif = createPersistentNotification({
        recipientUserId: prevWorkerId,
        targetRole: "worker",
        title: `Task Assignment Cancelled (${cleanComplaintId || taskId})`,
        message: `Your assignment for ${cleanComplaintId || taskId} at ${targetTask.area} has been cancelled by the Administrator.`,
        type: "worker_assignment_cancelled",
        relatedComplaintId: cleanComplaintId,
        idempotencyKey: `notif:worker_cancel:${taskId}:${prevWorkerId}:${Date.now()}`,
        metadata: {
          link: "/worker/tasks",
          complaint_id: cleanComplaintId,
          task_id: taskId,
        },
      });
      broadcastRealtimeSync({
        toastForUserId: prevWorkerId,
        toastMessage: `${cancelNotif.title}: ${cancelNotif.message}`,
        toastType: "warning",
        dedupeKey: cancelNotif.idempotency_key,
        notifObject: cancelNotif,
      });
    }

    showToast(`Task ${taskId} assignment cancelled.`, "info");
    return { success: true };
  };

  // Module 7.5: Worker Updates Task Progress, Uploads Before/After Photos & Marks Completed
  const workerUpdateTaskProgress = async (
    complaintId,
    {
      taskId = null,
      taskStatus, // 'Accepted', 'In Progress', 'Completed'
      notes = "",
      beforePhotoUrl = "",
      beforePhotoBlob = null,
      beforePhotoMeta = {},
      afterPhotoUrl = "",
      afterPhotoBlob = null,
      afterPhotoMeta = {},
    } = {},
  ) => {
    if (!currentUser || currentUser.role !== "worker") {
      return {
        success: false,
        error:
          "Unauthorized: Only an approved Sanitation Worker can update field tasks.",
      };
    }

    if (!["Accepted", "In Progress", "Completed"].includes(taskStatus)) {
      return {
        success: false,
        error: `Invalid task status transition: "${taskStatus}".`,
      };
    }

    if (taskStatus === "Completed" && !notes.trim()) {
      return {
        success: false,
        error:
          "Please enter completion notes describing the cleaning work performed.",
      };
    }

    const complaint = complaintId
      ? allComplaintsState.find((c) => c.id === complaintId)
      : null;

    // ------------------------------------------------------------------------
    // BRANCH A: STANDALONE CLEANING TASK (complaint_id IS NULL)
    // ------------------------------------------------------------------------
    if (!complaint) {
      const targetTaskId = String(taskId || complaintId || "").trim();
      const standaloneTask = tasks.find(
        (t) =>
          t.id === targetTaskId && !(t.complaintId || t.complaint_id),
      );

      if (!standaloneTask) {
        return { success: false, error: "Assigned complaint or standalone task not found." };
      }

      const assignedWorkerIdOnTask =
        standaloneTask.assigned_worker_id ||
        standaloneTask.assignedWorkerId ||
        null;
      if (assignedWorkerIdOnTask !== currentUser.id) {
        return {
          success: false,
          error:
            "Unauthorized: You can only update tasks assigned to your worker account.",
        };
      }

      if (
        standaloneTask.status === "Cancelled" ||
        standaloneTask.status === "Completed"
      ) {
        return {
          success: false,
          error: `Task ${standaloneTask.id} is already ${standaloneTask.status} and cannot be modified.`,
        };
      }

      if (
        taskStatus === "Accepted" &&
        standaloneTask.status !== "Assigned"
      ) {
        return {
          success: false,
          error: `Task ${standaloneTask.id} is already ${standaloneTask.status}.`,
        };
      }

      let standaloneBeforeUrl =
        beforePhotoUrl || standaloneTask.beforePhotoUrl || "";
      let standaloneAfterUrl =
        afterPhotoUrl || standaloneTask.afterPhotoUrl || "";

      if (beforePhotoBlob && isSupabaseConfigured) {
        const up = await uploadEvidencePhoto({
          photoBlob: beforePhotoBlob,
          fallbackDataUrl: standaloneBeforeUrl,
          userId: currentUser.id,
          role: "worker",
          photoRole: "before_work",
          complaintId: null,
          taskId: standaloneTask.id,
          captureSource: beforePhotoMeta.captureSource || "live_camera_gps",
          cameraFacingMode: beforePhotoMeta.cameraFacingMode || "",
          gpsLatitude: beforePhotoMeta.gpsLatitude,
          gpsLongitude: beforePhotoMeta.gpsLongitude,
          gpsAccuracyMeters: beforePhotoMeta.gpsAccuracyMeters,
          capturedAt: beforePhotoMeta.capturedAt,
          mimeType: beforePhotoMeta.mimeType || beforePhotoBlob.type || "image/jpeg",
          fileSizeBytes: beforePhotoMeta.fileSizeBytes ?? beforePhotoBlob.size ?? null,
        });
        standaloneBeforeUrl = up.photoUrl || standaloneBeforeUrl;
      }

      if (afterPhotoBlob && isSupabaseConfigured) {
        const up = await uploadEvidencePhoto({
          photoBlob: afterPhotoBlob,
          fallbackDataUrl: standaloneAfterUrl,
          userId: currentUser.id,
          role: "worker",
          photoRole: "after_work",
          complaintId: null,
          taskId: standaloneTask.id,
          captureSource: afterPhotoMeta.captureSource || "live_camera_gps",
          cameraFacingMode: afterPhotoMeta.cameraFacingMode || "",
          gpsLatitude: afterPhotoMeta.gpsLatitude,
          gpsLongitude: afterPhotoMeta.gpsLongitude,
          gpsAccuracyMeters: afterPhotoMeta.gpsAccuracyMeters,
          capturedAt: afterPhotoMeta.capturedAt,
          mimeType: afterPhotoMeta.mimeType || afterPhotoBlob.type || "image/jpeg",
          fileSizeBytes: afterPhotoMeta.fileSizeBytes ?? afterPhotoBlob.size ?? null,
        });
        standaloneAfterUrl = up.photoUrl || standaloneAfterUrl;
      }

      const rawCapturedLat =
        afterPhotoMeta?.gpsLatitude ??
        beforePhotoMeta?.gpsLatitude ??
        standaloneTask.reported_latitude ??
        null;
      const rawCapturedLng =
        afterPhotoMeta?.gpsLongitude ??
        beforePhotoMeta?.gpsLongitude ??
        standaloneTask.reported_longitude ??
        null;
      const hasValidTaskGps = isValidCoordinatePair(
        rawCapturedLat,
        rawCapturedLng,
      );

      const nowIso = new Date().toISOString();

      if (isSupabaseConfigured) {
        try {
          const standaloneUpdatePayload = {
            status: taskStatus,
            completion_remarks:
              notes.trim() || standaloneTask.completionRemarks || "",
            before_photo_url: standaloneBeforeUrl || "",
            after_photo_url: standaloneAfterUrl || "",
            updated_at: nowIso,
          };

          if (hasValidTaskGps) {
            standaloneUpdatePayload.reported_latitude = Number(rawCapturedLat);
            standaloneUpdatePayload.reported_longitude = Number(rawCapturedLng);
          }

          if (
            (taskStatus === "Accepted" ||
              taskStatus === "In Progress" ||
              taskStatus === "Completed") &&
            !standaloneTask.acknowledgedAt &&
            !standaloneTask.acceptedAt
          ) {
            standaloneUpdatePayload.acknowledged_at = nowIso;
          }
          if (
            (taskStatus === "In Progress" || taskStatus === "Completed") &&
            !standaloneTask.startedAt
          ) {
            standaloneUpdatePayload.started_at = nowIso;
          }
          if (taskStatus === "Completed") {
            standaloneUpdatePayload.completed_at = nowIso;
          }

          const { data: updatedTaskRow, error: directTaskErr } = await supabase
            .from("cleaning_tasks")
            .update(standaloneUpdatePayload)
            .eq("id", standaloneTask.id)
            .eq("assigned_worker_id", currentUser.id)
            .select("*")
            .single();

          if (directTaskErr || !updatedTaskRow) {
            const errMsg =
              directTaskErr?.message ||
              "Failed to update standalone task progress in Supabase.";
            showToast(errMsg, "error");
            return { success: false, error: errMsg };
          }

          await fetchAuthorizedSupabaseData(currentUser);
          showToast(
            taskStatus === "Accepted"
              ? `Task ${standaloneTask.id} acknowledged!`
              : taskStatus === "In Progress"
                ? `Started cleaning work on ${standaloneTask.id}!`
                : `Completed cleaning work on ${standaloneTask.id}!`,
            "success",
          );
          return { success: true, result: updatedTaskRow };
        } catch (err) {
          const unexpectedErr =
            err?.message || "Failed to update standalone task progress.";
          showToast(unexpectedErr, "error");
          return { success: false, error: unexpectedErr };
        }
      }

      setTasks((prev) =>
        prev.map((t) =>
          t.id === standaloneTask.id
            ? {
                ...t,
                status: taskStatus,
                reported_latitude: hasValidTaskGps
                  ? Number(rawCapturedLat)
                  : t.reported_latitude,
                reported_longitude: hasValidTaskGps
                  ? Number(rawCapturedLng)
                  : t.reported_longitude,
                acknowledgedAt:
                  (taskStatus === "Accepted" ||
                    taskStatus === "In Progress" ||
                    taskStatus === "Completed") &&
                  !t.acknowledgedAt
                    ? nowIso
                    : t.acknowledgedAt,
                acceptedAt:
                  (taskStatus === "Accepted" ||
                    taskStatus === "In Progress" ||
                    taskStatus === "Completed") &&
                  !t.acceptedAt
                    ? nowIso
                    : t.acceptedAt,
                startedAt:
                  (taskStatus === "In Progress" ||
                    taskStatus === "Completed") &&
                  !t.startedAt
                    ? nowIso
                    : t.startedAt,
                completedAt:
                  taskStatus === "Completed" ? nowIso : t.completedAt,
                completionRemarks: notes.trim() || t.completionRemarks,
                workerNotes: notes.trim() || t.workerNotes,
                beforePhotoUrl: standaloneBeforeUrl || t.beforePhotoUrl,
                afterPhotoUrl: standaloneAfterUrl || t.afterPhotoUrl,
                updatedBy: `${currentUser.fullName} (${currentUser.workerCode || "Worker"})`,
              }
            : t,
        ),
      );

      showToast(
        taskStatus === "Accepted"
          ? `Task ${standaloneTask.id} acknowledged!`
          : taskStatus === "In Progress"
            ? `Started cleaning work on ${standaloneTask.id}!`
            : `Completed cleaning work on ${standaloneTask.id}!`,
        "success",
      );
      return { success: true };
    }

    // ------------------------------------------------------------------------
    // BRANCH B: COMPLAINT-LINKED TASK (existing workflow preserved)
    // ------------------------------------------------------------------------
    const assignedComplaintWorkerId =
      complaint.assigned_worker_id || complaint.assignedWorkerId || null;
    if (
      assignedComplaintWorkerId &&
      assignedComplaintWorkerId !== currentUser.id
    ) {
      return {
        success: false,
        error:
          "Unauthorized: You can only update complaints assigned to your worker account.",
      };
    }

    let finalBeforeUrl = beforePhotoUrl || complaint.beforeWorkPhotoUrl || "";
    let finalAfterUrl = afterPhotoUrl || complaint.afterWorkPhotoUrl || "";

    if (beforePhotoBlob && isSupabaseConfigured) {
      const up = await uploadEvidencePhoto({
        photoBlob: beforePhotoBlob,
        fallbackDataUrl: finalBeforeUrl,
        userId: currentUser.id,
        role: "worker",
        photoRole: "before_work",
        complaintId,
        taskId: complaint.taskId,
        captureSource: beforePhotoMeta.captureSource || "live_camera_gps",
        cameraFacingMode: beforePhotoMeta.cameraFacingMode || "",
        gpsLatitude: beforePhotoMeta.gpsLatitude,
        gpsLongitude: beforePhotoMeta.gpsLongitude,
        gpsAccuracyMeters: beforePhotoMeta.gpsAccuracyMeters,
        capturedAt: beforePhotoMeta.capturedAt,
        mimeType: beforePhotoMeta.mimeType || beforePhotoBlob.type || "image/jpeg",
        fileSizeBytes: beforePhotoMeta.fileSizeBytes ?? beforePhotoBlob.size ?? null,
      });
      finalBeforeUrl = up.photoUrl || finalBeforeUrl;
    }

    if (afterPhotoBlob && isSupabaseConfigured) {
      const up = await uploadEvidencePhoto({
        photoBlob: afterPhotoBlob,
        fallbackDataUrl: finalAfterUrl,
        userId: currentUser.id,
        role: "worker",
        photoRole: "after_work",
        complaintId,
        taskId: complaint.taskId,
        captureSource: afterPhotoMeta.captureSource || "live_camera_gps",
        cameraFacingMode: afterPhotoMeta.cameraFacingMode || "",
        gpsLatitude: afterPhotoMeta.gpsLatitude,
        gpsLongitude: afterPhotoMeta.gpsLongitude,
        gpsAccuracyMeters: afterPhotoMeta.gpsAccuracyMeters,
        capturedAt: afterPhotoMeta.capturedAt,
        mimeType: afterPhotoMeta.mimeType || afterPhotoBlob.type || "image/jpeg",
        fileSizeBytes: afterPhotoMeta.fileSizeBytes ?? afterPhotoBlob.size ?? null,
      });
      finalAfterUrl = up.photoUrl || finalAfterUrl;
    }

    if (isSupabaseConfigured) {
      const { data: rpcRes, error: rpcErr } = await supabase.rpc(
        "worker_update_task_progress",
        {
          p_complaint_id: complaintId,
          p_task_status: taskStatus,
          p_notes: notes.trim() || null,
          p_before_photo_url: finalBeforeUrl || null,
          p_after_photo_url: finalAfterUrl || null,
        },
      );

      if (rpcErr || !rpcRes?.success) {
        const errMsg =
          rpcErr?.message ||
          rpcRes?.error ||
          "Failed to update complaint-linked task progress.";
        showToast(errMsg, "error");
        return { success: false, error: errMsg };
      }

      await fetchAuthorizedSupabaseData(currentUser);
      showToast(
        taskStatus === "Accepted"
          ? `Task for ${complaintId} acknowledged!`
          : taskStatus === "In Progress"
            ? `Started cleaning work on ${complaintId}!`
            : `Completed cleaning work on ${complaintId}!`,
        "success",
      );
      return { success: true, result: rpcRes };
    }

    // Demo Mode Worker Task Update
    const nowIso = new Date().toISOString();
    const newComplaintStatus =
      taskStatus === "Accepted"
        ? "worker_assigned"
        : taskStatus === "In Progress"
          ? "in_progress"
          : taskStatus === "Completed"
            ? "resolved"
            : complaint.status;

    setTasks((prev) =>
      prev.map((t) =>
        t.complaintId === complaintId || t.id === complaint.taskId
          ? {
              ...t,
              status: taskStatus,
              acceptedAt:
                taskStatus === "Accepted" && !t.acceptedAt
                  ? nowIso
                  : t.acceptedAt,
              startedAt:
                taskStatus === "In Progress" && !t.startedAt
                  ? nowIso
                  : t.startedAt,
              completedAt: taskStatus === "Completed" ? nowIso : t.completedAt,
              completionRemarks: notes.trim() || t.completionRemarks,
              workerNotes: notes.trim() || t.workerNotes,
              beforePhotoUrl: finalBeforeUrl || t.beforePhotoUrl,
              afterPhotoUrl: finalAfterUrl || t.afterPhotoUrl,
              updatedBy: `${currentUser.fullName} (${currentUser.workerCode || "Worker"})`,
            }
          : t,
      ),
    );

    if (newComplaintStatus !== normalizeComplaintStatus(complaint.status)) {
      await updateComplaintStatus(complaintId, {
        newStatus: newComplaintStatus,
        remarks:
          notes.trim() ||
          (taskStatus === "In Progress"
            ? `Sanitation worker ${currentUser.fullName} started field cleaning work.`
            : `Sanitation worker ${currentUser.fullName} completed cleaning work.`),
        resolutionPhotoUrl: finalAfterUrl,
      });
    }

    setAllComplaintsState((prev) =>
      prev.map((c) =>
        c.id === complaintId
          ? normalizeComplaintRecord({
              ...c,
              beforeWorkPhotoUrl: finalBeforeUrl || c.beforeWorkPhotoUrl,
              afterWorkPhotoUrl: finalAfterUrl || c.afterWorkPhotoUrl,
              resolutionPhotoUrl: finalAfterUrl || c.resolutionPhotoUrl,
            })
          : c,
      ),
    );

    // Notify Admins when worker starts or completes work
    const adminUsers = users.filter((u) => u.role === "authority");
    for (const admin of adminUsers) {
      const adminNotif = createPersistentNotification({
        recipientUserId: admin.id,
        targetRole: "authority",
        title:
          taskStatus === "Completed"
            ? `Worker Completed Task (${complaintId})`
            : taskStatus === "In Progress"
              ? `Worker Started Task (${complaintId})`
              : `Worker Acknowledged Task (${complaintId})`,
        message: `${currentUser.fullName} (${
          currentUser.workerCode || "Worker"
        }) marked ${complaintId} as ${taskStatus}.`,
        type: taskStatus === "Completed" ? "work_completed" : "work_started",
        relatedComplaintId: complaintId,
        idempotencyKey: `notif:worker_prog:admin:${admin.id}:${complaintId}:${taskStatus}`,
        metadata: {
          link: `/authority/complaints/${complaintId}`,
          complaint_id: complaintId,
        },
      });
      broadcastRealtimeSync({
        toastForUserId: admin.id,
        toastMessage: `${adminNotif.title}: ${adminNotif.message}`,
        toastType: "info",
        dedupeKey: adminNotif.idempotency_key,
        notifObject: adminNotif,
      });
    }

    showToast(
      taskStatus === "Accepted"
        ? `Task for ${complaintId} acknowledged!`
        : taskStatus === "In Progress"
          ? `Started cleaning work on ${complaintId}!`
          : `Completed cleaning work on ${complaintId}!`,
      "success",
    );
    return { success: true };
  };

  // Authority: Update Cleaning Task Status & Sync with Related Complaint
  const updateCleaningTask = async (
    taskId,
    { status, completionRemarks, afterPhotoUrl },
  ) => {
    if (
      !currentUser ||
      (currentUser.role !== "authority" && currentUser.role !== "worker")
    ) {
      return { success: false, error: "Unauthorized action." };
    }
    const task = tasks.find((t) => t.id === taskId);
    if (!task) return { success: false, error: "Task not found." };

    if (
      status === "Completed" &&
      (!completionRemarks || !completionRemarks.trim())
    ) {
      return {
        success: false,
        error:
          "Completion remarks are required before marking a cleaning task as Completed.",
      };
    }

    if (task.complaintId) {
      if (status === "In Progress") {
        const progressRes = await updateComplaintStatus(task.complaintId, {
          newStatus: "in_progress",
          remarks: `Cleaning work started by ${task.assignedTeam} (${task.id}).`,
        });
        if (!progressRes.success) {
          return progressRes;
        }
      } else if (status === "Completed") {
        const resolveRes = await updateComplaintStatus(task.complaintId, {
          newStatus: "resolved",
          remarks: `Task ${task.id} completed by ${task.assignedTeam}: ${completionRemarks}`,
          resolutionPhotoUrl: afterPhotoUrl,
        });
        if (!resolveRes.success) {
          return resolveRes;
        }
      }
    }

    const nowIso = new Date().toISOString();

    if (isSupabaseConfigured) {
      const taskUpdatePayload = {
        status,
        completion_remarks:
          completionRemarks !== undefined
            ? completionRemarks
            : task.completionRemarks || "",
        after_photo_url: afterPhotoUrl || task.afterPhotoUrl || null,
        updated_at: nowIso,
      };
      if (status === "In Progress" && !task.startedAt) {
        taskUpdatePayload.started_at = nowIso;
      }
      if (status === "Completed") {
        taskUpdatePayload.completed_at = nowIso;
      }

      const { error: dbErr } = await supabase
        .from("cleaning_tasks")
        .update(taskUpdatePayload)
        .eq("id", taskId);

      if (dbErr) {
        showToast(dbErr.message, "error");
        return { success: false, error: dbErr.message };
      }

      await fetchAuthorizedSupabaseData(currentUser);
      showToast(`Task ${taskId} updated to ${status}.`, "success");
      return { success: true };
    }

    setTasks((prev) =>
      prev.map((t) =>
        t.id === taskId
          ? {
              ...t,
              status,
              completionRemarks:
                completionRemarks !== undefined
                  ? completionRemarks
                  : t.completionRemarks,
              afterPhotoUrl: afterPhotoUrl || t.afterPhotoUrl,
              completedAt: status === "Completed" ? nowIso : t.completedAt,
              updatedBy: currentUser.fullName,
            }
          : t,
      ),
    );

    showToast(`Task ${taskId} updated to ${status}.`, "success");
    return { success: true };
  };

  // Location-Aware Waste Collection Schedule Management
  const saveSchedule = (scheduleData) => {
    if (!currentUser || currentUser.role !== "authority") {
      return { success: false, error: "Unauthorized action." };
    }
    const fullArea = [
      scheduleData.locality,
      scheduleData.city_or_village,
      scheduleData.district_name,
      scheduleData.state_name,
    ]
      .filter(Boolean)
      .join(", ");

    const normalized = {
      ...scheduleData,
      area: fullArea || scheduleData.area || "Community Route",
    };

    if (scheduleData.id) {
      setSchedules((prev) =>
        prev.map((s) =>
          s.id === scheduleData.id ? { ...s, ...normalized } : s,
        ),
      );
      showToast(`Schedule ${scheduleData.id} updated.`, "success");
    } else {
      const newSchedule = {
        ...normalized,
        id: `SCH-IND-0${schedules.length + 1}`,
        active: scheduleData.active ?? true,
      };
      setSchedules((prev) => [...prev, newSchedule]);
      showToast(
        `New collection schedule ${newSchedule.id} created.`,
        "success",
      );
    }
    return { success: true };
  };

  const toggleScheduleActive = (scheduleId) => {
    setSchedules((prev) =>
      prev.map((s) => (s.id === scheduleId ? { ...s, active: !s.active } : s)),
    );
    showToast("Schedule status toggled.", "info");
  };

  const deleteSchedule = (scheduleId) => {
    setSchedules((prev) => prev.filter((s) => s.id !== scheduleId));
    showToast(`Schedule ${scheduleId} deleted.`, "info");
  };

  // Green Rewards & Redemption Workflow
  const requestRewardRedemption = (rewardId) => {
    if (!currentUser)
      return { success: false, error: "Please log in to redeem rewards." };
    const reward = rewards.find((r) => r.id === rewardId);
    if (!reward || !reward.available || reward.stock <= 0) {
      return {
        success: false,
        error: "This reward is currently out of stock or unavailable.",
      };
    }
    if ((currentUser.greenPoints || 0) < reward.pointsCost) {
      return {
        success: false,
        error: `Insufficient Green Points. You need ${reward.pointsCost} pts, but have ${currentUser.greenPoints} pts.`,
      };
    }

    const existingPending = redemptions.find(
      (r) =>
        r.userId === currentUser.id &&
        r.rewardId === rewardId &&
        r.status === "Pending Approval",
    );
    if (existingPending) {
      return {
        success: false,
        error: "You already have a pending redemption request for this item.",
      };
    }

    const redemptionId = `RED-2026-0${redemptions.length + 1}`;
    const nowIso = new Date().toISOString();
    const updatedBalance = (currentUser.greenPoints || 0) - reward.pointsCost;

    setUsers((prev) =>
      prev.map((u) =>
        u.id === currentUser.id
          ? {
              ...u,
              greenPoints: updatedBalance,
              totalPointsRedeemed:
                (u.totalPointsRedeemed || 0) + reward.pointsCost,
            }
          : u,
      ),
    );

    setRewards((prev) =>
      prev.map((r) =>
        r.id === rewardId ? { ...r, stock: Math.max(0, r.stock - 1) } : r,
      ),
    );

    const newRedemption = {
      id: redemptionId,
      userId: currentUser.id,
      userName: currentUser.fullName,
      rewardId: reward.id,
      rewardTitle: reward.title,
      pointsCost: reward.pointsCost,
      status: "Pending Approval",
      requestedAt: nowIso,
      processedAt: null,
      authorityNote: "",
    };

    setRedemptions((prev) => [newRedemption, ...prev]);

    const txId = `TX-${Date.now()}`;
    setPointTransactions((prev) => [
      {
        id: txId,
        user_id: currentUser.id,
        userId: currentUser.id,
        transaction_type: "debit",
        type: "REDEEMED",
        points_amount: -reward.pointsCost,
        points: -reward.pointsCost,
        balance_after: updatedBalance,
        reason: `Redemption Requested: ${reward.title} (${redemptionId})`,
        referenceId: redemptionId,
        idempotency_key: `gp:debit:${redemptionId}`,
        created_at: nowIso,
        createdAt: nowIso,
      },
      ...prev,
    ]);

    createPersistentNotification({
      recipientUserId: currentUser.id,
      targetRole: "citizen",
      title: `Reward Redemption Requested (${redemptionId})`,
      message: `${reward.pointsCost} Green Points reserved for "${reward.title}". Updated balance: ${updatedBalance} points.`,
      type: "reward",
      relatedTransactionId: txId,
      idempotencyKey: `notif:redemption:${redemptionId}`,
      metadata: { link: "/citizen/rewards" },
    });

    showToast(`Redemption request ${redemptionId} submitted!`, "success");
    return { success: true, redemption: newRedemption };
  };

  const processRedemptionRequest = (
    redemptionId,
    newStatus,
    authorityNote = "",
  ) => {
    if (!currentUser || currentUser.role !== "authority") {
      return { success: false, error: "Unauthorized action." };
    }
    const target = redemptions.find((r) => r.id === redemptionId);
    if (!target)
      return { success: false, error: "Redemption request not found." };

    if (
      target.status === "Rejected" ||
      target.status === "Delivered / Issued"
    ) {
      return {
        success: false,
        error: "This redemption request has already been finalized.",
      };
    }

    const nowIso = new Date().toISOString();

    if (newStatus === "Rejected") {
      const targetUser = users.find((u) => u.id === target.userId);
      const restoredBalance =
        (targetUser?.greenPoints || 0) + target.pointsCost;

      setUsers((prev) =>
        prev.map((u) =>
          u.id === target.userId
            ? {
                ...u,
                greenPoints: restoredBalance,
                totalPointsRedeemed: Math.max(
                  0,
                  (u.totalPointsRedeemed || 0) - target.pointsCost,
                ),
              }
            : u,
        ),
      );
      setRewards((prev) =>
        prev.map((r) =>
          r.id === target.rewardId ? { ...r, stock: (r.stock || 0) + 1 } : r,
        ),
      );
      setPointTransactions((prev) => [
        {
          id: `TX-REFUND-${Date.now()}`,
          user_id: target.userId,
          userId: target.userId,
          transaction_type: "reversal",
          type: "REFUNDED",
          points_amount: target.pointsCost,
          points: target.pointsCost,
          balance_after: restoredBalance,
          reason: `Points Restored (Rejected Redemption ${target.id}): ${
            authorityNote || "Not eligible"
          }`,
          referenceId: target.id,
          idempotency_key: `gp:refund:${target.id}`,
          created_at: nowIso,
          createdAt: nowIso,
        },
        ...prev,
      ]);
    }

    setRedemptions((prev) =>
      prev.map((r) =>
        r.id === redemptionId
          ? {
              ...r,
              status: newStatus,
              processedAt: nowIso,
              authorityNote: authorityNote || r.authorityNote,
            }
          : r,
      ),
    );

    createPersistentNotification({
      recipientUserId: target.userId,
      targetRole: "citizen",
      title: `Reward Request ${target.id}: ${newStatus}`,
      message:
        newStatus === "Rejected"
          ? `Your request for "${target.rewardTitle}" was declined and ${target.pointsCost} Green Points have been restored.`
          : `Your reward "${target.rewardTitle}" status is now: ${newStatus}.`,
      type: "reward",
      idempotencyKey: `notif:redemption_status:${target.id}:${newStatus}`,
      metadata: { link: "/citizen/rewards" },
    });

    showToast(`Redemption ${redemptionId} marked as ${newStatus}.`, "success");
    return { success: true };
  };

  const saveRewardCatalogItem = (rewardData) => {
    if (!currentUser || currentUser.role !== "authority") {
      return { success: false, error: "Unauthorized action." };
    }
    if (rewardData.id) {
      setRewards((prev) =>
        prev.map((r) => (r.id === rewardData.id ? { ...r, ...rewardData } : r)),
      );
      showToast(`Reward "${rewardData.title}" updated.`, "success");
    } else {
      const newReward = {
        ...rewardData,
        id: `REW-0${rewards.length + 1}`,
        available: true,
        badgeIcon: rewardData.badgeIcon || "Award",
      };
      setRewards((prev) => [...prev, newReward]);
      showToast(`New reward "${newReward.title}" added to catalog.`, "success");
    }
    return { success: true };
  };

  const completeSegregationActivity = () => {
    if (!currentUser) return { success: false, error: "Please log in first." };
    const refId = `SEG-ACTIVITY-${currentUser.id}`;
    const result = awardGreenPointsOnce({
      userId: currentUser.id,
      points: 5,
      reason:
        "Completed Approved Household Two-Bin Waste Segregation Quiz & Pledge",
      referenceId: refId,
    });
    if (!result.awarded) {
      showToast(
        "You have already claimed your +5 Green Points for the Household Segregation Activity.",
        "info",
      );
      return {
        success: false,
        error: "Points already claimed for this activity.",
      };
    }
    showToast(
      "+5 Green Points awarded for completing the Waste Segregation Activity!",
      "success",
    );
    return { success: true };
  };

  const registerForActivity = (activityId) => {
    if (!currentUser)
      return {
        success: false,
        error: "Please log in to register for a drive.",
      };
    const act = activities.find((a) => a.id === activityId);
    if (!act) return { success: false, error: "Event not found." };
    if (act.participants.includes(currentUser.id)) {
      return {
        success: false,
        error: "You are already registered for this event.",
      };
    }
    if (
      act.participationLimit &&
      act.participants.length >= act.participationLimit
    ) {
      return {
        success: false,
        error: "Participation limit reached for this event.",
      };
    }

    setActivities((prev) =>
      prev.map((a) =>
        a.id === activityId
          ? { ...a, participants: [...a.participants, currentUser.id] }
          : a,
      ),
    );
    showToast(
      `Registered for "${act.title}"! Points are awarded after attendance confirmation.`,
      "success",
    );
    return { success: true };
  };

  const cancelActivityRegistration = (activityId) => {
    if (!currentUser) return { success: false, error: "Not logged in." };
    const act = activities.find((a) => a.id === activityId);
    if (!act) return { success: false, error: "Event not found." };
    if (act.confirmedAttendees.includes(currentUser.id)) {
      return {
        success: false,
        error: "Attendance is already confirmed; cannot cancel registration.",
      };
    }
    setActivities((prev) =>
      prev.map((a) =>
        a.id === activityId
          ? {
              ...a,
              participants: a.participants.filter(
                (id) => id !== currentUser.id,
              ),
            }
          : a,
      ),
    );
    showToast("Registration cancelled.", "info");
    return { success: true };
  };

  const createCleanlinessActivity = (payload) => {
    if (!currentUser || currentUser.role !== "authority") {
      return { success: false, error: "Unauthorized action." };
    }
    const newAct = {
      id: `ACT-2026-0${activities.length + 1}`,
      title: payload.title,
      description: payload.description,
      state_name: payload.state_name || "",
      district_name: payload.district_name || "",
      city_or_village: payload.city_or_village || "",
      date: payload.date,
      time: payload.time,
      location: payload.location,
      instructions:
        payload.instructions ||
        "Bring reusable water bottles. Gloves provided.",
      participationLimit: Number(payload.participationLimit) || 50,
      pointsAwarded: Number(payload.pointsAwarded) || 20,
      status: "Open for Registration",
      participants: [],
      confirmedAttendees: [],
    };
    setActivities((prev) => [newAct, ...prev]);
    showToast(`Cleanliness drive "${newAct.title}" scheduled!`, "success");
    return { success: true, activity: newAct };
  };

  const confirmActivityAttendance = (activityId, participantUserId) => {
    if (!currentUser || currentUser.role !== "authority") {
      return { success: false, error: "Unauthorized action." };
    }
    const act = activities.find((a) => a.id === activityId);
    if (!act) return { success: false, error: "Activity not found." };

    if (act.confirmedAttendees.includes(participantUserId)) {
      return {
        success: false,
        error: "Attendance already confirmed for this citizen.",
      };
    }

    awardGreenPointsOnce({
      userId: participantUserId,
      points: act.pointsAwarded || 20,
      reason: `Confirmed Attendance at "${act.title}"`,
      referenceId: `${act.id}-${participantUserId}`,
    });

    setActivities((prev) =>
      prev.map((a) =>
        a.id === activityId
          ? {
              ...a,
              confirmedAttendees: [...a.confirmedAttendees, participantUserId],
            }
          : a,
      ),
    );

    showToast(
      "Citizen attendance confirmed & Green Points credited!",
      "success",
    );
    return { success: true };
  };

  const resetDemoData = () => {
    Object.values(STORAGE_KEYS).forEach((k) => localStorage.removeItem(k));
    setUsers(INITIAL_USERS.map(normalizeUserProfile));
    setWorkerRegistrations(
      INITIAL_WORKER_REGISTRATIONS.map(normalizeWorkerRegistrationRecord),
    );
    setAllComplaintsState(INITIAL_COMPLAINTS.map(normalizeComplaintRecord));
    setComplaintHistory(buildInitialHistoryFromComplaints(INITIAL_COMPLAINTS));
    setTasks(INITIAL_TASKS);
    setSchedules(INITIAL_SCHEDULES);
    setRewards(INITIAL_REWARDS);
    setRedemptions(INITIAL_REDEMPTIONS);
    setPointTransactions(INITIAL_POINT_TRANSACTIONS);
    setActivities(INITIAL_ACTIVITIES);
    setNotifications(INITIAL_NOTIFICATIONS);
    setSlaTargetHours(48);
    setSelectedLocationState(null);
    showToast("Demo data reset to initial state.", "info");
  };

  return (
    <AppContext.Provider
      value={{
        isFirebaseConfigured,
        isSupabaseConfigured,
        authLoading,
        users,
        workerRegistrations,
        workerRegistrationRequests: workerRegistrations,
        approvedWorkersWithAvailability,
        computeWorkerAvailability,
        currentUser,
        complaints,
        allComplaints: allComplaintsState,
        publicAggregateStats,
        getAuthorizedComplaintById,
        getComplaintHistoryForViewer,
        tasks,
        schedules,
        rewards,
        redemptions,
        pointTransactions,
        activities,
        notifications,
        myNotifications,
        unreadNotificationCount,
        slaTargetHours,
        setSlaTargetHours,
        selectedLocation,
        setSelectedLocation,
        clearSelectedLocation,
        isLocationModalOpen,
        setIsLocationModalOpen,
        matchesLocationFilter,
        sanitationTips: SANITATION_TIPS,
        toast,
        showToast,
        popupAlert,
        dismissPopupAlert,
        triggerMobilePopupAlert,
        isComplaintOverdue,
        login,
        quickDemoLogin,
        registerCitizen,
        registerWorker,
        adminCreateWorker,
        reviewWorkerRegistration,
        manageWorkerAccount,
        sendWorkerPasswordReset,
        toggleWorkerDutyStatus,
        workerUpdateTaskProgress,
        requestPasswordReset,
        logout,
        updateProfile,
        submitComplaint,
        uploadEvidencePhoto,
        updateComplaintLocationReview,
        resubmitRejectedComplaint,
        findSimilarComplaints,
        updateComplaintStatus,
        assignCleaningTask,
        cancelCleaningTask,
        updateCleaningTask,
        awardGreenPointsOnce,
        saveSchedule,
        toggleScheduleActive,
        deleteSchedule,
        requestRewardRedemption,
        processRedemptionRequest,
        saveRewardCatalogItem,
        completeSegregationActivity,
        registerForActivity,
        cancelActivityRegistration,
        createCleanlinessActivity,
        confirmActivityAttendance,
        markNotificationRead,
        markAllNotificationsRead,
        clearReadNotifications,
        resetDemoData,
      }}
    >
      {children}
    </AppContext.Provider>
  );
}

export const useApp = () => useContext(AppContext);
