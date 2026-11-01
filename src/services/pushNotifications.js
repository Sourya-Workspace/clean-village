/**
 * CleanVillage - Web Push, Service Worker & Sound/Vibration Notification Service
 * ============================================================================
 * Feature 2 (Part 4) & Feature 6 (Part 8):
 * - Registers `/sw.js` safely without interfering with existing service workers
 *   or Supabase authentication requests.
 * - Manages Web Push subscriptions (`PushManager`) and persists them in
 *   `public.push_subscriptions` under the authenticated user's `user_id`.
 * - Requests `Notification.requestPermission()` ONLY on explicit user action.
 * - Plays a non-intrusive notification chime via Web Audio API (when permitted
 *   by browser autoplay policies) and triggers `navigator.vibrate` where supported.
 */

import { supabase, isSupabaseConfigured } from './supabase';

const vapidPublicKey = (import.meta.env.VITE_VAPID_PUBLIC_KEY || '').trim();
const PUSH_PREFS_STORAGE_KEY = 'cv_push_notification_settings_v1';

let swRegistrationPromise = null;
const deliveredNotificationKeys = new Set();

function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

export function getPushSupportStatus() {
  if (typeof window === 'undefined') {
    return {
      supported: false,
      permission: 'default',
      pushManagerSupported: false,
      vapidConfigured: false,
    };
  }
  const notificationSupported = 'Notification' in window;
  const swSupported = 'serviceWorker' in navigator;
  const pushManagerSupported = swSupported && 'PushManager' in window;

  return {
    supported: notificationSupported && swSupported,
    permission: notificationSupported ? Notification.permission : 'unsupported',
    pushManagerSupported,
    vapidConfigured: Boolean(vapidPublicKey),
  };
}

export function loadLocalPushPreferences(userId) {
  try {
    const raw = localStorage.getItem(`${PUSH_PREFS_STORAGE_KEY}_${userId || 'default'}`);
    if (!raw) {
      return {
        pushEnabled: false,
        soundEnabled: true,
        vibrationEnabled: true,
        popupEnabled: true,
      };
    }
    return {
      pushEnabled: false,
      soundEnabled: true,
      vibrationEnabled: true,
      popupEnabled: true,
      ...JSON.parse(raw),
    };
  } catch {
    return {
      pushEnabled: false,
      soundEnabled: true,
      vibrationEnabled: true,
      popupEnabled: true,
    };
  }
}

export function saveLocalPushPreferences(userId, prefs) {
  try {
    localStorage.setItem(
      `${PUSH_PREFS_STORAGE_KEY}_${userId || 'default'}`,
      JSON.stringify(prefs)
    );
  } catch {
    // Ignore storage quota errors
  }
}

export async function ensureServiceWorkerRegistered() {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) {
    return null;
  }
  if (swRegistrationPromise) {
    return swRegistrationPromise;
  }

  swRegistrationPromise = (async () => {
    try {
      const existing = await navigator.serviceWorker.getRegistration('/');
      if (existing) {
        return existing;
      }
      const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
      return reg;
    } catch {
      return null;
    }
  })();

  return swRegistrationPromise;
}

/**
 * Explicitly called ONLY when the user clicks "Enable Push Notifications".
 */
export async function enableUserPushNotifications(userId) {
  const support = getPushSupportStatus();
  if (!support.supported) {
    return {
      success: false,
      permission: 'unsupported',
      error: 'Browser notifications and service workers are not supported on this device/browser.',
    };
  }

  const permission = await Notification.requestPermission();
  if (permission !== 'granted') {
    return {
      success: false,
      permission,
      error:
        permission === 'denied'
          ? 'Notification permission is blocked in your browser settings. Please allow notifications for this site and try again.'
          : 'Notification permission was dismissed.',
    };
  }

  const reg = await ensureServiceWorkerRegistered();
  let subscriptionRecord = null;

  if (reg && support.pushManagerSupported && vapidPublicKey) {
    try {
      let sub = await reg.pushManager.getSubscription();
      if (!sub) {
        sub = await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(vapidPublicKey),
        });
      }
      const subJson = sub.toJSON();
      if (isSupabaseConfigured && userId && subJson?.endpoint && subJson?.keys?.p256dh) {
        await supabase.from('push_subscriptions').insert(
          {
            user_id: userId,
            endpoint: subJson.endpoint,
            p256dh: subJson.keys.p256dh,
            auth: subJson.keys.auth,
            user_agent: navigator.userAgent || '',
            enabled: true,
            updated_at: new Date().toISOString(),
          },
          { upsert: true }
        );
      }
      subscriptionRecord = subJson;
    } catch {
      // Fallback to Service Worker local notifications if VAPID subscription fails
    }
  }

  const updatedPrefs = {
    ...loadLocalPushPreferences(userId),
    pushEnabled: true,
  };
  saveLocalPushPreferences(userId, updatedPrefs);

  return {
    success: true,
    permission: 'granted',
    subscription: subscriptionRecord,
    prefs: updatedPrefs,
  };
}

export async function disableUserPushNotifications(userId) {
  try {
    const reg = await ensureServiceWorkerRegistered();
    if (reg && 'pushManager' in reg) {
      const sub = await reg.pushManager.getSubscription();
      if (sub) {
        const endpoint = sub.endpoint;
        await sub.unsubscribe().catch(() => {});
        if (isSupabaseConfigured && userId && endpoint) {
          await supabase
            .from('push_subscriptions')
            .update({ enabled: false, updated_at: new Date().toISOString() })
            .eq('user_id', userId)
            .eq('endpoint', endpoint);
        }
      }
    }
  } catch {
    // Ignore unsubscribe errors
  }

  const updatedPrefs = {
    ...loadLocalPushPreferences(userId),
    pushEnabled: false,
  };
  saveLocalPushPreferences(userId, updatedPrefs);
  return { success: true, prefs: updatedPrefs };
}

/**
 * Plays a gentle two-tone chime when permitted by browser autoplay rules.
 */
export function playNotificationChime() {
  if (typeof window === 'undefined') return;
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtx) return;

  try {
    const ctx = new AudioCtx();
    if (ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = 'sine';
    osc.frequency.setValueAtTime(587.33, now); // D5
    osc.frequency.setValueAtTime(880, now + 0.11); // A5

    gain.gain.setValueAtTime(0.001, now);
    gain.gain.exponentialRampToValueAtTime(0.14, now + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.34);

    osc.connect(gain);
    gain.connect(ctx.destination);

    osc.start(now);
    osc.stop(now + 0.35);
    setTimeout(() => {
      ctx.close().catch(() => {});
    }, 500);
  } catch {
    // Respect browser autoplay restrictions silently
  }
}

export function triggerDeviceVibration() {
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate([160, 70, 160]);
    }
  } catch {
    // Ignore if vibration is unsupported
  }
}

/**
 * Delivers a browser/OS push notification via the registered Service Worker
 * (and dispatches to server-side Web Push Edge Function when configured),
 * deduplicating by `dedupeKey`.
 */
export async function deliverAppNotification({
  userId,
  recipientUserId,
  title,
  message,
  type = 'system',
  complaintId = null,
  taskId = null,
  link = '/',
  dedupeKey = null,
}) {
  const key = dedupeKey || `${recipientUserId || userId}:${type}:${complaintId || ''}:${title}:${message}`;
  if (deliveredNotificationKeys.has(key)) {
    return false;
  }
  deliveredNotificationKeys.add(key);

  // If recipient is a remote user and Supabase is configured, invoke server-side Web Push Edge Function
  if (isSupabaseConfigured && recipientUserId && recipientUserId !== userId) {
    supabase.functions
      .invoke('send-web-push', {
        body: {
          recipientUserId,
          title,
          message,
          type,
          complaintId,
          taskId,
          url: link,
          tag: key,
        },
      })
      .catch(() => {});
    return true;
  }

  const prefs = loadLocalPushPreferences(userId);
  if (prefs.soundEnabled) {
    playNotificationChime();
  }
  if (prefs.vibrationEnabled) {
    triggerDeviceVibration();
  }

  if (
    prefs.pushEnabled &&
    typeof window !== 'undefined' &&
    'Notification' in window &&
    Notification.permission === 'granted'
  ) {
    try {
      const reg = await ensureServiceWorkerRegistered();
      if (reg && typeof reg.showNotification === 'function') {
        await reg.showNotification(title, {
          body: message,
          icon: '/icon-192.svg',
          badge: '/icon-192.svg',
          tag: key,
          renotify: false,
          vibrate: prefs.vibrationEnabled ? [160, 70, 160] : undefined,
          data: {
            url: link,
            complaintId,
            taskId,
            type,
            timestamp: new Date().toISOString(),
          },
        });
      } else {
        const n = new Notification(title, {
          body: message,
          icon: '/icon-192.svg',
          tag: key,
        });
        n.onclick = () => {
          window.focus();
          window.location.href = link;
        };
      }
    } catch {
      // Ignore notification error
    }
  }

  return true;
}
