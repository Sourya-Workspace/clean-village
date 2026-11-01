import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Leaf,
  X,
  ExternalLink,
  Download,
  Smartphone,
  Share,
} from 'lucide-react';
import { useApp } from '../context/AppContext';

/**
 * MobilePushPopupBanner & PwaInstallBanner
 * ============================================================================
 * Feature 2 (Part 4.3): Displays rich mobile-app-style popup notifications
 * (similar to Amazon, Myntra, Twitter) with app icon, title, message,
 * complaint/task metadata, timestamp, and deep-link click action.
 *
 * Feature 6 (Part 8.2): Provides non-intrusive PWA installation support for
 * Android/Desktop (`beforeinstallprompt`) and iOS Safari (`Add to Home Screen`).
 */
export default function MobilePushPopupBanner() {
  const { popupAlert, dismissPopupAlert, markNotificationRead } = useApp();
  const navigate = useNavigate();

  const [deferredInstallPrompt, setDeferredInstallPrompt] = useState(null);
  const [isIosSafariInstallable, setIsIosSafariInstallable] = useState(false);
  const [showIosGuide, setShowIosGuide] = useState(false);
  const [installBannerDismissed, setInstallBannerDismissed] = useState(() => {
    try {
      return sessionStorage.getItem('cv_pwa_banner_dismissed_v1') === 'true';
    } catch {
      return false;
    }
  });

  useEffect(() => {
    const isStandalone =
      window.matchMedia?.('(display-mode: standalone)')?.matches ||
      window.navigator?.standalone === true;

    if (isStandalone) return;

    const handleBeforeInstallPrompt = (e) => {
      e.preventDefault();
      setDeferredInstallPrompt(e);
    };

    window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt);

    const ua = window.navigator.userAgent || '';
    const isIos = /iPad|iPhone|iPod/.test(ua) && !window.MSStream;
    const isSafari = /Safari/.test(ua) && !/CriOS|FxiOS|OPiOS|EdgiOS/.test(ua);
    if (isIos && isSafari && !isStandalone) {
      setIsIosSafariInstallable(true);
    }

    return () => {
      window.removeEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
    };
  }, []);

  // Listen for Service Worker notification click deep-links
  useEffect(() => {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
    const handleSwMessage = (event) => {
      if (event.data?.type === 'NOTIFICATION_CLICK_NAVIGATE' && event.data?.url) {
        navigate(event.data.url);
      }
    };
    navigator.serviceWorker.addEventListener('message', handleSwMessage);
    return () => navigator.serviceWorker.removeEventListener('message', handleSwMessage);
  }, [navigate]);

  const handleInstallClick = async () => {
    if (deferredInstallPrompt) {
      deferredInstallPrompt.prompt();
      const { outcome } = await deferredInstallPrompt.userChoice;
      if (outcome === 'accepted') {
        setDeferredInstallPrompt(null);
      }
    } else if (isIosSafariInstallable) {
      setShowIosGuide((prev) => !prev);
    }
  };

  const handleDismissInstall = () => {
    setInstallBannerDismissed(true);
    setShowIosGuide(false);
    try {
      sessionStorage.setItem('cv_pwa_banner_dismissed_v1', 'true');
    } catch {
      // Ignore storage error
    }
  };

  const handleOpenPopupTarget = () => {
    if (!popupAlert) return;
    if (popupAlert.notificationId) {
      markNotificationRead(popupAlert.notificationId);
    }
    const targetUrl = popupAlert.link || '/';
    dismissPopupAlert();
    navigate(targetUrl);
  };

  return (
    <>
      {/* Mobile-Style Push Notification Popup Card (Top-Right / Top-Center on mobile) */}
      {popupAlert && (
        <div
          role="alert"
          className="fixed top-4 left-3 right-3 sm:left-auto sm:right-5 z-50 sm:w-[390px] bg-white/95 backdrop-blur-md rounded-2xl border-2 border-emerald-400 shadow-2xl overflow-hidden transition-all animate-bounce-once"
        >
          <div className="village-canopy-bg px-3.5 py-2 text-white flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <div className="w-6 h-6 rounded-lg bg-emerald-500 flex items-center justify-center shrink-0">
                <Leaf className="w-3.5 h-3.5 text-white" />
              </div>
              <span className="text-[11px] font-extrabold tracking-wide uppercase truncate">
                CleanVillage • Live Notification
              </span>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <span className="text-[10px] text-emerald-200">
                {popupAlert.timestamp
                  ? new Date(popupAlert.timestamp).toLocaleTimeString([], {
                      hour: '2-digit',
                      minute: '2-digit',
                    })
                  : 'Just now'}
              </span>
              <button
                type="button"
                onClick={dismissPopupAlert}
                className="p-0.5 rounded-lg hover:bg-white/20 text-white"
                aria-label="Dismiss notification popup"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          <div className="p-3.5 space-y-2.5">
            <div className="flex items-center gap-1.5 flex-wrap">
              {popupAlert.complaintId && (
                <span className="font-mono text-[10px] font-extrabold px-2 py-0.5 rounded bg-emerald-100 text-forest-900">
                  Complaint: {popupAlert.complaintId}
                </span>
              )}
              {popupAlert.taskId && (
                <span className="font-mono text-[10px] font-extrabold px-2 py-0.5 rounded bg-indigo-100 text-indigo-900">
                  Task: {popupAlert.taskId}
                </span>
              )}
              {popupAlert.priority && (
                <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-amber-100 text-amber-900">
                  Priority: {popupAlert.priority}
                </span>
              )}
            </div>

            <div>
              <h4 className="text-xs sm:text-sm font-extrabold text-slate-900">
                {popupAlert.title}
              </h4>
              <p className="text-xs text-slate-600 mt-0.5 leading-relaxed line-clamp-3">
                {popupAlert.message}
              </p>
            </div>

            <div className="flex items-center justify-end gap-2 pt-1 border-t border-slate-100">
              <button
                type="button"
                onClick={dismissPopupAlert}
                className="px-3 py-1.5 rounded-xl text-[11px] font-bold text-slate-500 hover:bg-slate-100"
              >
                Dismiss
              </button>
              <button
                type="button"
                onClick={handleOpenPopupTarget}
                className="inline-flex items-center gap-1 px-3.5 py-1.5 rounded-xl text-[11px] font-extrabold bg-forest-800 hover:bg-forest-900 text-white shadow-sm"
              >
                <span>{popupAlert.actionLabel || 'Open Details'}</span>
                <ExternalLink className="w-3 h-3" />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Non-Intrusive PWA Install Pill (Android / Desktop / iPhone Safari) */}
      {!installBannerDismissed && (deferredInstallPrompt || isIosSafariInstallable) && (
        <div className="fixed bottom-4 left-3 right-3 sm:left-5 sm:right-auto z-40 sm:max-w-sm bg-white rounded-2xl border border-emerald-200 shadow-xl p-3.5 space-y-2">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-forest-800 to-emerald-600 text-white flex items-center justify-center shrink-0">
                <Smartphone className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <p className="text-xs font-extrabold text-slate-900 truncate">
                  Install CleanVillage App
                </p>
                <p className="text-[11px] text-slate-500 truncate">
                  Fast home-screen access, camera geotagging &amp; push alerts
                </p>
              </div>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={handleInstallClick}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl text-xs font-extrabold bg-forest-800 hover:bg-forest-900 text-white"
              >
                <Download className="w-3.5 h-3.5" />
                <span>{deferredInstallPrompt ? 'Install' : 'How to Install'}</span>
              </button>
              <button
                type="button"
                onClick={handleDismissInstall}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700"
                aria-label="Close install banner"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          {showIosGuide && isIosSafariInstallable && (
            <div className="p-2.5 rounded-xl bg-emerald-50 border border-emerald-200 text-[11px] text-forest-900 flex items-start gap-2">
              <Share className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
              <span>
                On iPhone/iPad Safari: tap the <strong>Share</strong> button at the bottom of Safari and choose{' '}
                <strong>&quot;Add to Home Screen&quot;</strong> to install CleanVillage and enable web app push notifications.
              </span>
            </div>
          )}
        </div>
      )}
    </>
  );
}
