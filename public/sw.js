/**
 * CleanVillage - Service Worker (PWA & Web Push Notifications)
 * ============================================================================
 * Security & Safety Rules:
 * 1. Never caches Supabase `/auth/`, `/rest/`, `/storage/`, `/functions/`, or
 *    `/realtime/` requests so authentication tokens and private user records
 *    are never cached in browser storage.
 * 2. Handles Web Push (`push`) and OS notification clicks (`notificationclick`)
 *    to deep-link directly to the relevant complaint, task, or dashboard page.
 */

const CACHE_NAME = 'cleanvillage-shell-v1';
const STATIC_ASSETS = ['/', '/index.html', '/manifest.webmanifest', '/icon-192.svg', '/icon-512.svg'];

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(STATIC_ASSETS).catch(() => {}))
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);

  // Never intercept or cache Supabase API, Auth, Storage, Functions, or cross-origin API calls
  if (
    url.origin !== self.location.origin ||
    url.pathname.includes('/rest/v1') ||
    url.pathname.includes('/auth/v1') ||
    url.pathname.includes('/storage/v1') ||
    url.pathname.includes('/functions/v1') ||
    url.pathname.includes('/realtime/v1')
  ) {
    return;
  }

  // Network-first for HTML navigation so live updates are always served
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request).catch(() => caches.match('/index.html'))
    );
  }
});

self.addEventListener('push', (event) => {
  let payload = {
    title: 'CleanVillage Alert',
    body: 'You have a new update in CleanVillage.',
    url: '/',
    tag: `cv-push-${Date.now()}`,
  };

  if (event.data) {
    try {
      const parsed = event.data.json();
      payload = {
        ...payload,
        ...parsed,
        body: parsed.body || parsed.message || payload.body,
      };
    } catch {
      payload.body = event.data.text() || payload.body;
    }
  }

  const options = {
    body: payload.body,
    icon: '/icon-192.svg',
    badge: '/icon-192.svg',
    tag: payload.tag || `cv-${payload.complaintId || payload.taskId || Date.now()}`,
    renotify: false,
    vibrate: [160, 70, 160],
    data: {
      url: payload.url || '/',
      complaintId: payload.complaintId || null,
      taskId: payload.taskId || null,
      timestamp: payload.timestamp || new Date().toISOString(),
    },
    actions: [
      {
        action: 'open',
        title: 'Open in CleanVillage',
      },
    ],
  };

  event.waitUntil(self.registration.showNotification(payload.title, options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl = event.notification?.data?.url || '/';

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windowClients) => {
      for (const client of windowClients) {
        if (client.url.includes(self.location.origin) && 'focus' in client) {
          client.focus();
          client.postMessage({
            type: 'NOTIFICATION_CLICK_NAVIGATE',
            url: targetUrl,
          });
          return;
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
      return null;
    })
  );
});
