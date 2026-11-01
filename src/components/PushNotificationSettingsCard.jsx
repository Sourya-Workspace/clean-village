import React, { useState, useEffect } from 'react';
import {
  Bell,
  Volume2,
  Smartphone,
  CheckCircle2,
  AlertTriangle,
  ShieldCheck,
} from 'lucide-react';
import {
  getPushSupportStatus,
  loadLocalPushPreferences,
  saveLocalPushPreferences,
  enableUserPushNotifications,
  disableUserPushNotifications,
  playNotificationChime,
} from '../services/pushNotifications';

/**
 * PushNotificationSettingsCard
 * ============================================================================
 * Feature 2 (Part 4.2): User Profile Push Notification Settings
 * - Requests browser notification permission ONLY when the user explicitly
 *   clicks "Enable Push Notifications".
 * - Shows clear permission status (Granted, Blocked/Denied, Not Yet Requested,
 *   or Unsupported).
 * - Allows toggling Web Push, Mobile-Style Popup Banners, Chime Sound, and
 *   Vibration alerts.
 */
export default function PushNotificationSettingsCard({
  userId,
  notificationPrefs = {},
  onUpdateCategoryPrefs,
}) {
  const [support, setSupport] = useState(() => getPushSupportStatus());
  const [localPrefs, setLocalPrefs] = useState(() => loadLocalPushPreferences(userId));
  const [statusMessage, setStatusMessage] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setSupport(getPushSupportStatus());
    setLocalPrefs(loadLocalPushPreferences(userId));
  }, [userId]);

  const handleEnablePush = async () => {
    setBusy(true);
    setErrorMessage('');
    setStatusMessage('');
    try {
      const res = await enableUserPushNotifications(userId);
      setSupport(getPushSupportStatus());
      if (!res.success) {
        setErrorMessage(res.error || 'Could not enable push notifications.');
        return;
      }
      setLocalPrefs(res.prefs);
      setStatusMessage(
        'Push notifications are now enabled! You will receive mobile-style alerts for complaint, reward, and task updates.'
      );
      if (res.prefs.soundEnabled) {
        playNotificationChime();
      }
    } finally {
      setBusy(false);
    }
  };

  const handleDisablePush = async () => {
    setBusy(true);
    setErrorMessage('');
    setStatusMessage('');
    try {
      const res = await disableUserPushNotifications(userId);
      setLocalPrefs(res.prefs);
      setStatusMessage('Push notifications have been disabled for this browser.');
    } finally {
      setBusy(false);
    }
  };

  const handleToggleLocalSetting = (key) => {
    const next = {
      ...localPrefs,
      [key]: !localPrefs[key],
    };
    setLocalPrefs(next);
    saveLocalPushPreferences(userId, next);
    if (key === 'soundEnabled' && next.soundEnabled) {
      playNotificationChime();
    }
  };

  const handleToggleCategoryPref = (key) => {
    if (typeof onUpdateCategoryPrefs !== 'function') return;
    const currentVal = notificationPrefs?.[key] ?? true;
    onUpdateCategoryPrefs({
      ...notificationPrefs,
      [key]: !currentVal,
    });
  };

  const permissionBadge = () => {
    if (!support.supported) {
      return (
        <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-slate-100 text-slate-700">
          Browser Push Unsupported (In-App Popups Active)
        </span>
      );
    }
    if (support.permission === 'granted' && localPrefs.pushEnabled) {
      return (
        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-extrabold bg-emerald-100 text-forest-900 border border-emerald-300">
          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
          Permission Granted • Push Active
        </span>
      );
    }
    if (support.permission === 'denied') {
      return (
        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-extrabold bg-red-100 text-red-800 border border-red-300">
          <AlertTriangle className="w-3.5 h-3.5 text-red-600" />
          Permission Blocked in Browser Settings
        </span>
      );
    }
    return (
      <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-amber-100 text-amber-900 border border-amber-300">
        Permission: {support.permission === 'granted' ? 'Granted (Paused)' : 'Not Yet Enabled'}
      </span>
    );
  };

  return (
    <div className="bg-white rounded-2xl border border-emerald-100 p-6 shadow-sm space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-3 border-b border-slate-100">
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-xl bg-emerald-100 text-forest-800 flex items-center justify-center shrink-0">
            <Bell className="w-5 h-5" />
          </div>
          <div>
            <h3 className="text-sm sm:text-base font-extrabold text-slate-900">
              Mobile-Style Push Notifications &amp; Sound Settings
            </h3>
            <p className="text-xs text-slate-500">
              Receive instant popup, sound, and Web Push alerts on supported Android, iPhone (installed PWA), and desktop browsers.
            </p>
          </div>
        </div>
        {permissionBadge()}
      </div>

      {statusMessage && (
        <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-forest-900 font-semibold">
          {statusMessage}
        </div>
      )}

      {errorMessage && (
        <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700 font-semibold">
          {errorMessage}
        </div>
      )}

      {/* Primary Enable / Disable Push Controls */}
      <div className="flex flex-wrap items-center justify-between gap-3 p-4 rounded-2xl bg-emerald-50/60 border border-emerald-200">
        <div className="space-y-0.5 max-w-md">
          <p className="text-xs font-extrabold text-forest-900 flex items-center gap-1.5">
            <ShieldCheck className="w-4 h-4 text-emerald-700" />
            Browser &amp; Device Push Notifications
          </p>
          <p className="text-[11px] text-slate-600">
            Browser permission is requested only when you click &quot;Enable Push Notifications&quot;. Your subscription is stored privately under your account.
          </p>
        </div>

        <div className="flex items-center gap-2">
          {localPrefs.pushEnabled && support.permission === 'granted' ? (
            <button
              type="button"
              disabled={busy}
              onClick={handleDisablePush}
              className="px-4 py-2 rounded-xl text-xs font-bold bg-red-50 hover:bg-red-100 text-red-700 border border-red-200 transition"
            >
              {busy ? 'Updating...' : 'Disable Push Notifications'}
            </button>
          ) : (
            <button
              type="button"
              disabled={busy}
              onClick={handleEnablePush}
              className="px-4 py-2.5 rounded-xl text-xs font-extrabold bg-forest-800 hover:bg-forest-900 text-white shadow-sm transition"
            >
              {busy ? 'Requesting Permission...' : 'Enable Push Notifications'}
            </button>
          )}
        </div>
      </div>

      {/* Sound, Vibration & Popup Toggles */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <label className="flex items-center justify-between gap-2 p-3 rounded-xl border border-slate-200 text-xs cursor-pointer hover:bg-slate-50">
          <span className="flex items-center gap-2 font-semibold text-slate-800">
            <Volume2 className="w-4 h-4 text-emerald-700" />
            Notification Sound
          </span>
          <input
            type="checkbox"
            checked={Boolean(localPrefs.soundEnabled)}
            onChange={() => handleToggleLocalSetting('soundEnabled')}
            className="rounded text-forest-800"
          />
        </label>

        <label className="flex items-center justify-between gap-2 p-3 rounded-xl border border-slate-200 text-xs cursor-pointer hover:bg-slate-50">
          <span className="flex items-center gap-2 font-semibold text-slate-800">
            <Smartphone className="w-4 h-4 text-emerald-700" />
            Device Vibration
          </span>
          <input
            type="checkbox"
            checked={Boolean(localPrefs.vibrationEnabled)}
            onChange={() => handleToggleLocalSetting('vibrationEnabled')}
            className="rounded text-forest-800"
          />
        </label>

        <label className="flex items-center justify-between gap-2 p-3 rounded-xl border border-slate-200 text-xs cursor-pointer hover:bg-slate-50">
          <span className="flex items-center gap-2 font-semibold text-slate-800">
            <Bell className="w-4 h-4 text-emerald-700" />
            Mobile Popup Cards
          </span>
          <input
            type="checkbox"
            checked={Boolean(localPrefs.popupEnabled)}
            onChange={() => handleToggleLocalSetting('popupEnabled')}
            className="rounded text-forest-800"
          />
        </label>
      </div>

      {typeof onUpdateCategoryPrefs === 'function' && (
        <div className="pt-2 border-t border-slate-100 space-y-2">
          <p className="text-[11px] font-bold uppercase text-slate-500">
            Event Category Preferences
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
            {[
              { key: 'complaintUpdates', label: 'Complaint Status & Verification Alerts' },
              { key: 'rewardAlerts', label: 'Green Points & Reward Notifications' },
              { key: 'collectionReminders', label: 'Waste Collection & Task Reminders' },
              { key: 'cleanlinessDrives', label: 'Community Cleanliness Drives' },
            ].map((item) => (
              <label
                key={item.key}
                className="flex items-center gap-2 text-slate-700 cursor-pointer"
              >
                <input
                  type="checkbox"
                  checked={notificationPrefs?.[item.key] ?? true}
                  onChange={() => handleToggleCategoryPref(item.key)}
                  className="rounded text-forest-800"
                />
                <span>{item.label}</span>
              </label>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
