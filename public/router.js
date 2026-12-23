/**
 * Modul: Client-Side Router
 * Zweck: SPA-Routing über History API ohne Framework, Auth-Guard, Seiten-Übergänge
 * Abhängigkeiten: api.js, shell/router/ (die Teile des Routers, Phase 4 R4)
 */

import { registerRouterPorts } from '/shell/router/ports.ts';
import { createOfflineSession } from '/utils/offline-session.ts';
import { auth, api, isAbortError } from '/api.js';
import { routerState, startHandoff, shellState, FAB_SEEN_KEY, FAB_SEEN_MAX, SIDEBAR_COLLAPSED_KEY, safeLocalStorage } from '/shell/router/state.ts';
import { init as initReminders, stop as stopReminders } from '/reminders.ts';
import { rebuildNavigation, refreshCurrentRoute, updateNav } from '/shell/router/nav-update.ts';
import { createNavigate, unlessAborted, prefetchPathOf } from '/utils/router-navigate.ts';
import { ROUTES, allRoutes, currentRoute } from '/shell/router/routes.ts';
import { unknownPathDetour, publicPathDetour, detourPaths } from '/utils/unknown-route.ts';
import { canAccessNavModule, setExtensionNavMap, navModuleAccess } from '/permissions.ts';
import { hasLeaveGuard, mayLeave } from '/utils/leave-guard.ts';
import { whenHistorySettled, historyStepPending, consumeOverlayMarker, pushOverlay, dropOverlay, hasOpenOverlay, handleBackNavigation, closeAllOverlays } from '/utils/overlay-history.ts';
import { leaveModalRoute, bindModalsToPage } from '/components/modal.js';
import { armScreensaver, disarmScreensaver } from '/components/photo-screensaver.js';
import { showSessionUnreachable, isUnreachableFailure, showPageUnreachable } from '/utils/session-unreachable.ts';
import { rememberLeavingPage, scrollTargetFor, updateNavForEntry, PAGE_LEFT, navigationIdle, settleClosingOverlays, navLinkActions, noteShownEntry } from '/shell/router/scroll-ports.ts';
import { adoptPageFab, holdFabAcrossSwap, clearPageFab, wirePageToolbars, markFabShortcut, wireFabDockingBoundary, replaceShellPageFab } from '/shell/router/fab-dock.ts';
import { topLevelSection, updateBranding, setAppVersion, setAppName, moduleSectionOf, getAppName } from '/shell/router/branding.ts';
import { syncWallMode, onWallActiveChange, isWallActive } from '/utils/wall-mode.ts';
import { applyModuleAccentForRoute, updateThemeColorForRoute, loadPageStyle, darkSchemeQuery, refreshThemeColorForTheme, applyChosenTheme, setThemeColor } from '/shell/router/page-style.ts';
import { focusMainContentAfterNavigation, setOverlayInteractive, createFocusTrap, returnFocus } from '/shell/router/focus.ts';
import { showToast, endModuleFeedback, feedbackScope } from '/utils/toast-show.ts';
import { t, setWeekStart, formatTime, initI18n } from '/i18n.js';
import { reportWallPauseState, initPush, stopPush } from '/push.ts';
import { setMaxUploadBytes } from '/utils/upload-limit.ts';
import { setDisplayTimeZone, zonedDateKey } from '/shared/timezone.ts';
import { rememberZonePrefs, forgetZonePrefs } from '/utils/household-zone-hint.ts';
import { numberLocaleFor } from '/utils/region-presets.ts';
import { applyModuleColorOverrides } from '/utils/module-color-overrides.ts';
import { selectThirdPartyModuleList, setExtensionModules } from '/utils/extension-widgets.ts';
import { setExtensionSettingsModules, searchSettings, settingsLeafLabel, settingsSectionUrl, settingsOptionUrl, findSettingsLeaf } from '/settings/registry.ts';
import { reloadExtensionLocales, initExtensionI18n } from '/utils/extension-i18n.ts';
import { createDisplaySettingsSync } from '/utils/display-settings-sync.ts';
import { importPage, prefetchRoute, warmPrimaryRoutes, reloadOnce } from '/shell/router/page-loader.ts';
import { checkForUpdate, showChangelogModal } from '/shell/router/changelog.ts';
import { applyNavBadges, resetNavBadges } from '/utils/nav-badges.ts';
import { refreshModuleCountsUnlessPageProvides, resetModuleCounts, invalidateModuleCounts, primeModuleCountsFrom, refreshModuleCounts } from '/shell/router/nav-counts.ts';
import { pageMountTarget } from '/utils/page-mount.ts';
import { restoreScrollPorts, noteRestoringScroll, forgetScrollPositions } from '/utils/scroll-restore.ts';
import { clearBulkPill, BULK_PILL_LAYER } from '/utils/bulk-pill.ts';
import { dismissFilterPopovers } from '/utils/filter-sheet.ts';
import { swapPage } from '/utils/view-transition.ts';
import { navCatalog, disableFailedThirdPartyModule, applySidebarCollapsed, navItems, isModuleDisabled, setDisabledModules, setHiddenModules, setModuleOrder, setMobileNavOrder, refreshThirdPartyModules } from '/shell/router/nav-items.ts';
import { renderError } from '/shell/router/error-card.ts';
import { brandMarkSvg } from '/utils/brand-mark.ts';
import { glideSidebar } from '/utils/sidebar-glide.ts';
import { replaceLucideIcon, sidebarNavItems, navItemEl, buildBottomNavItems } from '/shell/router/nav-elements.ts';
import { splitPinnedNavItems } from '/utils/sidebar-pinned.ts';
import { wireScrollFade } from '/utils/ux.js';
import { positionSidebarIndicator } from '/shell/router/nav-indicator.ts';
import { searchShortcutLabel, isApplePlatform, initKeyboardShortcuts, showHelpModal } from '/shell/router/shortcuts.ts';
import { sidebarAccountEl, confirmAndLogout, syncSidebarAccount, syncSidebarTools } from '/shell/router/sidebar-account.ts';
import { installPopoverMenus } from '/utils/popover-menu.ts';
import { buildMoreSheetBody, initMoreSheet } from '/shell/router/more-sheet.ts';
import { TOAST_SURFACES } from '/utils/toast-surface.ts';
import { watchToastPlacement } from '/utils/toast-placement.ts';
import { observeNavCapsule } from '/shell/router/viewport.ts';
import { wireNavLinks } from '/shell/nav-links.ts';
import { NEW_ACTIONS, paletteCommands, visibleRecent, readRecent, RECENT_MAX, paletteStatusText, rememberRecent, markSegments, searchResultCount, SEARCH_SECTIONS, forgetAllRecent } from '/utils/search-sections.ts';
import { wirePaletteCombobox } from '/utils/palette-combobox.ts';
import { emptyHintEl } from '/utils/empty-state.ts';
import { triggerPageFab } from '/utils/fab.ts';
import { inertOutside } from '/utils/background-inert.ts';
import { renderSkeletonList } from '/utils/skeleton.ts';
import { MODULE_ICON, moduleIconEl } from '/nav-icons.ts';
import { moduleAccentVar } from '/utils/module-accent.ts';
import { activityType } from '/utils/health-activity.ts';
import { dateText } from '/utils/date-format.ts';
import { localizeBirthdayEvent } from '/utils/birthday-event.ts';
import { COMPOSITION_MODES } from '/utils/page-layout.ts';
import { esc } from '/utils/html.ts';
import { unhandledErrorSentence } from '/utils/friendly-error.ts';
import { createUpdateFlow, isUserBusy } from '/utils/app-update.ts';
import { UPDATE_RELOAD_DELAY_MS, onServiceWorkerUpdate, clearApiCache } from '/sw-register.ts';
import { handleMasterDetailPopstate } from '/utils/master-detail.ts';
import { forgetLayoutHint } from '/utils/dashboard-layout-hint.ts';
import { ensurePopoverApi } from '/utils/popover-support.ts';
import * as shellNavigation from '/shell/navigation.ts';
import * as shellModules from '/shell/modules.ts';
import * as shellTheme from '/shell/theme.ts';
import '/components/datepicker/index.ts';

/** AbortController des laufenden Seitenaufbaus; abgebrochen, sobald die Route ersetzt wird (#976). */
let _pageController = null;
let _moduleRefreshTimer = null;

/**
 * Navigiert zu einem Pfad und rendert die entsprechende Seite. Die Funktion
 * selbst steht in utils/router-navigate.js (#1657), damit Tests sie importieren
 * koennen; hier bekommt sie den Zustand und die echten Abhaengigkeiten. Die
 * Namen sind der Vertrag (NAVIGATE_DEPS): fehlt einer, wirft createNavigate()
 * schon beim Laden.
 */
// Kaltstart ohne Verbindung aus dem Abzug der letzten Sitzung (#2293,
// utils/offline-session.js): der Hinweisstreifen sagt es, und sobald der
// Server antwortet, startet die Sitzung wie jede andere und die Seite holt
// ihren frischen Stand. Eine 401 dabei meldet api.js als `auth:expired`.
const offlineSession = createOfflineSession({
  window,
  document,
  verify: () => auth.me(),
  onChange: () => refreshOfflineBanner(),
  onVerified: async (result) => {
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

// The parts under shell/router/ import downwards only; what a lower one calls above itself is
// registered here, before the first page (shell/router/ports.ts).
registerRouterPorts({ rebuildNavigation, updateNav, refreshCurrentRoute, showHelpModal, navItems, syncThirdPartyModules, confirmAndLogout, syncSidebarAccount, syncSidebarTools, refreshModuleCounts, buildMoreSheetBody });

const navigate = createNavigate(routerState, {
  ROUTES, allRoutes, unknownPathDetour, publicPathDetour, detourPaths, canAccessNavModule,
  location, history, window, document,
  hasLeaveGuard, mayLeave, whenHistorySettled, historyStepPending, consumeOverlayMarker, leaveModalRoute,
  auth: startHandoff.auth, syncPreferencesOnce, startSessionPolling, loadReminderStyles, initReminders, initPush: initPushAndReport,
  armScreensaver, forgetSessionState,
  holdOfflineSession: () => offlineSession.start(),
  // Nur ein 401 fuehrt zur Anmeldung; jeder andere Fehler der Sitzungspruefung
  // zeichnet diesen Zustand in #app und versucht selbst erneut (Critique R19).
  showSessionUnreachable: (err, retry) => showSessionUnreachable(document.getElementById('app'), err, retry),
  // Scrollstand je History-Eintrag samt inneren Ports (R22, D2): dieselben
  // Namen, der Router legt Eintragsschluessel und Ports darunter.
  rememberScrollPosition: rememberLeavingPage,
  scrollPositionFor: scrollTargetFor,
  renderPage, adoptPageFab,
  updateNav: updateNavForEntry,
  topLevelSection,
  syncWallMode, applyModuleAccentForRoute, updateThemeColorForRoute, updateBranding,
  focusMainContentAfterNavigation, showToast, t,
});

// Wenn der Wandmodus beginnt oder endet, haelt der Server das Abo dieses
// Geraets an oder gibt es frei - persoenliche Pushes ueber der Wand (#1904).
onWallActiveChange(reportWallPauseState);

// Boot-Zeit und Lebensdauer-Erneuerung (#1904):
// Der Uebergangs-Hook oben greift nicht, wenn theme-init.js `data-wall-mode`
// schon gesetzt hat, bevor hier eine Navigation stattfand (Kaltstart auf `/`).
// Und ein Geraet, das mit aktiver Wand gekilled wurde, bleibt bei Rueckkehr
// pausiert, bis syncWallMode einen Wechsel sieht.
// Drei Stellen schliessen die Luecke:
// - initPushAndReport: einmal pro Sitzung direkt nach initPush()
// - visibilitychange: bei jedem Aufwachen, z. B. nach Telefon-Sperrbildschirm
// - stundliches Interval: eine lang laufende Wand erneuert die Pause automatisch
async function initPushAndReport() {
  await initPush();
  reportWallPauseState(isWallActive());
}
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) reportWallPauseState(isWallActive());
});
setInterval(() => { if (isWallActive()) reportWallPauseState(true); }, 60 * 60 * 1000);

/**
 * Laedt, was jede Sitzung vor ihrer ersten Seite braucht: Praeferenzen,
 * Versionsangaben, Erweiterungsmodule.
 *
 * DIE DREI LAUFEN GLEICHZEITIG (Critique R18). Sie hingen nie voneinander ab,
 * liefen aber nacheinander: am gedrosselten Telefon (CPU 4x, Fast 4G) drei
 * Rundreisen von je rund 175 ms, bevor die Uebersicht ihre Daten ueberhaupt
 * anfragte. Was BLEIBT, ist die Reihenfolge nach aussen: navigate() wartet auf
 * alle drei, bevor es die Route aufloest - die Erweiterungsrouten aus
 * `/modules` und die abgeschalteten Module aus `/preferences` muessen dann
 * stehen (takeDetour, Modul-Guard).
 */
async function syncPreferencesOnce() {
  if (routerState._preferencesLoaded) return;
  routerState._preferencesLoaded = true;
  // Wessen Sitzung ist das? Eine Antwort, die nach einem Sitzungsende eintrifft
  // (401 auf einem der Nachbarn -> auth:expired -> forgetSessionState), darf
  // nichts mehr setzen: sonst erbte das naechste Mitglied am selben Geraet die
  // ausgeblendeten Module. Nacheinander konnte das nicht passieren, gleichzeitig
  // schon.
  const session = routerState.currentUser;
  const sameSession = () => routerState.currentUser === session;

  const preferences = api.get('/preferences');
  // Die Uebersicht braucht dieselbe Antwort fuer ihre Kacheln und holte sie ein
  // zweites Mal (gemessen: zweimal `/preferences` je Kaltstart).
  startHandoff.holdPreferences(preferences);
  const preferencesApplied = preferences
    .then((res) => { if (sameSession()) applyStartPreferences(res); })
    // Non-critical. The settings page can refresh this later.
    .catch(() => {});

  // Die Versionsangaben NACH den Praeferenzen anwenden, wie bisher: beide
  // tragen `app_name`, und die Reihenfolge soll nicht vom Netz abhaengen.
  const versionApplied = Promise.all([startHandoff.takeVersion() ?? api.get('/version'), preferencesApplied])
    .then(([res]) => {
      if (res?.version) setAppVersion(res.version);
      if (res?.app_name) setAppName(res.app_name);
      // Die Upload-Grenze kommt vom Server, damit Hinweis und Pruefung im Browser
      // dieselbe Zahl nennen wie er (#806).
      setMaxUploadBytes(res?.max_upload_bytes);
      updateBranding();
    })
    // Non-critical. The login page and settings page can refresh branding later.
    .catch(() => {});

  await Promise.all([preferencesApplied, versionApplied, syncThirdPartyModules()]);
}

function applyStartPreferences(res) {
  const dateFormat = res?.data?.date_format;
  if (dateFormat) {
    localStorage.setItem('yuvomi-date-format', dateFormat);
  }
  const timeFormat = res?.data?.time_format;
  if (timeFormat) {
    localStorage.setItem('yuvomi-time-format', timeFormat);
  }
  // Der Wochenstart fuer Komponenten ohne eigene Abfrage, allen voran den
  // Datepicker (#2533). Fehlt er in der Antwort, bleibt der letzte Stand.
  if (res?.data?.week_start) setWeekStart(res.data.week_start);
  // Die Haushaltszone in die Anzeige spiegeln (#829 Teil 3). Bewusst
  // `timezone` und nicht `timezone_effective`: letzteres ist nie leer und
  // traegt ohne Einstellung die `TZ` des Containers - ein Compose-Schalter,
  // der nichts darueber aussagt, wo dieser Haushalt lebt. Ohne getroffene
  // Wahl bleibt die Anzeige also beim Browser, so wie bisher.
  setDisplayTimeZone(res?.data?.timezone ?? null);
  displaySettingsSync.apply(routerState.currentUser?.access_scope === 'display' ? res?.data?.display_device_settings : null);

  // Der Zonen-Hinweis der Uebersicht (#1607) liest genau diese Antwort: sie
  // ist da, bevor die erste Seite zeichnet, also steht er schon neben dem
  // Skelett und schiebt nichts nach.
  rememberZonePrefs(res?.data);
  // Region als Formatier-Locale für Zahlen/Währung spiegeln (z. B. de-CH →
  // 123'456.78). getFormatLocale() in i18n.js liest diesen Wert.
  const numberLocale = numberLocaleFor({
    region: res?.data?.region,
    currency: res?.data?.currency,
    date_format: res?.data?.date_format,
    time_format: res?.data?.time_format,
  });
  if (numberLocale) {
    localStorage.setItem('yuvomi-number-locale', numberLocale);
  } else {
    localStorage.removeItem('yuvomi-number-locale');
  }
  if (res?.data?.app_name) {
    setAppName(res.data.app_name);
    updateBranding();
  }
  if (Array.isArray(res?.data?.disabled_modules)) {
    routerState._disabledModules = new Set(res.data.disabled_modules);
  }
  if (Array.isArray(res?.data?.hidden_modules)) {
    shellState._hiddenModules = new Set(res.data.hidden_modules);
  }
  if (Array.isArray(res?.data?.module_order)) {
    shellState._moduleOrder = res.data.module_order;
  }
  if (Array.isArray(res?.data?.mobile_nav_order)) {
    shellState._mobileNavOrder = res.data.mobile_nav_order;
  }
  // Per-user module colour overrides (#1115): inject a <style> block into
  // <head> so --module-X tokens on :root reflect the chosen colour.
  applyModuleColorOverrides(res?.data?.module_colors);
}

async function syncThirdPartyModules({ forceLocales = false } = {}) {
  try {
    const res = await api.get('/modules');
    shellState._thirdPartyModules = selectThirdPartyModuleList(shellState._thirdPartyModules, { ok: true, data: res?.data });
  } catch {
    shellState._thirdPartyModules = selectThirdPartyModuleList(shellState._thirdPartyModules, { ok: false });
  }
  setExtensionModules(shellState._thirdPartyModules);
  setExtensionSettingsModules(shellState._thirdPartyModules);
  setExtensionNavMap(shellState._thirdPartyModules);
  await reloadExtensionLocales(shellState._thirdPartyModules, { force: forceLocales });
}

function moduleSnapshot() {
  return JSON.stringify(shellState._thirdPartyModules.map((module) => ({
    id: module.id,
    enabled: module.enabled,
    status: module.status,
    path: module.route?.path,
    label: module.menu?.label,
  })));
}

const displaySettingsSync = createDisplaySettingsSync();

function startSessionPolling() {
  if (routerState.currentUser?.access_scope === 'display') displaySettingsSync.start();
  else startThirdPartyModulePolling();
}

function startThirdPartyModulePolling() {
  if (_moduleRefreshTimer || ['split_guest', 'display'].includes(routerState.currentUser?.access_scope)) return;
  _moduleRefreshTimer = setInterval(async () => {
    // Ein verborgener Tab fragt nicht ab: niemand sieht die Navigation, und
    // der naechste Takt nach der Rueckkehr holt den Stand nach.
    if (document.hidden) return;
    const before = moduleSnapshot();
    await syncThirdPartyModules();
    if (before !== moduleSnapshot()) rebuildNavigation();
  }, 30_000);
}

function stopThirdPartyModulePolling() {
  if (!_moduleRefreshTimer) return;
  clearInterval(_moduleRefreshTimer);
  _moduleRefreshTimer = null;
}

/**
 * Lädt und rendert eine Seite dynamisch.
 * @param {{ path: string, page: string }} route
 * @param {string|null} previousPath - Pfad vor der Navigation (null beim Kaltstart)
 * @param {number} scrollTarget - Scrollstand der Zielseite (0 vorwärts, gemerkt bei popstate)
 * @param {{ signal?: AbortSignal|null, onSwap?: (() => void)|null }} [opts]
 *   `onSwap` laeuft im Tausch selbst - die Navigation setzt dort ihre Pille,
 *   im selben Frame wie den neuen Inhalt (Critique R22, D1)
 */
async function renderPage(route, previousPath = null, scrollTarget = 0, { signal = null, onSwap = null } = {}) {
  const app = document.getElementById('app');

  // Den Ladebildschirm (#app-loading) blendet hier bewusst nichts aus: er steht
  // in #app und faellt mit dessen erstem `replaceChildren` weg - der
  // App-Shell, der Auth-Seite oder dem Fehlerbildschirm. Bis dahin ueberbrueckt
  // er das Laden des Seitenmoduls. Das `hidden`, das hier stand, hat nie
  // gewirkt: `.app-loading { display: flex }` schlug es (#1340).

  try {
    const extension = Boolean(route.thirdPartyModule);
    const style = loadPageStyle(extension ? null : route.module, route.style, { extension });
    const loading = Promise.all([
      importPage(route.page),
      style.ready,
    ]);

    // UEBERHOLT (Critique R19, Nachlese 1b): waehrend Modul und Blatt luden,
    // hat jemand ein anderes Ziel angetippt. Dieses Modul rendert nichts mehr;
    // sein Blatt geht wieder, und das der stehenden Seite bleibt. Gewartet
    // wird nur bis zum Abbruch - ein langsames Modul haelt den neueren Tipp
    // nicht auf (Review #2049).
    const loaded = await unlessAborted(loading, signal);
    if (!loaded || signal?.aborted) {
      style.abandon();
      return false;
    }
    const [module] = await loading;

    if (typeof module.render !== 'function') {
      throw new Error(`Seite ${route.page} exportiert keine render()-Funktion.`);
    }

    // Vollflächige Auth-Seiten (Login, Setup, Passwort-vergessen/-zurücksetzen)
    // rendern ohne App-Shell. Nach einem Logout kann noch eine Shell aus der
    // vorigen Sitzung im DOM stehen — sie muss entfernt werden, sonst bleibt die
    // Navigationsleiste neben dem Login-Formular sichtbar (#478).
    if (!route.requiresAuth) {
      if (document.querySelector('.nav-bottom')) {
        app.replaceChildren();
        shellState._navBuiltForUserId = null;
      }
    }
    // App-Shell einmalig aufbauen BEVOR render() aufgerufen wird -
    // main-content muss im DOM existieren damit document.getElementById()
    // in Seiten-Modulen funktioniert.
    else if (!document.querySelector('.nav-bottom') && routerState.currentUser) {
      renderAppShell(app);
      shellState._navBuiltForUserId = routerState.currentUser.id;
      // Das Ziel ist schon beim Kaltstart markiert, nicht erst nach dem Rendern
      // der Seite (Critique R19): auf /settings/personal/notifications stand
      // "Mehr" sonst ohne Aktivzustand, bis der langsamste Abschnitt fertig
      // war (gemessen 3,3 s). Bei einem Wechsel macht navigate() das schon vor
      // renderPage - beim Kaltstart gab es da noch keine Leiste.
      updateNav(routerState.currentPath);
      // Nebenläufig und still: der Hinweis darf das erste Rendern nicht aufhalten.
      checkForUpdate();
      /* Und die Zahlen an den Nav-Zielen (#868).
       *
       * ERST AUS DEM SPEICHER, dann nachziehen - aus demselben Grund wie beim
       * Mehr-Blatt: `refreshModuleCounts()` kehrt innerhalb seiner TTL sofort
       * zurueck, ohne zu zeichnen. Die Shell wird aber auch INNERHALB dieser
       * Minute neu gebaut - `/reset-password`, `/forgot-password` und `/join`
       * sind ohne Auth erreichbar und raeumen sie ab, auch wenn man angemeldet
       * ist. Ohne diese Zeile kaeme die Navigation danach ohne Badges zurueck:
       * der gemeldete Fehler, nur ueber einen schmaleren Weg.
       *
       * Das Nachziehen bleibt still: ohne Antwort bleibt die Navigation ohne
       * Badges - das war bis hierher der Normalfall. */
      applyNavBadges();
      refreshModuleCountsUnlessPageProvides(route.path);
    } else if (routerState.currentUser && shellState._navBuiltForUserId !== routerState.currentUser.id) {
      // Shell besteht bereits, aber der Nutzer hat gewechselt → Nav mit den
      // Modul-Rechten des aktuellen Nutzers neu aufbauen (#467).
      rebuildNavigation();
      shellState._navBuiltForUserId = routerState.currentUser.id;
      // Die Zahlen gehoeren dem Mitglied, nicht dem Geraet: `forgetSessionState`
      // hat sie geleert, hier kommen die des neuen Mitglieds (#868).
      applyNavBadges();
      refreshModuleCountsUnlessPageProvides(route.path);
    }

    // Eine Seite ohne Anmeldung haengt an der App-Wurzel, nie im `main` ihrer
    // Vorgaengerin (utils/page-mount.js).
    const content = pageMountTarget(route, app);

    // Seitenwechsel (Critique 2026-09-26, P2-1): der Tausch laeuft als View
    // Transition, wo der Browser sie kann - alter Inhalt blendet in den neuen,
    // Navigation, Kopf und Kuechen-Leiste stehen (utils/view-transition.js).
    // Beim Kaltstart gibt es nichts zu ueberblenden.
    const shouldAnimate = Boolean(previousPath);

    // Performance: backdrop-filter während Übergang deaktivieren (Android-Optimierung).
    // glass.css setzt alle backdrop-filter im app-content auf none solange diese Klasse aktiv ist.
    if (shouldAnimate) document.documentElement.classList.add('navigating');

    let pageWrapper = null;
    let renderPromise = null;
    // Die inneren Ports des Rueckwegs (D2): genommen, nicht gelesen - eine
    // weiche Navigation danach soll sie nicht erben. Gesetzt werden sie wie
    // `scrollTarget` nach dem Render, und ein Port, dessen Zeilen erst danach
    // kommen, wird nachgezogen (utils/scroll-restore.js).
    const portTargets = shellState._pendingPortTargets;
    shellState._pendingPortTargets = null;
    let stopPortRestore = null;
    const restorePorts = () => {
      if (!portTargets || signal?.aborted) return;
      stopPortRestore?.();
      stopPortRestore = restoreScrollPorts(content, portTargets, { signal: _pageController?.signal ?? signal });
    };
    // Der SYNCHRONE Teil des Wechsels: Inhalt tauschen, Scrollport zuruecksetzen,
    // alte Seite abbauen, render() starten. Er ist der Update-Callback der View
    // Transition - der Browser haelt bis zu seinem Ende das alte Bild, es gibt
    // also keinen leeren Frame mehr dazwischen. Die Daten wartet er NICHT ab:
    // das Bild stuende sonst fuer die Dauer eines Abrufs.
    const swap = () => {
      // ZUERST festhalten, ob die alte Seite einen FAB hatte - schwebend in der
      // Ebene oder (Desktop) angedockt in ihrem Kopf, der mit dem Inhalt gleich
      // faellt: der naechste poppt dann nicht neu herein, und die Kapsel haelt
      // seine Reserve (holdFabAcrossSwap).
      holdFabAcrossSwap();
      // Alter Inhalt ist jetzt weg - altes Stylesheet kann entfernt werden
      pageWrapper = document.createElement('div');
      pageWrapper.className = 'page-transition';
      // Sofort sichtbar: das neue Bild der View Transition wird gleich nach
      // diesem Callback aufgenommen und darf nicht bei 0 stehen. Die Blende
      // des Rueckfalls ist eine Animation und schlaegt den Inline-Wert.
      pageWrapper.style.opacity = '1';
      // DIE ALTE SEITE GEHT GANZ (R20, Re-Critique 2026-10-17 a6 P3). Jedes
      // Modul haelt seine Wurzel in einer Modulvariablen (`_container`) - und
      // mit ihr den ganzen letzten Baum: nach Aufgaben mit 200 Eintraegen hielt
      // die Uebersicht 37.356 statt 2.054 Knoten, der Heap wuchs von 4,6 auf
      // 9,7 MB. Das alte Bild hat die View Transition schon; die Kinder der
      // alten Huelle werden hier geleert, gehalten bleibt nur die leere Huelle.
      // Was ein Modul ueber den Wechsel retten will (die Kuechen-Leiste), haelt
      // es selbst und setzt es im neuen render() wieder ein.
      const oldPages = [...content.children];
      content.replaceChildren(pageWrapper);
      // Scrollport auf Anfang, solange er leer ist. `content` IST der Scrollport
      // (#main-content == .app-content) und überlebt die Navigation; ohne diese
      // Zeile öffnet die Zielseite auf dem Scrollstand der Vorseite.
      //
      // HIER, NICHT NACH DEM RENDER: Module scrollen beim Aufbau selbst - die
      // Tagesansicht des Kalenders zur aktuellen Stunde, der Essensplan zum
      // heutigen Tag. Ein Reset danach würde genau das wieder einkassieren. Die
      // Wiederherstellung bei popstate darf und soll das dagegen überschreiben,
      // sie steht deshalb unten hinter dem await.
      content.scrollTop = 0;
      for (const old of oldPages) old.replaceChildren();
      // Der FAB der alten Seite lebt in der Shell und fiele sonst nicht mit ihrem
      // Inhalt weg - er bliebe über der neuen Seite stehen, bis diese adoptiert.
      // Hier und nicht eine Zeile höher: der Scroll-Reset gehört unmittelbar an
      // den Inhaltstausch (Guard in test-mobile-scroll-layout.js).
      clearPageFab();
      // Dieselbe Begründung, dieselbe Schicht: die Sammelaktions-Pille gehört zur
      // Teilmenge EINER Liste und darf nicht über der nächsten Seite stehen
      // bleiben. Sie hat kein Gegenstück zu adoptPageFab() - wer sie braucht,
      // setzt sie beim Rendern.
      clearBulkPill();
      // Und die Filter-Popover (Aufgaben, Kalender): sie haengen an
      // `document.body` und schliessen nur per Light-Dismiss von selbst.
      dismissFilterPopovers();
      // DIE RUECKMELDUNG ENDET MIT IHREM MODUL (Critique R22, D18): der Toast
      // "Aufgabe erledigt - Rueckgaengig" wanderte in den Einkauf mit (a2,
      // Casey). Ihre Handlung gilt (utils/toast-show.js); zwischen den Reitern
      // der Kueche bleibt sie - die Kueche ist EIN Modul der Navigation. Seit
      // R24 (G0-Shell-P1-2) auch die, die erst NACH dem Wechsel kaeme: der
      // Wechsel macht jede vorher genommene Modul-Marke alt (feedbackScope).
      if (moduleSectionOf(previousPath) !== moduleSectionOf(route.path)) endModuleFeedback();
      style.cleanup();
      // Lebenszyklus-Vertrag (#976): der Router besitzt EIN AbortController je
      // Seitenaufbau und bricht ihn hier ab, wo die Route ersetzt wird. Die
      // Seite bekommt das Signal als `context.signal` und haengt Timer und
      // Listener daran (Bruecke: utils/page-lifecycle.js). Bis dahin gab es
      // keinen Teardown fuer Seiten - das Dashboard brach seinen Controller nur
      // zu Beginn des NAECHSTEN eigenen render() ab, also nie beim Verlassen:
      // Uhr, stiller Refresh, Wetter- und Wandtimer liefen gegen einen
      // abgehaengten Container weiter und starteten Anfragen hinter der
      // naechsten Seite.
      _pageController?.abort(PAGE_LEFT);
      _pageController = new AbortController();
      // Und die Dialoge: was ab jetzt einen Dialog erwartet (Oeffnungswunsch,
      // Kontext, offener Dialog), faellt mit DIESER Seite (modal.js, E4).
      bindModalsToPage(_pageController.signal);

      // DIE NAVIGATION ZEIGT DEN ORT IM FRAME SEINES INHALTS (Critique R22, D1):
      // Pille, Aktivzustand und Statusleiste wechseln hier, im Update-Callback
      // der View Transition, und erscheinen mit dem neuen Bild.
      onSwap?.();

      // Teardown abgeschlossen: ein evtl. gemerktes Soft-Update-Ziel ist jetzt
      // ungültig, bis das neue Modul erfolgreich gerendert hat.
      routerState._renderedModule = null;
      routerState._renderedModuleName = null;

      // render() synchron starten: Der synchrone Teil (Grundgerüst + Lade-Skeleton)
      // ist danach bereits im DOM. Den Wrapper SOFORT einblenden - so wird das
      // Skeleton während des Daten-await des Moduls sichtbar (statt leerer Fläche;
      // der Wrapper war zuvor bis zur vollständigen Auflösung von render() opak-0,
      // wodurch jedes vor dem Daten-await geseedete Skeleton beim Erstladen nie
      // erschien). Der Rest von render() (Daten + Verdrahtung) wird danach abgewartet.
      //
      // Ein Erweiterungsmodul rendert nicht in den nackten Wrapper, sondern in
      // die Seitenwurzel seines im Manifest erklaerten Modus (`page.composition`,
      // `page.width`; docs/PAGE-COMPOSITION.md). Angewandt wird die Erklaerung
      // HIER, sonst waere sie ein Feld ohne Wirkung: der Server prueft sie, die
      // Admin-Liste zeigt sie, und die Seite saehe trotzdem aus wie ohne.
      const target = route.thirdPartyModule
        ? mountExtensionPage(pageWrapper, route.thirdPartyModule)
        : pageWrapper;
      const context = route.thirdPartyModule
        ? { user: routerState.currentUser, page: { ...route.thirdPartyModule.page }, signal: _pageController.signal }
        : { user: routerState.currentUser, signal: _pageController.signal };
      // Ein Rueckweg mit gemerktem Stand: lange Listen zeichnen dann ganz
      // statt in Happen (utils/row-fill.js) - die Zeilen ueber dem Ziel
      // brauchen ihre echte Hoehe. Der synchrone Teil von render() liest es,
      // der Rest nach seinem Daten-await; zurueck nimmt es das Setzen unten.
      noteRestoringScroll(scrollTarget > 0 || Boolean(portTargets));
      renderPromise = module.render(target, context);

      // Schon jetzt umziehen, nicht erst nach den Daten: die meisten Seiten legen
      // ihren FAB im synchronen Teil an, und er soll gar nicht erst im Scrollport
      // erscheinen. Der zweite Aufruf unten holt die Nachzügler.
      adoptPageFab();
      wirePageToolbars();

      // DAS NEUE BILD WARTET AUF DEN INHALT (Critique R21, D1): swapPage haelt
      // das alte Bild, bis dieser Render steht - hoechstens FIRST_RENDER_WAIT_MS
      // (utils/view-transition.js). Was zum fertigen ersten Bild gehoert, kommt
      // deshalb hier schon dazu: der gemerkte Scrollstand des Rueckwegs (sonst
      // zeigte das neue Bild den Seitenanfang und sprang danach) und ein FAB,
      // den die Seite erst mit ihren Daten anlegt. Beides ist idempotent; der
      // Router wiederholt es unten fuer eine Seite, die die Frist verpasst.
      // Ein Fehler der Seite gehoert dem `await` unten, nicht diesem Zweig.
      return Promise.resolve(renderPromise).then(() => {
        noteRestoringScroll(false);
        if (signal?.aborted) return;
        if (scrollTarget > 0) content.scrollTop = scrollTarget;
        restorePorts();
        adoptPageFab();
      }, () => { noteRestoringScroll(false); });
    };

    // Wird die Navigation erst NACH dem Tausch ueberholt, verliert die neue
    // Seite ihr Signal: sie bricht ihr Laden ab, statt die naechste aufzuhalten.
    signal?.addEventListener('abort', () => _pageController?.abort(PAGE_LEFT), { once: true });
    const { transition, finished } = await swapPage(swap, {
      content,
      from: previousPath,
      animate: shouldAnimate,
      // Ein Tipp, der die Blende abbrach, wird nachgereicht (R19) - aber erst,
      // wenn diese Navigation durch ist: navigate() verwirft jeden Aufruf,
      // solange `isNavigating` steht.
      whenSettled: navigationIdle,
      settle: settleClosingOverlays,
      // Zwischen zwei Kuechen-Reitern schneidet der Wechsel wie ueberall
      // (R22, D1) - der eigene Typ `kitchen` (R21, D11: nur der Koerper blendet)
      // ist darin aufgegangen.
    });

    // DER WECHSEL SCHNEIDET (Critique R22, D1): mit View Transition haelt der
    // Browser nur das alte Bild bis zum ersten Render; ohne sie (keine API,
    // verdeckter Tab) steht die neue Seite sofort - keine Blende, auch nicht
    // als Rueckfall.
    if (transition) {
      // Die Transition haelt das Bild bis zu ihrem Ende; erst dann darf das
      // Glas im Inhalt zurueck.
      finished.then(() => document.documentElement.classList.remove('navigating'));
    } else {
      document.documentElement.classList.remove('navigating');
    }

    // UEBERHOLT NACH DEM TAUSCH (Review #2049): der Rest von render() laedt
    // Daten, und nicht jede Seite haengt ihren ersten Abruf an das Signal. Das
    // Warten endet deshalb mit dem Abbruch, sonst hielte ein haengender Abruf
    // den neueren Tipp auf. Die Seite steht schon (Eintrag bleibt, `true`);
    // fertiggestellt wird sie nicht mehr - kein Scroll-Restore, keine
    // Soft-Update-Freigabe, kein FAB, keine Ansage. Die naechste Navigation
    // tauscht sie aus.
    if (!(await unlessAborted(renderPromise, signal))) return true;

    // Browser-Zurück/-Vor: gemerkten Stand wiederherstellen, jetzt wo der Inhalt
    // seine volle Höhe hat. Best effort - ist die Seite kürzer als beim Verlassen
    // (gefilterte Liste, gelöschter Eintrag), klemmt der Browser auf sein Maximum.
    if (scrollTarget > 0) content.scrollTop = scrollTarget;
    restorePorts();

    // Ab hier kann das Modul Soft-Navigationen bedienen (sofern es update() bietet).
    routerState._renderedModule = module;
    routerState._renderedModuleName = route.module;
    rememberVisitedPlace(route);

    wirePageToolbars();

    // FAB Long Loop: Einstiegsanimation nach FAB_SEEN_MAX Views pro Modul deaktivieren
    const pageFab = adoptPageFab();
    if (pageFab) {
      // Shortcut-Discoverability (Audit P3): der 'n'-Chord öffnet den FAB — als
      // Tooltip-Titel + aria-keyshortcuts sichtbar bzw. vorlesbar machen.
      markFabShortcut(pageFab);

      const fabKey = FAB_SEEN_KEY(route.module);
      let fabCount = parseInt(localStorage.getItem(fabKey) ?? '0', 10);
      if (fabCount < FAB_SEEN_MAX) {
        fabCount++;
        localStorage.setItem(fabKey, String(fabCount));
      }
      document.documentElement.classList.toggle('fab-anim-done', fabCount >= FAB_SEEN_MAX);
    }

    // Read-only-Modus (#467): Bei „Nur lesen"-Modulen die Anlege-Affordance (FAB)
    // ausblenden und einen erklärenden Hinweis einblenden — sonst führt jeder
    // Anlege-/Speicherversuch nur in einen 403. Die verbindliche Sperre bleibt
    // serverseitig; dies ist die ehrliche UI-Entsprechung.
    applyModuleReadonly(route.module, pageWrapper);

    // Route-Announcer: Screenreader über Seitenwechsel informieren (gezielt, nicht gesamter Inhalt)
    const announcer = document.getElementById('route-announcer');
    if (announcer) {
      const pageLabel = navCatalog().find((n) => n.path === route.path)?.label ?? route.path;
      announcer.textContent = '';
      setTimeout(() => { announcer.textContent = pageLabel; }, 50);
    }

  } catch (err) {
    document.documentElement.classList.remove('navigating');
    console.error('[Router] Seiten-Render-Fehler:', err);
    if (route.thirdPartyModule?.id) {
      await disableFailedThirdPartyModule(route.thirdPartyModule.id);
    }
    // Fehler NUR in den Inhaltsbereich rendern. #app enthält auch die App-Shell
    // (Sidebar, Bottom-Nav, Suche); ein replaceChildren() darauf löscht die
    // gesamte Navigation und die Fehlerkarte dehnt sich über die Nav-Spalte -
    // die Seite ist dann nur noch per Reload verlassbar. Erst wenn noch keine
    // Shell steht (Auth-Seiten, früher Fehler), ist #app der richtige Ort.
    const errorHost = document.getElementById('main-content') ?? app;
    // OHNE NETZ KEIN ABSTURZ (Re-Critique 2026-10-17): ein Seitenwechsel
    // offline zeigte "Etwas ist schiefgelaufen" samt Stack. Ein Netzfehler
    // bekommt den Zustand der Sitzungsseite und zeichnet sich bei `online`
    // selbst neu; nur ein Fehler im Code der Seite bleibt der Fehlerbildschirm.
    if (!route.thirdPartyModule && isUnreachableFailure(err)) {
      const retryPath = `${location.pathname}${location.search}${location.hash}`;
      showPageUnreachable(errorHost, err, () => navigate(retryPath, false));
    } else {
      renderError(errorHost, err, {
        page: navCatalog().find((n) => n.path === route.path)?.label ?? null,
        home: route.path !== '/',
      });
    }
  } finally {
    // Die Uebergabe gilt der Seite, die DIESER Start zeichnet (utils/start-handoff.js).
    startHandoff.expirePage();
  }
}

/** Baut den Beobachter der Toast-Lage ab (#1160); je Shell-Aufbau einer. */
let _stopToastPlacement = null;

/**
 * App-Shell mit Navigation einmalig aufbauen (nach erstem Login).
 */

function renderAppShell(container) {
  // Gast und Display teilen sich die schmale Navigation: beide sind
  // Nicht-Mitglieder mit einer festen, kleinen Erlaubnis, und beide haben
  // nichts von Mehr-Menue, Suchleiste und System-Reihe. Was sie
  // UNTERSCHEIDET, steht in navItems() - die Liste, nicht das Geruest.
  const isGuest = routerState.currentUser?.access_scope === 'split_guest';
  const isDisplayShell = routerState.currentUser?.access_scope === 'display';
  const isMinimalNav = isGuest || isDisplayShell;
  const skipLink = document.createElement('a');
  skipLink.href = '#main-content';
  skipLink.className = 'sr-only';
  skipLink.textContent = t('common.skipToContent');

  const sidebar = document.createElement('nav');
  sidebar.className = 'nav-sidebar';
  sidebar.setAttribute('aria-label', t('nav.main'));
  const sidebarLogo = document.createElement('div');
  sidebarLogo.className = 'nav-sidebar__logo';

  // Die Bildmarke kommt aus EINER Quelle (utils/brand-mark.js) - dieselbe wie
  // auf den Zugangsseiten, in beiden Themes dieselbe.
  const logomark = document.createElement('div');
  logomark.className = 'nav-sidebar__logomark';
  logomark.setAttribute('aria-hidden', 'true');
  logomark.insertAdjacentHTML('beforeend', brandMarkSvg());
  sidebarLogo.appendChild(logomark);

  const sidebarBrandText = document.createElement('div');
  sidebarBrandText.className = 'nav-sidebar__brand-text';
  const sidebarLogoSpan = document.createElement('span');
  sidebarLogoSpan.className = 'nav-sidebar__brand-name';
  sidebarLogoSpan.textContent = getAppName();
  // KEINE VERSION UNTER DER WORTMARKE (R14, A1 P3-7): sie stand dauerhaft da
  // und sagte in jeder Sitzung dasselbe. Wer sie sucht, findet sie in den
  // Neuigkeiten (aktuelle Version) und im Blatt System.
  sidebarBrandText.append(sidebarLogoSpan);
  sidebarLogo.appendChild(sidebarBrandText);

  const sidebarToggle = document.createElement('button');
  sidebarToggle.type = 'button';
  sidebarToggle.className = 'nav-sidebar__toggle';
  const _sidebarInitCollapsed = localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === '1';
  sidebarToggle.setAttribute('aria-label', _sidebarInitCollapsed ? t('nav.sidebarExpand') : t('nav.sidebarCollapse'));
  sidebarToggle.setAttribute('title', _sidebarInitCollapsed ? t('nav.sidebarExpand') : t('nav.sidebarCollapse'));
  const _toggleIcon = document.createElement('i');
  _toggleIcon.dataset.lucide = _sidebarInitCollapsed ? 'panel-left-open' : 'panel-left-close';
  _toggleIcon.setAttribute('aria-hidden', 'true');
  sidebarToggle.appendChild(_toggleIcon);
  sidebarToggle.addEventListener('click', (event) => {
    const nowCollapsed = !document.documentElement.classList.contains('sidebar-collapsed');
    localStorage.setItem(SIDEBAR_COLLAPSED_KEY, nowCollapsed ? '1' : '0');
    // Ein Layout, die Kanten gleiten per View Transition (utils/sidebar-glide.js).
    // Zeigersperre und Blur gehoeren in denselben Wechsel: ohne sie hielten
    // Hover-Ausklappen und `:focus-within` die Tafel im neuen Bild breit.
    glideSidebar(() => {
      applySidebarCollapsed(nowCollapsed);
      if (event.detail > 0) {
        document.documentElement.classList.toggle('sidebar-collapse-pointer-lock', nowCollapsed);
      }
      // Pointer clicks leave the toggle focused, which immediately re-expands the
      // collapsed rail via .nav-sidebar:focus-within. Blur only for pointer-driven
      // activation so keyboard users keep the expected focus behavior.
      if (nowCollapsed && event.detail > 0) sidebarToggle.blur();
    });
    const lbl = nowCollapsed ? t('nav.sidebarExpand') : t('nav.sidebarCollapse');
    sidebarToggle.setAttribute('aria-label', lbl);
    sidebarToggle.setAttribute('title', lbl);
    replaceLucideIcon(sidebarToggle, 'i[data-lucide]', nowCollapsed ? 'panel-left-open' : 'panel-left-close');
  });

  const sidebarItems = document.createElement('div');
  sidebarItems.className = 'nav-sidebar__items nav-sidebar__items--liquid';
  // Kein role="list": die Kinder sind Sektions-Gruppen (role="group") + das
  // gepinnte Settings-Item, keine listitems. Die <nav>-Hülle trägt die
  // Navigations-Semantik, die Gruppen die Sektions-Struktur.
  // DER GEPINNTE EINTRAG STEHT AUSSERHALB DES SCROLLERS (Critique 2026-08-10).
  //
  // Die Absicht gab es schon: `nav-item--pinned-end` plus `margin-top: auto`.
  // Nur braucht ein Auto-Rand FREIEN RAUM - er wirkt also genau dann nicht,
  // wenn er gebraucht wird. Gemessen auf 1280x720: scrollHeight 666 in
  // clientHeight 448, und die Einstellungen lagen 218px unter der Falz,
  // zusammen mit dem Budget - beides Module, die PRODUCT.md ausdruecklich als
  // Desktop-Sitzung nennt. Eine Regel, die nur im unkritischen Fall greift, ist
  // dieselbe stille Zusicherung wie eine Fade-Maske, die zeigt, dass es
  // weitergeht, ohne dass man hinkaeme.
  //
  // Als Geschwister der Liste sitzt er immer am Fuss, ohne Auto-Rand: die
  // Sidebar ist eine Flex-Spalte, und was nicht im Scroller liegt, scrollt
  // nicht weg. Strukturell ist das ohnehin der richtige Ort - die Einstellungen
  // sind Systemebene, kein Modul unter Modulen.
  // Dieselbe Teilung wie im Neuaufbau (utils/sidebar-pinned.js, #2324).
  const { listed: listedSidebarItems, pinned: pinnedSidebarItems } = splitPinnedNavItems(sidebarNavItems());
  sidebarItems.append(...listedSidebarItems);

  // Scroll-Affordanz (Audit F-01): weiche Fade-Anrisse oben/unten, sobald die
  // Liste überläuft — der Scrollbalken ist bewusst versteckt, ohne Anriss waren
  // Einträge unterhalb der Falte (Budget/Gesundheit/Einstellungen) unsichtbar.
  wireScrollFade(sidebarItems, { axis: 'y' });

  // Einmal je Shell: das Andocken des FABs nimmt einen Wechsel der
  // 1024px-Grenze auch ohne Navigation zur Kenntnis (Rotation).
  wireFabDockingBoundary();

  // Zarte Hover-Vorschau — bewegt das separate `__hover`-Element (NICHT die
  // Aktiv-Pille) für Maus (hover) UND Tastatur (focus). Auf dem aktiven Item
  // wird nichts gezeigt: die Aktiv-Pille steht dort bereits.
  const previewHover = (item) => {
    const hov = sidebarItems.querySelector('.nav-sidebar__hover');
    if (!hov) return;
    if (item.getAttribute('aria-current') === 'page') { hov.style.opacity = '0'; return; }
    const cr = sidebarItems.getBoundingClientRect();
    const ir = item.getBoundingClientRect();
    // Vorschau (44px) vertikal im Item zentrieren — aus realen Höhen, token-unabhängig
    const centerOffset = (ir.height - hov.getBoundingClientRect().height) / 2;
    hov.style.transform = `translateY(${ir.top - cr.top + sidebarItems.scrollTop + centerOffset}px)`;
    hov.style.opacity = '1';
  };
  const hideHover = () => {
    const hov = sidebarItems.querySelector('.nav-sidebar__hover');
    if (hov) hov.style.opacity = '0';
  };
  sidebarItems.addEventListener('mouseover', (ev) => {
    const item = ev.target.closest('.nav-item');
    if (item) previewHover(item);
  });
  sidebarItems.addEventListener('mouseleave', hideHover);
  // Tastatur-Fokus treibt dieselbe Vorschau; verlässt der Fokus die Liste, wird
  // sie ausgeblendet. Die Aktiv-Pille bleibt die ganze Zeit am aktiven Item.
  sidebarItems.addEventListener('focusin', (ev) => {
    const item = ev.target.closest('.nav-item');
    if (item) previewHover(item);
  });
  sidebarItems.addEventListener('focusout', (ev) => {
    if (!sidebarItems.contains(ev.relatedTarget)) hideHover();
  });

  const syncSidebarIndicator = () => {
    requestAnimationFrame(() => positionSidebarIndicator());
  };
  // Seit dem Nav-Polish 2026-10-15 stehen die Zeilen eingeklappt und
  // ausgeklappt auf derselben Hoehe (Sektionslabels behalten ihre Zeile).
  // Das Nachziehen der Aktiv-Pille bleibt als Sicherung, falls sich die
  // Zeilen beim Auf- und Zuklappen doch einmal verschieben.
  sidebar.addEventListener('mouseenter', syncSidebarIndicator);
  sidebar.addEventListener('mouseleave', syncSidebarIndicator);
  sidebar.addEventListener('focusin', syncSidebarIndicator);
  sidebar.addEventListener('focusout', syncSidebarIndicator);
  sidebar.addEventListener('mouseleave', () => {
    document.documentElement.classList.remove('sidebar-collapse-pointer-lock');
  });

  // DIE LOGO-ZEILE TRAEGT SUCHE UND EINKLAPPEN (Critique 2026-09-26, P1-2).
  //
  // Beide standen in eigenen 40px-Zeilen unter dem Logo, und zusammen mit
  // dem Fuss (Hilfe, Aenderungen, Abmelden: 104px) blieben auf 1440x900 580px
  // fuer 750px Module - Geburtstage, Gesundheit und Budget lagen unter der
  // Falz, auf 1280x800 rund 270px. Apples Mac-Seitenleiste stellt dieselben
  // zwei Werkzeuge als Icons neben den Titel; die Suche nennt ihr Kuerzel im
  // Namen (⌘K / Ctrl+K, dazu weiter `/`).
  //
  // Kein data-route an beiden: Delegation und Aktiv-Pille ignorieren sie.
  const sidebarLogoActions = document.createElement('div');
  sidebarLogoActions.className = 'nav-sidebar__logo-actions';
  // Die Suche greift ueber alle Module und ist fuer ein Wandtablett nicht
  // freigegeben (`search` steht nicht in DISPLAY_SCOPES) - sie antwortete dort
  // mit 403. Ein Knopf, der nur scheitern kann, gehoert nicht an die Wand.
  if (!isDisplayShell) {
    const sidebarSearch = document.createElement('button');
    sidebarSearch.type = 'button';
    sidebarSearch.className = 'nav-sidebar__tool nav-sidebar__search';
    const searchLabel = `${t('nav.search')} (${searchShortcutLabel()})`;
    sidebarSearch.setAttribute('aria-label', searchLabel);
    sidebarSearch.setAttribute('title', searchLabel);
    sidebarSearch.setAttribute('aria-keyshortcuts', `${isApplePlatform() ? 'Meta' : 'Control'}+K /`);
    const searchIcon = document.createElement('i');
    searchIcon.dataset.lucide = 'search';
    searchIcon.setAttribute('aria-hidden', 'true');
    sidebarSearch.appendChild(searchIcon);
    sidebarSearch.addEventListener('click', () => shellState._openSearch?.());
    sidebarLogoActions.appendChild(sidebarSearch);
  }
  sidebarToggle.classList.add('nav-sidebar__tool');
  sidebarLogoActions.appendChild(sidebarToggle);
  sidebarLogo.appendChild(sidebarLogoActions);

  sidebar.appendChild(sidebarLogo);
  sidebar.appendChild(sidebarItems);

  // Der gepinnte Eintrag steht zwischen Liste und Fuss-Aktionen: er IST eine
  // Route (data-route, Aktiv-Pille) und gehoert damit nicht zu den Aktionen
  // darunter, aber auch nicht mehr in den Scroller darueber.
  pinnedSidebarItems.forEach((el) => sidebar.appendChild(el));

  // HILFE, AENDERUNGEN UND ABMELDEN STEHEN HINTER DEM AVATAR (Critique
  // 2026-09-26, P1-2). Als Fussleiste kosteten sie 104px Hoehe fuer drei
  // Handgriffe, die man selten braucht - genau die Hoehe, die den Modulen auf
  // Laptop-Hoehen fehlte. Das Konto-Menue ist das geteilte popover-menu (Rollen,
  // Pfeiltasten, Esc und Fokusrueckgabe wie im Werkzeugmenue der Dokumente);
  // die Zeile selbst nennt, WER angemeldet ist, was die Leiste vorher nirgends
  // sagte.
  sidebar.appendChild(sidebarAccountEl({ isDisplayShell }));
  installPopoverMenus(sidebar);

  if (window.lucide) window.lucide.createIcons({ el: sidebar });

  const main = document.createElement('main');
  main.className = 'app-content';
  main.id = 'main-content';
  main.tabIndex = -1;

  // Wohnort des Page-FAB, außerhalb des Scrollports (#634). Der Knopf gehört
  // inhaltlich zur Seite, aber nicht in den scrollenden Container - Begründung
  // an `.fab-layer` in layout.css und an adoptPageFab().
  const fabLayer = document.createElement('div');
  fabLayer.className = 'fab-layer';
  fabLayer.id = 'fab-layer';

  const bottomNav = document.createElement('nav');
  bottomNav.className = 'nav-bottom';
  bottomNav.setAttribute('aria-label', t('nav.navigation'));
  const bottomItems = document.createElement('div');
  bottomItems.className = 'nav-bottom__items';
  if (isMinimalNav) {
    navItems().forEach((item) => bottomItems.appendChild(navItemEl(item)));
  }

  let backdrop, moreSheet;

  if (!isMinimalNav) {
    bottomItems.replaceChildren(...buildBottomNavItems());

    backdrop = document.createElement('div');
    backdrop.className = 'more-backdrop';
    backdrop.id = 'more-backdrop';
    backdrop.setAttribute('aria-hidden', 'true');

    moreSheet = document.createElement('div');
    moreSheet.className = 'more-sheet';
    moreSheet.id = 'more-sheet';
    moreSheet.setAttribute('role', 'dialog');
    moreSheet.setAttribute('aria-modal', 'true');
    moreSheet.setAttribute('aria-label', t('nav.more'));
    // Der Toast-Stapel weicht dem offenen Blatt ganz (utils/toast-placement.js,
    // YIELD_SELECTOR): er landete sonst auf Griff und Suche.
    moreSheet.dataset.toastYield = '';
    setOverlayInteractive(moreSheet, false);
    const dragHandle = document.createElement('div');
    dragHandle.className = 'more-sheet__handle';
    dragHandle.setAttribute('aria-hidden', 'true');
    moreSheet.insertAdjacentElement('afterbegin', dragHandle);

    const moreSearchBar = document.createElement('button');
    moreSearchBar.type = 'button';
    moreSearchBar.className = 'more-sheet__search';
    moreSearchBar.id = 'more-sheet-search';
    moreSearchBar.setAttribute('aria-label', t('search.placeholder'));
    const moreSearchIcon = document.createElement('i');
    moreSearchIcon.dataset.lucide = 'search';
    moreSearchIcon.className = 'more-sheet__search-icon';
    moreSearchIcon.setAttribute('aria-hidden', 'true');
    const moreSearchPlaceholder = document.createElement('span');
    moreSearchPlaceholder.className = 'more-sheet__search-placeholder';
    moreSearchPlaceholder.textContent = t('search.placeholder');
    moreSearchBar.appendChild(moreSearchIcon);
    moreSearchBar.appendChild(moreSearchPlaceholder);
    moreSheet.appendChild(moreSearchBar);

    // Hinweis + App-Launcher-Grid + System-Cluster. Geteilte Logik mit
    // rebuildNavigation() (Sprachwechsel / Modul-Toggle) — sonst driften die
    // zwei Render-Pfade auseinander.
    moreSheet.append(...buildMoreSheetBody());
  }

  bottomNav.appendChild(bottomItems);

  // Gleitender Tab-Indikator — Geschwister von bottomItems, überlebt replaceChildren auf items
  if (!isMinimalNav) {
    const tabIndicator = document.createElement('div');
    tabIndicator.className = 'nav-bottom__indicator';
    tabIndicator.setAttribute('aria-hidden', 'true');
    tabIndicator.style.opacity = '0';
    bottomNav.appendChild(tabIndicator);
  }

  const searchOverlay = document.createElement('div');
  searchOverlay.className = 'search-overlay';
  searchOverlay.id = 'search-overlay';
  searchOverlay.setAttribute('role', 'dialog');
  searchOverlay.setAttribute('aria-modal', 'true');
  searchOverlay.setAttribute('aria-label', t('search.title'));
  setOverlayInteractive(searchOverlay, false);
  const searchHeader = document.createElement('div');
  searchHeader.className = 'search-overlay__header';
  const searchInput = document.createElement('input');
  searchInput.type = 'search';
  searchInput.className = 'search-overlay__input';
  searchInput.id = 'search-input';
  searchInput.placeholder = t('search.placeholder');
  searchInput.setAttribute('aria-label', t('search.title'));
  const searchClose = document.createElement('button');
  searchClose.className = 'search-overlay__close';
  searchClose.id = 'search-close';
  searchClose.type = 'button';
  searchClose.setAttribute('aria-label', t('common.close'));
  const closeIcon = document.createElement('i');
  closeIcon.dataset.lucide = 'x';
  closeIcon.className = 'search-overlay__close-icon';
  closeIcon.setAttribute('aria-hidden', 'true');
  searchClose.appendChild(closeIcon);
  searchHeader.appendChild(searchInput);
  const searchResults = document.createElement('div');
  searchResults.className = 'search-overlay__results';
  searchResults.id = 'search-results';
  // Panel-Wrapper: auf Mobile transparent + bildschirmfüllend (Sheet bleibt
  // unverändert), am Desktop die zentrierte Command-Palette (~640px, Glas-Karte
  // über geblurtem Scrim). Das Overlay selbst ist nur noch die Scrim-Ebene.
  const searchPanel = document.createElement('div');
  searchPanel.className = 'search-overlay__panel';
  searchPanel.appendChild(searchHeader);
  searchPanel.appendChild(searchResults);
  // TASTENHINWEISE (Critique R21, Persona Alex): die Palette ist eine Combobox
  // (Pfeile markieren, Enter oeffnet, Esc schliesst), aber nichts sagte es -
  // wer sie mit ⌘K oeffnet, kennt den Weg, wer sie anklickt, nicht. Eine
  // ruhige Fusszeile in der Tastenform der Kuerzel-Hilfe (`.shortcut-kbd`).
  // Nur fuer die Augen (`aria-hidden`): Screenreader hoeren die Bedienung
  // schon aus der Combobox-Rolle. Ohne feinen Zeiger blendet layout.css sie aus.
  const searchHints = document.createElement('div');
  searchHints.className = 'search-overlay__hints';
  searchHints.setAttribute('aria-hidden', 'true');
  for (const [keys, label] of [[['\u2191', '\u2193'], t('search.hintMove')], [['\u21b5'], t('search.hintOpen')], [['Esc'], t('common.close')]]) {
    const hint = document.createElement('span');
    hint.className = 'search-overlay__hint';
    for (const key of keys) {
      const kbd = document.createElement('kbd');
      kbd.className = 'shortcut-kbd';
      kbd.textContent = key;
      hint.appendChild(kbd);
    }
    hint.append(label);
    searchHints.appendChild(hint);
  }
  searchPanel.appendChild(searchHints);
  // Sr-only Live-Region: sagt „Suche läuft…" und die Trefferzahl an, damit der
  // debounced Fetch für Screenreader nicht als Stille verpufft (Critique P1).
  // Die sichtbaren Skeletons tragen aria-hidden; die Semantik lebt hier.
  const searchStatus = document.createElement('p');
  searchStatus.className = 'sr-only';
  searchStatus.id = 'search-status';
  searchStatus.setAttribute('role', 'status');
  searchStatus.setAttribute('aria-live', 'polite');
  searchPanel.appendChild(searchStatus);
  // Schließen NACH den Treffern im DOM (visuell absolut oben rechts). Die
  // Treffer selbst stehen nicht mehr in der Tab-Folge: das Feld ist eine
  // Combobox, Pfeile markieren und Enter oeffnet (utils/palette-combobox.js);
  // Tab fuehrt vom Feld zum Schliessen, Esc bleibt der schnelle Ausstieg.
  searchPanel.appendChild(searchClose);
  searchOverlay.appendChild(searchPanel);

  // Die Namen kommen aus utils/toast-surface.js - derselbe Ort, an dem sie
  // gesucht werden. Die Begründung steht dort.
  const toastContainerPolite = document.createElement('div');
  toastContainerPolite.className = 'toast-container';
  toastContainerPolite.id = TOAST_SURFACES.polite;
  toastContainerPolite.setAttribute('aria-live', 'polite');

  const toastContainerAssertive = document.createElement('div');
  toastContainerAssertive.className = 'toast-container';
  toastContainerAssertive.id = TOAST_SURFACES.assertive;
  toastContainerAssertive.setAttribute('aria-live', 'assertive');

  // Wohnort der Sammelaktions-Pille (utils/bulk-pill.js). Sie steht ZUERST im
  // Stapel und damit über den Toasts: die Spalte ist unten verankert, also
  // bleibt der Toast an seinem Platz und die Pille weicht ihm nach oben aus.
  // Der mit der Frist bewegt sich nicht.
  const bulkPillLayerEl = document.createElement('div');
  bulkPillLayerEl.className = 'bulk-pill-layer';
  bulkPillLayerEl.id = BULK_PILL_LAYER;

  // DIE UNTERE SHELL-ZONE IST EIN STAPEL, KEIN ÜBEREINANDER. Beide
  // Toast-Container standen bis hierher einzeln auf demselben `bottom` und
  // hätten sich gegenseitig verdeckt, sobald eine höfliche und eine bestimmte
  // Meldung zusammentrafen; die Pille wäre die dritte auf derselben Stelle
  // gewesen. Als Kinder einer Spalte stapeln sie sich stattdessen.
  const bottomStack = document.createElement('div');
  bottomStack.className = 'shell-bottom-stack';
  bottomStack.append(bulkPillLayerEl, toastContainerPolite, toastContainerAssertive);

  const routeAnnouncer = document.createElement('div');
  routeAnnouncer.id = 'route-announcer';
  routeAnnouncer.className = 'sr-only';
  routeAnnouncer.setAttribute('aria-live', 'polite');
  routeAnnouncer.setAttribute('aria-atomic', 'true');

  // `bottomStack` steht VOR der Nav und nicht am Ende der Shell (Critique
  // 2026-08-13). Die Pille darin ist eine Bedienung für die Liste, die gerade
  // darüber steht - in der Tabfolge lag sie aber hinter der Liste, hinter dem
  // FAB, hinter der Nav und hinter dem unsichtbaren Suchfeld: gemessen Station
  // 47 von 49 auf /contacts. Wer eine Zeile abhakt und die Aktion mit der
  // Tastatur erreichen will, tabbte durch die ganze Seite. Jetzt ist es 27.
  //
  // NICHT weiter nach vorn, obwohl die Pille inhaltlich zur Liste gehört: die
  // FAB-Schicht muss laut #634 unmittelbar zwischen Scrollport und Nav hängen,
  // und ein Guard prüft genau diese Nachbarschaft. Zwischen FAB und Nav ist der
  // erste Platz, der beide Zusagen hält.
  //
  // Sichtbar ändert das nichts: der Stapel ist `position: fixed` und trägt
  // `--z-toast`, seine Lage kommt aus der Regel, nicht aus der Reihenfolge.
  const shellNodes = [skipLink, sidebar, main, fabLayer, bottomStack, bottomNav];
  if (backdrop)   shellNodes.push(backdrop);
  if (moreSheet)  shellNodes.push(moreSheet);
  shellNodes.push(searchOverlay, routeAnnouncer);
  container.replaceChildren(...shellNodes);
  // Der Stapel weicht den Knoepfen offener Dialoge aus (#1160, Begruendung in
  // utils/toast-placement.js). Ein neuer Shell-Aufbau baut einen neuen Stapel,
  // also geht der Beobachter des alten mit.
  _stopToastPlacement?.();
  _stopToastPlacement = watchToastPlacement(bottomStack);
  // Die Kapsel ist ein NEUER Knoten; der Beobachter des Tab-Indikators haengt
  // sonst am verworfenen (siehe observeNavCapsule weiter unten).
  observeNavCapsule();
  applySidebarCollapsed(localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === '1');
  updateBranding(routerState.currentPath || '/');

  // Klicks auf alle Nav-Links, auch auf die, die rebuildNavigation() spaeter
  // baut (Begruendung in shell/nav-links.ts).
  wireNavLinks([sidebar, bottomNav, moreSheet], navLinkActions);

  // Prefetch auf Absicht: Hover (Desktop) und Pointer-Press (feuert vor dem
  // Klick, deckt Touch ab) wärmen Modul + CSS des Ziels vor. Delegation über
  // bubblende Events (mouseover/pointerdown) — pointerenter würde nicht bubbeln.
  const prefetchFromEvent = (e) => {
    const el = e.target.closest?.('[data-route]');
    // Die Query faellt fuer BEIDE Quellen weg (#1821): eine Inhaltszeile
    // traegt ihr Ziel samt Query in `data-route` (`/shopping?list=7`,
    // `/calendar?open=..`), und `prefetchRoute` findet Routen nur am Pfad.
    if (el) prefetchRoute(prefetchPathOf(el.dataset));
  };
  container.addEventListener('mouseover', prefetchFromEvent);
  container.addEventListener('pointerdown', prefetchFromEvent);

  const openSearch = initSearch(container);
  shellState._openSearch = openSearch;
  initMoreSheet(container, openSearch);
  initOfflineBanner();
  initKeyboardShortcuts();

  // Hauptnavigation im Leerlauf vorwärmen — die erste Modulnavigation soll
  // ohne Kaltstart-Wasserfall auskommen.
  warmPrimaryRoutes();
}

function loadReminderStyles() {
  if (document.querySelector('link[href="/styles/reminders.css"]')) return;
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = '/styles/reminders.css';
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

function initOfflineBanner() {
  window.addEventListener('online', refreshOfflineBanner);
  window.addEventListener('offline', refreshOfflineBanner);
  refreshOfflineBanner();
}

/**
 * Initialisiert die Suchfunktion (Overlay + API-Calls).
 */
// Die Palette hinter ⌘K (Re-Critique 2026-09-28, A1 P2-1): zuerst ORTE und
// HANDLUNGEN, dann Daten. Die Orte sind genau die Ziele der Navigation
// (navItems - abgeschaltet, gesperrt oder ausgeblendet faellt heraus), dazu die
// Einstellungsblaetter aus derselben Suche wie in den Einstellungen; die
// Handlungen sind die Anlege-Aktionen (utils/search-sections.js NEW_ACTIONS),
// nur wo der Betrachter schreiben darf.
function paletteLocal(q) {
  const targets = navItems();
  const places = targets.map((item) => ({
    label: item.label, route: item.navHref ?? item.path, module: item.module, icon: item.icon,
  }));
  const settings = [];
  if (routerState.currentUser && targets.some((item) => item.module === 'settings')) {
    const found = searchSettings(q, { user: routerState.currentUser, translate: t });
    const settingsLabel = t('nav.settings');
    found.leaves.forEach((leaf) => settings.push({
      label: settingsLeafLabel(leaf, t), route: leaf.path, context: settingsLabel, module: 'settings',
    }));
    found.sections.forEach(({ leaf, section, label }) => settings.push({
      label, route: settingsSectionUrl(leaf, section.id), context: settingsLeafLabel(leaf, t), module: 'settings',
    }));
    found.options.forEach(({ leaf, key, label }) => settings.push({
      label, route: settingsOptionUrl(leaf, key), context: settingsLeafLabel(leaf, t), module: 'settings',
    }));
  }
  const visible = new Set(targets.map((item) => item.module));
  const verb = t('search.newSection');
  const actions = NEW_ACTIONS
    .filter((action) => visible.has(action.module) && navModuleAccess(action.module) === 'write')
    .map((action) => ({
      label: t(action.labelKey), route: action.route, module: action.module,
      context: t(`nav.${action.module}`), verb, create: true,
    }));
  // Hilfe hat keine Seite, nur ein Blatt - am Desktop lag sie hinter dem
  // Avatar (R14, A1 P3-6). Die Tastenkombinationen stehen im Hilfeblatt.
  const commands = [
    { label: t('nav.help'), run: () => showHelpModal() },
    { label: t('shortcuts.help'), run: () => showHelpModal() },
    { label: t('nav.changelog'), run: () => showChangelogModal() },
  ];
  return paletteCommands(q, { places, settings, actions, commands });
}

function initSearch(container) {
  const searchClose = container.querySelector('#search-close');
  const overlay      = container.querySelector('#search-overlay');
  const input        = container.querySelector('#search-input');
  const results      = container.querySelector('#search-results');
  const status       = container.querySelector('#search-status');
  if (!overlay || !input || !results) return null;

  // Das Feld ist eine Combobox ueber der Trefferliste (Re-Critique
  // 2026-09-28, A1 P1-1): Enter oeffnet die markierte Zeile, Pfeiltasten
  // bewegen nur die Markierung, der Fokus bleibt im Feld. Nach jedem Rendern
  // liest `combo.refresh()` die Zeilen neu ein (utils/palette-combobox.js).
  const combo = wirePaletteCombobox({ input, listbox: results });

  function setStatus(text) {
    if (status) status.textContent = text || '';
  }

  // Leichtgewichtiger Focus Trap für das Search Overlay.
  // Eigenständig (kein modal.js), da modul-globale Variablen in modal.js
  // bei gleichzeitig offenem Modal überschrieben würden.
  let _searchTrapHandler = null;
  let lastFocusedBeforeSearch = null;

  // Leerzustand mit Erwartungshilfe + Direktsprung: statt einer leeren Fläche
  // erklärt die Lead-Zeile, was ab 2 Zeichen durchsucht wird, und darunter
  // führen Scope-Kacheln direkt ins jeweilige Modul (Critique P1: der leere
  // Zustand war der wertvollste, aber ungenutzte Moment der Palette).
  function renderSearchHint() {
    results.replaceChildren();
    results.removeAttribute('aria-busy');
    setStatus('');
    results.appendChild(emptyHintEl(t('search.emptyHint')));

    // ZULETZT BESUCHT UND NEU ANLEGEN STATT 19 KACHELN (R22 D16). Die leere
    // Palette zeigte jedes Ziel der Seitenleiste als Kachel - dieselbe Liste
    // ein zweites Mal, 442px am Laptop, 771px am Telefon. Die Palette ist fuer
    // den Wiederholer da: oben die zuletzt besuchten Orte (hoechstens fuenf,
    // lokal je Konto, der offene Ort nicht), darunter die haeufigsten
    // Anlege-Befehle. Beides als Zeilen in der Bauart der Treffer
    // (paletteRowsSection), mit dem Siegel ihres Moduls. Noch nichts besucht
    // (erste Sitzung): die ersten Ziele der Navigation, als „Gehe zu".
    const targets = navItems();
    const here = routerState._renderedModuleName;
    const recent = visibleRecent(readRecent(safeLocalStorage(), routerState.currentUser?.id), recentPlace(targets))
      .filter((item) => item.module !== here)
      .slice(0, RECENT_MAX);
    const fallback = recent.length ? [] : targets
      .filter((item) => item.module !== 'dashboard' && item.module !== here)
      .slice(0, RECENT_MAX)
      .map((item) => ({ label: item.label, route: item.navHref ?? item.path, module: item.module }));
    const close = () => closeSearch({ restoreFocus: false });
    if (recent.length || fallback.length) {
      results.appendChild(paletteRowsSection(t(recent.length ? 'search.recentLabel' : 'search.goTo'), recent.length ? recent : fallback, {
        title: (item) => item.label,
        meta: (item) => item.context || '',
        go: (item) => navigate(item.route),
      }, close));
    }
    const visible = new Set(targets.map((item) => item.module));
    const actions = NEW_ACTIONS
      .filter((action) => visible.has(action.module) && navModuleAccess(action.module) === 'write')
      .slice(0, PALETTE_EMPTY_ACTIONS)
      .map((action) => ({ label: t(action.labelKey), route: action.route, module: action.module }));
    if (actions.length) {
      results.appendChild(paletteRowsSection(t('search.newSection'), actions, {
        title: (item) => item.label,
        go: async (item) => { await navigate(item.route); triggerPageFab(); },
        remember: false,
      }, close));
    }
    // Die Zeilen sind per Pfeil erreichbar, aber nichts ist vorgewaehlt:
    // Enter auf ein leeres Feld oeffnet keine.
    combo.refresh({ preselect: false });
    // Auch aus dem input-Handler (< 2 Zeichen) aufgerufen, wo openSearch die
    // Icons nicht nachzieht — daher hier selbst rendern.
    window.lucide?.createIcons({ el: results });
  }

  // Der Marker der Zurueck-Geste, solange die Suche offen ist (#871).
  let searchOverlayToken = null;
  let releaseSearchBackground = null;

  function openSearch() {
    // SCHON OFFEN: nur zurueck ins Feld. ⌘K gilt auch aus Eingabefeldern,
    // also auch aus dem Suchfeld selbst - ein zweiter Durchlauf merkte sich
    // das Suchfeld als Ausloeser (Fokus ginge beim Schliessen ins Leere) und
    // haengte einen zweiten Focus-Trap an, den closeSearch() nie abnimmt.
    if (overlay.classList.contains('search-overlay--visible')) {
      input.focus();
      input.select();
      return;
    }
    if (window._closeMoreSheet) window._closeMoreSheet({ restoreFocus: false });
    lastFocusedBeforeSearch = document.activeElement;
    if (searchOverlayToken === null) searchOverlayToken = pushOverlay(() => closeSearch());
    setOverlayInteractive(overlay, true);
    // Die Seite hinter der Suche ist gesperrt, solange sie offen ist
    // (utils/background-inert.js).
    releaseSearchBackground?.();
    releaseSearchBackground = inertOutside(overlay);
    overlay.classList.add('search-overlay--visible');
    if (!input.value.trim()) renderSearchHint();
    setTimeout(() => input.focus(), 50);
    if (window.lucide) window.lucide.createIcons({ el: overlay });

    _searchTrapHandler = createFocusTrap(overlay);
    overlay.addEventListener('keydown', _searchTrapHandler);
  }

  function closeSearch({ restoreFocus = true } = {}) {
    if (searchOverlayToken !== null) {
      const token = searchOverlayToken;
      searchOverlayToken = null;
      dropOverlay(token);
    }
    // Laufenden Debounce abbrechen: sonst feuert ein noch offener Timer nach dem
    // Schließen ins versteckte Overlay und macht eine Phantom-Live-Ansage.
    clearTimeout(searchTimer);
    setOverlayInteractive(overlay, false);
    releaseSearchBackground?.();
    releaseSearchBackground = null;
    overlay.classList.remove('search-overlay--visible');
    if (_searchTrapHandler) {
      overlay.removeEventListener('keydown', _searchTrapHandler);
      _searchTrapHandler = null;
    }
    input.value = '';
    results.replaceChildren();
    results.removeAttribute('aria-busy');
    combo.clear();
    setStatus('');
    if (restoreFocus) returnFocus(lastFocusedBeforeSearch);
  }

  if (searchClose) searchClose.addEventListener('click', closeSearch);

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && overlay.classList.contains('search-overlay--visible')) {
      closeSearch();
    }
  });

  // Pfeiltasten und Enter gehoeren dem Feld selbst (Combobox oben): die
  // Pfeile schoben frueher den Fokus in die Treffer, und Enter im Feld tat
  // nichts (A1 P1-1).

  const announceCount = (count, opts) => setStatus(paletteStatusText(count, opts, t));

  let searchTimer = null;
  input.addEventListener('input', () => {
    clearTimeout(searchTimer);
    const q = input.value.trim();
    if (q.length < 1) {
      renderSearchHint();
      return;
    }
    // ORTE UND HANDLUNGEN SOFORT, ohne Server und ab dem ersten Zeichen: sie
    // kennt der Client selbst. Die Daten kommen ab zwei Zeichen dazu.
    const local = paletteLocal(q);
    const onClose = () => closeSearch({ restoreFocus: false });
    if (q.length < 2) {
      // Ohne Ort und ohne Aktion bliebe die Flaeche leer: der Server wird
      // unter zwei Zeichen nicht gefragt, sein "Keine Ergebnisse" kommt nie.
      // Dann steht weiter der Hinweis mit den Kacheln.
      const localCount = local.places.length + local.actions.length;
      if (localCount === 0) {
        renderSearchHint();
        return;
      }
      renderSearchResults(results, null, onClose, { local, query: q });
      combo.refresh();
      results.setAttribute('aria-busy', 'false');
      announceCount(localCount);
      return;
    }
    renderSearchResults(results, null, onClose, { local, query: q });
    combo.refresh();
    searchTimer = setTimeout(async () => {
      // Ladezustand erst wenn der Fetch wirklich startet (nach dem Debounce):
      // Skeletons + „Suche läuft…" unter den Orten statt einer eingefroren
      // wirkenden Fläche auf langsamem Home-Server (Critique P1).
      results.setAttribute('aria-busy', 'true');
      results.insertAdjacentHTML('beforeend', renderSkeletonList({ rows: 4, lines: 2 }));
      setStatus(t('search.loading'));
      try {
        const data = await api.get(`/search?q=${encodeURIComponent(q)}`);
        const { count, createLabel } = renderSearchResults(results, data, onClose, { local, query: q });
        // Die Daten kommen UNTER die Orte: eine schon bewegte Markierung
        // bleibt, wo sie ist; war noch keine gesetzt, steht sie jetzt oben.
        combo.refresh({ keep: true });
        results.setAttribute('aria-busy', 'false');
        announceCount(count, { createLabel });
      } catch {
        // Fehler nicht verschlucken: sichtbare Meldung statt „wirkt wie 0 Treffer".
        // Die Ansage besitzt #search-status; der sichtbare Text bleibt rein
        // visuell (kein role=status), sonst läse der Screenreader ihn doppelt.
        // Die Orte bleiben stehen - sie brauchen den Server nicht.
        renderSearchResults(results, null, onClose, { local, query: q, silent: true });
        results.setAttribute('aria-busy', 'false');
        results.appendChild(emptyHintEl(t('search.error')));
        combo.refresh({ keep: true });
        setStatus(t('search.error'));
      }
    }, 300);
  });

  return openSearch;
}

/** Wie viele Anlege-Befehle die leere Palette zeigt (R22 D16: vier bis sechs). */
const PALETTE_EMPTY_ACTIONS = 5;

/**
 * ZULETZT BESUCHT (R22 D16): jeder Modulbesuch landet in der Liste der leeren
 * Palette, nicht nur ein Ort, der aus ihr geoeffnet wurde. Gemerkt wird das
 * Navigationsziel (der Eintrag der Seitenleiste), nie ein `?open=` oder ein
 * Datensatz - dieselbe Zusage wie in R19: nur Ziel und Modul. Die Uebersicht
 * ist der Ausgangspunkt, kein Ziel; Einstellungen merkt sich das Blatt selbst
 * ueber die Palette.
 */
function rememberVisitedPlace(route) {
  if (!route?.module || route.module === 'dashboard' || route.module === 'settings') return;
  const target = navItems().find((nav) => nav.module === route.module);
  if (!target) return;
  const item = { route: target.navHref ?? target.path, module: target.module };
  rememberRecent(safeLocalStorage(), routerState.currentUser?.id, { route: item.route, module: item.module });
}

/**
 * Der Name eines gemerkten Orts, frisch aus dem, was der Betrachter JETZT
 * sehen darf: ein Navigationsziel aus `targets` (navItems), ein
 * Einstellungsblatt ueber `findSettingsLeaf` (prueft die Sichtbarkeit). Was
 * nicht aufloest, liefert null und faellt aus der Liste.
 */
function recentPlace(targets) {
  const byRoute = new Map(targets.map((item) => [item.navHref ?? item.path, item]));
  const visible = new Set(targets.map((item) => item.module));
  return ({ route, module }) => {
    if (!visible.has(module)) return null;
    const place = byRoute.get(route);
    if (place) return { label: place.label };
    if (module !== 'settings') return null;
    const leaf = findSettingsLeaf(route.split(/[?#]/)[0], routerState.currentUser);
    return leaf ? { label: settingsLeafLabel(leaf, t), context: t('nav.settings') } : null;
  };
}

/**
 * Eine Gruppe Palettenzeilen ohne Suchwort - dieselbe Bauart wie die Treffer
 * (`.search-section` + `.search-result`), damit Combobox, Pfeiltasten und
 * Haut dieselben sind (utils/palette-combobox.js zaehlt `.search-result`).
 */
function paletteRowsSection(label, items, { title, meta, go, remember = true }, onClose) {
  const section = document.createElement('div');
  section.className = 'search-section';
  const heading = document.createElement('h3');
  heading.className = 'search-section__heading';
  heading.textContent = label;
  const rows = document.createElement('div');
  rows.className = 'search-section__rows';
  for (const item of items) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'search-result';
    // Das Siegel des Ziels, wie unter „Gehe zu" (R20): die Gruppe mischt Module.
    if (item.module && MODULE_ICON[item.module]) {
      btn.classList.add('search-result--sealed');
      const sealEl = document.createElement('span');
      sealEl.className = 'module-seal module-seal--sm search-result__seal';
      sealEl.setAttribute('aria-hidden', 'true');
      sealEl.style.setProperty('--seal-accent', moduleAccentVar(item.module));
      sealEl.appendChild(moduleIconEl(MODULE_ICON[item.module]));
      btn.appendChild(sealEl);
    }
    const titleEl = document.createElement('span');
    titleEl.className = 'search-result__title';
    titleEl.textContent = title(item);
    btn.appendChild(titleEl);
    const metaText = meta?.(item) || '';
    if (metaText) {
      const metaEl = document.createElement('span');
      metaEl.className = 'search-result__meta';
      metaEl.textContent = metaText;
      btn.appendChild(metaEl);
    }
    btn.addEventListener('click', () => {
      onClose();
      if (remember) rememberRecent(safeLocalStorage(), routerState.currentUser?.id, { route: item.route, module: item.module });
      go(item);
    });
    rows.appendChild(btn);
  }
  section.append(heading, rows);
  return section;
}

/**
 * Der Befehl fuer „kein Treffer": die Eingabe als neue Aufgabe - oder null,
 * wo Aufgaben fehlen (abgeschaltet, ausgeblendet) oder nur zu lesen sind.
 */
function createTaskFromQuery(query) {
  const title = String(query ?? '').trim();
  if (!title) return null;
  if (!navItems().some((item) => item.module === 'tasks') || navModuleAccess('tasks') !== 'write') return null;
  return {
    label: t('search.createTaskNamed', { title }), route: '/tasks', module: 'tasks',
    context: t('nav.tasks'), create: true, prefillTitle: title,
  };
}

/**
 * Traegt den gesuchten Titel ins Formular „Neue Aufgabe", das triggerPageFab
 * gerade oeffnet. Das Formular entsteht asynchron (Seitenaufbau, Modal);
 * gewartet wird hoechstens eine Sekunde, und ein Feld, in das schon jemand
 * tippt, bleibt, wie es ist.
 */
function prefillNewTaskTitle(title, { frames = 60 } = {}) {
  let left = frames;
  const step = () => {
    const input = document.querySelector('#shared-modal-overlay #task-title');
    if (input) {
      if (!input.value) {
        input.value = title;
        input.dispatchEvent(new Event('input', { bubbles: true }));
      }
      return;
    }
    if (--left > 0) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

/** Text mit markierten Fundstellen als Knoten (`<mark>`), ohne innerHTML. */
function appendMarked(el, text, query) {
  for (const seg of markSegments(text, query)) {
    if (seg.mark) {
      const mark = document.createElement('mark');
      mark.className = 'search-result__hit';
      mark.textContent = seg.text;
      el.appendChild(mark);
    } else {
      el.appendChild(document.createTextNode(seg.text));
    }
  }
}

/**
 * Rendert die Palette: Orte und Aktionen (lokal) vor den Datentreffern.
 * `data` ist null, solange der Server nicht geantwortet hat (oder unter zwei
 * Zeichen gar nicht gefragt wird).
 * @returns {{ count: number, createLabel: string|null }} Zahl aller waehlbaren
 *   Zeilen fuer die Ansage - die Zeile „als Aufgabe anlegen" zaehlt mit, und
 *   ihr Text steht in `createLabel`, damit die Ansage sie nennt.
 */
function renderSearchResults(container, data, onClose, { local = { places: [], actions: [] }, query = '', silent = false } = {}) {
  container.replaceChildren();
  const localCount = local.places.length + local.actions.length;
  const total = localCount + (data ? searchResultCount(data) : 0);

  // KEIN TREFFER IST EIN ANFANG (R20, Re-Critique 2026-10-17 A1 P2-4): wer
  // etwas sucht, das es nicht gibt, will es oft gerade anlegen. Unter dem
  // Leerzustand steht dann EIN Befehl, „<Eingabe>" als Aufgabe anzulegen -
  // nur, wo der Betrachter Aufgaben schreiben darf, und erst, wenn der Server
  // geantwortet hat (vorher waere „nichts gefunden" eine Vermutung).
  const createTask = total === 0 && data && !silent ? createTaskFromQuery(query) : null;
  if (total === 0 && !createTask) {
    if (data && !silent) container.appendChild(emptyHintEl(t('search.noResults')));
    return { count: 0, createLabel: null };
  }

  // Aktivitätstyp lokalisieren (Preset via labelKey, Freitext unverändert).
  const activityLabel = (item) => {
    const preset = activityType(item.title);
    return preset ? t(preset.labelKey) : item.title;
  };

  // Die Suche ist DIE Mischstelle der App (Herkunfts-Regel, Block 2): jede
  // Sektion traegt das Markensiegel ihres Herkunftsmoduls im Kopf; innerhalb
  // der Sektion ist die Herkunft damit selbstverstaendlich, die Zeilen
  // bleiben siegelfrei. Die Zeilen selbst liegen in GENAU EINEM Traeger
  // (Zeilenlisten-Regel) statt als Karte pro Treffer.
  function makeSection(label, sealModule, items, { route, title, meta, go, remember = false, rowSeals = false }) {
    if (!items.length) return;
    const section = document.createElement('div');
    section.className = 'search-section';
    const heading = document.createElement('h3');
    heading.className = 'search-section__heading';
    if (sealModule) {
      const sealEl = document.createElement('span');
      sealEl.className = 'module-seal module-seal--sm';
      sealEl.setAttribute('aria-hidden', 'true');
      sealEl.style.setProperty('--seal-accent', moduleAccentVar(sealModule));
      sealEl.appendChild(moduleIconEl(MODULE_ICON[sealModule]));
      heading.appendChild(sealEl);
    }
    heading.appendChild(document.createTextNode(label));
    section.appendChild(heading);
    const rows = document.createElement('div');
    rows.className = 'search-section__rows';
    items.forEach((item) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'search-result';
      // DAS SIEGEL AN DER ZEILE, WO DIE SEKTION GEMISCHT IST (R20): unter
      // „Gehe zu" und „Neu anlegen" stehen Ziele aus vielen Modulen, und ohne
      // Siegel sah „Neuer Termin" aus wie „Neue Aufgabe". Datensektionen
      // tragen es weiter im Kopf - dort ist die Herkunft eine.
      if (rowSeals && item.module && MODULE_ICON[item.module]) {
        btn.classList.add('search-result--sealed');
        const sealEl = document.createElement('span');
        sealEl.className = 'module-seal module-seal--sm search-result__seal';
        sealEl.setAttribute('aria-hidden', 'true');
        sealEl.style.setProperty('--seal-accent', moduleAccentVar(item.module));
        sealEl.appendChild(moduleIconEl(MODULE_ICON[item.module]));
        btn.appendChild(sealEl);
      }
      const titleEl = document.createElement('span');
      titleEl.className = 'search-result__title';
      appendMarked(titleEl, title(item), query);
      btn.appendChild(titleEl);
      // Zweitzeile: Datum/Detail (Audit A1-14) und - steht das Suchwort nicht
      // im Titel - der Ausschnitt, in dem es steht (A1 P2-2). Ohne ihn las sich
      // "sch" -> "Klavier üben" wie ein Zufall.
      const metaText = meta?.(item) || '';
      const excerpt = item.excerpt || '';
      if (metaText || excerpt) {
        const metaEl = document.createElement('span');
        metaEl.className = 'search-result__meta';
        appendMarked(metaEl, [metaText, excerpt].filter(Boolean).join(' · '), query);
        btn.appendChild(metaEl);
      }
      btn.addEventListener('click', () => {
        onClose();
        // Gemerkt wird ein ZIEL (Ort, Einstellung, Datentreffer), kein Befehl
        // und keine Anlege-Aktion - die Liste heisst "Zuletzt geoeffnet".
        // NUR ORTE, nur Ziel und Modul - nie ein Name, nie ein Datentreffer
        // (Sicherheits-Review R19, utils/search-sections.js).
        if (remember && !item.run && item.route) {
          rememberRecent(safeLocalStorage(), routerState.currentUser?.id, { route: item.route, module: item.module });
        }
        if (go) go(item);
        else navigate(route(item));
      });
      rows.appendChild(btn);
    });
    section.appendChild(rows);
    container.appendChild(section);
  }

  if (createTask) container.appendChild(emptyHintEl(t('search.noResults')));

  // 1. GEHE ZU - Navigationsziele und Einstellungsblaetter.
  makeSection(t('search.goTo'), null, local.places, {
    remember: true,
    rowSeals: true,
    title: (item) => item.label,
    meta: (item) => item.context || '',
    go: (item) => (item.run ? item.run() : navigate(item.route)),
  });

  // 2. DATEN - Reihenfolge, Ueberschrift, Ziel und Zweitzeile je Trefferart:
  // utils/search-sections.js (test:search-permissions prueft sie gegen die
  // Antwort des Servers). SIE STEHEN VOR DEN ANLEGE-BEFEHLEN (R20, Re-Critique
  // 2026-10-17, Alex): wer „Zahnarzt" tippt, sucht den Termin, nicht „Neuer
  // Termin" - bei 1280x800 lagen die Treffer unter sechs Befehlen und der Falz.
  // `dateKey` ist der Kalendertag in der ANZEIGEZONE: der Termin-Treffer baut
  // daraus den Tag seines Links (#1607), und ein synchronisierter Termin liegt
  // als Instant in der Zeile - sein UTC-Tag waere der falsche.
  const fmt = {
    dateText, formatTime, activityLabel, dateKey: zonedDateKey,
    eventTitle: (item) => localizeBirthdayEvent(item).title,
    archivedText: () => t('tasks.statusArchived'),
  };
  if (data) {
    SEARCH_SECTIONS.forEach((section) => {
      const hits = Array.isArray(data?.[section.bucket]) ? data[section.bucket] : [];
      makeSection(t(section.labelKey), section.module, hits, {
        route: (item) => section.route(item, fmt),
        title: (item) => (section.label ? section.label(item, fmt) : item.title),
        meta: section.meta ? (item) => section.meta(item, fmt) : null,
      });
    });
  }

  // 3. NEU ANLEGEN - die Seite oeffnen und ihre Primaeraktion ausloesen, genau
  //    wie der Kurzbefehl `n` (triggerPageFab: nichts, wo kein FAB zu sehen ist).
  //    Ohne jeden Treffer steht hier allein „als Aufgabe anlegen".
  makeSection(t('search.newSection'), null, createTask ? [createTask] : local.actions, {
    rowSeals: true,
    title: (item) => item.label,
    meta: (item) => item.context || '',
    go: async (item) => {
      await navigate(item.route);
      triggerPageFab();
      if (item.prefillTitle) prefillNewTaskTitle(item.prefillTitle);
    },
  });

  // Die Siegel-Icons kommen als data-lucide-Platzhalter; der Treffer-Pfad
  // rendert sie selbst (der Leerzustands-Pfad tut es bereits genauso).
  window.lucide?.createIcons({ el: container });

  return createTask ? { count: 1, createLabel: createTask.label } : { count: total, createLabel: null };
}

// Read-only-Modus für ein Modul anwenden (#467): FAB via <html data-module-readonly>
// ausblenden (CSS) und einen erklärenden Banner oben in die Seite einfügen.
// navModuleAccess liefert 'write' für nicht-gateable Module (Dashboard, Settings,
// Third-Party), sodass diese nie fälschlich als read-only markiert werden.
/**
 * Die Seitenwurzel eines Erweiterungsmoduls: `.app-page` im erklaerten Modus,
 * mit `--page-measure` gesetzt und `page.width` als Verfeinerung daran
 * (layout.css). Das Modul bekommt DIESE Wurzel als `container` und baut darin
 * Kopf und Koerper mit den Helfern aus /utils/page-layout.ts - Geometrie
 * gehoert dem Kern, nicht dem Modul.
 *
 * Der Modus ist serverseitig normalisiert (services/modules.js); der Rueckfall
 * hier faengt nur einen manipulierten oder veralteten Listeneintrag ab.
 */
function mountExtensionPage(wrapper, thirdPartyModule) {
  const page = thirdPartyModule?.page || {};
  const mode = COMPOSITION_MODES.includes(page.composition) ? page.composition : 'reading';
  const root = document.createElement('div');
  root.className = `app-page app-page--${mode} extension-page`;
  root.dataset.composition = mode;
  if (page.width) root.dataset.pageWidth = String(page.width);
  wrapper.appendChild(root);
  return root;
}

/**
 * Die Module, in denen ein Wandtablett trotz `read` etwas TUN kann (#1209):
 * eine Aufgabe abhaken und eine Einloesung beantragen.
 *
 * DIE WAHRHEIT STEHT AUF DEM SERVER (`DISPLAY_WRITE_ROUTES` in
 * server/display-scopes.js), und diese Liste hier ist bewusst KEINE zweite
 * davon - sie steuert nichts als einen Hinweistext. Liefe sie auseinander,
 * waere die Folge ein ueberfluessiges oder ein fehlendes Band, nie ein Recht
 * mehr oder weniger. Deshalb kostet sie auch keinen zusaetzlichen Aufruf: ein
 * Feld in `/auth/me` waere der genauere Weg und fuer diesen Nutzen zu teuer.
 */
const DISPLAY_ACTING_MODULES = ['tasks', 'rewards'];

function applyModuleReadonly(moduleName, pageWrapper) {
  const readOnly = navModuleAccess(moduleName) === 'read';
  // DAS BAND WIDERSPRAECHE SONST DEM KNOPF DARUNTER. Ein Tablett traegt auf
  // Aufgaben und Belohnungen `read`, und das stimmt fuer alles ausser den zwei
  // Handlungen, die es hat - „Aenderungen sind nicht moeglich" liest sich davor
  // wie ein Fehler des Geraets, waehrend die Zeile darunter sich abhaken laesst
  // (im Browser gemessen). Ein widerspruechlicher Hinweis ist schlechter als
  // keiner; das Band bleibt ueberall sonst, auch am Display.
  if (readOnly && routerState.currentUser?.access_scope === 'display'
    && DISPLAY_ACTING_MODULES.includes(moduleName)) {
    document.documentElement.toggleAttribute('data-module-readonly', true);
    return;
  }
  document.documentElement.toggleAttribute('data-module-readonly', readOnly);
  if (!readOnly || !pageWrapper || pageWrapper.querySelector('.module-readonly-banner')) return;
  const banner = document.createElement('div');
  banner.className = 'module-readonly-banner';
  banner.setAttribute('role', 'status');
  banner.insertAdjacentHTML(
    'afterbegin',
    `<i data-lucide="eye" aria-hidden="true"></i><span>${esc(t('settings.permReadOnlyBanner'))}</span>`,
  );
  pageWrapper.insertBefore(banner, pageWrapper.firstChild);
  window.lucide?.createIcons({ el: banner });
}

// --------------------------------------------------------
// Toast-Benachrichtigungen (global)
// --------------------------------------------------------

// showToast lebt in utils/toast-show.js (Frist mit Pause, Ansage trotz
// Erfolgs-Zaehler); window.yuvomi.showToast unten reicht sie weiter.

// --------------------------------------------------------
// Event-Listener
// --------------------------------------------------------

// Die Zuordnung Fehler -> Satz lebt in utils/friendly-error.js (#1640), damit
// sie ohne Browser pruefbar ist. Fehlerbildschirm und Rejection sagen
// unhandledErrorSentence, nie den Text des Servers (#1909).

// --------------------------------------------------------
// Globale Fehler-Handler (Error Boundary)
// --------------------------------------------------------

/* „ResizeObserver loop completed with undelivered notifications" IST KEIN
 * FEHLER, sondern eine Zustellnotiz. Die Spezifikation verlangt sie, sobald ein
 * Observer-Callback das Layout so aendert, dass eine weitere Runde faellig
 * wird: der Browser verschiebt diese Runde auf den naechsten Frame und meldet
 * die Verschiebung ueber `window.onerror`. Danach ist alles zugestellt.
 *
 * GEMESSEN, NICHT VERMUTET (2026-08-10): auf dem Dashboard feuerte die Meldung
 * zweimal beim Laden - und jeder Nutzer sah dafuer einen roten „Ein
 * unerwarteter Fehler ist aufgetreten". Instrumentiert man die beiden
 * Observer der Shell (wireScrollFade, observeNavCapsule), laufen sie 1x bzw.
 * 2x und nie mehr als einmal je Frame. Es gibt also keine Schleife, die man
 * zumachen koennte; die Meldung beschreibt den Normalfall.
 *
 * DER FILTER IST ABSICHTLICH ENG. Er nennt genau diese eine Meldung (Chrome
 * schreibt sie in zwei Fassungen, „...loop limit exceeded" ist die aeltere).
 * Ein `catch`-all ueber alle Meldungen ohne `e.error` waere die bequeme
 * Variante und wuerde echte Fehler aus fremden Ursprüngen mitverschlucken. */
const RESIZE_OBSERVER_NOTICE = /^ResizeObserver loop/;

window.addEventListener('error', (e) => {
  // Ressource-Ladefehler (z.B. fehlgeschlagenes Bild): ignorieren
  if (e.target && e.target !== window) return;
  if (RESIZE_OBSERVER_NOTICE.test(e.message || '')) return;
  console.error('[Yuvomi] Unbehandelter Fehler:', e.error ?? e.message);
  showToast(t('common.unexpectedError'), 'danger');
});

window.addEventListener('unhandledrejection', (e) => {
  // Auth-Fehler werden bereits von auth:expired behandelt
  if (e.reason?.status === 401) return;
  // Ein Abruf, den sein Aufrufer selbst abgebrochen hat (`api.get(path,
  // { signal })`), ist kein Fehler und bekommt weder Toast noch Konsolenzeile.
  if (isAbortError(e.reason)) {
    e.preventDefault();
    return;
  }
  console.error('[Yuvomi] Unbehandeltes Promise-Rejection:', e.reason);
  showToast(unhandledErrorSentence(e.reason), 'danger');
  e.preventDefault(); // Konsolenfehler unterdrücken (bereits geloggt)
});

// SW-Update: EIN Weg (utils/app-update.js). sw-register.js meldet den Wechsel
// von einem alten auf einen neuen Controller, hier wird die Shell als alt
// markiert und neu geladen, sobald es niemanden unterbricht.
//
// Ab `onStale` keine Seitenmodule mehr nachladen. Früher wurde an dieser Stelle
// der Modul-Cache dieses Routers geleert, damit die nächste Navigation frische
// Module lädt - wirkungslos: geleert wurde nur die eigene Map, während die
// Modul-Map des Dokuments die alten Abhängigkeiten weiter auflöst. Genau
// daraus entstand der Mischzustand aus #616.
//
// Die Nachricht `SW_UPDATED` des Workers liest hier niemand mehr: sie kommt
// auch beim Erstinstall, und ihr Hinweis kündigte 8 s lang einen Reload an,
// den sw-register.js längst nach 200 ms gefahren hatte (Critique R18). Der
// Worker schickt sie weiter, für Shells bis v2.75, die beim Update noch laufen.
const updateFlow = createUpdateFlow({
  document,
  isBusy: () => isUserBusy({ document, hasLeaveGuard, hasOpenOverlay }),
  reload: reloadOnce,
  onStale: () => { shellState.shellStale = true; },
  // Der Knopf lädt ohne Schleifenbremse: wer ihn drückt, hat entschieden.
  notify: () => showToast(t('common.updateAvailable'), 'default', 8000, {
    label: t('common.reload'),
    onClick: () => location.reload(),
  }),
  delayMs: UPDATE_RELOAD_DELAY_MS,
});
onServiceWorkerUpdate(() => updateFlow.announce());

// Browser zurück/vor
//
// EIN OFFENER DIALOG FAENGT DIE GESTE AB (#871). Auf dem Telefon ist die
// Wischgeste von links der Zurueck-Knopf, und ueber einem offenen Dialog meint
// sie den Dialog, nicht die Seite darunter. Vorher tat die App beides falsch
// herum: sie navigierte im Hintergrund und liess den Dialog stehen.
//
// Der Handler ist async, der Listener bleibt es nicht: `navigate()` darf erst
// laufen, wenn feststeht, dass die Geste NICHT fuer einen Dialog war - der
// Weg aus einem Formular mit ungespeicherten Aenderungen fragt zurueck und
// beantwortet die Frage erst danach.
window.addEventListener('popstate', (e) => {
  const target = e.state?.path || location.pathname;
  handleBackNavigation().then((overlay) => {
    // Eine Auswahl in Liste + Detail (`?open=`) ist ein Zustand DERSELBEN Seite:
    // der Baustein stellt ihn aus der Adresse wieder her, statt die Seite neu
    // zu zeichnen (utils/master-detail.js). Erst NACH den Dialogen gefragt -
    // ueber einem offenen Dialog meint die Geste den Dialog (#871).
    const handled = overlay || handleMasterDetailPopstate();
    if (!handled) navigate(target, false);
    // Die Seite bleibt, der Eintrag wechselt: ab jetzt gilt SEIN Schluessel
    // fuer das naechste Verlassen (D2).
    else if (!overlay) noteShownEntry();
  });
});

/* ES GIBT ZWEI ABGAENGE, UND SIE TEILEN SICH KEINEN CODE.
 *
 * Der bewusste Logout laeuft ueber `clearSession()`, der Sitzungsablauf ueber
 * `auth:expired` - beide raeumen auf, jeder fuer sich, und was nur in einem der
 * beiden steht, faellt auf dem anderen Weg durch. Genau das passierte mit den
 * per-user-Praeferenzen: `syncPreferencesOnce()` laedt einmal und kehrt danach
 * sofort zurueck, und An- wie Abmelden sind SPA-Navigationen. Wer also nicht
 * auf "Abmelden" drueckt, sondern dessen Sitzung ablaeuft, vererbte seine
 * ausgeblendeten Module dem naechsten Mitglied am selben Geraet - Ziele fehlten
 * in dessen Seitenleiste, waehrend das Einstellungsblatt sie als sichtbar
 * auswies, weil es frisch vom Server liest.
 *
 * `_disabledModules` bleibt bewusst STEHEN: der Wert ist haushaltweit, fuer
 * jedes Mitglied derselbe, und der Modul-Guard laeuft VOR dem Auth-Guard, der
 * die Praeferenzen nachlaedt. Ihn zu leeren gewaenne nichts und oeffnete ein
 * Fenster, in dem eine abgeschaltete Route wieder erreichbar waere. */
function forgetSessionState() {
  routerState.currentUser = null;
  // Eine ungepruefte Sitzung aus dem Abzug (#2293) endet mit.
  offlineSession.stop();
  routerState._preferencesLoaded = false;
  forgetZonePrefs();
  shellState._hiddenModules = new Set();
  shellState._moduleOrder = [];
  shellState._mobileNavOrder = [];
  // Offline-API-Cache leeren: Session-Ende → keine gecachten Daten zurücklassen,
  // die der nächste Nutzer am selben Gerät offline sehen könnte.
  clearApiCache();
  // Modulfarben gehoeren der Sitzung: der naechste Nutzer am selben Geraet
  // soll nicht die Farben des Vorgaengers sehen, bis /preferences antwortet.
  applyModuleColorOverrides(null);
  // Der Layout-Hinweis des Dashboards gehoert derselben Sitzung: ohne ihn sagt
  // das Skelett am geteilten Tablett das Raster des Vorgaengers voraus.
  forgetLayoutHint();
  // Gemerkte Scrollstände gehören zur Sitzung: der nächste Nutzer am selben
  // Gerät soll nicht auf den Positionen des vorigen landen.
  forgetScrollPositions();
  // Und die Zählstände der Modulkacheln aus demselben Grund.
  resetModuleCounts();
  // Ebenso die Zahlen an den Nav-Zielen (#868).
  resetNavBadges();
  // Was noch offen steht, geht mit der Sitzung zu (#871). SCHLIESSEN und nicht
  // nur vergessen: ein geteiltes Modal haengt an `document.body` und ueberlebt
  // das Abraeumen der Shell - ein bloss geleertes Register liesse es ueber der
  // Anmeldeseite stehen.
  closeAllOverlays();
  stopThirdPartyModulePolling();
  displaySettingsSync.stop();
  stopReminders();
  stopPush();
  // Die zuletzt geoeffneten Orte der Palette (R19): Ziele eines Kontos
  // gehoeren nicht dem naechsten am selben Geraet.
  forgetAllRecent(safeLocalStorage());
  // Und der Foto-Bildschirmschoner (#1919): ohne Sitzung fragt er nichts mehr
  // an - sein 401 zeichnete sonst die Anmeldeseite ueber ein halb
  // ausgefuelltes Formular. Scharf macht ihn navigate(), sobald es wieder
  // jemanden gibt.
  disarmScreensaver();
}

// --------------------------------------------------------
// Initialisierung
// --------------------------------------------------------
(async () => {
  try {
    // Vorab-Theme-Anwendung ohne Abhängigkeit von window.yuvomi
    const stored = localStorage.getItem('yuvomi-theme');
    if (stored === 'dark') {
      document.documentElement.setAttribute('data-theme', 'dark');
    } else if (stored === 'light') {
      document.documentElement.setAttribute('data-theme', 'light');
    } else {
      document.documentElement.removeAttribute('data-theme');
    }

    // Theme „Automatisch" (kein data-theme) folgt prefers-color-scheme rein per
    // CSS - applyTheme() feuert dabei nie. Der Modul-Akzent im Inline-Style
    // bliebe also beim Sonnenuntergang des Systems auf dem Hellmodus-Wert
    // stehen: derselbe Kontrast-Bruch wie beim manuellen Umschalten, nur ohne
    // Nutzeraktion. Der Listener zieht ihn nach; bei explizitem Theme ist der
    // Aufruf idempotent (dieselbe Farbe wird erneut aufgelöst). Die Statusbar
    // hängt an derselben Momentaufnahme, siehe refreshThemeColorForTheme.
    darkSchemeQuery?.addEventListener?.('change', () => {
      applyModuleAccentForRoute(currentRoute());
      refreshThemeColorForTheme();
    });

    // GLEICHZEITIG MIT DEN SPRACHDATEIEN (Critique R18): `/version`, die
    // Sitzungsfrage und das Seitenmodul haengen weder von der Sprache noch
    // voneinander ab. Vorher lief alles nacheinander - am gedrosselten Telefon
    // fuenf Rundreisen, rund 870 ms, bevor die Uebersicht ihre Daten anfragte.
    // Die Sitzungsfrage nur fuer eine Adresse, die eine Sitzung verlangt: die
    // Anmeldeseite hat nie `/auth/me` gefragt und tut es weiter nicht.
    const version = api.get('/version');
    // Der Abnehmer steht SOFORT: zwischen hier und dem Warten auf die Antwort
    // weiter unten liegt das Warten auf die Sprachdateien. Scheitert `/version` in dieser Zeit, haette
    // das Versprechen sonst keinen - der Browser meldet `unhandledrejection`,
    // und der globale Behandler zeigt einen roten Toast fuer einen Abruf, den
    // der catch unten ausdruecklich als unkritisch behandelt. Wer spaeter auf
    // die Antwort wartet, sieht den Fehler trotzdem.
    version.catch(() => {});
    // DIE POPOVER-API, WO SIE FEHLT (Phase 1a E): Chrome 105-113, Firefox
    // 115-124 und Safari 15.4-16 haben sie nicht, und ohne sie oeffnet kein
    // Menue. Der Polyfill laedt parallel zu den Sprachdateien und steht vor
    // dem ersten Seitenaufbau; ein Browser mit der API laedt nichts davon.
    const popoverReady = ensurePopoverApi();
    const startRoute = ROUTES.find((r) => r.path === location.pathname);
    if (!startRoute || startRoute.requiresAuth) {
      startHandoff.askSession();
    }
    // Nur ein Hinweis an den Browser (modulepreload): ausgefuehrt wird nichts,
    // und nach einem angekuendigten Update unterlaesst prefetchRoute() ihn (#616).
    prefetchRoute(location.pathname, { now: true });

    await initI18n();
    initExtensionI18n();
    try {
      const v = await version;
      routerState._setupRequired = v?.setup_required === true;
      if (v?.version) setAppVersion(v.version);
      if (v?.app_name) setAppName(v.app_name);
      startHandoff.holdVersion(v);
    } catch {
      routerState._setupRequired = false; // Fail-safe: kein Setup erzwingen
    }
    await popoverReady;
    // Was die erste Navigation nicht abgeholt hat, verfaellt mit ihr: eine
    // spaetere Anmeldung faende sonst die Antwort einer frueheren Sitzung vor.
    navigate(location.pathname, false).finally(() => startHandoff.expireStart());
  } catch (err) {
    console.error('[Router] Initialisierung fehlgeschlagen:', err);
    // renderError ersetzt den Inhalt von #app und nimmt den Ladebildschirm mit.
    renderError(document.getElementById('app'), err);
  }
})();

// Client-seitigen Sitzungszustand nach einem bewussten Logout zurücksetzen,
// damit die anschließende navigate('/login') nicht am currentUser-Guard
// hängenbleibt und kurz das Dashboard zeigt (#478). Der Server-Logout läuft
// separat über auth.logout().
function clearClientSession() {
  forgetSessionState();
  shellState._navBuiltForUserId = null;
}

// Die Shell als Import (Phase 4, B2, Entscheidung E2): Seiten importieren
// public/shell/navigation.ts, modules.ts und theme.ts statt window.yuvomi zu lesen.
// Der Router haelt den Zustand und registriert seine Funktionen dort, bevor die
// erste Seite zeichnet; window.yuvomi gibt dieselben Funktionen aus (Drittmodule
// und noch nicht umgezogene Aufrufer, Ratsche SHELL-GLOBAL).
shellNavigation.registerNavigation({
  navigate,
  // Die globale Suche fuer Seiten, die einen eigenen Einstieg anbieten (die
  // Uebersicht mobil, Re-Critique 2026-09-27 A1 P2-6) - dasselbe Overlay wie
  // Seitenleiste, Mehr-Blatt und Cmd-K.
  openSearch: () => shellState._openSearch?.(),
  replacePageFab: replaceShellPageFab,
  clearSession: clearClientSession,
  // Der Router reicht der Seite sein `/preferences` des Starts.
  // Begruendung in utils/start-handoff.js.
  takeStartPreferences: () => startHandoff.takePreferences(),
});
shellModules.registerModules({
  isModuleDisabled,
  // Die Anordnung der Seitenleiste, fuer die Modulblaetter der Einstellungen
  // (settings/registry.ts, settingsSheetsForDomain) - eine Reihenfolge, zwei Orte.
  moduleOrder: () => shellState._moduleOrder.slice(),
  setDisabledModules,
  setHiddenModules,
  setModuleOrder,
  setMobileNavOrder,
  refreshThirdPartyModules,
  // Ein Modul hat etwas geaendert, das an einem Nav-Ziel gezaehlt wird (#868).
  // Begruendung an `invalidateModuleCounts`.
  invalidateModuleCounts,
  // Die Uebersichtsseite reicht ihre `/dashboard`-Antwort herein, statt sie ein
  // zweites Mal holen zu lassen. Begruendung an `primeModuleCountsFrom`.
  primeModuleCountsFrom,
});
shellTheme.registerTheme({
  applyTheme: applyChosenTheme,
  setThemeColor,
  restoreThemeColor: () => updateThemeColorForRoute(currentRoute()),
});

// Globale Exporte: eine Sicht auf die Shell-Module, keine zweite Fassung.
// Explizit statt gespreizt: die register*-Funktionen bleiben privat, sonst
// koennte ein Drittmodul die Navigation umhaengen.
window.yuvomi = {
  navigate: shellNavigation.navigate,
  openSearch: shellNavigation.openSearch,
  replacePageFab: shellNavigation.replacePageFab,
  clearSession: shellNavigation.clearSession,
  takeStartPreferences: shellNavigation.takeStartPreferences,
  isModuleDisabled: shellModules.isModuleDisabled,
  moduleOrder: shellModules.moduleOrder,
  setDisabledModules: shellModules.setDisabledModules,
  setHiddenModules: shellModules.setHiddenModules,
  setModuleOrder: shellModules.setModuleOrder,
  setMobileNavOrder: shellModules.setMobileNavOrder,
  refreshThirdPartyModules: shellModules.refreshThirdPartyModules,
  invalidateModuleCounts: shellModules.invalidateModuleCounts,
  primeModuleCountsFrom: shellModules.primeModuleCountsFrom,
  applyTheme: shellTheme.applyTheme,
  setThemeColor: shellTheme.setThemeColor,
  restoreThemeColor: shellTheme.restoreThemeColor,
  showToast,
  // Die Modul-Marke einer Quittung, die erst nach einer Anfrage kommt (R24,
  // utils/toast-show.js): VOR dem `await` nehmen, als `{ scope }` reichen.
  feedbackScope,
};

// Legacy-Alias: Drittanbieter-Module unter modules/ wurden ggf. gegen die alte
// globale API `window.oikos` geschrieben. Ohne diesen Alias würfen ihre Aufrufe
// (window.oikos.navigate/showToast …) nach dem Rename, und der Router würde das
// Modul als fehlerhaft deaktivieren. Der Alias hält den Upgrade-Pfad nahtlos.
window.oikos = window.yuvomi;
