import { createOfflineSession } from '/utils/offline-session.ts';
import { assetUrl } from '/utils/asset-url.ts';
import { auth } from '/api.js';
import { routerState } from './state.ts';
import { accountDocument } from './account-document.ts';
import { syncPreferencesOnce, startSessionPolling, initPushAndReport } from './session-sync.ts';
import { init as initReminders } from '/reminders.ts';
import { rebuildNavigation, refreshCurrentRoute } from './ports.ts';
import { t } from '/i18n.js';

/**
 * Navigiert zu einem Pfad und rendert die entsprechende Seite. Die Funktion
 * selbst steht in utils/router-navigate.ts (#1657), damit Tests sie importieren
 * koennen; hier bekommt sie den Zustand und die echten Abhaengigkeiten. Die
 * Namen sind der Vertrag (NAVIGATE_DEPS): fehlt einer, wirft createNavigate()
 * schon beim Laden.
 */
// Kaltstart ohne Verbindung aus dem Abzug der letzten Sitzung (#2293,
// utils/offline-session.ts): der Hinweisstreifen sagt es, und sobald der
// Server antwortet, startet die Sitzung wie jede andere und die Seite holt
// ihren frischen Stand. Eine 401 dabei meldet api.js als `auth:expired`.
export const offlineSession = createOfflineSession({
  window,
  document,
  verify: () => auth.me(),
  onChange: () => refreshOfflineBanner(),
  onVerified: async (result) => {
    // The stored state may be another account's than the session the server now confirms.
    if (!accountDocument.claim(result.user, location.pathname)) return;
    routerState.currentUser = result.user;
    routerState._preferencesLoaded = false;
    await syncPreferencesOnce();
    if (!routerState.currentUser) return;
    startSessionPolling();
    if (!['split_guest', 'display'].includes(routerState.currentUser.access_scope)) {
      loadReminderStyles();
      initReminders();
      initPushAndReport();
    }
    rebuildNavigation();
    refreshCurrentRoute();
  },
});

export function loadReminderStyles() {
  const href = assetUrl('/styles/reminders.css');
  if (document.querySelector(`link[href="${href}"]`)) return;
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = href;
  document.head.appendChild(link);
}

/**
 * Der Streifen steht, solange das Geraet offline ist ODER die App aus dem
 * Abzug der letzten Sitzung gestartet ist (#2293). Im zweiten Fall meldet
 * `navigator.onLine` oft "online" (Mobilnetz da, Heimserver nicht erreichbar),
 * und der Streifen sagt dann, was wirklich gilt: gespeicherter Stand.
 */
function refreshOfflineBanner() {
  const banner = document.getElementById('offline-banner');
  if (!banner) return;
  const i18nSpan = banner.querySelector('[data-i18n]');
  const fromSnapshot = offlineSession.isActive();
  const show = !navigator.onLine || fromSnapshot;
  banner.hidden = !show;
  if (i18nSpan) i18nSpan.textContent = t(fromSnapshot ? 'offline.snapshot' : 'offline.banner');
  document.documentElement.style.setProperty(
    '--offline-banner-height', show ? `${banner.offsetHeight || 40}px` : '0px'
  );
}

export function initOfflineBanner() {
  window.addEventListener('online', refreshOfflineBanner);
  window.addEventListener('offline', refreshOfflineBanner);
  refreshOfflineBanner();
}
