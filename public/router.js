/**
 * Modul: Client-Side Router
 * Zweck: SPA-Routing über History API ohne Framework, Auth-Guard, Seiten-Übergänge
 * Abhängigkeiten: api.js
 */

import { api, auth, isAbortError } from '/api.js';
import { canAccessNavModule, navModuleAccess, setExtensionNavMap } from '/permissions.js';
import { setExtensionModules, selectThirdPartyModuleList } from '/utils/extension-widgets.js';
import { initExtensionI18n, moduleDisplayLabel, reloadExtensionLocales } from '/utils/extension-i18n.js';
import { clearApiCache, onServiceWorkerUpdate, UPDATE_RELOAD_DELAY_MS } from '/sw-register.js';
import { forgetLayoutHint } from '/utils/dashboard-layout-hint.js';
import { initI18n, getLocale, t, formatTime, setWeekStart } from '/i18n.js';
import { dateText } from '/utils/date-format.js';
import { esc } from '/utils/html.ts';
import { initials } from '/utils/initials.js';
import { emptyHintEl, emptyStateEl } from '/utils/empty-state.js';
import { wireScrollFade, wireCollapsingHeader, watchNavCapsuleHeight, bindNavMinimize } from '/utils/ux.js';
import { glideSidebar } from '/utils/sidebar-glide.js';
import { TOAST_SURFACES } from '/utils/toast-surface.js';
import { inertOutside } from '/utils/background-inert.js';
import { showToast, endModuleFeedback, feedbackScope } from '/utils/toast-show.js';
import * as shellNavigation from '/shell/navigation.ts';
import * as shellModules from '/shell/modules.ts';
import * as shellTheme from '/shell/theme.ts';
import { unknownPathDetour, publicPathDetour, detourPaths } from '/utils/unknown-route.js';
import { createNavigate, prefetchPathOf, focusMainAfterNavigation, unlessAborted, isCurrentAddress } from '/utils/router-navigate.js';
import { pageMountTarget } from '/utils/page-mount.js';
import { rememberTapLink, takeTapLink } from '/utils/tap-link.ts';
import { unhandledErrorSentence } from '/utils/friendly-error.js';
import { BULK_PILL_LAYER, clearBulkPill } from '/utils/bulk-pill.js';
import { dismissFilterPopovers } from '/utils/filter-sheet.js';
import { watchToastPlacement } from '/utils/toast-placement.js';
import { COMPOSITION_MODES } from '/utils/page-layout.js';
import { applyModuleColorOverrides } from '/utils/module-color-overrides.js';
import { init as initReminders, stop as stopReminders } from '/reminders.js';
import { initPush, stopPush, reportWallPauseState } from '/push.js';
import { numberLocaleFor } from '/utils/region-presets.ts';
import { setDisplayTimeZone, zonedDateKey } from '/shared/timezone.ts';
import { rememberZonePrefs, forgetZonePrefs, noteZoneDecision } from '/utils/household-zone-hint.js';
import { isKitchenRoute, getLastKitchenRoute } from '/utils/kitchen-tabs.js';
import { ensurePopoverApi } from '/utils/popover-support.js';
import { swapPage, swapTheme } from '/utils/view-transition.js';
import { moduleAccentToken, moduleAccentVar } from '/utils/module-accent.js';
import { brandMarkSvg } from '/utils/brand-mark.js';
import { getLastHealthRoute, HEALTH_ROUTES } from '/utils/health-tabs.js';
import { SCHEDULE_ROUTES } from '/utils/schedule-tabs.js';
import { activityType } from '/utils/health-activity.js';
import { localizeBirthdayEvent } from '/utils/birthday-event.js';
import {
  SEARCH_SECTIONS, NEW_ACTIONS, searchResultCount, markSegments, paletteCommands, paletteStatusText,
  readRecent, rememberRecent, visibleRecent, forgetAllRecent, RECENT_MAX,
} from '/utils/search-sections.js';
import { buildHelpRows } from '/utils/help.js';
import { renderSkeletonList } from '/utils/skeleton.js';
import { wirePaletteCombobox } from '/utils/palette-combobox.js';
import { triggerPageFab, syncFabName, fabActionLabel } from '/utils/fab.js';
import { hasLeaveGuard, mayLeave } from '/utils/leave-guard.js';
import { createUpdateFlow, isUserBusy } from '/utils/app-update.js';
import { createStartHandoff } from '/utils/start-handoff.js';
import { showSessionUnreachable, showPageUnreachable, isUnreachableFailure } from '/utils/session-unreachable.js';
import { createOfflineSession } from '/utils/offline-session.js';
import { wireSheetDrag } from '/utils/sheet-drag.js';
import {
  handleBackNavigation, closeAllOverlays, consumeOverlayMarker,
  pushOverlay, dropOverlay, whenHistorySettled, historyStepPending, hasOpenOverlay,
} from '/utils/overlay-history.js';
import {
  applyNavBadges, setNavBadge, resetNavBadges, navBadgeRoutes,
  moduleCountsFrom, navBadgeCountsFrom,
} from '/utils/nav-badges.js';
import { isNewerVersion, displayVersion, releasesNewForMe, pendingUpdateFor, changelogReleasesToShow } from '/utils/version.js';
import { setMaxUploadBytes } from '/utils/upload-limit.js';
import { syncWallMode, onWallActiveChange, isWallActive } from '/utils/wall-mode.js';
import {
  rememberScrollPosition,
  scrollPositionFor,
  portPositionsFor,
  forgetScrollPositions,
  adoptEntryKey,
  entryKeyOf,
  captureScrollPorts,
  restoreScrollPorts,
  noteRestoringScroll,
} from '/utils/scroll-restore.js';
import { openModal, confirmModal, closeModal, bindModalsToPage, leaveModalRoute } from '/components/modal.js';
import { createDisplaySettingsSync } from '/utils/display-settings-sync.js';
import { armScreensaver, disarmScreensaver } from '/components/photo-screensaver.js';
import { installPopoverMenus } from '/utils/popover-menu.js';
import { placeSidebarNavItems, splitPinnedNavItems } from '/utils/sidebar-pinned.js';
import { prefersInkText } from '/utils/contrast.js';
import { handleMasterDetailPopstate } from '/utils/master-detail.js';
import '/components/datepicker.js';
import { NAV_ICONS, MODULE_ICON, moduleIconEl } from '/nav-icons.js';
import {
  RENAMED_SETTINGS_SOURCE_PATHS, SETTINGS_LEAVES, extensionSettingsPaths, findSettingsLeaf, setExtensionSettingsModules, settingsLeafLabel, searchSettings, settingsOptionUrl, settingsSectionUrl,
} from '/settings/registry.ts';
import {
  NAV_SECTION,
  navSectionEntryCounts,
  navSectionLabelKey,
  resolveMobileNavOrder,
  sortNavigationItems,
} from '/shell/module-order.ts';

/** Haelt die Minimier-Logik der Kapsel (bindNavMinimize); jeder Seitenwechsel faehrt sie aus. */
let navMinimizer = null;

// --------------------------------------------------------
// Routen-Definitionen
// Jede Route hat: path, page (dynamisch geladen), requiresAuth, module (für theme-color),
// titleKey (Locale-Key für den Dokumenttitel).
//
// WARUM DER TITEL HIER STEHT UND NICHT IN EINER ZWEITEN LISTE: er stand einmal
// daneben, in einer Map in routeTitle(). Die Liste wuchs, die Map nicht, und
// /forgot-password, /reset-password und /join lieferten „Yuvomi · Yuvomi" -
// WCAG 2.4.2 ist Level A, und es traf ausgerechnet die drei Wege, über die ein
// neues Familienmitglied hereinkommt (Audit 2026-08-08, P1-2). Eine Route ohne
// Titel soll auffallen, nicht still auf den App-Namen fallen; der Guard in
// test-frontend-audit.js prüft die Vollständigkeit gegen genau diese Tabelle.
//
// `titleKey: null` ist eine ERKLÄRTE Entscheidung, kein Loch: auf dem Anmelde-
// und dem Einrichtungsbildschirm IST der App-Name der Titel (siehe
// updateBranding) - dort steht noch keine Seite, auf die er sich beziehen könnte.
// --------------------------------------------------------
//
// Die Zugangsseiten teilen EIN Seitenblatt (`style`). Es stand bis R19 global in
// index.html und lag damit auch angemeldet auf jedem Start im Weg; als
// Seitenblatt laedt der Router es nur hier und wartet darauf (loadPageStyle).
const AUTH_STYLE = '/styles/auth.css';
const ROUTES = [
  { path: '/login',    page: '/pages/login/index.ts',    requiresAuth: false, module: null, style: AUTH_STYLE, titleKey: null },
  { path: '/setup',    page: '/pages/setup/index.ts',    requiresAuth: false, module: null, style: AUTH_STYLE, titleKey: null },
  { path: '/forgot-password', page: '/pages/forgot-password/index.ts', requiresAuth: false, module: null, style: AUTH_STYLE, titleKey: 'forgotPassword.title' },
  { path: '/reset-password',  page: '/pages/reset-password/index.ts',  requiresAuth: false, module: null, style: AUTH_STYLE, titleKey: 'resetPassword.title' },
  { path: '/join',     page: '/pages/join/index.ts',     requiresAuth: false, module: null, style: AUTH_STYLE, titleKey: 'join.title' },
  { path: '/pair',     page: '/pages/pair-display/index.ts', requiresAuth: false, module: null, style: AUTH_STYLE, titleKey: 'pairDisplay.title' },
  { path: '/',         page: '/pages/dashboard/index.ts', requiresAuth: true, module: 'dashboard', titleKey: 'dashboard.title' },
  { path: '/tasks',    page: '/pages/tasks/index.ts', requiresAuth: true, module: 'tasks',     titleKey: 'nav.tasks' },
  { path: '/shopping', page: '/pages/shopping/index.ts', requiresAuth: true, module: 'shopping',  titleKey: 'nav.shopping' },
  { path: '/meals',    page: '/pages/meals/index.ts', requiresAuth: true, module: 'meals',     titleKey: 'nav.meals' },
  { path: '/calendar', page: '/pages/calendar/index.ts', requiresAuth: true, module: 'calendar',  titleKey: 'nav.calendar' },
  { path: '/birthdays', page: '/pages/birthdays/index.ts', requiresAuth: true, module: 'birthdays', titleKey: 'nav.birthdays' },
  { path: '/notes',    page: '/pages/notes/index.ts', requiresAuth: true, module: 'notes',     titleKey: 'nav.notes' },
  { path: '/recipes',  page: '/pages/recipes/index.ts',  requiresAuth: true, module: 'recipes',   titleKey: 'nav.recipes' },
  { path: '/pantry',   page: '/pages/pantry/index.ts',   requiresAuth: true, module: 'pantry',    titleKey: 'nav.pantry' },
  { path: '/inventory', page: '/pages/inventory/index.ts', requiresAuth: true, module: 'inventory', titleKey: 'nav.inventory' },
  { path: '/contacts', page: '/pages/contacts/index.ts', requiresAuth: true, module: 'contacts',  titleKey: 'nav.contacts' },
  { path: '/budget',   page: '/pages/budget/index.ts',   requiresAuth: true, module: 'budget',    titleKey: 'nav.budget' },
  { path: '/documents', page: '/pages/documents/index.ts', requiresAuth: true, module: 'documents', titleKey: 'nav.documents' },
  { path: '/housekeeping', page: '/pages/housekeeping/index.ts', requiresAuth: true, module: 'housekeeping', titleKey: 'nav.housekeeping' },
  { path: '/waste', page: '/pages/waste/index.ts', requiresAuth: true, module: 'waste', titleKey: 'nav.waste' },
  { path: '/rewards',  page: '/pages/rewards/index.ts',   requiresAuth: true, module: 'rewards',   titleKey: 'nav.rewards' },
  // Der Verlauf der Belohnungen ist ein Ort (R24 S8-F1): eigene Adresse, dieselbe
  // Seite, dasselbe Modul - Zurueck, Neuladen und Link landen im Verlauf.
  { path: '/rewards/history', page: '/pages/rewards/index.ts', requiresAuth: true, module: 'rewards', titleKey: 'nav.rewards' },
];

// Settings ist eine Sektion mit einer Wurzel und je einer exakten Route pro
// Blatt (Leaf). Die Routen werden aus der Registry abgeleitet, damit es keine
// doppelten Pfad-Definitionen gibt.
// Beide Sektionen führen EINEN Titel über alle Blätter: das Blatt ist eine
// Sicht innerhalb der Sektion, kein eigener Ort - dieselbe Begründung, aus der
// beide auch nur einen `module:`-Wert tragen.
const SETTINGS_ROUTES = [
  { path: '/settings', page: '/pages/settings/index.ts', requiresAuth: true, module: 'settings', titleKey: 'nav.settings' },
  ...SETTINGS_LEAVES.map(({ path }) => ({ path, page: '/pages/settings/index.ts', requiresAuth: true, module: 'settings', titleKey: 'nav.settings' })),
  // Vom IA-Umbau verschobene Blätter: als Route registriert, damit ein alter
  // Bookmark überhaupt matcht. settings.js leitet dann auf den neuen Pfad um.
  ...RENAMED_SETTINGS_SOURCE_PATHS.map((path) => ({ path, page: '/pages/settings/index.ts', requiresAuth: true, module: 'settings', titleKey: 'nav.settings' })),
];

ROUTES.push(...SETTINGS_ROUTES);

// Gesundheit ist — wie Settings — eine Sektion mit einer Wurzel (/health) und je
// einer exakten Route pro Sub-Tab. Alle Routen laden dasselbe Seitenmodul; die
// Soft-Navigation zwischen den Tabs läuft über dessen update()-Funktion.
const HEALTH_PAGE_ROUTES = HEALTH_ROUTES.map((path) => ({
  path, page: '/pages/health/index.ts', requiresAuth: true, module: 'health', titleKey: 'nav.health',
}));

// Route-audit literal: { path: '/health/fasting' } is a member of the shared
// HEALTH_ROUTES registry; the comment lets a static push-target guard verify
// the deep link without evaluating imported arrays.
ROUTES.push(...HEALTH_PAGE_ROUTES);

// Schedule ist - wie Gesundheit - eine Sektion mit einer Wurzel (/schedule) und
// je einer exakten Route pro Sub-Tab (S-10). Alle Routen laden dasselbe
// Seitenmodul; die Soft-Navigation zwischen den Tabs laeuft ueber dessen
// update()-Funktion.
const SCHEDULE_PAGE_ROUTES = SCHEDULE_ROUTES.map((path) => ({
  path, page: '/pages/schedule/index.ts', requiresAuth: true, module: 'schedule', titleKey: 'nav.schedule',
}));

ROUTES.push(...SCHEDULE_PAGE_ROUTES);

// --------------------------------------------------------
// Standalone-Modus: Dynamische theme-color Anpassung
// Statusbar-Farbe spiegelt aktuelle Seite / Modal-State wider
// --------------------------------------------------------
const isStandalone = window.matchMedia('(display-mode: standalone)').matches
  || navigator.standalone === true;

/**
 * System-Farbschema als langlebige MediaQueryList. Bewusst ein Modul-Binding
 * und kein `window.matchMedia(...).addEventListener(...)` in einem Rutsch: ohne
 * gehaltene Referenz darf die Engine die Liste einsammeln, und der Listener
 * verstummt irgendwann still. Genutzt vom Auto-Modus-Nachzug des Modul-Akzents.
 */
const darkSchemeQuery = window.matchMedia?.('(prefers-color-scheme: dark)') ?? null;

/**
 * Setzt die theme-color Meta-Tags (Light + Dark Variante).
 * @param {string} lightColor
 * @param {string} [darkColor] - Falls nicht angegeben, wird lightColor für beide gesetzt
 */
function setThemeColor(lightColor, darkColor) {
  if (!isStandalone) return;
  const metas = document.querySelectorAll('meta[name="theme-color"]');
  const dark = darkColor || lightColor;

  // DIE METAS FOLGEN DEM SYSTEM, DIE APP FOLGT DER WAHL DES NUTZERS.
  //
  // Die beiden `<meta name="theme-color">` in index.html tragen ein
  // `media="(prefers-color-scheme: …)"`; welche davon gilt, entscheidet also das
  // BETRIEBSSYSTEM. Die App entscheidet es ueber `data-theme` auf <html>. Wer in
  // der installierten PWA auf einem hellen System ausdruecklich Dunkel waehlt,
  // bekam deshalb eine helle Statusbar ueber einer dunklen Seite - und
  // umgekehrt. Ein erneuter Aufruf half nicht: er schrieb dasselbe Paar noch
  // einmal, und die Auswahl davon blieb dieselbe.
  //
  // Bei ausdruecklicher Wahl tragen deshalb BEIDE Metas die aktive Farbe; dann
  // ist gleichgueltig, welche der Browser nimmt. Nur im Automatik-Modus (kein
  // `data-theme`) bleibt das Paar ein Paar - dort ist das System die richtige
  // Quelle.
  const forced = document.documentElement.getAttribute('data-theme');
  const [first, second] = forced === 'dark' ? [dark, dark]
    : forced === 'light' ? [lightColor, lightColor]
      : [lightColor, dark];

  if (metas.length >= 2) {
    metas[0].setAttribute('content', first);
    metas[1].setAttribute('content', second);
  } else if (metas.length === 1) {
    metas[0].setAttribute('content', first);
  }
}

/** Liest eine CSS Custom Property vom :root */
function getCSSToken(name) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

/**
 * Setzt den Modul-Akzent der Route als Inline-Custom-Property auf <html>.
 *
 * Der Wert ist die AUFGELÖSTE Farbe, keine `var(--module-*)`-Kette: Dritt-
 * anbieter-Module liefern einen literalen Hex-Wert, und ein nicht existierendes
 * `--module-<name>` würde als var()-Kette „invalid at computed-value time"
 * enden statt in den CSS-Fallback `var(--color-accent)` zu laufen.
 *
 * Preis dieser Auflösung: der Inline-Wert ist eine Momentaufnahme des aktuellen
 * Themes. `--module-tasks` wechselt im Dark-Theme von #15803D auf #4ADE80 - die
 * Momentaufnahme tut das nicht. Deshalb MUSS jeder Theme-Wechsel diese Funktion
 * erneut aufrufen (applyTheme + der prefers-color-scheme-Listener für den
 * Auto-Modus), sonst behält die ganze Shell den Akzent des alten Themes und
 * Text darauf fiel im Dunkelmodus auf 2.71:1 statt 7.81:1 - unter WCAG AA.
 */
function applyModuleAccentForRoute(route) {
  const accentToken = moduleAccentToken(route?.module);
  const accent = route?.thirdPartyModule?.accent || (accentToken ? getCSSToken(accentToken) : '');
  document.documentElement.style.setProperty('--active-module-accent', accent);
}

/**
 * Setzt theme-color - app-weit auf den Seitengrund, NICHT pro Modul.
 *
 * Bis zum HIG-Rollout trug die Statusbar der installierten PWA den vollen
 * Modul-Tint. In der neuen Welt ist das Chrome direkt darunter neutral
 * (--color-bg, Toolbar ohne Akzentstreifen), der satte Ton darüber war damit
 * eine sichtbare Naht und der lauteste Ton im Bild. Entscheidung von Ulas am
 * 2026-08-06: vereinheitlichen. Die Modul-Identität tragen weiter Nav-Icons,
 * Segmente, Chips und der FAB.
 *
 * Dieselben Werte wie die statischen theme-color-Metas in index.html und
 * offline.html, und dieselben wie `--color-bg` in tokens.css; sie gelten auch
 * für den modullosen Fall (Login, Setup, Join). Fremdmodule mit eigenem Akzent
 * behalten ihre Farbe - ihre Seiten sind nicht Teil dieser Welt.
 *
 * Der Kommentar hat das schon einmal behauptet, ohne dass es stimmte: dunkel
 * stand hier #0C0C0E gegen ein --color-bg von #191816. Seither hält der Guard
 * "the status bar colour is the page background" alle drei Kopien am Token.
 */
function updateThemeColorForRoute(route) {
  if (route?.thirdPartyModule?.accent) {
    setThemeColor(route.thirdPartyModule.accent, route.thirdPartyModule.accent);
    return;
  }
  setThemeColor('#F5F3ED', '#191816');
}

// --------------------------------------------------------
// Dynamisches Stylesheet-Loading pro Seitenmodul
// --------------------------------------------------------
let activePageStyle = null;

// DIE @import-ZEILEN DER SEITENBLAETTER, damit der Browser sie gleich mitlaedt
// (Modern-Web-Guidance-Audit, Befund 12). Ein `@import` sieht er erst, wenn
// das Blatt darueber geladen und gelesen ist - eine zweite Rundreise vor dem
// ersten Bild der Seite. `preloadStyleImports()` legt sie als `preload` daneben,
// das `@import` findet die Antwort dann schon vor. Die Tabelle haelt ein Guard
// in test:frontend-audit gleich mit den @import-Zeilen in public/styles/.
const PAGE_STYLE_IMPORTS = Object.freeze({
  '/styles/budget.css': ['/styles/split-expenses.css', '/styles/subscriptions.css'],
  '/styles/calendar.css': ['/styles/time-grid.css'],
  '/styles/dashboard.css': ['/styles/fasting-controls.css'],
  '/styles/health.css': ['/styles/fasting-controls.css'],
  '/styles/schedule.css': ['/styles/time-grid.css'],
});
const _preloadedStyleImports = new Set();

function preloadStyleImports(href) {
  for (const imported of PAGE_STYLE_IMPORTS[href] ?? []) {
    if (_preloadedStyleImports.has(imported)) continue;
    _preloadedStyleImports.add(imported);
    const link = document.createElement('link');
    link.rel = 'preload';
    link.as = 'style';
    link.href = imported;
    document.head.appendChild(link);
  }
}

/**
 * The sheet a page style element stands for: an app sheet by its href, an extension sheet by its marker.
 * @param {Element | null} el
 */
const pageStyleHref = (el) => el?.getAttribute('data-page-style') || el?.getAttribute('href');

/**
 * EXTENSION CSS GOES TO ITS OWN LAYER (phase 4, D1, decision E4). Every app sheet sits in
 * `@layer legacy` (order in tokens.css); an unlayered sheet would beat all of them whatever its
 * specificity. A CSS import with `layer(extensions)` puts the sheet of an extension into the last
 * layer: above the app for normal rules, below it for `!important`. A <style> fires load and
 * error for its import like a <link> does.
 * @param {string} href
 */
function extensionStyle(href) {
  const style = document.createElement('style');
  style.setAttribute('data-page-style', href);
  const url = href.replace(/["\\\n]/g, encodeURIComponent);
  style.textContent = `@import url("${url}") layer(extensions);`;
  return style;
}

function loadPageStyle(moduleName, routeStyle = null, { extension = false } = {}) {
  if (!moduleName && !routeStyle) return { ready: Promise.resolve(), cleanup: () => {}, abandon: () => {} };
  const href = routeStyle || `/styles/${moduleName}.css`;
  if (pageStyleHref(activePageStyle) === href) {
    return { ready: Promise.resolve(), cleanup: () => {}, abandon: () => {} };
  }

  preloadStyleImports(href);
  /** @type {HTMLLinkElement | HTMLStyleElement} */
  let link;
  if (extension) {
    link = extensionStyle(href);
  } else {
    const sheet = document.createElement('link');
    sheet.rel = 'stylesheet';
    sheet.href = href;
    link = sheet;
  }

  const oldLink = activePageStyle;

  const ready = new Promise((resolve) => {
    link.onload = resolve;
    link.onerror = resolve;
  });

  document.head.appendChild(link);
  activePageStyle = link;

  return {
    ready,
    cleanup: () => { if (oldLink) oldLink.remove(); },
    // Die Seite kommt doch nicht (ueberholt): ihr Blatt geht, das alte gilt weiter.
    abandon: () => {
      link.remove();
      if (activePageStyle === link) activePageStyle = oldLink;
    },
  };
}

/**
 * Loest auf, sobald keine Navigation mehr laeuft - hoechstens nach 2 s, damit
 * ein haengender Seitenaufbau nichts festhaelt. Fuer den nachgereichten Tipp
 * aus utils/view-transition.js.
 */
function navigationIdle() {
  const until = Date.now() + 2000;
  return new Promise((resolve) => {
    const check = () => (!routerState.isNavigating || Date.now() > until ? resolve() : setTimeout(check, 16));
    check();
  });
}

/**
 * Der zuletzt senkrecht gescrollte Port im Inhalt - in den gedeckelten Modulen
 * (Kalender, Budget) scrollt nicht `#main-content`, sondern ihr eigener Port.
 * Als WeakRef: ein abgehaengter Port der Vorseite bleibt nicht im Speicher.
 */
let _lastContentPort = null;
// NUR DER KNOTEN, KEINE MESSUNG (Critique R24 G3-Quer-P2-2): `scrollTop` hier
// zu lesen verlangte je Scroll-Ereignis ein aktuelles Layout - nach jedem
// Klassenwechsel eines anderen Lauschers (Kapsel minimiert, Kopf faltet) als
// erzwungenes Layout gemessen (`router.js:onscroll` 40 ms im Vorrat, 4x CPU).
// Ob der Port oben steht, fragt scrollPageToTop() erst beim Tipp.
document.addEventListener('scroll', (e) => {
  const port = e.target;
  if (!(port instanceof Element) || port === _lastContentPort?.deref?.()) return;
  if (port.closest('#main-content')) {
    _lastContentPort = typeof WeakRef === 'function' ? new WeakRef(port) : null;
  }
}, { capture: true, passive: true });

/**
 * Tipp auf den aktiven Tab: die Seite gleitet nach oben (reduzierte Bewegung:
 * springt). Der Inhalt bleibt, wie er ist - Filter, Auswahl, Aufklapper.
 */
function scrollPageToTop() {
  const main = document.getElementById('main-content');
  if (!main) return;
  const behavior = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
  const port = _lastContentPort?.deref?.();
  for (const el of new Set([main, port])) {
    if (el?.isConnected && main.contains(el) && el.scrollTop > 0) el.scrollTo({ top: 0, behavior });
  }
}

/**
 * DER RUECKWEG KENNT DEN EINTRAG UND DIE INNEREN PORTS (Critique R22, D2).
 *
 * `_shownEntryKey` ist der Schluessel des History-Eintrags, dessen Seite
 * gerade steht - gesetzt, sobald eine Navigation ihren Eintrag geschrieben
 * hat (der `updateNav`-Aufruf in navigate() kommt in beiden Wegen danach,
 * voll und weich). Beim Verlassen gilt er: nach einem Zurueck zeigt
 * `history.state` schon auf das ZIEL, der verlassene Eintrag ist nur noch
 * hier bekannt. `_pendingPortTargets` traegt die Port-Staende vom
 * Scrollziel in navigate() zu renderPage(), das sie nach dem Render setzt.
 */
let _shownEntryKey = null;
let _pendingPortTargets = null;

function noteShownEntry() {
  _shownEntryKey = adoptEntryKey(history, location.pathname);
}

/** updateNav() fuer navigate(): erst den Eintrag festhalten, der jetzt steht. */
function updateNavForEntry(section, opts) {
  noteShownEntry();
  updateNav(section, opts);
}

function rememberLeavingPage(path, top) {
  const main = document.getElementById('main-content');
  rememberScrollPosition(_shownEntryKey ?? path, top, captureScrollPorts(main));
}

function scrollTargetFor(path, { restore = false } = {}) {
  const key = restore ? (entryKeyOf(history.state) ?? path) : path;
  _pendingPortTargets = portPositionsFor(key, { restore });
  return scrollPositionFor(key, { restore });
}

/**
 * DER GRUND, MIT DEM EINE SEITE ABGEBROCHEN WIRD - EINMAL ERZEUGT (R20).
 * `abort()` ohne Grund baut bei jedem Aufruf eine neue `AbortError`-Ausnahme,
 * und deren Stapel haelt die Funktionen fest, die gerade liefen - den
 * Seitentausch samt `oldToolbar` und damit den ganzen alten Baum. Weil Module
 * ihr letztes Signal in einer Variablen tragen (`pageSignal`), blieb so die
 * Aufgabenliste mit 200 Zeilen nach dem Verlassen im Speicher (Heap-Snapshot,
 * Re-Critique 2026-10-17 a6 P3). Derselbe Name `AbortError`: wer `err.name`
 * prueft oder ein `fetch` damit abbricht, sieht keinen Unterschied.
 */
const PAGE_LEFT = new DOMException('The page was left.', 'AbortError');

/**
 * Bringt das ausfahrende Mehr-Blatt samt Abdunklung an sein Ende - vor dem
 * alten Bild eines Seitenwechsels (utils/view-transition.js, `settle`). Die
 * Ausfahrt ist eine CSS-Transition; `finish()` setzt sie auf ihren Endwert,
 * und `getAnimations()` holt eine noch nicht gestartete vorher in den Stil.
 */
/**
 * Wann das Mehr-Blatt zuletzt zu fahren begann. NUR DANN gibt es eine
 * Ausfahrt zu beenden (Critique R22-F, F2.1): `getAnimations()` holt den Stil
 * des ganzen Dokuments nach, und das kostete bei JEDEM Seitenwechsel 16-20 ms
 * im Frame des Tauschs (4x CPU) - auch ueber die Tab-Leiste, wo kein Blatt
 * offen war. Die Ausfahrt dauert `--sheet-out`; die Frist laesst Luft.
 */
let _sheetClosingSince = -Infinity;
const SHEET_SETTLE_WINDOW_MS = 1000;

function settleClosingOverlays() {
  if (performance.now() - _sheetClosingSince > SHEET_SETTLE_WINDOW_MS) return;
  document.querySelectorAll('.more-sheet, .more-backdrop').forEach((el) => {
    el.getAnimations?.().forEach((anim) => anim.finish());
  });
}

// --------------------------------------------------------
// Modul-Cache: verhindert redundante dynamic imports bei Navigation
// --------------------------------------------------------
const moduleCache = new Map();

// --------------------------------------------------------
// Seitenmodule im Build (Phase 1a, Abschnitt D). `import(route.page)` mit einem
// Variablenpfad kann Vite nicht verfolgen; `import.meta.glob` nennt ihm jede
// Datei unter pages/, und der Build legt sie als eigene, gehashte Chunks ab.
// Die Tabelle ROUTES behaelt ihre Quellpfade: sie sind die Schluessel hier
// ('.' + route.page) und in der Adressliste, die der Build in index.html legt
// (#yuvomi-page-urls, scripts/build/vite-plugins.ts), damit das Vorwaermen
// (`modulepreload`) die gebaute Datei trifft. Ein Pfad ohne Loader ist ein
// Drittmodul unter /api/v1/modules/assets/ und laedt wie bisher.
// Phase 4, B4 (Entscheidung E1): eine Seite ist `pages/<modul>.js` oder der
// Ordner `pages/<modul>/` mit `index.ts` als einzigem Einstieg (die Route nennt
// dann '/pages/<modul>/index.ts'); Teile im Ordner laedt die Seite selbst per
// `import()`, sie sind privat (depcruise page-private). Kein Modul steht in
// beiden Formen (test:page-folders). Seit den Konto-Seiten (Phase 4, R4) gibt
// es nur noch die Ordnerform; die erste Form ist aus der Liste gefallen.
// --------------------------------------------------------
const PAGE_LOADERS = import.meta.glob('./pages/*/index.ts');

/** @type {Record<string, string> | null} */
let _pageUrls = null;

// Vite replaces `import.meta.env.DEV` with a constant; in Node (tests) it is absent.
const VITE_DEV_SERVER = Boolean(/** @type {any} */ (import.meta).env?.DEV);

/**
 * Die ausgelieferte Adresse eines Seitenmoduls: im Build die gehashte Datei
 * aus der Liste in index.html, unter `vite dev` (keine Liste) die Quelle.
 * The test layout (build:browser-tests) has no list either, but it compiles:
 * a page folder's `index.ts` is served as `index.js` there.
 * @param {string} pagePath
 * @returns {string}
 */
function pageModuleUrl(pagePath) {
  if (_pageUrls === null) {
    try {
      _pageUrls = JSON.parse(document.getElementById('yuvomi-page-urls')?.textContent || '{}');
    } catch {
      _pageUrls = {};
    }
  }
  // Die Liste ist DOM-Text und landet in `link.href` (CodeQL: DOM-Text als
  // Adresse). Der Build schreibt nur Chunks unter /assets/ (vite.config.ts,
  // Rolldown-Standard `assets/[name]-[hash].js`); alles andere, auch eine
  // eingeschleuste Adresse, faellt auf den Quellpfad der Route zurueck.
  const built = Object.prototype.hasOwnProperty.call(_pageUrls ?? {}, pagePath) ? _pageUrls?.[pagePath] : null;
  if (typeof built === 'string' && /^\/assets\/[A-Za-z0-9_-][A-Za-z0-9._-]*\.js$/.test(built)) return built;
  return !VITE_DEV_SERVER && /^\/pages\/[A-Za-z0-9_-]+\/index\.ts$/.test(pagePath) ? pagePath.replace(/\.ts$/, '.js') : pagePath;
}

/**
 * @param {string} pagePath
 * @returns {Promise<any>}
 */
function loadPageModule(pagePath) {
  const load = PAGE_LOADERS[`.${pagePath}`];
  return load ? load() : import(/* @vite-ignore */ pagePath);
}

// --------------------------------------------------------
// Veraltete Shell nach SW-Update (#616)
//
// Der Browser führt pro Dokument genau eine Modul-Map. Ist ein geteiltes Modul
// (z. B. /utils/empty-state.js) einmal geladen, wird jeder spätere Import
// dagegen gebunden - auch der eines Seitenmoduls, das der neue Service Worker
// frisch vom Netz geholt hat. Nach einem Update im laufenden Tab trifft dann
// neues Seitenmodul auf alte Abhängigkeit, und ein in der neuen Version
// hinzugekommener Export fliegt als SyntaxError auf. Die Modul-Map lässt sich
// nicht leeren; nur ein Reload des Dokuments verwirft sie.
//
// Sobald ein Update angekündigt ist, wird deshalb kein Seitenmodul mehr
// nachgeladen: importPage() löst die Navigation stattdessen in einen Reload
// auf. Das Promise bleibt bewusst offen, damit renderPage() nicht mit einem
// Fehlerbildschirm weiterläuft, den der Reload eine Sekunde später wegwirft.
// --------------------------------------------------------
let shellStale = false;

// Reload-Schleifen-Bremse: ein durch einen Modulfehler ausgelöster Reload darf
// sich nicht wiederholen, wenn der Fehler nach dem Reload fortbesteht (echter
// Bug statt Versions-Mischzustand). Zeitbasiert statt einmalig, damit ein
// späteres, echtes Update wieder reloaden darf.
const RELOAD_GUARD_KEY = 'yuvomi-stale-shell-reload';
const RELOAD_GUARD_MS  = 30000;

function reloadOnce() {
  try {
    const last = parseInt(sessionStorage.getItem(RELOAD_GUARD_KEY) || '0', 10);
    if (Date.now() - last < RELOAD_GUARD_MS) return false;
    sessionStorage.setItem(RELOAD_GUARD_KEY, String(Date.now()));
  } catch { /* sessionStorage gesperrt (Private Mode) → Reload trotzdem wagen */ }
  location.reload();
  return true;
}

/**
 * Erkennt Fehler, die ein Reload heilt: ein gegen eine alte Abhängigkeit
 * gebundenes Modul (SyntaxError) oder ein Modul, das gar nicht erst geladen
 * werden konnte (TypeError). Offline ist Letzteres normal und kein Grund für
 * einen Reload - dann greift die reguläre Fehlerbehandlung.
 */
function isStaleModuleError(err) {
  if (err instanceof SyntaxError) return true;
  return err instanceof TypeError && navigator.onLine;
}

async function importPage(pagePath) {
  // Nur wenn der Reload wirklich angestoßen wurde, bleibt das Promise offen.
  // Greift die Schleifen-Bremse, wird regulär importiert: ein hängendes
  // Promise ohne folgenden Reload ließe die Seite dauerhaft im Skelett stehen.
  if (shellStale && reloadOnce()) {
    return new Promise(() => {});
  }
  if (!moduleCache.has(pagePath)) {
    try {
      moduleCache.set(pagePath, await loadPageModule(pagePath));
    } catch (err) {
      moduleCache.delete(pagePath);
      // Zweiter Rettungsanker: das Update kam ohne Vorankündigung durch (der
      // Service Worker kann den Tab zwischen zwei Fetches übernehmen). Reload
      // statt Fehlerbildschirm - beim zweiten Mal fällt der Fehler durch.
      if (isStaleModuleError(err) && reloadOnce()) {
        return new Promise(() => {});
      }
      throw err;
    }
  }
  return moduleCache.get(pagePath);
}

// --------------------------------------------------------
// Prefetch: Seitenmodul + CSS auf Absicht (Hover/Touch) und im Leerlauf
// vorwärmen. Ohne Bundler löst jeder navigate() erst beim Klick den ES-Modul-
// Import-Wasserfall (Seite + transitive Imports) und einen frischen CSS-Fetch
// aus — der spürbare Verzug vor dem Skeleton. `modulepreload` lädt und parst
// den kompletten Modulgraphen vorab (ein späteres import() löst dann sofort aus
// dem Cache auf), `prefetch` wärmt das Stylesheet ohne es anzuwenden.
// Reine Resource-Hints: kein Modul wird vorzeitig ausgeführt.
// --------------------------------------------------------
const _prefetchedPages = new Set();
const _prefetchedStyles = new Set();

function prefetchRoute(path, { now = false, priority = null } = {}) {
  if (!path) return;
  // Nach angekündigtem Update nichts mehr vorwärmen: ein modulepreload zieht den
  // kompletten Modulgraph in die Modul-Map und würde neue Seitenmodule gegen die
  // alten geteilten Module binden, bevor der Reload greift (#616).
  if (shellStale) return;
  const route = allRoutes().find((r) => r.path === path);
  if (!route) return;

  if (route.page && !moduleCache.has(route.page) && !_prefetchedPages.has(route.page)) {
    _prefetchedPages.add(route.page);
    const link = document.createElement('link');
    link.rel = 'modulepreload';
    link.href = pageModuleUrl(route.page);
    // modulepreload laedt mit hoher Prioritaet. Das Vorwaermen im Leerlauf
    // (warmPrimaryRoutes, rund 19 Module) gibt `low` mit, damit es nichts
    // verdraengt, was die offene Seite gerade braucht; ohne Unterstuetzung
    // bleibt es beim Standard (Modern-Web-Guidance-Audit, Befund 11). Die
    // statischen Importe der Seite holt Chrome dabei nicht mit (gemessen:
    // 15 Seitenmodule, alle `Low`, keine Abhaengigkeit); die kommen erst
    // beim Aufruf.
    if (priority) link.fetchPriority = priority;
    document.head.appendChild(link);
  }

  const cssHref = route.style || (route.module && !route.thirdPartyModule ? `/styles/${route.module}.css` : null);
  if (cssHref && !_prefetchedStyles.has(cssHref)) {
    _prefetchedStyles.add(cssHref);
    const link = document.createElement('link');
    // Die Startroute braucht ihr Blatt SOFORT (Critique R19): `prefetch` legte
    // es nur in den HTTP-Cache, und weil Blaetter mit `no-cache` ausgeliefert
    // werden, holte loadPageStyle() es gleich danach ein zweites Mal ueber die
    // Leitung (gemessen: dashboard.css zweimal, 57 KB und eine Rundreise).
    // `preload` reicht die Antwort direkt an den <link rel="stylesheet"> weiter.
    link.rel = now ? 'preload' : 'prefetch';
    link.as = 'style';
    link.href = cssHref;
    document.head.appendChild(link);
    // Die Startroute laedt ihre Importe gleich mit; beim Vorwaermen im
    // Leerlauf genuegt das, was loadPageStyle() beim Aufruf nachholt.
    if (now) preloadStyleImports(cssHref);
  }
}

// Nach dem Mount die sichtbaren Hauptnavigations-Ziele im Leerlauf vorwärmen,
// damit schon die erste Navigation ohne Kaltstart-Wasserfall auskommt.
// saveData respektiert Datensparmodus; das Dashboard (currentPath) wird
// übersprungen, da bereits geladen.
function warmPrimaryRoutes() {
  if (navigator.connection?.saveData) return;
  const run = () => {
    try {
      navItems().forEach((item) => {
        if (item.path && item.path !== routerState.currentPath) prefetchRoute(item.path, { priority: 'low' });
      });
    } catch { /* Prefetch ist rein spekulativ — Fehler nie eskalieren. */ }
  };
  if ('requestIdleCallback' in window) {
    requestIdleCallback(run, { timeout: 2500 });
  } else {
    setTimeout(run, 1200);
  }
}

// --------------------------------------------------------
// Globaler App-State
// --------------------------------------------------------
// Der Zustand, den navigate() liest UND schreibt (utils/router-navigate.js,
// #1657). EIN Objekt, das der Router und createNavigate() teilen: es gibt keine
// zweite Fassung dieser Felder, auch hier laeuft jeder Zugriff ueber
// `routerState.<name>`. Die Namen sind NAVIGATE_STATE im Modul.
const routerState = {
  currentUser: null,
  currentPath: null,
  isNavigating: false,
  // Zuletzt erfolgreich gerendertes Seiten-Modul. Erlaubt Soft-Navigation
  // innerhalb desselben Moduls (z. B. Settings-Blatt → Blatt): Statt das Modul
  // komplett neu zu rendern (Teardown + Slide-Transition), tauscht das Modul über
  // seine optionale update()-Funktion nur den betroffenen Detailbereich aus.
  _renderedModule: null,
  _renderedModuleName: null,
  _preferencesLoaded: false,
  _disabledModules: new Set(),
  // Gesetzt wenn auth:expired waehrend einer laufenden Navigation feuert.
  // Die Weiterleitung zu /login wird nach Abschluss der Navigation nachgeholt.
  _pendingLoginRedirect: false,
  // First-Run: true wenn noch kein Account existiert (aus /version beim Boot).
  _setupRequired: false,
};
// Für welchen Nutzer wurde die Nav zuletzt gebaut? Bei Nutzerwechsel (Logout →
// Login als anderes Konto im selben Tab) bleibt die alte Shell im DOM; die Nav
// muss dann mit den Rechten des neuen Nutzers neu gefiltert werden (#467).
let _navBuiltForUserId = null;
/** AbortController des laufenden Seitenaufbaus; abgebrochen, sobald die Route ersetzt wird (#976). */
let _pageController = null;
// Persoenlich ausgeblendete Module (#673). Bewusst eine ZWEITE Menge neben
// `_disabledModules` und nicht mit ihr vereinigt: die haushaltweite Abschaltung
// wirkt auch im Routen-Guard weiter unten, diese hier NUR in der Navigation.
// Ein ausgeblendetes Modul bleibt erreichbar - ueber einen Deep-Link aus einer
// Benachrichtigung, ein Dashboard-Widget oder die Suche. Wer entziehen will,
// nimmt die Rechte (#467); wer aufraeumen will, blendet aus.
let _hiddenModules = new Set();
let _thirdPartyModules = [];
let _moduleOrder = [];
let _mobileNavOrder = [];
let _moduleRefreshTimer = null;

// --------------------------------------------------------
// Router
// --------------------------------------------------------

const MOBILE_FAVORITE_COUNT = 3;

// Domänen-Gruppierung der Haupt-Navigation: Sektionen und ihre Namen stehen
// in shell/module-order.ts (NAV_SECTION, navSectionLabelKey). Hier stand
// eine Abschrift der Namen-Tabelle - die dritte Stelle neben den beiden
// Modul-Blaettern, und die erste, die eine neue Regel (kein Kopf ueber nur
// einem Eintrag, R19) nicht mitbekommen haette.

const DEFAULT_APP_NAME = 'Yuvomi';
const APP_NAME_STORAGE_KEY = 'yuvomi-app-name';
const APP_VERSION_STORAGE_KEY = 'yuvomi-app-version';

// Reduziert einen (Sub-)Pfad auf seine Top-Level-Sektion. /settings/* Blätter
// teilen sich dadurch eine Sektion: ein Wechsel zwischen zwei Settings-Blättern
// gilt als gleiche Sektion (dasselbe aktive Nav-Ziel).
function topLevelSection(path) {
  if (typeof path === 'string' && path.startsWith('/settings')) return '/settings';
  // /health/* Sub-Tabs teilen sich eine Sektion (Soft-Nav zwischen Tabs, ein
  // aktives Nav-Ziel) - analog zu den Settings-Blättern.
  if (typeof path === 'string' && path.startsWith('/health')) return '/health';
  // /schedule/* Sub-Tabs ebenso (S-10) — derselbe Grund wie bei /health.
  // Exaktes '/schedule' ODER '/schedule/...' (Review zu #1099): ein blosses
  // startsWith('/schedule') traefe auch einen hypothetischen kuenftigen Pfad
  // wie '/schedules...', der zu keinem echten Schedule-Tab gehoert.
  if (typeof path === 'string' && (path === '/schedule' || path.startsWith('/schedule/'))) return '/schedule';
  // Der Verlauf der Belohnungen (R24 S8-F1) markiert "Belohnungen".
  if (path === '/rewards/history') return '/rewards';
  return path ?? '/';
}

/** Das Modul einer Adresse fuer die Toast-Regel (D18): die Kueche zaehlt als eines. */
function moduleSectionOf(path) {
  if (!path) return null;
  return isKitchenRoute(path) ? '/kitchen' : topLevelSection(path);
}

function getAppName() {
  return localStorage.getItem(APP_NAME_STORAGE_KEY) || DEFAULT_APP_NAME;
}

function getAppVersion() {
  return localStorage.getItem(APP_VERSION_STORAGE_KEY) || '';
}

function setAppName(name) {
  const next = String(name || '').trim();
  if (next) {
    localStorage.setItem(APP_NAME_STORAGE_KEY, next);
  } else {
    localStorage.removeItem(APP_NAME_STORAGE_KEY);
  }
}

function setAppVersion(version) {
  const next = String(version || '').trim();
  if (next) {
    localStorage.setItem(APP_VERSION_STORAGE_KEY, next);
  } else {
    localStorage.removeItem(APP_VERSION_STORAGE_KEY);
  }
}

/**
 * Dokumenttitel einer Route - die einzige Ansage, die ein Screenreader beim
 * Seitenwechsel in einer SPA bekommt (WCAG 2.4.2, Level A). Zugleich Tab-Text,
 * Verlaufseintrag und Lesezeichen.
 *
 * Die Titel kommen aus den Routen selbst (ROUTES plus die zur Laufzeit
 * erzeugten), nicht aus einer zweiten Liste daneben - siehe die Begründung am
 * Kopf der Routentabelle.
 */
function routeTitle(path) {
  const titleKey = allRoutes().find((route) => route.path === path)?.titleKey;
  if (titleKey) return t(titleKey);

  // Dritt-Module bringen ihren Titel im eigenen Manifest mit; sie stehen nicht
  // in ROUTES, sondern kommen zur Laufzeit dazu.
  const thirdParty = _thirdPartyModules.find((module) => module.route?.path === path);
  if (thirdParty) return moduleDisplayLabel(thirdParty);

  // Unbekannter Pfad oder eine der beiden erklärt titellosen Routen
  // (/login, /setup): der App-Name ist dort der Titel.
  return getAppName();
}

function updateBranding(path = routerState.currentPath) {
  const appName = getAppName();
  const sidebarLogoName = document.querySelector('.nav-sidebar__brand-name');
  if (sidebarLogoName) sidebarLogoName.textContent = appName;

  const loginTitle = document.querySelector('.auth-hero__title');
  if ((path === '/login' || path === '/setup') && loginTitle) loginTitle.textContent = appName;

  // Eine Route mit `titleKey: null` erklärt, dass der App-Name IHR Titel ist
  // (Anmelden, Ersteinrichtung - dort steht noch keine Seite, auf die er sich
  // beziehen könnte). Alles andere bekommt „Seite · App". Die Bedingung liest
  // die Routentabelle, statt zwei Pfade ein zweites Mal aufzuzählen: sonst
  // steht die Entscheidung an zwei Stellen und driftet an einer davon.
  const declaresOwnTitle = ROUTES.find((route) => route.path === path)?.titleKey === null;
  document.title = declaresOwnTitle
    ? appName
    : `${routeTitle(path || '/')} · ${appName}`;

  document.querySelectorAll('meta[name="apple-mobile-web-app-title"]').forEach((meta) => {
    meta.setAttribute('content', appName);
  });
}

function setOverlayInteractive(el, interactive) {
  if (!el) return;
  el.inert = !interactive;
  el.setAttribute('aria-hidden', String(!interactive));
}

function returnFocus(target) {
  if (target && typeof target.focus === 'function') {
    setTimeout(() => target.focus(), 0);
  }
}

// Die Regel selbst steht in utils/router-navigate.js und laeuft dort als
// Programm im Test (#1821); hier kommen nur die Browser-Teile dazu.
function focusMainContentAfterNavigation(path) {
  focusMainAfterNavigation(path, {
    document,
    requestAnimationFrame: (cb) => requestAnimationFrame(cb),
    hasOpenOverlay,
  });
}

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

function visibleFocusable(container) {
  return Array.from(container.querySelectorAll(FOCUSABLE_SELECTOR))
    .filter((el) => !el.hidden && !el.closest('[hidden]') && !el.inert);
}

function createFocusTrap(container) {
  return (e) => {
    if (e.key !== 'Tab') return;
    const focusable = visibleFocusable(container);
    if (!focusable.length) {
      e.preventDefault();
      container.focus?.();
      return;
    }
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };
}

// Was der Start schon angefragt hat, reicht er weiter (utils/start-handoff.js):
// `/auth/me` an den Auth-Guard, `/version` an syncPreferencesOnce(), das
// laufende `/preferences` an die Seite, die gleich zeichnet.
const startHandoff = createStartHandoff({
  auth,
  dispatchExpired: () => window.dispatchEvent(new CustomEvent('auth:expired')),
});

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

const navigate = createNavigate(routerState, {
  ROUTES, allRoutes, unknownPathDetour, publicPathDetour, detourPaths, canAccessNavModule,
  location, history, window, document,
  hasLeaveGuard, mayLeave, whenHistorySettled, historyStepPending, consumeOverlayMarker, leaveModalRoute,
  auth: startHandoff.auth, syncPreferencesOnce, startSessionPolling, loadReminderStyles, initReminders, initPush: initPushAndReport,
  armScreensaver, forgetSessionState,
  rememberTapLink, takeTapLink,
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
    _hiddenModules = new Set(res.data.hidden_modules);
  }
  if (Array.isArray(res?.data?.module_order)) {
    _moduleOrder = res.data.module_order;
  }
  if (Array.isArray(res?.data?.mobile_nav_order)) {
    _mobileNavOrder = res.data.mobile_nav_order;
  }
  // Per-user module colour overrides (#1115): inject a <style> block into
  // <head> so --module-X tokens on :root reflect the chosen colour.
  applyModuleColorOverrides(res?.data?.module_colors);
}

async function syncThirdPartyModules({ forceLocales = false } = {}) {
  try {
    const res = await api.get('/modules');
    _thirdPartyModules = selectThirdPartyModuleList(_thirdPartyModules, { ok: true, data: res?.data });
  } catch {
    _thirdPartyModules = selectThirdPartyModuleList(_thirdPartyModules, { ok: false });
  }
  setExtensionModules(_thirdPartyModules);
  setExtensionSettingsModules(_thirdPartyModules);
  setExtensionNavMap(_thirdPartyModules);
  await reloadExtensionLocales(_thirdPartyModules, { force: forceLocales });
}

function moduleSnapshot() {
  return JSON.stringify(_thirdPartyModules.map((module) => ({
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

function allRoutes() {
  const moduleRoutes = _thirdPartyModules
    .filter((module) => module.enabled && module.status === 'enabled' && module.route?.path && module.route?.entry)
    .map((module) => ({
      path: module.route.path,
      page: module.route.entry,
      style: module.route.style,
      requiresAuth: true,
      module: `third-party-${module.id}`,
      thirdPartyModule: module,
    }));
  const settingsRoutes = extensionSettingsPaths().map((path) => ({
    path, page: '/pages/settings/index.ts', requiresAuth: true, module: 'settings', titleKey: 'nav.settings',
  }));
  return [...ROUTES, ...settingsRoutes, ...moduleRoutes];
}

/**
 * Die Route der gerade dargestellten Seite. Nötig für alles, was Chrome-Farben
 * ausserhalb einer Navigation nachzieht (Theme-Wechsel, Rückkehr aus einem
 * Overlay) - dort gibt es kein `route`-Objekt aus navigate() mehr.
 */
function currentRoute() {
  return allRoutes().find((r) => r.path === routerState.currentPath);
}

/**
 * Zieht die Statusbar-Farbe auf das jetzt gültige Theme nach.
 *
 * Der Modul-Akzent ist nicht die einzige eingefrorene Momentaufnahme:
 * `updateThemeColorForRoute` löst `--module-<name>` über denselben `getCSSToken`
 * auf und schreibt das Ergebnis in beide `<meta name="theme-color">`. Ein
 * Attribut nimmt an keiner Kaskade teil, also behielt die Statusbar nach
 * hell↔dunkel die Modulfarbe des alten Themes, während die Shell darunter längst
 * umgeschaltet hatte - dieselbe Regel wie bei applyModuleAccentForRoute, nur für
 * die zweite Momentaufnahme.
 *
 * Sichtbar nur in der installierten PWA: `setThemeColor` steigt außerhalb des
 * Standalone-Modus früh aus. Deshalb fiel es neben dem Akzent-Befund nicht auf.
 */
function refreshThemeColorForTheme() {
  // Liegt ein Modal über der Seite, gehört die Statusbar ihm: modal.js dunkelt
  // sie beim Öffnen ab und stellt sie über restoreThemeColor selbst wieder her.
  // Ein Nachziehen der Routenfarbe höbe die Abdunklung mitten im offenen Modal
  // auf - der Fall tritt im Auto-Modus ein, wenn das System selbst umschaltet.
  if (document.getElementById('shared-modal-overlay')) return;
  updateThemeColorForRoute(currentRoute());
}

// Bestätigter Logout, überall aus der Navigation erreichbar (Sidebar-Footer +
// Mehr-Sheet). Teilt den Server-Logout mit den Einstellungen; das finally räumt
// die lokale Session auch bei Netzfehler, damit man nie „eingeloggt festhängt"
// (siehe clearSession/#478). Danger-Confirm schützt vor versehentlichem Klick.
// Kontomenue -> eigenen Status setzen (#1591): der zweite Weg neben der
// eigenen Zeile auf der Familien-Kachel, von jeder Seite aus erreichbar.
async function openOwnAvailabilityModal() {
  if (!routerState.currentUser) return;
  const userId = /** @type {{ id: number }} */ (routerState.currentUser).id;
  let currentAvail = null;
  try {
    const { data } = await api.get('/availability');
    currentAvail = data?.find((/** @type {{ user_id: number }} */ a) => a.user_id === userId) ?? null;
  } catch { /* ohne Vorbesetzung oeffnen - PUT/DELETE pruefen ohnehin serverseitig */ }
  const { openAvailabilityModal } = await import('/components/availability-modal.js');
  openAvailabilityModal(userId, currentAvail, refreshCurrentRoute);
}

async function confirmAndLogout() {
  // Kein danger/Rot: Abmelden ist reversibel (wieder einloggen), nicht
  // destruktiv — Rot bleibt echten Löschaktionen vorbehalten. Der Confirm-
  // Schritt selbst ist die Absicherung gegen den Fehlklick.
  const confirmed = await confirmModal(t('settings.logoutConfirm'), {
    confirmLabel: t('settings.logout'),
  });
  if (!confirmed) return false;
  try {
    await auth.logout();
  } finally {
    window.yuvomi?.clearSession?.();
    navigate('/login');
  }
  return true;
}

function sidebarActionEl({ labelKey, icon, className, onClick }) {
  const label = t(labelKey);
  const button = document.createElement('button');
  button.type = 'button';
  button.className = `nav-item ${className}`;
  button.setAttribute('aria-label', label);
  button.setAttribute('title', label);
  button.addEventListener('click', onClick);

  const wrap = document.createElement('div');
  wrap.className = 'nav-item__icon-wrap';
  const well = document.createElement('div');
  well.className = 'nav-item__icon-well';
  const iconEl = document.createElement('i');
  iconEl.dataset.lucide = icon;
  iconEl.className = 'nav-item__icon';
  iconEl.setAttribute('aria-hidden', 'true');
  well.appendChild(iconEl);
  wrap.appendChild(well);

  const labelEl = document.createElement('span');
  labelEl.className = 'nav-item__label';
  labelEl.textContent = label;
  button.append(wrap, labelEl);
  return button;
}

/** Apple-Tastatur? Entscheidet nur, welches Kuerzel die Suche NENNT. */
function isApplePlatform() {
  const platform = navigator.userAgentData?.platform || navigator.platform || '';
  return /mac|iphone|ipad|ipod/i.test(platform);
}

/** Das Kuerzel der globalen Suche, wie es die Plattform schreibt. */
function searchShortcutLabel() {
  return isApplePlatform() ? '\u2318K' : 'Ctrl+K';
}

/**
 * Namen der Werkzeuge in der Logo-Zeile der Seitenleiste (Suche, Einklappen).
 * Sie stehen ausserhalb von `.nav-sidebar__items`, das `rebuildNavigation()`
 * neu baut - also zieht der Sprachpfad sie hier nach (Codex an #1477).
 * Einklappen nennt die Handlung, die der Klick ausloest, also haengt sein
 * Name am Zustand.
 */
function syncSidebarTools(root = document.querySelector('.nav-sidebar__logo-actions')) {
  const search = root?.querySelector('.nav-sidebar__search');
  if (search) {
    const searchLabel = `${t('nav.search')} (${searchShortcutLabel()})`;
    search.setAttribute('aria-label', searchLabel);
    search.setAttribute('title', searchLabel);
  }
  const toggle = root?.querySelector('.nav-sidebar__toggle');
  if (toggle) {
    const collapsed = document.documentElement.classList.contains('sidebar-collapsed');
    const toggleLabel = collapsed ? t('nav.sidebarExpand') : t('nav.sidebarCollapse');
    toggle.setAttribute('aria-label', toggleLabel);
    toggle.setAttribute('title', toggleLabel);
  }
}

/**
 * Die Kontozeile am Fuss der Seitenleiste: Avatar, Name, und dahinter das
 * Konto-Menue (Hilfe, Aenderungen, Abmelden).
 *
 * Gebaut per DOM-API, weil Name und Bild Nutzerdaten sind; Farbe und Bild
 * setzt `syncSidebarAccount()`, das auch nach einer Profil-Aenderung laeuft.
 * Der Punkt fuer ein verfuegbares Update haengt am Avatar (applyUpdateBadge),
 * sonst verschwaende der Hinweis hinter einem geschlossenen Menue.
 */
function sidebarAccountEl({ isDisplayShell = false } = {}) {
  const wrap = document.createElement('div');
  wrap.className = 'nav-sidebar__account';

  const trigger = document.createElement('button');
  trigger.type = 'button';
  trigger.className = 'nav-item nav-sidebar__account-trigger popover-menu__trigger';
  trigger.setAttribute('popovertarget', 'nav-account-menu');
  trigger.setAttribute('aria-haspopup', 'menu');
  trigger.setAttribute('aria-expanded', 'false');

  const iconWrap = document.createElement('span');
  iconWrap.className = 'nav-item__icon-wrap';
  const avatar = document.createElement('span');
  avatar.className = 'nav-sidebar__avatar';
  avatar.setAttribute('aria-hidden', 'true');
  iconWrap.appendChild(avatar);

  const name = document.createElement('span');
  name.className = 'nav-item__label nav-sidebar__account-name';

  const chevron = document.createElement('i');
  chevron.dataset.lucide = 'chevrons-up-down';
  chevron.className = 'nav-sidebar__account-chevron';
  chevron.setAttribute('aria-hidden', 'true');

  trigger.append(iconWrap, name, chevron);

  const menu = document.createElement('div');
  menu.className = 'popover-menu nav-sidebar__account-menu';
  menu.id = 'nav-account-menu';
  menu.setAttribute('popover', '');
  menu.setAttribute('role', 'menu');
  // Ueber dem Ausloeser und an seiner linken Kante - er steht am Fuss der
  // Leiste, nach unten ist kein Platz (popover-menu.js, `placement`).
  menu.dataset.placement = 'top-start';

  const item = (action, icon, labelKey, extraClass = '') => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.setAttribute('role', 'menuitem');
    btn.className = `popover-menu__item${extraClass ? ` ${extraClass}` : ''}`;
    btn.dataset.action = action;
    const i = document.createElement('i');
    i.dataset.lucide = icon;
    i.className = 'icon-md';
    i.setAttribute('aria-hidden', 'true');
    const span = document.createElement('span');
    span.textContent = t(labelKey);
    btn.append(i, span);
    return btn;
  };
  // VERFUEGBARKEIT HAT HIER KEINEN EINZELNEN TRAEGER (#1591): ein Display
  // vertritt niemanden Bestimmten, so wie es sich auch nicht abmelden kann.
  if (!isDisplayShell) {
    menu.append(item('availability', 'circle-dot', 'nav.setStatus', 'nav-account__availability'));
  }
  menu.append(
    item('help', 'circle-help', 'nav.help', 'nav-account__help'),
    // `nav-item--changelog` traegt den Update-Hinweis im Namen (applyUpdateBadge).
    item('changelog', 'history', 'nav.changelog', 'nav-item--changelog'),
  );
  // FUER EIN DISPLAY GIBT ES KEIN ABMELDEN (#1208). Ein Tablett meldet sich
  // nicht ab, es wird widerrufen - und `POST /auth/logout` beantwortet der
  // Server ihm mit 403. Der Eintrag haette eine Abmeldung versprochen, die nie
  // stattfindet. Monochrom wie die Geschwister: Danger-Rot erst im Confirm.
  if (!isDisplayShell) {
    const sep = document.createElement('div');
    sep.className = 'popover-menu__separator';
    sep.setAttribute('role', 'separator');
    menu.append(sep, item('logout', 'log-out', 'settings.logout', 'nav-account__logout'));
  }
  menu.addEventListener('click', (event) => {
    const action = event.target.closest?.('.popover-menu__item')?.dataset.action;
    if (action === 'availability') openOwnAvailabilityModal();
    else if (action === 'help') showHelpModal();
    else if (action === 'changelog') showChangelogModal();
    else if (action === 'logout') confirmAndLogout();
  });

  wrap.append(trigger, menu);
  syncSidebarAccount(wrap);
  return wrap;
}

/**
 * Name, Farbe und Bild der Kontozeile aus dem angemeldeten Nutzer. Laeuft beim
 * Aufbau, beim Sprachwechsel und nach einer Profil-Aenderung
 * (`yuvomi:profile-changed`, personal-account.js).
 */
function syncSidebarAccount(root = document.querySelector('.nav-sidebar__account')) {
  if (!root) return;
  const trigger = root.querySelector('.nav-sidebar__account-trigger');
  const avatar = root.querySelector('.nav-sidebar__avatar');
  const nameEl = root.querySelector('.nav-sidebar__account-name');
  const displayName = routerState.currentUser?.display_name || routerState.currentUser?.username || '';
  nameEl.textContent = displayName;
  const color = routerState.currentUser?.avatar_color || '';
  avatar.style.backgroundColor = color;
  const ink = Boolean(color) && prefersInkText(color);
  avatar.classList.toggle('nav-sidebar__avatar--ink', ink);
  avatar.classList.toggle('nav-sidebar__avatar--on-color', Boolean(color) && !ink);
  // DIE INITIALEN SIND BILD, NICHT TEXT (R20, axe label-content-name-mismatch
  // auf allen 60 Ansichten). Als Textknoten zaehlten „LI" zum sichtbaren
  // Etikett des Knopfs, und sein Name „Konto-Menue, Linda Johnson" enthielt
  // sie nicht. Sie stehen jetzt als `data-initials` und zeichnen sich per
  // `::before` (layout.css) - wie ein Bild, das sie vertreten.
  avatar.replaceChildren();
  if (routerState.currentUser?.avatar_data) {
    const img = document.createElement('img');
    img.src = routerState.currentUser.avatar_data;
    img.alt = '';
    avatar.appendChild(img);
    delete avatar.dataset.initials;
  } else {
    avatar.dataset.initials = initials(displayName);
  }
  const label = displayName ? t('nav.accountMenu', { name: displayName }) : t('nav.accountMenuAnonymous');
  trigger.dataset.baseLabel = label;
  trigger.setAttribute('aria-label', withUpdateHint(label, pendingUpdateVersion()));
  trigger.setAttribute('title', label);
  for (const btn of root.querySelectorAll('.popover-menu__item')) {
    const key = { help: 'nav.help', changelog: 'nav.changelog', logout: 'settings.logout' }[btn.dataset.action];
    const span = btn.querySelector('span');
    if (key && span) span.textContent = t(key);
  }
}

// System-/Utility-Zeilen unter dem App-Launcher-Grid: Einstellungen (Route),
// Hilfe und Änderungen (Overlays). Vollbreite Listenzeilen — der ruhige,
// monochrome System-Cluster, klar abgesetzt vom farbigen Modul-Grid.
// `route` → navigierender <a> (aria-current-fähig); sonst Overlay-<button>.
function moreActionEl({ labelKey, icon, className = '', onClick, route, navHref }) {
  const label = t(labelKey);
  const el = document.createElement(route ? 'a' : 'button');
  if (route) {
    el.href = navHref || route;
    el.dataset.route = route;
    if (navHref) el.dataset.navHref = navHref;
  } else {
    el.type = 'button';
  }
  el.className = `more-action ${className}`.trim();
  el.setAttribute('aria-label', label);
  if (onClick) el.addEventListener('click', onClick);

  const iconEl = document.createElement('i');
  iconEl.dataset.lucide = icon;
  iconEl.className = 'more-action__icon';
  iconEl.setAttribute('aria-hidden', 'true');

  const labelEl = document.createElement('span');
  labelEl.className = 'more-action__label';
  labelEl.textContent = label;
  el.append(iconEl, labelEl);
  return el;
}

/* Zählstände der Modulkacheln im „Mehr"-Sheet.
 *
 * Sie kommen aus EINEM späteren /dashboard-Abruf beim ersten Öffnen des
 * Sheets, nicht aus einem eigenen Endpunkt und nicht aus zehn Modul-Requests:
 * die Nutzlast liegt fertig da, sie beantwortet die Sichtbarkeitsfrage je
 * Modul bereits korrekt, und in den meisten Sitzungen ist sie ohnehin warm.
 * Ohne Antwort bleiben die Kacheln einfach ohne Badge - das ist der Normalfall
 * beim allerersten Öffnen und kein kaputter Zustand.
 *
 * WAS WARTET, NICHT WAS EXISTIERT. Deshalb steht hier weder die Zahl der
 * Geburtstage noch die der Notizen: sie zählen Bestand. Ein Badge, das immer
 * leuchtet, ist keine Nachricht mehr. */
let _moduleCounts = {};
let _moduleCountsAt = 0;
// Generation der Sitzung: steigt bei jedem Zuruecksetzen, damit eine noch
// laufende Abfrage ihr Ergebnis nicht in die neue Sitzung traegt.
let _moduleCountsGen = 0;
const MODULE_COUNTS_TTL = 60_000;


/**
 * Die Zaehlstaende gehoeren der SITZUNG, nicht dem Geraet.
 *
 * `_moduleCounts` und sein Zeitstempel sind Modulzustand und ueberlebten einen
 * Kontowechsel: meldet sich innerhalb der 60s-TTL ein anderes Familienmitglied
 * an, baut die neue Shell ihre Badges aus den Zahlen des vorigen - offene
 * Aufgaben, Einkauf, Belohnungen, Dosen -, und das Oeffnen des Mehr-Blattes
 * ueberspringt den Abruf, bis die alte TTL ablaeuft (Codex-Review zu PR #754).
 * Dieselbe Ueberlegung, aus der `auth:expired` schon den API-Cache und die
 * Scrollstaende vergisst.
 */
function resetModuleCounts() {
  _moduleCounts = {};
  _moduleCountsAt = 0;
  // Und der Generationszähler steigt: eine Antwort, die noch unterwegs ist,
  // gehört der alten Sitzung und darf den Speicher nicht wieder füllen.
  _moduleCountsGen += 1;
}

/**
 * DIE ZAHLEN AM NAV-ZIEL, BEVOR DAS MODUL GELADEN WURDE (#868).
 *
 * Gemeldet war: nach dem Anmelden fehlt das Badge mit den ueberfaelligen
 * Aufgaben, es erscheint erst nach einem Besuch der Aufgaben. Der Grund lag
 * nicht in der Anzeige, sondern in der Quelle - die Zahl kam aus dem Zustand
 * eines Moduls, das noch gar nicht gerendert war.
 *
 * SIE STAND DIE GANZE ZEIT IM PAYLOAD. `/dashboard` liefert
 * `overdueTaskCount` seit jeher (es ist die Zweitzeile der Aufgaben-Kachel),
 * und die Geburtstagsliste traegt ihr `days_until` mit. Es brauchte also
 * keinen neuen Endpunkt, sondern nur, dass jemand hinsieht.
 *
 * UND ZWAR HIER, weil dieselbe Antwort schon fuer die Kachel-Zaehlstaende
 * geholt wird - ein zweiter Abruf fuer dieselben Zahlen waere die zweite
 * Wahrheit UND der zweite Request.
 *
 * WAS HIER (NOCH) FEHLT, ausgesprochen statt verschwiegen: das INVENTAR. Seine
 * Zahl ist „wie viele Gegenstaende haben eine ablaufende Frist", und die
 * beantwortet `/dashboard` nicht - das Modul hat dort keinen Block. Sein Badge
 * erscheint deshalb weiterhin erst nach dem ersten Besuch; es ueberlebt seit
 * diesem Fix immerhin einen Neuaufbau der Navigation. Der saubere Weg dorthin
 * ist ein Zaehler in der Nutzlast, nicht eine zweite Rechnung im Browser.
 */
function primeNavBadges(data) {
  const counts = navBadgeCountsFrom(data);
  setNavBadge('/tasks', counts['/tasks'],
    (count) => (count > 0 ? t('tasks.navLabelOverdue', { count }) : t('tasks.title')));
  // Ein anstehender Geburtstag ist eine Nachricht, kein Alarm (Valenz siehe
  // nav-badges.js).
  setNavBadge('/birthdays', counts['/birthdays'], undefined, 'accent');
}

/**
 * Ein Modul hat etwas geaendert, das gezaehlt wird.
 *
 * DIE ZAHL GEHOERT DEM SERVER, und deshalb steht hier eine Entwertung und
 * keine Rechnung. Das Aufgabenmodul koennte sie gar nicht selbst fuehren:
 * `state.tasks` ist eine GEFILTERTE Liste (der Standardfilter zeigt nur
 * offene, das Kanban laesst den Statusfilter ganz weg), waehrend
 * `overdueTaskCount` haushaltweit und ungefiltert zaehlt. Beide in denselben
 * Badge-Slot zu schreiben liess die Zahl beim blossen Wechsel zwischen Liste
 * und Kanban springen - die zweite Wahrheit, die dieser Fix eigentlich
 * abschaffen sollte, eine Ebene tiefer.
 *
 * Nebenbei erledigt das die Zeitzonenfrage: `overdueTaskCount` rechnet mit der
 * Haushaltszone, eine Client-Rechnung mit `todayKey()` im Automatikmodus mit
 * der des Browsers. Zwei Zonen, zwei Tage, zwei Zahlen.
 *
 * GEBUENDELT, weil Mutationen in Serien kommen (Mehrfachauswahl, schnelles
 * Abhaken): sonst loeste jeder Haken einen eigenen Abruf aus.
 */
let _moduleCountsRefreshTimer = null;
function invalidateModuleCounts() {
  _moduleCountsAt = 0;
  /* DIE GENERATION MUSS MIT, sonst frisst eine noch laufende Antwort die
   * Entwertung. Sie stammt von VOR der Aenderung, kaeme aber danach an, setzte
   * ihren alten Stand in den Speicher und stempelte `_moduleCountsAt` neu -
   * der entprellte Abruf 300 ms spaeter liefe dann in die TTL-Sperre, und die
   * Zahl bliebe bis zu einer Minute auf dem Stand vor der Aenderung stehen.
   * Also genau in der Serie schneller Haken, fuer die diese Funktion da ist.
   * `resetModuleCounts()` direkt darueber tut aus demselben Grund dasselbe. */
  _moduleCountsGen += 1;
  if (_moduleCountsRefreshTimer) clearTimeout(_moduleCountsRefreshTimer);
  _moduleCountsRefreshTimer = setTimeout(() => {
    _moduleCountsRefreshTimer = null;
    refreshModuleCounts();
  }, 300);
}

/**
 * Die Uebersichtsseite hat ihre `/dashboard`-Antwort schon - der Speicher
 * nimmt sie, statt sie ein zweites Mal zu holen.
 *
 * Beim Anmelden faellt der Weg auf `/`, und dort holten bis dahin ZWEI Stellen
 * dieselbe teure Aggregation: der Shell-Aufbau fuer die Zahlen und die Seite
 * fuer ihre Kacheln. Der Server rechnet dabei ein Dutzend Abfragen doppelt.
 *
 * Die Seite fragt gefiltert (`layoutHintQuery`), die Zahlen brauchen das nicht
 * - sie zaehlen, was wartet, nicht was die Kachel zeigt. Fuer `openTaskCount`
 * und `overdueTaskCount` macht die Widget-Einschraenkung sehr wohl einen
 * Unterschied (`test:task-scope` haelt genau das fest), und deshalb gilt: nur
 * eine UNGEFILTERTE Antwort darf den Speicher fuellen. Kommt sie gefiltert,
 * bleibt es beim eigenen Abruf.
 */
function primeModuleCountsFrom(data, { filtered = false } = {}) {
  if (filtered || !data) return;
  _moduleCounts = moduleCountsFrom(data, {
    isAdmin: routerState.currentUser?.role === 'admin',
    shoppingVisible: navItems().some((item) => item.module === 'shopping'),
  });
  _moduleCountsAt = Date.now();
  primeNavBadges(data);
}

/**
 * Auf der Uebersicht holt die SEITE dieselbe Antwort - der Shell-Aufbau tritt
 * ihr zurueck.
 *
 * Beide starteten sonst gleichzeitig, und der Server rechnete ein Dutzend
 * Abfragen zweimal. Ein Aufschub waere ein Rennen; die Route ist die Antwort,
 * denn nur `/` traegt die Uebersichtsseite.
 *
 * DER RUECKFALL BLEIBT, weil zwei Faelle die Seite nicht liefern lassen: eine
 * gefilterte Abfrage (gesetzte Widget-Optionen - eine eingeschraenkte Zahl ist
 * eine andere Zahl) und ein Fehlschlag ihrer Anfrage. Beide erkennt man
 * daran, dass der Speicher danach immer noch leer ist.
 */
function refreshModuleCountsUnlessPageProvides(path) {
  if (path !== '/') { refreshModuleCounts(); return; }
  setTimeout(() => { if (!_moduleCountsAt) refreshModuleCounts(); }, 1500);
}

async function refreshModuleCounts() {
  if (Date.now() - _moduleCountsAt < MODULE_COUNTS_TTL) return false;
  /* EINE LAUFENDE ANFRAGE UEBERLEBT DAS ZURUECKSETZEN SONST.
   * Wer das Mehr-Blatt oeffnet und sich abmeldet, waehrend `/dashboard` noch
   * unterwegs ist, bekam die Antwort der ALTEN Sitzung nach `clearSession()`
   * in den Speicher gelegt - die naechste Anmeldung innerhalb der TTL baute
   * ihre Badges daraus und uebersprang den Abruf (Codex-Review zu PR #754,
   * zweite Runde: der Befund entstand erst durch den Reset-Fix davor).
   * Der Zaehler ist billiger als ein AbortController: die Anfrage darf
   * zuende laufen, ihr Ergebnis wird nur nicht mehr angenommen. */
  const gen = _moduleCountsGen;
  try {
    const res = await api.get('/dashboard');
    if (gen !== _moduleCountsGen) return false;
    _moduleCounts = moduleCountsFrom(res, {
      isAdmin: routerState.currentUser?.role === 'admin',
      // `navItems()` ist bereits nach Zugang gefiltert und damit die richtige
      // Quelle fuer die Frage, ob der Einkauf diesem Mitglied offensteht.
      shoppingVisible: navItems().some((item) => item.module === 'shopping'),
    });
    _moduleCountsAt = Date.now();
    primeNavBadges(res);
    return true;
  } catch (err) {
    /* Kein Netz, keine Sitzung, Serverfehler: das Sheet bleibt ohne Badges
     * benutzbar. Ein Fehler an dieser Stelle darf die Navigation nicht stören.
     *
     * ABER ER DARF AUCH NICHT SPURLOS SEIN. Dieser Block schluckte bis #868
     * einen ReferenceError mit: `moduleCountsFrom()` rief ein `isAdmin()`, das
     * es in dieser Datei nie gab (es lebt modul-lokal in pages/rewards.js).
     * Der Aufruf warf also bei JEDEM Durchlauf, seit die Zeile 2026 dazukam -
     * die Zaehlstaende der Modulkacheln waren nie da, und niemand sah es, weil
     * ein leeres Sheet genauso aussieht wie eines ohne wartende Arbeit.
     * Ein Programmierfehler ist keine Netzstoerung; er gehoert in die Konsole. */
    console.error('[Router] Zählstände konnten nicht geladen werden:', err);
    return false;
  }
}

/** Zieht die Badges am offenen Sheet nach, ohne es neu zu bauen. */
function paintMoreSheetBadges(sheet) {
  if (!sheet) return;
  sheet.querySelectorAll('.more-item[data-nav-id]').forEach((item) => {
    const count = _moduleCounts[item.dataset.navId] ?? 0;
    const existing = item.querySelector('.more-item__badge');
    if (count > 0) {
      if (existing) existing.replaceWith(moreBadgeEl(count));
      // Vor den Pfeil (Lucide uebernimmt die Klasse aufs erzeugte <svg>).
      else item.insertBefore(moreBadgeEl(count), item.querySelector('.more-item__chevron'));
      // Ansage am Link, nicht am Badge - siehe moreBadgeEl.
      const labelText = item.querySelector('.more-item__label')?.textContent;
      if (labelText) item.setAttribute('aria-label', `${labelText}, ${t('nav.moreBadge', { count })}`);
    } else {
      existing?.remove();
      item.removeAttribute('aria-label');
    }
  });
}

/**
 * Baut den dynamischen Body des „Mehr“-Sheets: die Module als gruppierte
 * Zeilenliste in den Sektionen der Seitenleiste und darunter die monochrome
 * System-Reihe (Einstellungen · Hilfe · Änderungen · Abmelden).
 *
 * EINE ZEILENLISTE WIE IN DEN iOS-EINSTELLUNGEN, KEIN RASTER MEHR (R19, Ulas
 * 2026-10-16). Das Vierer-Raster je Sektion liess Luecken: Planen trug zwei
 * Kacheln, Finanzen eine, und das Blatt mass bei 390x844 724px (86 % des
 * Schirms) fuer zwoelf Ziele, von denen jede Gruppe ihre Reihe nur halb
 * fuellte. Eine Liste hat keine leeren Zellen: jede Gruppe ist so hoch, wie
 * sie Eintraege hat, der Name steht in voller Laenge auf einer Zeile (keine
 * Silbentrennung „Haushalts-hilfe" mehr), und das Zaehlbadge sitzt am Ende der
 * Zeile, wo der Blick es auf iOS sucht. Die Gruppen sind dieselben wie in der
 * Seitenleiste, mit derselben Regel fuer den Kopf (navSectionLabelKey: ueber
 * nur einem Eintrag steht keiner).
 *
 * Die System-Reihe bleibt eine Reihe aus vier Zielen: sie ist voll besetzt
 * (keine Luecke), monochrom (Meta, nicht Modul) und kostet als Reihe 64px
 * statt vier Zeilen.
 *
 * Gibt ZWEI Knoten in einem Array zurück (`.more-sheet__body`, der Scroller,
 * und `.more-sheet__foot`, die feste Systemreihe darunter, R21 S7); beide
 * Aufrufer spreizen das Ergebnis und bleiben davon unberührt.
 *
 * EINE Quelle der Wahrheit für renderAppShell() UND rebuildNavigation() —
 * beide Pfade müssen dieselbe Struktur erzeugen, sonst zerstört ein
 * Sprachwechsel / Modul-Toggle / Settings-Besuch das Layout.
 * Handle + Suchleiste bleiben davon unberührt (sie tragen Event-Wiring).
 */
/**
 * Die Module des Mehr-Blatts, gruppiert nach `section` in der gelieferten
 * Reihenfolge: je Sektion EINE Liste (`.more-sheet__list`), benannt wie in der
 * Seitenleiste. Ob eine Sektion einen Kopf bekommt, entscheidet ihre Groesse
 * IM BLATT (`labelCounts`, R23 D13): erst ab zwei Eintraegen gliedert ein Kopf
 * etwas. Die Favoriten der unteren Leiste fehlen hier; steht von „Planen" nur
 * noch ein Ziel im Blatt, steht es ohne Kopf da wie Budget.
 *
 * @param {Array<object>} modules  bereits nach Sektion sortiert
 * @param {Map<number, number>} labelCounts  Eintraege je Sektion im Blatt
 * @returns {HTMLElement[]}
 */
function moreSheetSections(modules, labelCounts) {
  const out = [];
  let current;
  let list = null;
  for (const item of modules) {
    const section = item.section ?? null;
    if (!list || section !== current) {
      current = section;
      list = document.createElement('div');
      list.className = 'more-sheet__list';
      const group = document.createElement('div');
      group.className = 'more-sheet__group';
      // EIN KOPF ERST AB ZWEI EINTRAEGEN - GEZAEHLT IM BLATT (R23, D13;
      // Critique G0 S-P2-3). R22 (D14) gab jeder Sektion ihren Namen, damit
      // Budget nicht als vierter Eintrag von „Menschen" las; der Kopf
      // „Finanzen" ueber genau einem Ziel kostete aber die Zeile, die Budget
      // bei 390x844 unter die Falz schob (y 703-751, Koerper endet 671). Jetzt
      // gilt dieselbe Regel wie in der Seitenleiste, gemessen an DIESER Liste:
      // ein einzelner Eintrag steht ohne Kopf, und der Abstand zwischen den
      // Gruppen (`.more-sheet__group + .more-sheet__group`) trennt ihn von der
      // Gruppe davor.
      const labelKey = section == null ? null : navSectionLabelKey(section, labelCounts.get(section));
      if (labelKey) {
        group.setAttribute('role', 'group');
        const labelId = `more-section-${section}`;
        group.setAttribute('aria-labelledby', labelId);
        const label = document.createElement('div');
        label.className = 'more-sheet__section-label';
        label.id = labelId;
        label.textContent = t(labelKey);
        group.append(label);
      }
      group.append(list);
      out.push(group);
    }
    list.appendChild(moreItemEl(item));
  }
  return out;
}

function buildMoreSheetBody() {
  /* EIN scrollender Körper zwischen Griff und Suche und dem Blattrand.
   *
   * Das Blatt ist `position: fixed; bottom: 0` und hatte weder Obergrenze noch
   * Scroller: es wuchs nach OBEN aus dem Schirm. Gemessen bei 320x568 lag seine
   * Oberkante bei -142,6px, das Suchfeld komplett ausserhalb (-105,6 bis -67,0)
   * - fokussierbar per Tab, aber nicht ins Bild zu holen (Critique
   * 2026-08-13, P0). Der Deckel gehoert ans Blatt, das Scrollen an den Koerper:
   * so bleiben Griff und Suche stehen, wo die Hand sie sucht, und nur die
   * Gruppen wandern. Ein Sticky-Kopf haette dieselbe Wirkung, aber zwei
   * Hintergruende mehr zu verwalten. */
  const body = document.createElement('div');
  body.className = 'more-sheet__body';
  const nodes = [];

  // Der Katalog-Hinweis („Alle Module … in den Einstellungen") lebt jetzt in
  // der Hilfe (buildHelpRows), nicht mehr als Dauer-Zeile über dem Grid — das
  // hält das Sheet ruhig und kompakt.

  // Einstellungen ist ein System-Ziel, kein Inhalts-Modul — es wandert aus dem
  // farbigen Grid in den System-Cluster, damit das Grid sauber aufgeht.
  const secondary = secondaryMobileItems();
  const settingsItem = secondary.find((item) => item.module === 'settings');

  // Je Sektion der Seitenleiste EIN Raster unter ihrem Namen. Die Sortierung
  // nach Sektion steckt schon in secondaryMobileItems() (sortNavigationItems);
  // hier wird sie nachgezeichnet, wie die Seitenleiste es tut - eine benannte
  // Gruppe (role="group" + aria-labelledby), damit die Ordnung auch hoerbar ist.
  const modules = secondary.filter((item) => item.module !== 'settings');
  const labelCounts = navSectionEntryCounts(modules);
  nodes.push(...moreSheetSections(modules, labelCounts));

  // DER FUSS STEHT FEST, NICHT IM SCROLLER (R21 S7, D7: "Mehr-Blatt mit
  // festem Fuss"). Einstellungen, Hilfe, Neuigkeiten und Abmelden lagen am
  // Ende des Koerpers: bei 390x844 stand die Reihe bei y 753-802 unter dem
  // Blattende (764), bei 375x667 ganz ausserhalb - erreichbar nur durch
  // Scrollen in einem Blatt, das nicht nach Scrollen aussieht. Sie stehen
  // jetzt als eigener Abschnitt unter dem Koerper; nur die Module scrollen.
  const foot = document.createElement('div');
  foot.className = 'more-sheet__foot';
  const divider = document.createElement('div');
  divider.className = 'more-sheet__divider';
  divider.setAttribute('aria-hidden', 'true');
  foot.appendChild(divider);

  // System-Reihe im selben Vierer-Raster (Icon-über-Label, monochrom).
  const system = document.createElement('div');
  system.className = 'more-sheet__system';
  if (settingsItem) {
    system.appendChild(moreActionEl({
      labelKey: 'nav.settings',
      icon: settingsItem.icon || 'settings',
      route: settingsItem.path,
      navHref: settingsItem.navHref,
    }));
  }
  system.appendChild(moreActionEl({
    labelKey: 'nav.help',
    icon: 'circle-help',
    className: 'more-item--help',
    onClick: () => {
      if (window._closeMoreSheet) window._closeMoreSheet({ restoreFocus: false });
      showHelpModal();
    },
  }));
  system.appendChild(moreActionEl({
    labelKey: 'nav.changelog',
    icon: 'history',
    className: 'more-item--changelog',
    onClick: () => {
      if (window._closeMoreSheet) window._closeMoreSheet({ restoreFocus: false });
      showChangelogModal();
    },
  }));
  /* Abmelden ist das vierte Ziel der Reihe, nicht mehr eine Zeile darunter.
   *
   * DER ANLASS FUER DIE EIGENE ZEILE IST WEG, NICHT NUR ALT. Gemessen bei
   * 390x844 lag der Mehr-Knopf bei x 266,6-329,0 / y 776,9-835,0, und
   * `elementFromPoint` lieferte an seinem MITTELPUNKT nach dem Oeffnen
   * `.more-item--logout` - derselbe Pixel oeffnete das Blatt und beendete die
   * Sitzung (Critique 2026-08-13, P0). Behoben hat das die Unterkante des
   * Blattes: seit `bottom: --nav-bottom-height` (layout.css) liegt ueber der
   * Leiste ueberhaupt kein Bedienelement des Blattes mehr. Die eigene Zeile war
   * die zweite Naht ueber derselben Wunde und kostet 60px Hoehe fuer eine
   * Ueberlappung, die es geometrisch nicht mehr geben kann.
   *
   * Es bleibt das LETZTE Ziel der Reihe, und das ist kein Zufall: es ist die
   * terminale Aktion, sie steht am Ende der Leserichtung, und der
   * Bestaetigungsdialog bleibt davor. */
  system.appendChild(moreActionEl({
    labelKey: 'settings.logout',
    icon: 'log-out',
    className: 'more-item--logout',
    onClick: () => {
      if (window._closeMoreSheet) window._closeMoreSheet({ restoreFocus: false });
      // #more-btn synchron fokussieren, BEVOR das Modal öffnet: openModal
      // erfasst document.activeElement als previouslyFocused. Sonst landet der
      // Fokus nach „Abbrechen" auf <body> (das Sheet-Item ist dann inert).
      document.getElementById('more-btn')?.focus();
      confirmAndLogout();
    },
  }));

  // Die Spaltenzahl folgt der Besetzung: ohne Einstellungen (Modul abgeschaltet)
  // sind es drei Ziele, und drei Ziele in vier Spalten lassen eine Lücke, die
  // wie ein fehlendes Element aussieht.
  system.style.setProperty('--more-system-cols', String(system.children.length || 1));
  foot.appendChild(system);

  body.append(...nodes);
  // DER KOERPER SAGT, DASS ER WEITERGEHT (R22 D14). Bei 390x844 lagen 97px,
  // bei 375x667 287px Module unter der Kante - mit Haarlinie und fester
  // Systemreihe darunter sah das Blatt vollstaendig aus. Dieselbe Kantenblende
  // wie die Seitenleiste (has-fade-start/-end, layout.css).
  wireScrollFade(body, { axis: 'y' });
  return [body, foot];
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
        _navBuiltForUserId = null;
      }
    }
    // App-Shell einmalig aufbauen BEVOR render() aufgerufen wird -
    // main-content muss im DOM existieren damit document.getElementById()
    // in Seiten-Modulen funktioniert.
    else if (!document.querySelector('.nav-bottom') && routerState.currentUser) {
      renderAppShell(app);
      _navBuiltForUserId = routerState.currentUser.id;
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
    } else if (routerState.currentUser && _navBuiltForUserId !== routerState.currentUser.id) {
      // Shell besteht bereits, aber der Nutzer hat gewechselt → Nav mit den
      // Modul-Rechten des aktuellen Nutzers neu aufbauen (#467).
      rebuildNavigation();
      _navBuiltForUserId = routerState.currentUser.id;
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
    const portTargets = _pendingPortTargets;
    _pendingPortTargets = null;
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
    sidebarSearch.addEventListener('click', () => _openSearch?.());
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

  // Klick-Handler für alle Nav-Links. Der aktive Tab fuehrt nur nach oben,
  // wie in einer iOS-Leiste (R20): kein Neuaufbau, kein zweiter Eintrag.
  container.querySelectorAll('[data-route]').forEach((el) => {
    el.addEventListener('click', (e) => {
      e.preventDefault();
      const target = el.dataset.navHref ?? el.dataset.route;
      if (isCurrentAddress(target, location)) {
        window._closeMoreSheet?.({ restoreFocus: false });
        scrollPageToTop();
        return;
      }
      navigate(target);
    });
  });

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
  _openSearch = openSearch;
  initMoreSheet(container, openSearch);
  initOfflineBanner();
  initKeyboardShortcuts();

  // Hauptnavigation im Leerlauf vorwärmen — die erste Modulnavigation soll
  // ohne Kaltstart-Wasserfall auskommen.
  warmPrimaryRoutes();
}

/**
 * Den Page-FAB der aktuellen Seite in die App-Shell heben (#634).
 *
 * WARUM AUS DEM SCROLLPORT HERAUS. Der FAB ist `position: fixed`, hing aber im
 * Modul-Root und damit INNERHALB von `.app-content` - dem Container, der auf
 * den meisten Routen scrollt. Auf iOS bekommt ein solcher Scroller einen
 * eigenen Compositor-Layer, und ein fixiertes Kind darin ist dort nicht
 * verlässlich viewport-fest: es wird gegen den gescrollten Inhalt statt gegen
 * den Viewport aufgelöst, wandert beim Laden mit der wachsenden Liste nach
 * unten aus dem Bild und kommt ohne Repaint nicht zurück. Genau das
 * beschreibt der Melder in #634 - erst mittig rechts, dann weg, und zwar in
 * den Modulen, in denen .app-content wirklich scrollt (Aufgaben, Vorrat),
 * während er anderswo nach dem Laden an seinen Platz springt.
 *
 * Dieselbe Falle hatte die Bottom-Nav schon einmal: sie ist deshalb längst
 * `position: relative` und ein Flex-Kind der Shell (Begründung an `.nav-bottom`
 * in layout.css). Der FAB war das letzte fixierte Element im Scrollport.
 *
 * Der Modulakzent geht dabei nicht verloren: die Layer liest ihn aus
 * `--active-module-accent`, das applyModuleAccentForRoute() ohnehin bei jeder
 * Navigation (und bei jedem Theme-Wechsel) auf <html> setzt.
 *
 * Idempotent: Der Aufruf sucht einen FAB im Inhalt und zieht ihn um; ist
 * keiner da, bleibt der bereits umgezogene stehen. Ein DOM-Umzug behält
 * Event-Listener, Referenzen (health/housekeeping/rewards halten ihren FAB)
 * bleiben gültig.
 */
function adoptPageFab() {
  const layer = document.getElementById('fab-layer');
  if (!layer) return null;
  const fresh = document.querySelector('#main-content .page-fab');
  if (fresh && dockFabIntoToolbar(fresh)) return null;
  // Umgezogen wird die GRUPPE, wenn es eine gibt: das Speed-Dial des Dashboards
  // ist ein FAB plus Aktionsliste plus Backdrop, und beide sind fixiert. Zöge
  // nur der Knopf um, bliebe die Mechanik im Scrollport zurück - der halbe
  // Umzug wäre schlimmer als keiner, weil er nach Erledigung aussieht.
  if (fresh) layer.replaceChildren(fresh.closest('.page-fab-group') ?? fresh);
  // DER KOPF KANN NACH DEM FAB KOMMEN: eine Seite, die ihren Kopf erst nach
  // ihren awaits baut, hatte beim ersten Aufruf keinen Slot - der FAB schwebt
  // dann schon in der Ebene, und `#main-content` findet ihn nicht mehr. Die
  // Ebene gehoert der aktuellen Seite (clearPageFab() beim Routenwechsel),
  // also darf der schwebende Knopf hier nachdocken.
  const floating = layer.querySelector('.page-fab');
  if (floating && dockFabIntoToolbar(floating)) return null;
  return layer.querySelector('.page-fab');
}

/**
 * Auf dem Desktop wird aus dem schwebenden Knopf ein BESCHRIFTETER Knopf in der
 * Werkzeugleiste. Gibt true zurück, wenn er dort gelandet ist.
 *
 * WARUM IN DER SHELL UND NICHT IN DREIZEHN SEITEN: der FAB zieht ohnehin durch
 * genau diese eine Funktion um (#634), und `.page-toolbar__actions` ist der
 * Aktions-Slot, den die Modulköpfe schon teilen. Ein Opt-in, das jedes Modul
 * selbst setzen müsste, fehlt beim vierzehnten.
 *
 * DER SICHTBARE TEXT IST NICHT DAS `aria-label`. Ein aria-label beschreibt
 * eine Handlung („Geburtstag hinzufügen"), ein Toolbar-Knopf benennt seine
 * Sache („Geburtstag") und lässt das Verb dem Plus-Zeichen. Als das Label hier
 * noch aus `aria-label` kam, standen an derselben Stelle drei Schreibweisen
 * nebeneinander - gemessen am 12.08.: „Neue Aufgabe" (150px, handgeschrieben),
 * „Geburtstag hinzufügen" (216px, geerbt) und zweimal gar nichts. Der kurze
 * Text steht deshalb als `data-dock-label` am Knopf, das ausführliche
 * `aria-label` bleibt unangetastet. Doppelt vorgelesen wird nichts: `aria-label`
 * überschreibt den Inhalt für Hilfstechnik ohnehin.
 *
 * Ohne `data-dock-label` dockt der Knopf STUMM NICHT AN, statt auf das
 * aria-label zurückzufallen: ein Rückfall wäre genau der lange Satz, den diese
 * Regel abgeschafft hat, und er fiele niemandem auf. So bleibt der schwebende
 * Knopf stehen - sichtbar falsch statt unsichtbar uneinheitlich. Ein Guard in
 * test-frontend-audit hält dazu, dass jeder `.page-fab` das Attribut trägt.
 *
 * ZWEI SACHEN DOCKEN NICHT AN, jede aus ihrem eigenen Grund:
 *   - eine .page-fab-group (das Speed-Dial der Übersicht): sie ist ein Menü,
 *     kein Knopf, und ihre Aktionsliste ist fixiert. Ein halber Umzug wäre
 *     schlimmer als keiner.
 *   - Module ohne Aktions-Slot im Kopf: dort bleibt der schwebende Knopf, bis
 *     ihr Kopf einen bekommt. Lieber ein Modul mit dem alten Weg als eines
 *     ohne Primäraktion.
 */
function dockFabIntoToolbar(fab) {
  if (!isDesktopViewport()) return false;
  if (fab.closest('.page-fab-group')) return false;
  const main = document.getElementById('main-content');
  const slot = main?.querySelector('.page-toolbar__actions');
  if (!slot) return false;
  const label = fab.dataset.dockLabel;
  if (!label) return false;

  // `.page-fab` BLEIBT am Element. Zwei Module rufen ihre Primäraktion über
  // `document.querySelector('.page-fab').click()` auf (Rezepte, Einkauf); wer
  // die Klasse hier abzöge, machte deren Tastenkürzel und Tab-FAB still tot.
  // Die schwebende Geometrie hebt `.page-fab--docked` in layout.css auf.
  fab.classList.add('btn', 'btn--primary', 'page-fab--docked');
  if (!fab.querySelector('.toolbar-new-btn__label')) {
    const span = document.createElement('span');
    span.className = 'toolbar-new-btn__label';
    span.textContent = label;
    fab.appendChild(span);
  }
  syncFabName(fab);
  slot.appendChild(fab);
  /* DAS TASTENKUERZEL WIRD HIER MITGESETZT, nicht nur beim schwebenden Knopf.
   * `adoptPageFab()` gibt beim Andocken `null` zurueck, damit die
   * Einstiegsanimation des schwebenden FABs nicht mitlaeuft - der Aufrufer
   * ueberspringt damit aber auch `aria-keyshortcuts` und den Titel mit "(n)".
   * Die Auffindbarkeit fiel also ausgerechnet am ZEIGERGERAET weg, wo ein
   * Tastenkuerzel ueberhaupt erst zaehlt (PR-Review #754). Der Chord selbst hat
   * immer funktioniert, die Klasse `.page-fab` bleibt ja am Element. */
  markFabShortcut(fab);
  return true;
}

/** Macht den 'n'-Chord am FAB sichtbar bzw. vorlesbar - schwebend wie angedockt. */
function markFabShortcut(fab) {
  fab.setAttribute('aria-keyshortcuts', 'n');
  const fabLabel = fabActionLabel(fab);
  if (fabLabel && !/\(n\)$/.test(fab.getAttribute('title') || '')) {
    fab.setAttribute('title', `${fabLabel} (n)`);
  }
}

/** Spiegelt die Sidebar-Grenze aus layout.css - siehe die Notiz bei updateNav(). */
function isDesktopViewport() {
  return window.matchMedia('(min-width: 1024px)').matches;
}

/**
 * Nimmt das Andocken zurueck: aus dem Werkzeugleisten-Knopf wird wieder der
 * schwebende FAB in seiner Shell-Ebene.
 */
function undockFabFromToolbar(fab) {
  const layer = document.getElementById('fab-layer');
  if (!layer) return false;
  fab.classList.remove('btn', 'btn--primary', 'page-fab--docked');
  fab.querySelector('.toolbar-new-btn__label')?.remove();
  syncFabName(fab);
  layer.replaceChildren(fab.closest('.page-fab-group') ?? fab);
  return true;
}

/**
 * DIE ENTSCHEIDUNG UEBERLEBT DIE GRENZE, AUCH OHNE NAVIGATION.
 *
 * `dockFabIntoToolbar()` fragt `isDesktopViewport()` genau einmal je
 * Seitenaufbau. Wer die 1024px-Grenze ohne Routenwechsel ueberquert - ein iPad,
 * das aus der Landschaft ins Hochformat kippt: 1024 -> 768 -, behielt den Knoten
 * in `.page-toolbar__actions`, verlor aber seine Geometrie: `.page-fab--docked`
 * steht ausschliesslich in `@media (min-width: 1024px)`, der Knopf fiel also auf
 * `.page-fab` zurueck (quadratisch, `--fab-size`) und trug den
 * `.toolbar-new-btn__label`-Span darin weiter, fuer den es unterhalb 1024px
 * keine einzige Regel gibt (PR-Review #754).
 *
 * Der Listener haengt EINMAL an der Shell und ruft dieselben zwei Funktionen,
 * die auch der Seitenaufbau ruft - keine zweite Fassung derselben Entscheidung.
 */
function wireFabDockingBoundary() {
  const query = window.matchMedia?.('(min-width: 1024px)');
  if (!query?.addEventListener) return;
  query.addEventListener('change', () => {
    const docked = document.querySelector('#main-content .page-fab--docked');
    if (docked && !isDesktopViewport()) {
      undockFabFromToolbar(docked);
      return;
    }
    if (!docked && isDesktopViewport()) {
      const floating = document.querySelector('#fab-layer .page-fab');
      // Der schwebende Knopf haengt in der Shell-Ebene, `dockFabIntoToolbar`
      // sucht ihn aber unter `#main-content` - hier also direkt anbieten.
      if (floating) dockFabIntoToolbar(floating);
    }
  });
}

/**
 * Modulköpfe verdrahten (Redesign Runde 4, C-1).
 *
 * Die Shell macht das, nicht die Module: der Kopf ist die eine Komponente, die
 * alle 17 teilen, und ein Opt-in, das jedes Modul selbst setzen müsste, fehlt
 * beim achtzehnten.
 *
 * ZWEI AUFRUFE PRO RENDER REICHEN NICHT - gemessen: Budget und Kalender bauen
 * ihren Kopf ein zweites Mal, wenn die Daten da sind, und liefern damit eine
 * NEUE Node, die kein Aufrufzeitpunkt mehr erwischt (beide klebten daraufhin
 * unverändert mit voller Höhe, während Aufgaben schon andockte). Deshalb hängt
 * hier ein Beobachter an der Shell statt eines Aufrufs am Render: er sieht
 * jeden Kopf, auch den eines Moduls, das es noch nicht gibt.
 *
 * Der Callback bleibt billig: er fragt nur die HINZUGEFÜGTEN Knoten, nicht bei
 * jeder Mutation den ganzen Teilbaum ab. `wireCollapsingHeader` ist idempotent.
 */
let _toolbarObserverRoot = null;
/**
 * Die Verdrahtung eines Kopfes haelt Beobachter - und einer davon ueberlebt
 * seinen Kopf.
 *
 * `wireCollapsingHeader()` gibt ein `destroy()` zurueck; es wurde hier
 * weggeworfen. Bei Resize- und Mutation-Observer verzeiht das die
 * Speicherbereinigung: sie beobachten nur Knoten aus demselben abgehaengten
 * Teilbaum, der als Ganzes unerreichbar wird. Der IntersectionObserver nicht -
 * seine `root` ist der Scrollport, und der ist ein Vorfahr, den
 * `content.replaceChildren()` NICHT mitnimmt. Ein registrierter Observer an
 * einer lebenden Wurzel haelt sein abgehaengtes Ziel fest, und das waechst mit
 * jeder Navigation.
 *
 * Deshalb merkt sich die Shell die Handles und raeumt sie beim Entfernen des
 * Kopfes ab - im selben Beobachter, der sie anlegt. Ein zweiter Ort waere eine
 * zweite Annahme darueber, wann ein Kopf verschwindet.
 */
const _toolbarHandles = new WeakMap();

/**
 * Icon-Fabrik für das Absender-Siegel eines Modulkopfes.
 *
 * ABGELEITET, NICHT ZWEITGESCHRIEBEN: welches Zeichen ein Modul führt, steht in
 * `MODULE_ICON` (nav-icons.js) - ein zweiter Katalog Modul→Icon wäre die Sorte
 * Dublette, die beim achtzehnten Modul auseinanderläuft. Genau das war er auch:
 * bis 2026-08-17 las diese Stelle aus `navItems()`, das Dashboard aus seinem
 * eigenen `widgetIcon()`, und Notizen trug deshalb im Kopf einen Zettel und im
 * Widget eine Stecknadel. Die Farbe braucht gar keine Angabe: das
 * Modul-Stylesheet setzt `--module-accent` auf seinem Root, der Kopf liegt
 * darin, das Siegel erbt.
 *
 * DRITTANBIETER-MODULE BEKOMMEN KEINES, und das ist kein Loch: das Siegel ist
 * Yuvomis eigene Ausweisform. Ein fremdes Modul ist kein Raum dieser Familie,
 * und sein Icon steht in keiner Zeile von MODULE_ICON.
 */
function headSealIcon(mod) {
  const name = mod ? MODULE_ICON[mod] : null;
  return name ? () => moduleIconEl(name) : null;
}

function wireToolbar(el) {
  const handle = wireCollapsingHeader(el, { sealIcon: headSealIcon(currentRoute()?.module) });
  // Der erste Handle gewinnt: `wireCollapsingHeader` ist idempotent und liefert
  // beim zweiten Anlauf ein wirkungsloses Paar zurueck. Wer das eintraegt,
  // ueberschreibt genau das `destroy()`, um das es hier geht.
  if (handle && !_toolbarHandles.has(el)) _toolbarHandles.set(el, handle);
}

function unwireToolbar(el) {
  _toolbarHandles.get(el)?.destroy();
  _toolbarHandles.delete(el);
}

function wirePageToolbars() {
  const main = document.getElementById('main-content');
  if (!main) return;
  main.querySelectorAll('.page-toolbar').forEach(wireToolbar);
  if (_toolbarObserverRoot === main) return;
  _toolbarObserverRoot = main;
  new MutationObserver((mutations) => {
    for (const m of mutations) {
      for (const node of m.addedNodes) {
        if (node.nodeType !== Node.ELEMENT_NODE) continue;
        if (node.matches('.page-toolbar')) wireToolbar(node);
        else node.querySelectorAll('.page-toolbar').forEach(wireToolbar);
      }
    }
    for (const m of mutations) {
      for (const node of m.removedNodes) {
        if (node.nodeType !== Node.ELEMENT_NODE) continue;
        if (node.matches('.page-toolbar')) unwireToolbar(node);
        else node.querySelectorAll('.page-toolbar').forEach(unwireToolbar);
      }
    }
  }).observe(main, { childList: true, subtree: true });
}

/** FAB der alten Seite abräumen - zusammen mit deren Inhalt, nicht später. */
function clearPageFab() {
  document.getElementById('fab-layer')?.replaceChildren();
}

/**
 * DER FAB STEHT UEBER DEN SEITENWECHSEL (Critique R18, Bewegung). Der Knopf ist
 * je Seite ein neuer Knoten - gemessen poppte er deshalb bei JEDEM Tab-Wechsel
 * neu herein (`fab-in`, 4 von 4), und Seiten, die ihn erst nach den Daten
 * anlegen, liessen die FAB-Reserve der Kapsel dazwischen fallen: die Tabs
 * sprangen zweimal um rund 11px.
 *
 * Gefragt wird VOR `clearPageFab()` - danach gibt es den Vorgaenger nicht mehr:
 * `fab-steady` heisst, irgendwo stand ein sichtbarer FAB (schwebend oder im
 * Kopf angedockt). Der naechste faehrt nicht ein, er steht (layout.css). Gilt,
 * bis der naechste Wechsel neu fragt - also auch fuer einen Nachzuegler. Beim
 * Kaltstart steht kein Vorgaenger: die Klasse faellt, der FAB faehrt ein.
 *
 * Die Kapsel muss seit der Re-Kritik 2026-10-17 nichts mehr halten: ihre
 * FAB-Reserve steht immer (layout.css, `.nav-bottom__items`), die frueheren
 * `fab-holding`/`releaseFabHold()` sind entfallen.
 */
function holdFabAcrossSwap() {
  const root = document.documentElement;
  const floating = document.querySelector('#fab-layer .page-fab:not([hidden])');
  root.classList.toggle('fab-steady', Boolean(floating || document.querySelector('#main-content .page-fab:not([hidden])')));
}

const FAB_SEEN_KEY = (module) => `yuvomi:fabSeen:${module}`;
const FAB_SEEN_MAX = 5;
const SIDEBAR_COLLAPSED_KEY = 'yuvomi.sidebar.collapsed';

const SHORTCUTS = [
  // Direkt auf die Overlay-Funktion — der alte Umweg über einen Klick auf die
  // Suchleiste im (geschlossenen, inerten) Mehr-Sheet war eine fragile Kette.
  // ⌘K / Ctrl+K oeffnet dieselbe Suche (Seitenleiste, Critique 2026-09-26);
  // der Dispatcher faengt die Kombination vor der Modifikator-Weiche ab.
  { key: '/',   label: () => `/ \u00b7 ${searchShortcutLabel()}`, description: () => t('shortcuts.search'),  action: () => _openSearch?.() },
  // Ein Selektor reicht: der Schnellaktionen-FAB des Dashboards war der einzige
  // Grund für den früheren Zweitweg über `#fab-main` (Audit A1-12), und er ist
  // seit dem Folgevorgang zu #634 selbst ein `.page-fab`.
  // Nur einen FAB, den die Seite anbietet: bei Nur-lesen ist er per CSS weg,
  // ein `.click()` erreichte ihn trotzdem (#1265, siehe triggerPageFab).
  { key: 'n',   description: () => t('shortcuts.new'),     action: () => triggerPageFab() },
  { key: 'f',   description: () => t('shortcuts.searchCalendar'), action: async () => {
    // Ausserhalb des Kalenders war `f` ein stiller No-Op (Critique 2026-08-31,
    // Alex-Persona): erst hinwechseln, dann suchen - ein Griff, ein Ziel.
    if (location.pathname !== '/calendar') await navigate('/calendar');
    // Die Suche ist ein Feld im Kopf (renderPageSearch, Critique 2026-10-16);
    // mobil klappt die Lupe ueber :focus-within zum Feld auf.
    document.querySelector('#cal-search-input')?.focus();
  } },
  { key: '?',   description: () => t('shortcuts.help'),    action: () => showHelpModal() },
  { key: 'g d', description: () => t('shortcuts.goDash'),  action: () => navigate('/') },
  { key: 'g t', description: () => t('shortcuts.goTasks'), action: () => navigate('/tasks') },
  { key: 'g c', description: () => t('shortcuts.goCal'),   action: () => navigate('/calendar') },
  // `g s` WIRKT WEITER, steht aber nicht doppelt in der Hilfe (Critique R21,
  // Alex): neben `g k s` stand derselbe Einkauf zweimal. Die eine Zeile nennt
  // beide Wege (Label an `g k s`).
  { key: 'g s', hidden: true, description: () => t('shortcuts.goShop'),  action: () => navigate('/shopping') },
  { key: 'g n', description: () => t('shortcuts.goNotes'),   action: () => navigate('/notes')              },
  { key: 'g h', description: () => t('shortcuts.goHealth'),  action: () => navigate(getLastHealthRoute())  },
  // Die 3er-Chords nennen ihr konkretes Ziel (Essensplan/Rezepte/Einkauf):
  // vier identische "Küche"-Zeilen im Hilfe-Modal waren nicht unterscheidbar
  // (Audit A1-13).
  { key: 'g k',   description: () => t('shortcuts.goKitchen'), action: () => navigate(getLastKitchenRoute()) },
  { key: 'g k m', description: () => t('nav.meals'),           action: () => navigate('/meals')             },
  { key: 'g k r', description: () => t('nav.recipes'),         action: () => navigate('/recipes')           },
  { key: 'g k s', label: () => 'g s / g k s', description: () => t('nav.shopping'), action: () => navigate('/shopping') },
  { key: 'g k v', description: () => t('nav.pantry'),          action: () => navigate('/pantry')            },
  { key: 'g i', description: () => t('shortcuts.goInventory'), action: () => navigate('/inventory') },
  // Beschriftung wie bei den Kuechen-3er-Chords direkt aus den Nav-Labels -
  // kein zweiter Uebersetzungssatz. Nur die zwei Ziele mit eindeutiger
  // deutscher Merkhilfe (Budget, Einstellungen); die uebrigen Kandidaten
  // (Kontakte, Dokumente, Schichtplan, Haushaltshilfe, Belohnungen,
  // Geburtstage) warten auf eine Buchstaben-Entscheidung des Betreibers,
  // bevor sich ein unmerkbares Schema festsetzt (Critique 2026-08-31, Alex).
  { key: 'g b', description: () => t('nav.budget'),   action: () => navigate('/budget') },
  { key: 'g e', description: () => t('nav.settings'), action: () => navigate('/settings') },
  // KALENDER (Critique 2026-09-24, P1, Persona Alex): die Handgriffe von Google
  // Kalender. Nur auf /calendar (`route`) - anderswo sind die Buchstaben frei
  // und die Hilfe zeigt sie nicht. Die Seite entscheidet, was „heute" oder
  // „vor" in ihrer Ansicht heisst (calendar.js, onCalendarCommand); hier steht
  // nur, WELCHE Taste es ist, damit der Akkord „g d" nie zugleich „d" ist.
  // Die Pfeile nur ohne Fokus auf einem Bedienelement (`bareFocusOnly`): im
  // Raster, in der Tablist und in jedem Feld gehoeren sie dem Element.
  { key: 't', route: '/calendar', description: () => t('shortcuts.calToday'), action: () => calendarCommand('today') },
  { key: 'k', route: '/calendar', label: () => `k / ${arrowGlyph('prev')}`, aliases: () => [arrowKey('prev')], bareFocusOnly: true,
    description: () => t('shortcuts.calPrev'), action: () => calendarCommand('prev') },
  { key: 'j', route: '/calendar', label: () => `j / ${arrowGlyph('next')}`, aliases: () => [arrowKey('next')], bareFocusOnly: true,
    description: () => t('shortcuts.calNext'), action: () => calendarCommand('next') },
  { key: 'm', route: '/calendar', description: () => t('calendar.viewMonth'),  action: () => calendarCommand('view', 'month') },
  { key: 'w', route: '/calendar', description: () => t('calendar.viewWeek'),   action: () => calendarCommand('view', 'week') },
  { key: 'd', route: '/calendar', description: () => t('calendar.viewDay'),    action: () => calendarCommand('view', 'day') },
  { key: 'a', route: '/calendar', description: () => t('calendar.viewAgenda'), action: () => calendarCommand('view', 'agenda') },
];

function calendarCommand(command, view) {
  document.dispatchEvent(new CustomEvent('yuvomi:calendar-command', { detail: { command, view } }));
}

// „Zurueck" ist die Pfeiltaste, die auf den Zurueck-Knopf zeigt - in RTL rechts.
function arrowKey(dir) {
  const rtl = document.documentElement.dir === 'rtl';
  return (dir === 'prev') !== rtl ? 'arrowleft' : 'arrowright';
}
function arrowGlyph(dir) {
  return arrowKey(dir) === 'arrowleft' ? '\u2190' : '\u2192';
}

/**
 * Welche Einzeltaste-Kuerzel hier und jetzt gelten: die globalen immer, die
 * einer Seite nur auf ihrer Route. Geteilt von Dispatcher und Hilfe, damit
 * die Hilfe nie eine Taste nennt, die an dieser Stelle nichts tut.
 */
function shortcutApplies(s, path = location.pathname) {
  return !s.route || s.route === path;
}

/** Fokus auf „nichts": <body>, oder ein Knopf der Zeitraum-Navigation. */
function focusIsBare() {
  const el = document.activeElement;
  if (!el || el === document.body || el === document.documentElement) return true;
  return Boolean(el.closest?.('.cal-toolbar__month'));
}

let _pendingKey = null;
let _pendingTimer = null;
// Von initSearch gesetzt: öffnet das globale Such-Overlay (Sidebar-Item + `/`).
let _openSearch = null;

function initKeyboardShortcuts() {
  document.addEventListener('keydown', (e) => {
    // Passwort-Autofill (Edge/Chrome) schickt ein keydown ohne `key` - etwa
    // auf Einstellungen > Kalender mit seinen zwei Passwortfeldern. Ohne
    // Taste gibt es kein Kuerzel; `e.key.toLowerCase()` warf sonst einen
    // TypeError, der als „Unerwarteter Fehler" aufschlug.
    if (typeof e.key !== 'string') return;
    // ⌘K / Ctrl+K: das Kuerzel, das die Suche in der Seitenleiste nennt. Es
    // gilt auch aus einem Eingabefeld heraus (so kennt man es aus jeder App
    // mit Befehlssuche), aber nicht ueber einem offenen Dialog, und nie mit
    // Alt oder Umschalt - die gehoeren dem Browser.
    if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'k') {
      if (document.querySelector('.modal-overlay') || !_openSearch) return;
      e.preventDefault();
      _openSearch();
      return;
    }
    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (document.activeElement?.isContentEditable) return;
    if (document.querySelector('.modal-overlay') && e.key !== 'Escape') return;
    // Modifikatoren durchlassen: Cmd/Ctrl/Alt-Kombis (z. B. Cmd+F „Im Browser
    // suchen", Cmd+N) gehören dem Browser/OS, nicht den Bare-Key-Shortcuts.
    if (e.metaKey || e.ctrlKey || e.altKey) return;

    const key = e.key.toLowerCase();

    // 3-Tasten-Chord: g k {m|r|s}
    if (_pendingKey === 'g k') {
      clearTimeout(_pendingTimer);
      _pendingKey = null;
      const chord3 = `g k ${key}`;
      const s3 = SHORTCUTS.find((s) => s.key === chord3);
      if (s3) { e.preventDefault(); s3.action(); return; }
      // Kein 3-Chord-Match → g k selbst ausführen
      const gk = SHORTCUTS.find((s) => s.key === 'g k');
      if (gk) { e.preventDefault(); gk.action(); }
      return;
    }

    // 2-Tasten-Chord: g {d|t|c|s|n|k}
    if (_pendingKey === 'g' && key !== 'g') {
      clearTimeout(_pendingTimer);
      if (key === 'k') {
        // k ist Präfix für 3-Chord — auf dritten Tastendruck warten
        _pendingKey = 'g k';
        _pendingTimer = setTimeout(() => {
          _pendingKey = null;
          const gk = SHORTCUTS.find((s) => s.key === 'g k');
          if (gk) gk.action();
        }, 1000);
        return;
      }
      _pendingKey = null;
      const combo = `g ${key}`;
      const shortcut = SHORTCUTS.find((s) => s.key === combo);
      if (shortcut) { e.preventDefault(); shortcut.action(); }
      return;
    }

    if (key === 'g') {
      _pendingKey = 'g';
      _pendingTimer = setTimeout(() => { _pendingKey = null; }, 1000);
      return;
    }

    const shortcut = SHORTCUTS.find((s) => !s.key.includes(' ') && shortcutApplies(s)
      && (s.key === key || (s.aliases?.().includes(key) && (!s.bareFocusOnly || focusIsBare()))));
    if (shortcut) { e.preventDefault(); shortcut.action(); }
  });
}

function showHelpModal() {
  // Mirrors the CSS sidebar↔bottom-nav breakpoint (sidebar is min-width:1024px):
  // without a keyboard, shortcut rows are useless — show a plain-language guide.
  const coarsePointer = window.matchMedia('(max-width: 1023px)').matches;
  const helpRows = buildHelpRows({ coarsePointer, shortcuts: SHORTCUTS.filter((s) => shortcutApplies(s)), t });
  // DER DIALOG HEISST, WAS ER ZEIGT (R19): am Zeiger listet er die
  // Tastenkuerzel und heisst „Tastenkombinationen" - wie der Eintrag `?` und
  // der Befehl in der Palette, die ihn oeffnen. „Hilfe" bleibt die
  // Klartext-Fassung am Finger.
  const helpTitle = coarsePointer ? t('help.title') : t('shortcuts.help');

  const rows = helpRows.map((r) => r.key
    ? `<div class="help-row">
         <kbd class="shortcut-kbd">${esc(r.key)}</kbd>
         <span class="shortcut-desc">${esc(r.desc)}</span>
       </div>`
    : `<div class="help-row">
         <i data-lucide="${esc(r.icon)}" class="help-row__icon icon-md" aria-hidden="true"></i>
         <span class="shortcut-desc">${esc(r.desc)}</span>
       </div>`
  ).join('');

  // DER GETEILTE DIALOG (R20, Re-Critique 2026-10-17 A1 P1-2). Hier stand ein
  // eigenes Overlay mit `aria-modal` am Grund statt am Dialog, einem `span`
  // als Titel und einem Esc-Listener am Dokument: der Fokus blieb auf der
  // Seite, Tab lief hinaus, und nach dem Schliessen fand niemand zurueck.
  // openModal() bringt Top-Layer, Fokusfalle, Esc, Zurueck-Geste und die
  // Rueckgabe an den Ausloeser mit - wie jeder andere Dialog der App. Nichts
  // darin ist ungespeichert, also ohne Verwerfen-Rueckfrage.
  //
  // Am Zeiger stehen die Kuerzel in ZWEI SPALTEN (`--columns`): zwanzig
  // Zeilen untereinander ergaben bei 1440x900 852px Einzelspalte.
  // `--help-rows` haelt die Spalten gleich lang, gelesen wird spaltenweise.
  const columns = !coarsePointer;
  openModal({
    title: helpTitle,
    size: columns ? 'lg' : 'sm',
    dirtyGuard: false,
    content: `
      <div class="shortcuts-list${columns ? ' shortcuts-list--columns' : ''}"${columns ? ` style="--help-rows:${Math.ceil(helpRows.length / 2)}"` : ''}>${rows}</div>
      <!-- Nutzerhandbuch aus der Community (#799). Es lebt in einem fremden
           Repository und in fremder Regie - deshalb steht die Herkunft im
           Linktext und nicht nur im Hinweis darunter: wer hier klickt,
           verlaesst das Projekt, und das soll er vorher wissen. -->
      <p class="help-guide">
        <a href="https://kyrodan.github.io/yuvomi-docs/" target="_blank" rel="noopener noreferrer">
          ${esc(t('help.guideLink'))}
        </a>
        <span class="help-guide__hint">${esc(t('help.guideHint'))}</span>
      </p>
      <!-- DER RUNDGANG LAESST SICH WIEDERHOLEN (R23 S10, Critique G6 P3 "Hilfe
           nur Kuerzel"). Die Hilfe trug am Zeiger nur die Tastenkuerzel; wer den
           Rundgang uebersprungen hatte, kam nie wieder an ihn. Der Knopf fuehrt
           auf die Uebersicht und zeigt ihn dort (dashboard.js, REPLAY_TOUR_KEY). -->
      <p class="help-tour">
        <button type="button" class="btn btn--secondary btn--sm" data-help-tour>
          <i data-lucide="play-circle" aria-hidden="true"></i>${esc(t('help.replayTour'))}
        </button>
      </p>`,
    onSave(panel) {
      panel.querySelector('[data-help-tour]')?.addEventListener('click', () => {
        try { sessionStorage.setItem('yuvomi-replay-tour', '1'); } catch { /* ohne Speicher kein Rundgang */ }
        closeModal({ force: true });
        navigate('/');
      });
    },
  });
}

// --------------------------------------------------------
// Update-Hinweis (#490)
// --------------------------------------------------------

// Zuletzt vom Server gemeldete neueste Release-Version. Persistiert, damit der
// Punkt nach einem Reload sofort wieder steht, statt bis zur nächsten Prüfung
// zu verschwinden und dann grundlos zurückzukommen.
const UPDATE_LATEST_KEY = 'yuvomi.update.latest';
const UPDATE_CHECKED_AT_KEY = 'yuvomi.update.checkedAt';

/**
 * Was DIESES KONTO zuletzt gesehen hat (#496, seit Migration 173 am Konto).
 *
 * Zwei Merker, zwei Fragen: `latest` ist die zuletzt bekannte VERÖFFENTLICHTE
 * Version und steuert den Punkt an der Navigation ("gibt es draußen etwas
 * Neueres"); `version` ist die INSTALLIERTE Version beim letzten Blick und
 * steuert die Liste ("hat sich in MEINER App etwas geändert"). Ein Haushalt auf
 * 2.55 soll nicht lesen, was 2.61 gebracht hat - bei ihm ist davon nichts
 * passiert.
 *
 * Vorher lagen beide im localStorage. Das hieß: wer am Rechner gelesen hat,
 * bekam auf dem Tablet denselben Punkt und dieselbe Liste noch einmal. Der
 * zuletzt von GitHub gemeldete Stand bleibt dagegen lokal - er ist ein
 * Zwischenspeicher für eine Auskunft des Servers, kein Zustand einer Person.
 */
function changelogSeen() {
  return routerState.currentUser?.changelog_seen || { version: null, latest: null };
}
// Der Server hält GitHub-Releases 30 Minuten im Cache; häufigeres Fragen wäre
// reiner Verkehr für eine Information, die sich um Wochen bewegt.
const UPDATE_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;

/** Neuere Version, die noch niemand angesehen hat - oder '' wenn alles gesehen/aktuell. */
function pendingUpdateVersion() {
  // Nur fuer Admins (Critique R19, Regel und Begruendung in utils/version.js).
  return pendingUpdateFor({
    latest: localStorage.getItem(UPDATE_LATEST_KEY) || '',
    current: getAppVersion(),
    seen: changelogSeen().latest || '',
    isAdmin: routerState.currentUser?.role === 'admin',
  });
}

/**
 * Setzt bzw. entfernt den Punkt an allen Einstiegen zum Änderungsverlauf.
 * Auf Mobil liegt der Eintrag im „Mehr"-Sheet - ohne Punkt am Sheet-Button
 * bliebe der Hinweis dort unsichtbar, deshalb bekommt auch dieser einen.
 */
function toggleUpdateDot(el, on) {
  const existing = el.querySelector('.nav-dot');
  if (!on) { existing?.remove(); return; }
  if (existing) return;
  const dot = document.createElement('span');
  dot.className = 'nav-dot';
  dot.setAttribute('aria-hidden', 'true');
  // Am Icon-Well hängt der Punkt auch in der eingeklappten Sidebar am richtigen
  // Fleck; die Listenzeile im „Mehr"-Sheet hat keins.
  (el.querySelector('.nav-item__icon-wrap') ?? el).appendChild(dot);
}

/**
 * Der Punkt ist rein visuell - die Ansage steckt im Namen des Elements.
 * Ohne `version` bleibt der Name unverändert.
 */
function withUpdateHint(label, version) {
  if (!version) return label;
  return `${label} - ${t('changelog.updateAvailable', { version: displayVersion(version) })}`.trim();
}

function applyUpdateBadge() {
  const version = pendingUpdateVersion();
  // Die Kontozeile traegt den Punkt fuer das Menue, in dem „Aenderungen" jetzt
  // steht - hinter einem geschlossenen Menue waere der Hinweis sonst unsichtbar.
  for (const el of document.querySelectorAll('.nav-sidebar__account-trigger, .nav-sidebar__account-menu .nav-item--changelog, .more-item--changelog, #more-btn')) {
    toggleUpdateDot(el, Boolean(version));
  }
  const account = document.querySelector('.nav-sidebar__account-trigger');
  if (account?.dataset.baseLabel) account.setAttribute('aria-label', withUpdateHint(account.dataset.baseLabel, version));
  // Den Namen des „Mehr"-Buttons setzt setMoreButtonState bei jeder Navigation
  // neu; sein Zusatz gehört deshalb dorthin und nicht hierher, sonst wäre er
  // nach dem ersten Seitenwechsel wieder weg.
  for (const el of document.querySelectorAll('.nav-item--changelog, .more-item--changelog')) {
    const label = withUpdateHint(t('nav.changelog'), version);
    el.setAttribute('aria-label', label);
    if (el.hasAttribute('title')) el.setAttribute('title', label);
  }
}

/**
 * Fragt den Änderungsverlauf-Proxy nach der neuesten Version. Bewusst still:
 * schlägt der Abruf fehl (kein Netz, GitHub nicht erreichbar), bleibt der zuletzt
 * bekannte Stand stehen - eine Fehlermeldung für eine Nebeninformation wäre Lärm.
 */
async function checkForUpdate({ force = false } = {}) {
  const lastCheck = Number(localStorage.getItem(UPDATE_CHECKED_AT_KEY) || 0);
  const age = Date.now() - lastCheck;
  if (!force && lastCheck && age >= 0 && age < UPDATE_CHECK_INTERVAL_MS) {
    applyUpdateBadge();
    return;
  }

  try {
    const payload = await api.get('/changelog');
    const latest = String(payload?.data?.latest_version || '').trim();
    // Der mitgelieferte Stand beantwortet die Update-Frage nicht - er kennt
    // per Konstruktion nichts Neueres als sich selbst. Der Zeitstempel bleibt
    // deshalb stehen, sonst gaelte die Frage sechs Stunden lang als geklaert,
    // obwohl GitHub gar nicht geantwortet hat (#838).
    if (payload?.data?.source !== 'local') {
      localStorage.setItem(UPDATE_CHECKED_AT_KEY, String(Date.now()));
    }
    if (latest) localStorage.setItem(UPDATE_LATEST_KEY, latest);
  } catch { /* still: siehe oben */ }
  applyUpdateBadge();
}

function versionText(value) {
  return String(value || '').trim() || t('changelog.unknownVersion');
}

function versionKey(value) {
  return String(value || '').trim().replace(/^v/i, '').toLowerCase();
}

function renderChangelogStatus(panel, message, tone = 'muted') {
  const status = panel.querySelector('#changelog-status');
  if (!status) return;
  status.hidden = false;
  status.className = `changelog-status changelog-status--${tone}`;
  status.textContent = message;
}

/**
 * Ein Eintrag als Vorspann plus aufklappbare Begruendung.
 *
 * DAS IST DER KERN VON #496. Der Changelog erzaehlt seit v2.41.0 zweistufig -
 * ein fett gesetzter Satz, der die Aenderung benennt, darunter warum. Die
 * Ansicht hat diese Stufe bisher eingeebnet und daraus wieder Prosa gemacht.
 * Wer scannen will, liest jetzt nur die Vorspaenne; wer die Geschichte will,
 * klappt sie auf.
 *
 * Ohne Begruendung (Eintraege vor 2.41.0) gibt es nichts aufzuklappen - dann
 * steht der Vorspann allein, ohne Zusammenklapp-Dreieck, das nichts verbirgt.
 */
function entryNode(entry) {
  const li = document.createElement('li');
  const lead = String(entry?.lead || '');
  const detail = String(entry?.detail || '');
  if (!detail) {
    li.className = 'changelog-entry changelog-entry--plain';
    li.textContent = lead;
    return li;
  }
  li.className = 'changelog-entry';
  const details = document.createElement('details');
  const summary = document.createElement('summary');
  summary.className = 'changelog-entry__lead';
  summary.textContent = lead;
  const body = document.createElement('p');
  body.className = 'changelog-entry__detail';
  body.textContent = detail;
  details.appendChild(summary);
  details.appendChild(body);
  li.appendChild(details);
  return li;
}

/**
 * Die Eintraege einer Section - aus `entries`, sonst aus `items`.
 *
 * Der Rueckfall ist kein Schmuck: `items` ist die Form, die diese Route seit
 * jeher liefert, und ein Client, der gegen einen aelteren Server laeuft (oder
 * gegen einen Cache davon), bekommt sonst eine leere Liste statt der Texte.
 */
function sectionEntries(section) {
  if (Array.isArray(section?.entries) && section.entries.length) return section.entries;
  return (Array.isArray(section?.items) ? section.items : [])
    .map((item) => ({ lead: String(item || ''), detail: '' }));
}

function appendReleaseSection(parent, section) {
  const block = document.createElement('section');
  block.className = 'changelog-section';

  const title = document.createElement('h4');
  title.className = 'changelog-section__title';
  title.textContent = section.title || t('changelog.changes');
  block.appendChild(title);

  const list = document.createElement('ul');
  list.className = 'changelog-section__list';
  for (const entry of sectionEntries(section)) list.appendChild(entryNode(entry));
  block.appendChild(list);
  parent.appendChild(block);
}

function appendReleaseCard(parent, release, currentVersion) {
  const isCurrent = Boolean(versionKey(release.version))
    && versionKey(release.version) === versionKey(currentVersion);
  const card = document.createElement('article');
  card.className = `changelog-release${isCurrent ? ' changelog-release--current' : ''}`;

  const header = document.createElement('div');
  header.className = 'changelog-release__header';
  const title = document.createElement('h3');
  title.className = 'changelog-release__version';
  title.textContent = versionText(release.version);
  header.appendChild(title);

  if (isCurrent) {
    const badge = document.createElement('span');
    badge.className = 'changelog-release__badge';
    badge.textContent = t('changelog.currentBadge');
    header.appendChild(badge);
  }
  card.appendChild(header);

  const sections = Array.isArray(release.sections) ? release.sections : [];
  if (sections.length) {
    for (const section of sections) appendReleaseSection(card, section);
  } else {
    const empty = document.createElement('p');
    empty.className = 'changelog-release__empty';
    empty.textContent = t('changelog.noReleaseNotes');
    card.appendChild(empty);
  }
  parent.appendChild(card);
}

// Wie viele Vorspaenne die "Neu bei dir"-Liste hoechstens zeigt. Wer nach
// zwanzig Versionen aktualisiert, soll eine LISTE bekommen und keine zweite
// Textwand - der Rest steht darunter, und die Zahl wird genannt statt still
// abgeschnitten.
const WHATS_NEW_MAX = 12;

/**
 * Der Block, mit dem die Ansicht oeffnet: was sich seit dem letzten Blick
 * geaendert hat, als Liste der Vorspaenne (#496).
 *
 * BEIM ERSTEN OEFFNEN bleibt er weg. Ohne frueheren Stand gibt es keine
 * Aussage darueber, was jemand verpasst hat - alles zu zeigen waere die
 * Behauptung, er haette alles verpasst.
 */
function appendWhatsNew(parent, releases, currentVersion, seenInstalled) {
  const fresh = releasesNewForMe(releases, currentVersion, seenInstalled);
  if (!fresh.length) return;

  const entries = fresh.flatMap((release) =>
    (Array.isArray(release.sections) ? release.sections : []).flatMap(sectionEntries));
  if (!entries.length) return;

  const box = document.createElement('section');
  box.className = 'changelog-whats-new';

  const title = document.createElement('h3');
  title.className = 'changelog-whats-new__title';
  title.textContent = t('changelog.whatsNewTitle');
  box.appendChild(title);

  const since = document.createElement('p');
  since.className = 'changelog-whats-new__since';
  since.textContent = t('changelog.whatsNewSince', { version: displayVersion(seenInstalled) });
  box.appendChild(since);

  const list = document.createElement('ul');
  list.className = 'changelog-section__list';
  for (const entry of entries.slice(0, WHATS_NEW_MAX)) list.appendChild(entryNode(entry));
  box.appendChild(list);

  const hidden = entries.length - WHATS_NEW_MAX;
  if (hidden > 0) {
    const more = document.createElement('p');
    more.className = 'changelog-whats-new__more';
    more.textContent = t('changelog.whatsNewMore', { count: hidden });
    box.appendChild(more);
  }
  parent.appendChild(box);
}

function renderChangelog(panel, payload) {
  const data = payload?.data ?? {};
  const currentVersion = data.current_version;
  const latestVersion = data.latest_version;
  const releases = Array.isArray(data.releases) ? data.releases : [];

  panel.querySelector('#changelog-current-version').textContent = versionText(currentVersion);
  panel.querySelector('#changelog-latest-version').textContent = versionText(latestVersion);

  // Steht ein Update an, ist das die Nachricht - ob die laufende Version in der
  // GitHub-Liste auftaucht, interessiert dann niemanden mehr.
  //
  // Der mitgelieferte Stand geht beidem vor: er kann per Konstruktion nichts
  // ueber neuere Versionen wissen, also waere sowohl "Version X ist verfuegbar"
  // als auch "diese Version steht in den GitHub-Releases" eine Aussage ueber
  // etwas, das gerade niemand nachsehen konnte (#838).
  const local = data.source === 'local';
  const updateAvailable = !local && isNewerVersion(latestVersion, currentVersion);
  const note = panel.querySelector('#changelog-version-note');
  if (local) {
    note.textContent = t('changelog.offlineNotice');
  } else if (updateAvailable) {
    note.textContent = t('changelog.updateAvailable', { version: displayVersion(latestVersion) });
  } else {
    note.textContent = data.current_in_releases
      ? t('changelog.currentFound')
      : t('changelog.currentMissing');
  }
  note.classList.toggle('changelog-version-note--warning', local || (!updateAvailable && !data.current_in_releases));
  note.classList.toggle('changelog-version-note--update', updateAvailable);

  // Der Nutzer sieht die Liste gerade - der Punkt an der Navigation hat seinen
  // Zweck erfüllt und verschwindet, bis eine noch neuere Version erscheint.
  if (latestVersion) {
    localStorage.setItem(UPDATE_LATEST_KEY, String(latestVersion));
    localStorage.setItem(UPDATE_CHECKED_AT_KEY, String(Date.now()));
  }

  const status = panel.querySelector('#changelog-status');
  if (status) status.hidden = true;

  const list = panel.querySelector('#changelog-list');
  list.replaceChildren();
  if (!releases.length) {
    renderChangelogStatus(panel, t('changelog.empty'), 'muted');
    return;
  }

  const fragment = document.createDocumentFragment();
  // Erst lesen, dann fortschreiben: der Block beantwortet die Frage nach dem
  // ZUSTAND VOR diesem Aufruf, und ein Marker, der schon gesetzt ist, waere
  // die Antwort "nichts Neues" - jedes Mal.
  const seenInstalled = changelogSeen().version || '';
  appendWhatsNew(fragment, releases, currentVersion, seenInstalled);
  for (const release of changelogReleasesToShow(releases, currentVersion, seenInstalled)) {
    appendReleaseCard(fragment, release, currentVersion);
  }
  // Der ganze Verlauf liegt auf GitHub, auf Englisch - der Link sagt beides.
  const more = document.createElement('p');
  more.className = 'changelog-all';
  const link = document.createElement('a');
  link.href = CHANGELOG_URL;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.textContent = t('changelog.allReleases');
  more.appendChild(link);
  fragment.appendChild(more);
  list.appendChild(fragment);
  markChangelogSeen(latestVersion);
}

/**
 * Beide Merker am Konto fortschreiben, nachdem die Liste gezeigt wurde.
 *
 * AUCH BEIM ERSTEN MAL, obwohl dann nichts angezeigt wurde: sonst gilt der
 * nächste Aufruf wieder als erster und die Liste bliebe für immer leer.
 *
 * Der lokale Stand wird sofort mitgezogen, damit der Punkt in derselben
 * Sekunde verschwindet - auf die Antwort des Servers zu warten hieße, ihn
 * einen Wimpernschlag lang stehen zu lassen, nachdem man gelesen hat. Ein
 * Fehlschlag bleibt still: dann steht der Punkt beim nächsten Laden wieder da,
 * was lästig, aber ehrlich ist.
 */
function markChangelogSeen(latestVersion) {
  const seen = changelogSeen();
  if (routerState.currentUser) {
    routerState.currentUser.changelog_seen = {
      version: getAppVersion() || seen.version,
      latest: latestVersion || seen.latest,
    };
  }
  applyUpdateBadge();
  api.post('/auth/changelog-seen', latestVersion ? { latest: String(latestVersion) } : {})
    .catch(() => { /* still: siehe oben */ });
}

const CHANGELOG_URL = 'https://github.com/ulsklyc/yuvomi/blob/main/CHANGELOG.md';

function showChangelogModal() {
  openModal({
    title: t('changelog.title'),
    size: 'xl',
    content: `
      <div class="changelog-modal">
        <div class="changelog-summary" aria-live="polite">
          <div class="changelog-summary__item">
            <span>${esc(t('changelog.currentVersion'))}</span>
            <strong id="changelog-current-version">${esc(t('changelog.loadingShort'))}</strong>
          </div>
          <div class="changelog-summary__item">
            <span>${esc(t('changelog.latestVersion'))}</span>
            <strong id="changelog-latest-version">${esc(t('changelog.loadingShort'))}</strong>
          </div>
        </div>
        <p class="changelog-version-note" id="changelog-version-note"></p>
        <div class="changelog-status changelog-status--muted" id="changelog-status" role="status">
          ${esc(t('changelog.loading'))}
        </div>
        <div class="changelog-list" id="changelog-list"></div>
      </div>
    `,
    onSave(panel) {
      api.get('/changelog')
        .then((payload) => renderChangelog(panel, payload))
        .catch(() => {
          panel.querySelector('#changelog-list')?.replaceChildren();
          renderChangelogStatus(panel, t('changelog.loadError'), 'error');
        });
    },
  });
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
 * Öffnet/schließt das More-Sheet und die Backdrop.
 */
function initMoreSheet(container, openSearch) {
  const moreBtn  = container.querySelector('#more-btn');
  const backdrop = container.querySelector('#more-backdrop');
  const sheet    = container.querySelector('#more-sheet');
  if (!moreBtn || !backdrop || !sheet) return;
  let lastFocusedBeforeSheet = null;
  const moreSheetTrap = createFocusTrap(sheet);
  const currentMoreBtn = () => container.querySelector('#more-btn') || moreBtn;

  // Der Marker der Zurueck-Geste, solange das Blatt offen ist (#871).
  let sheetOverlayToken = null;
  // Die Seite hinter dem Blatt ist gesperrt, solange es offen ist
  // (utils/background-inert.js). Abdunklung und Mehr-Knopf bleiben bedienbar:
  // beide schliessen das Blatt.
  let releaseSheetBackground = null;

  function openSheet() {
    lastFocusedBeforeSheet = document.activeElement;
    sheetOverlayToken = pushOverlay(() => closeSheet());
    setOverlayInteractive(sheet, true);
    releaseSheetBackground?.();
    releaseSheetBackground = inertOutside(sheet, { keep: [backdrop, currentMoreBtn()] });
    sheet.addEventListener('keydown', moreSheetTrap);
    backdrop.classList.add('more-backdrop--visible');
    currentMoreBtn().setAttribute('aria-expanded', 'true');
    sheet.querySelector('#more-sheet-search, [data-route]')?.focus();
    if (window.lucide) window.lucide.createIcons({ el: sheet });
    /* ZUERST AUS DEM SPEICHER, DANN NACHZIEHEN.
     *
     * Der Speicher ist beim Oeffnen in der Regel schon warm: seit #868 holt
     * ihn der Shell-Aufbau, weil die Nav-Badges daran haengen. Ohne die erste
     * Zeile faenden die Kacheln davon nichts - `refreshModuleCounts()` gaebe
     * innerhalb seiner TTL `false` zurueck („nichts Neues"), und die Wache
     * darunter uebersprang das Zeichnen. Die Kacheln blieben dann bis zu 60
     * Sekunden nach dem Anmelden leer, obwohl die Zahlen im Speicher lagen -
     * derselbe Fehler, den dieser Fix fuer die Nav-Badges behebt, nur eine
     * Ebene versetzt.
     *
     * Das Nachziehen bleibt: das Sheet steht sofort, frische Zahlen kommen,
     * sobald die Antwort da ist. */
    paintMoreSheetBadges(sheet);
    refreshModuleCounts().then((fresh) => {
      if (fresh && sheet.getAttribute('aria-hidden') !== 'true') paintMoreSheetBadges(sheet);
    });
  }

  function closeSheet({ restoreFocus = true } = {}) {
    if (sheet.getAttribute('aria-hidden') === 'true') return;
    if (sheetOverlayToken !== null) {
      const token = sheetOverlayToken;
      sheetOverlayToken = null;
      dropOverlay(token);
    }
    setOverlayInteractive(sheet, false);
    _sheetClosingSince = performance.now();
    releaseSheetBackground?.();
    releaseSheetBackground = null;
    sheet.removeEventListener('keydown', moreSheetTrap);
    backdrop.classList.remove('more-backdrop--visible');
    currentMoreBtn().setAttribute('aria-expanded', 'false');
    if (restoreFocus) returnFocus(lastFocusedBeforeSheet || currentMoreBtn());
  }

  container.addEventListener('click', (e) => {
    if (!e.target.closest('#more-btn')) return;
    e.preventDefault();
    const isOpen = sheet.getAttribute('aria-hidden') === 'false';
    isOpen ? closeSheet() : openSheet();
  });

  backdrop.addEventListener('click', () => closeSheet());
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && sheet.getAttribute('aria-hidden') === 'false') {
      closeSheet();
    }
  });

  /* WISCHEN SCHLIESST NUR VOM ANFANG DER LISTE AUS - ODER VOM GRIFF.
   *
   * Vorher schloss jede Abwaertsbewegung ueber 60px das Blatt, egal wo sie
   * begann. Seit `.more-sheet__body` scrollt (die Obergrenze gegen den
   * Blattueberstand bei 320px), IST diese Geste auch das Zurueckscrollen in den
   * Gruppen: wer unten steht und nach oben zurueckwischt, bewegt den Finger
   * abwaerts und schloss damit das Blatt (PR-Review #754). Der Stand wird beim
   * BEGINN der Geste gemerkt, nicht am Ende.
   *
   * Die Geste selbst ist seit der Re-Critique 2026-09-27 dieselbe wie am
   * Dialog-Sheet (utils/sheet-drag.js): das Blatt geht 1:1 mit, schliesst ab
   * 80px ODER bei einem Flick, federt sonst zurueck. Vorher entschied erst
   * `touchend` ab 60px, und das Blatt stand waehrenddessen still. */
  wireSheetDrag(sheet, {
    scroller: () => sheet.querySelector('.more-sheet__body'),
    onDismiss: () => closeSheet(),
    resetAfterDismiss: true,
    // Die Abdunklung folgt dem Zug (R18): der Backdrop ist ein eigenes Element.
    dim: () => backdrop,
  });

  sheet.addEventListener('click', (e) => {
    if (e.target.closest('[data-route]')) closeSheet({ restoreFocus: false });
  });

  const moreSearchBar = sheet.querySelector('#more-sheet-search');
  if (moreSearchBar && openSearch) {
    const triggerSearch = () => {
      // Sheet sofort (ohne Slide-Animation) schließen, damit nur eine Animation abläuft
      sheet.style.transition = 'none';
      closeSheet({ restoreFocus: false });
      requestAnimationFrame(() => {
        openSearch();
        sheet.style.transition = '';
      });
    };
    moreSearchBar.addEventListener('click', triggerSearch);
  }

  window._closeMoreSheet = closeSheet;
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

/** localStorage, oder null, wo schon der Zugriff wirft (Safari privat, Policy). */
function safeLocalStorage() {
  try { return window.localStorage; } catch { return null; }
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
 * Kopf und Koerper mit den Helfern aus /utils/page-layout.js - Geometrie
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

function navItems({ catalog = false } = {}) {
  if (routerState.currentUser?.access_scope === 'split_guest') {
    return [
      { path: '/budget', label: t('splitExpenses.tabLabel'), icon: MODULE_ICON['split-expenses'], module: 'budget' },
    ];
  }
  // EIN WANDTABLETT ZEIGT NUR, WAS ES AUCH OEFFNEN KANN (#1208). Seine
  // Berechtigung ist eine feste Scope-Liste, und alles ausserhalb davon
  // beantwortet der Server mit 403 - eine Leiste, die trotzdem Dokumente,
  // Einstellungen und Abmelden anboete, versprach an der Kuechenwand lauter
  // Tueren, die nicht aufgehen. Dieselbe Weiche wie beim Ausgaben-Gast darueber,
  // nur mit vier Eintraegen statt einem; die Liste spiegelt DISPLAY_SCOPES in
  // server/services/display-accounts.js.
  if (routerState.currentUser?.access_scope === 'display') {
    return [
      { path: '/',         label: t('nav.dashboard'), icon: MODULE_ICON.dashboard, module: 'dashboard' },
      { path: '/calendar', label: t('nav.calendar'),  icon: MODULE_ICON.calendar,  module: 'calendar' },
      { path: '/tasks',    label: t('nav.tasks'),     icon: MODULE_ICON.tasks,     module: 'tasks' },
      { path: '/rewards',  label: t('nav.rewards'),   icon: MODULE_ICON.rewards,   module: 'rewards' },
      // DIE HAUSHALTWEITE ABSCHALTUNG GILT AUCH HIER. Was ein Display DARF,
      // steht fest - was es GIBT, entscheidet der Haushalt, und `navigate()`
      // weist ein abgeschaltetes Modul ohnehin ab. Ohne diesen Filter stuende
      // ein abgeschalteter Kalender in der Leiste des Tabletts und schickte
      // beim Antippen zurueck auf die Uebersicht. Der gewoehnliche Zweig unten
      // filtert dieselbe Menge; das Dashboard bleibt immer, es ist die
      // Startseite und laesst sich nicht abschalten.
    ].filter((item) => item.module === 'dashboard' || !routerState._disabledModules.has(item.module));
  }
  /* DAS ZEICHEN STEHT NICHT HIER, SONDERN IN MODULE_ICON (nav-icons.js).
   *
   * Es stand hier, und daneben ein zweites Mal im Dashboard (`widgetIcon`) und
   * ein drittes Mal in der Kachelreihe - drei Tabellen fuer eine Zuordnung, und
   * sie sind auseinandergelaufen: Notizen fuehrte in der Leiste einen Zettel
   * und im Widget-Kopf eine Stecknadel, Haushaltshilfe hier einen Pinsel und
   * auf der Kachel Funkeln. Die Liste unten sagt jetzt, WAS es gibt und wo es
   * steht; WIE es aussieht, sagt eine Stelle. */
  const withIcon = (item) => ({ ...item, icon: MODULE_ICON[item.module] });
  const baseItems = [
    // Overview
    { path: '/',          label: t('nav.dashboard'), module: 'dashboard', section: NAV_SECTION.overview },
    // Plan
    { path: '/calendar',  label: t('nav.calendar'),  module: 'calendar',  section: NAV_SECTION.plan },
    { path: '/tasks',     label: t('nav.tasks'),     module: 'tasks',     section: NAV_SECTION.plan },
    { path: '/rewards',   label: t('nav.rewards'),   module: 'rewards',   section: NAV_SECTION.plan },
    { path: '/notes',     label: t('nav.notes'),     module: 'notes',     section: NAV_SECTION.plan },
    { path: '/schedule',  label: t('nav.schedule'),  module: 'schedule',  section: NAV_SECTION.plan },
    // Haushalt — Kitchen-Gruppe zuerst, dann die übrigen Haushalts-Module
    { path: '/meals',     label: t('nav.meals'),     module: 'meals',    section: NAV_SECTION.household, kitchenGroup: true },
    { path: '/recipes',   label: t('nav.recipes'),   module: 'recipes',  section: NAV_SECTION.household, kitchenGroup: true },
    { path: '/shopping',  label: t('nav.shopping'),  module: 'shopping', section: NAV_SECTION.household, kitchenGroup: true },
    { path: '/pantry',    label: t('nav.pantry'),    module: 'pantry',   section: NAV_SECTION.household, kitchenGroup: true },
    { path: '/housekeeping', label: t('nav.housekeeping'), module: 'housekeeping', section: NAV_SECTION.household },
    { path: '/waste',     label: t('nav.waste'),     module: 'waste',    section: NAV_SECTION.household },
    { path: '/documents', label: t('nav.documents'), module: 'documents',   section: NAV_SECTION.household },
    { path: '/inventory', label: t('nav.inventory'), module: 'inventory',   section: NAV_SECTION.household },
    // Menschen
    { path: '/contacts',  label: t('nav.contacts'),  module: 'contacts',    section: NAV_SECTION.people },
    { path: '/birthdays', label: t('nav.birthdays'), module: 'birthdays',   section: NAV_SECTION.people },
    { path: '/health',    label: t('nav.health'),    module: 'health',      section: NAV_SECTION.people },
    // Finanzen - ein einziger Eintrag, deshalb ohne Kopf (navSectionLabelKey)
    { path: '/budget',    label: t('nav.budget'),    module: 'budget',      section: NAV_SECTION.finance },
    // Settings ist am Ende gepinnt (siehe unten).
    { path: '/settings',  navHref: '/settings?view=domains', label: t('nav.settings'),  module: 'settings',    section: NAV_SECTION.household },
  ].map(withIcon);
  const thirdPartyItems = _thirdPartyModules
    .filter((module) => module.enabled && module.status === 'enabled' && module.menu?.show && module.route?.path)
    .map((module) => ({
      path: module.route.path,
      label: moduleDisplayLabel(module),
      icon: module.menu.icon || module.icon || 'box',
      module: `third-party-${module.id}`,
      accent: module.accent,
      order: module.menu.order ?? 1000,
      orderId: `third-party-${module.id}`,
      section: NAV_SECTION.customModules,
    }))
    .sort((a, b) => a.order - b.order || a.label.localeCompare(b.label));
  const settings = baseItems.find((item) => item.module === 'settings');
  /* DER KATALOG IST NICHT DIE NAVIGATION.
   *
   * `navItems()` ist eine Liste von Zielen, die jemand ANKLICKEN kann - also
   * gefiltert. Zwei Stellen lasen daraus aber Metadaten: der Routen-Ansager
   * holt sich das Label und `headSealIcon()` das Symbol. Solange nur
   * abgeschaltete oder gesperrte Module fehlten, fiel das nicht auf; die
   * gehoeren wirklich nirgends hin. Seit #673 kann ein Modul aber sichtbar
   * ERREICHBAR und trotzdem aus der Navigation genommen sein - genau der Fall,
   * fuer den die Trennung gebaut ist. Wer ihn per Deep-Link oeffnete, bekam
   * "/calendar" angesagt statt "Kalender" und einen Kopf ohne Siegel
   * (Codex-Review zu PR #790). */
  const all = [...baseItems, ...thirdPartyItems];
  if (catalog) return all;
  const sortable = [
    ...baseItems.filter((item) =>
      item.module !== 'settings'
      && !routerState._disabledModules.has(item.module)
      && !_hiddenModules.has(item.module)
      && canAccessNavModule(item.module)),
    ...thirdPartyItems,
  ];
  const ordered = sortNavigationItems(sortable, _moduleOrder);
  return settings ? [...ordered, settings] : ordered;
}

/** Alle Module mit ihren Metadaten - ungefiltert. Fuer Label und Symbol. */
function navCatalog() {
  return navItems({ catalog: true });
}

function currentKitchenDestination() {
  const kitchenItems = navItems().filter((item) => item.kitchenGroup);
  return kitchenItems.find((item) => item.path === getLastKitchenRoute()) ?? kitchenItems[0] ?? null;
}

function mobileNavigationCandidates() {
  const candidates = [];
  let kitchenAdded = false;

  for (const item of navItems()) {
    if (item.module === 'dashboard' || item.module === 'settings') continue;
    if (item.kitchenGroup) {
      if (!kitchenAdded) {
        const kitchen = currentKitchenDestination();
        if (kitchen) {
          candidates.push({
            ...kitchen,
            label: t('nav.kitchen'),
            icon: MODULE_ICON.kitchen,
            navId: 'kitchen',
          });
        }
        kitchenAdded = true;
      }
      continue;
    }
    candidates.push({ ...item, navId: item.module });
  }

  return candidates;
}

function mobileFavoriteItems() {
  const candidates = mobileNavigationCandidates();
  const byId = new Map(candidates.map((item) => [item.navId, item]));
  const selectedIds = resolveMobileNavOrder(_mobileNavOrder, [...byId.keys()])
    .slice(0, MOBILE_FAVORITE_COUNT);
  return selectedIds.map((id) => byId.get(id)).filter(Boolean);
}

function secondaryMobileItems() {
  const favoriteIds = new Set(mobileFavoriteItems().map((item) => item.navId));
  const settings = navItems().find((item) => item.module === 'settings');
  return [
    ...mobileNavigationCandidates().filter((item) => !favoriteIds.has(item.navId)),
    ...(settings ? [{ ...settings, navId: settings.module }] : []),
  ];
}

function sidebarNavItems() {
  const elements = [];
  // Zwei entkoppelte Elemente hinter den Nav-Items (z-index: 0):
  // 1. Die persistente Aktiv-Pille bleibt am aktiven Item verankert — sie wandert
  //    NICHT beim Hover, damit „Du bist hier" beim Erkunden erhalten bleibt.
  // 2. Die zarte Hover-Vorschau folgt Hover/Fokus (leiser, ohne Glas-Blur) und
  //    ist die einzige, die sich beim Zeigen bewegt.
  const indicator = document.createElement('div');
  indicator.className = 'nav-sidebar__indicator';
  indicator.setAttribute('aria-hidden', 'true');
  // Unsichtbar bis zur ersten Platzierung (placeNavIndicator), sonst steht er
  // einen Frame lang auf dem ersten Eintrag.
  indicator.style.opacity = '0';
  elements.push(indicator);

  const hover = document.createElement('div');
  hover.className = 'nav-sidebar__hover';
  hover.setAttribute('aria-hidden', 'true');
  elements.push(hover);

  let kitchenAdded = false;
  let currentSection = null;
  let currentGroup = null;

  // Die Übersicht (Dashboard) ist die App-Wurzel und sitzt als einzelnes Item
  // ganz oben — ohne „Übersicht"-Sektionsheader über einem „Übersicht"-Item
  // (Stutter). Sie rendert als direktes Kind, ohne Gruppe/Label.
  const HEADERLESS_SECTIONS = new Set([NAV_SECTION.overview]);

  // Jede sichtbare Sektion wird ein role="group" mit aria-labelledby auf ihr Label
  // — so ist die visuelle Gruppierung für Screenreader hörbar (statt verwaister
  // Label-Divs zwischen Links). Items landen im aktuellen Gruppen-Container.
  // Eine Sektion mit nur EINEM Eintrag bekommt keinen Kopf und keine Gruppe
  // (navSectionLabelKey, R19): ihr Eintrag steht direkt in der Liste, mit der
  // Luft einer Gruppe davor (`.nav-item--headerless`, layout.css).
  const items = navItems();
  const entryCounts = navSectionEntryCounts(items.filter((item) => item.module !== 'settings'));
  let headerless = false;
  const startSection = (section) => {
    if (section === currentSection) return;
    currentSection = section;
    headerless = false;
    if (HEADERLESS_SECTIONS.has(section)) { currentGroup = null; return; }
    const labelKey = navSectionLabelKey(section, entryCounts.get(section));
    if (!labelKey) { currentGroup = null; headerless = true; return; }
    const labelId = `nav-section-${section}`;
    const label = document.createElement('div');
    label.className = 'nav-section-label';
    label.id = labelId;
    label.textContent = t(labelKey);
    const group = document.createElement('div');
    group.className = 'nav-sidebar__group';
    group.setAttribute('role', 'group');
    group.setAttribute('aria-labelledby', labelId);
    group.appendChild(label);
    elements.push(group);
    currentGroup = group;
  };

  const appendNavEl = (el) => {
    if (!currentGroup && headerless) el.classList.add('nav-item--headerless');
    (currentGroup ?? { appendChild: (n) => elements.push(n) }).appendChild(el);
  };

  items.forEach((item) => {
    // Settings ist gepinnt und gehört zu keiner sichtbaren Sektionsgruppe —
    // der Aufrufer hebt es aus der Liste heraus und hängt es als Geschwister
    // an die Sidebar-Spalte (siehe dort, und layout.css zum entfallenen Rand).
    if (item.module !== 'settings') startSection(item.section);

    if (item.kitchenGroup) {
      if (!kitchenAdded) {
        appendNavEl(sidebarKitchenEl());
        kitchenAdded = true;
      }
      return;
    }
    const el = navItemEl(item);
    if (item.module === 'settings') {
      // Ans Sidebar-Ende pinnen — über eine explizite Klasse statt
      // ":last-child a". Der Aufrufer erkennt sie und hängt den Eintrag
      // ausserhalb des Scrollers ein.
      el.classList.add('nav-item--pinned-end');
      // DIESELBE PILLE AUCH HIER (Critique 2026-10-16, R18/D6). Der Eintrag
      // liegt ausserhalb des Scrollers, die Pille der Liste erreicht ihn also
      // nie - er trug deshalb noch den alten 3px-Streifen und eine statische
      // Toenung. Jetzt bringt er eine eigene Pille mit (dieselbe Klasse, also
      // dasselbe Material), und positionSidebarIndicator() laesst sie von der
      // Stelle der Listenpille hergleiten.
      const pill = document.createElement('span');
      pill.className = 'nav-sidebar__indicator nav-sidebar__indicator--pinned';
      pill.setAttribute('aria-hidden', 'true');
      pill.style.opacity = '0';
      el.prepend(pill);
      elements.push(el);
      return;
    }
    appendNavEl(el);
  });
  return elements;
}

function isModuleDisabled(moduleName) {
  return routerState._disabledModules.has(moduleName);
}

function applySidebarCollapsed(collapsed) {
  document.documentElement.classList.toggle('sidebar-collapsed', collapsed);
  if (!collapsed) {
    document.documentElement.classList.remove('sidebar-collapse-pointer-lock');
  }
}

function setHiddenModules(modules) {
  _hiddenModules = new Set(Array.isArray(modules) ? modules : []);
  // Zaehlstaende und Neuaufbau aus demselben Grund wie beim Haushalts-Schalter
  // darunter: die Kuechenkachel fasst vier Module zusammen, und ob ihr
  // Einkaufszaehler gilt, entscheidet `navItems()`.
  resetModuleCounts();
  rebuildNavigation();
}

function setDisabledModules(modules) {
  routerState._disabledModules = new Set(Array.isArray(modules) ? modules : []);
  /* Die Zaehlstaende haengen an der Modulliste, nicht nur an der Sitzung: die
   * Kuechenkachel fasst vier Module zusammen, und ob ihr Einkaufszaehler gilt,
   * entscheidet `navItems()`. Schaltet eine Adminin den Einkauf ab, waere die
   * gecachte Zahl bis zu 60s lang noch die alte (Codex-Review zu PR #754,
   * Folgebefund des Cache-Fixes). */
  resetModuleCounts();
  rebuildNavigation();
}

function setModuleOrder(order) {
  _moduleOrder = Array.isArray(order) ? order : [];
  rebuildNavigation();
}

function setMobileNavOrder(order) {
  _mobileNavOrder = Array.isArray(order) ? order : [];
  rebuildNavigation();
}

async function refreshThirdPartyModules() {
  // Nach Installation oder Update: Sprachdateien koennen sich bei gleicher
  // Version geaendert haben, deshalb ohne Fingerabdruck-Vergleich neu laden.
  await syncThirdPartyModules({ forceLocales: true });
  rebuildNavigation();
}

async function disableFailedThirdPartyModule(moduleId) {
  if (!moduleId) return;
  try {
    await api.patch(`/modules/${encodeURIComponent(moduleId)}`, { enabled: false });
    // Only remove locally if admin successfully disabled it
    _thirdPartyModules = _thirdPartyModules.filter((module) => module.id !== moduleId);
    setExtensionSettingsModules(_thirdPartyModules);
    rebuildNavigation();
  } catch (err) {
    // Non-admins cannot disable modules; keep module visible
    // For actual failures (not 403), still remove from local state to avoid broken UI
    if (err?.status !== 403) {
      _thirdPartyModules = _thirdPartyModules.filter((module) => module.id !== moduleId);
      setExtensionSettingsModules(_thirdPartyModules);
      rebuildNavigation();
    }
  }
}

/* Der Auflöser Modul → Ton steht in `/utils/module-accent.js`. Er war bis
 * 2026-08-18 hier privat, und deshalb hatte die Modul-Liste der Einstellungen
 * keinen - Begründung dort. Die Aussage bleibt dieselbe: die Küche ist im
 * ROUTING vier Module (vier Einträge in ROUTES mit vier eigenen
 * `module:`-Werten), in NAVIGATION, AKZENT und STATUSBAR aber eines; ein
 * Farbwechsel beim Tabwechsel sendete dieselbe Botschaft wie ein Modulwechsel
 * (Critique 2026-07-29). */

function navItemEl({ path, navHref, label, icon, module: mod, accent, navId }) {
  const a = document.createElement('a');
  a.href = navHref ?? path;
  a.dataset.route = path;
  a.dataset.navId = navId ?? mod;
  if (navHref) a.dataset.navHref = navHref;
  a.className = 'nav-item';
  a.setAttribute('aria-label', label);
  a.setAttribute('title', label);
  if (accent) a.style.setProperty('--item-module-accent', accent);
  else if (mod) a.style.setProperty('--item-module-accent', moduleAccentVar(mod));
  const iconWrap = document.createElement('div');
  iconWrap.className = 'nav-item__icon-wrap';
  const well = document.createElement('div');
  well.className = 'nav-item__icon-well';
  well.appendChild(moduleIconEl(icon, 'nav-item__icon'));
  iconWrap.appendChild(well);
  const span = document.createElement('span');
  span.className = 'nav-item__label';
  span.textContent = label;
  a.appendChild(iconWrap);
  a.appendChild(span);
  return a;
}

function kitchenNavButtonEl() {
  const kitchenBtn = document.createElement('button');
  kitchenBtn.className = 'nav-item nav-item--kitchen';
  kitchenBtn.id = 'kitchen-btn';
  kitchenBtn.type = 'button';
  kitchenBtn.dataset.navId = 'kitchen';
  // Konstant: EIN Eintrag, EIN Akzent. Vorher folgte er dem aktiven Sub-Tab und
  // wechselte orange → teal → pink → oliv, obwohl der Nutzer das Modul nicht
  // verlassen hat (Critique 2026-07-29).
  kitchenBtn.style.setProperty('--item-module-accent', 'var(--module-kitchen)');
  kitchenBtn.setAttribute('aria-label', t('nav.kitchen'));
  kitchenBtn.setAttribute('title', t('nav.kitchen'));

  const iconWrap = document.createElement('div');
  iconWrap.className = 'nav-item__icon-wrap';
  const well = document.createElement('div');
  well.className = 'nav-item__icon-well';
  well.appendChild(moduleIconEl(MODULE_ICON.kitchen, 'nav-item__icon'));
  iconWrap.appendChild(well);

  const label = document.createElement('span');
  label.className = 'nav-item__label';
  label.textContent = t('nav.kitchen');
  kitchenBtn.append(iconWrap, label);
  kitchenBtn.addEventListener('click', () => {
    const destination = currentKitchenDestination();
    if (destination) navigate(destination.path);
  });
  return kitchenBtn;
}

function moreNavButtonEl() {
  const moreBtn = document.createElement('button');
  moreBtn.className = 'nav-item nav-item--more';
  moreBtn.id = 'more-btn';
  moreBtn.type = 'button';
  // KEIN --item-module-accent: „Mehr" ist kein Modul, sondern ein Ueberlauf.
  // Hier stand `var(--color-accent)`, gesetzt fuer den Fokusring, den die
  // Eine-Stimme-Regel seither aus der Leiste genommen hat - eine Zeile, die
  // ihren Grund ueberlebt hat. Seit die Zeichen der Leiste ihren Modulton
  // tragen (2026-08-17) waere sie sichtbar falsch: der Ueberlauf saehe aus wie
  // der aktive Tab. Ohne Angabe bleibt er tertiaer, wie die Regel es vorsieht.
  moreBtn.setAttribute('aria-label', t('nav.more'));
  moreBtn.setAttribute('title', t('nav.more'));
  // Öffnet das „Mehr"-Sheet (role=dialog): aria-haspopup kündigt das Popup an,
  // aria-expanded/-controls spiegeln den Offen-Zustand (Audit P3, Sam-Persona).
  moreBtn.setAttribute('aria-haspopup', 'dialog');
  moreBtn.setAttribute('aria-expanded', 'false');
  moreBtn.setAttribute('aria-controls', 'more-sheet');

  const iconWrap = document.createElement('div');
  iconWrap.className = 'nav-item__icon-wrap';
  const well = document.createElement('div');
  well.className = 'nav-item__icon-well';
  well.appendChild(moduleIconEl('more-horizontal', 'nav-item__icon'));
  iconWrap.appendChild(well);

  const label = document.createElement('span');
  label.className = 'nav-item__label';
  label.textContent = t('nav.more');
  moreBtn.append(iconWrap, label);
  return moreBtn;
}

function mobileDestinationEl(item) {
  return item.navId === 'kitchen' ? kitchenNavButtonEl() : navItemEl(item);
}

function buildBottomNavItems(moreBtn = moreNavButtonEl()) {
  const dashboard = navItems().find((item) => item.module === 'dashboard');
  return [
    ...(dashboard ? [navItemEl({ ...dashboard, navId: 'dashboard' })] : []),
    ...mobileFavoriteItems().map(mobileDestinationEl),
    moreBtn,
  ];
}

function replaceLucideIcon(container, selector, iconName) {
  const current = container.querySelector(selector);
  if (!current) return;
  const next = document.createElement('i');
  next.dataset.lucide = iconName;
  const classes = (current.getAttribute('class') || '')
    .split(/\s+/)
    .filter((className) => className && className !== 'lucide' && !className.startsWith('lucide-'));
  next.className = classes.join(' ') || 'nav-item__icon';
  next.setAttribute('aria-hidden', 'true');
  current.replaceWith(next);
  if (window.lucide) window.lucide.createIcons({ el: container });
}

/**
 * Ersetzt ein Nav-Icon (Custom SVG bevorzugt, Lucide als Fallback).
 * Funktioniert sowohl mit <svg>- als auch <i data-lucide>-Elementen.
 */
function replaceNavIcon(container, selector, lucideIconName) {
  const current = container.querySelector(selector);
  if (!current) return;
  const iconFactory = NAV_ICONS[lucideIconName];
  if (iconFactory) {
    const classes = (current.getAttribute('class') || '')
      .split(/\s+/)
      .filter((cls) => cls && cls !== 'lucide' && !cls.startsWith('lucide-'));
    const svg = iconFactory();
    svg.className.baseVal = classes.join(' ') || 'nav-item__icon';
    current.replaceWith(svg);
  } else {
    replaceLucideIcon(container, selector, lucideIconName);
  }
}

/**
 * Setzt einen Aktiv-Indikator. Die ERSTE Platzierung eines frisch gebauten
 * Indikators springt: er entsteht bei translate 0, also auf dem ersten Eintrag,
 * und glitt beim Laden (und nach jedem Neubau der Leiste) sichtbar vom ersten
 * Eintrag zum aktiven - gemessen 150ms von "Uebersicht" zu "Kalender". Gleiten
 * ist die Antwort auf einen Wechsel, nicht auf das Erscheinen.
 *
 * "Platziert" ist nur ein GEZEICHNETER Indikator. Die Sidebar ist unter 1024px
 * ausgeblendet, die Tab-Leiste darueber; der jeweils verborgene Indikator hat
 * keine Geometrie. Wurde er trotzdem markiert, glitt er beim Drehen eines
 * Tablets ueber die Schwelle aus der Nullposition herein (Codex-Review zu #2025).
 *
 * `instant` springt auch einen platzierten Indikator: im Seitentausch steht er
 * im Frame des neuen Inhalts am Ziel (Critique R22, D1).
 */
function placeNavIndicator(indicator, apply, instant = false) {
  const first = instant || indicator.dataset.placed !== '1';
  if (first) indicator.style.transition = 'none';
  apply();
  if (!first) return;
  // DER SPRUNG BRAUCHT KEIN SOFORTIGES LAYOUT (Critique R24 S12): damit
  // `transition: none` gilt, genuegt EIN berechneter Stil mit dem neuen Wert -
  // den rechnet das naechste Bild ohnehin. Bis dahin las hier
  // `getBoundingClientRect()` und legte im Seitenwechsel die eben eingesetzte
  // Zielseite ein zweites Mal aus (4x CPU ~17 ms in der Rueckkehr zur
  // Uebersicht). Freigegeben wird nach dem gemalten Bild; markiert wird nur
  // ein Indikator mit gezeichneter Box.
  const token = (indicator._placeToken ?? 0) + 1;
  indicator._placeToken = token;
  requestAnimationFrame(() => requestAnimationFrame(() => {
    if (indicator._placeToken !== token) return;
    indicator.style.transition = '';
    if (indicator.checkVisibility ? indicator.checkVisibility() : indicator.getClientRects().length) indicator.dataset.placed = '1';
  }));
}

/**
 * Laesst die Pille des gepinnten Eintrags von einer Bildschirmhoehe her an
 * ihren Platz gleiten (FLIP): erst ohne Uebergang auf den Startpunkt, dann
 * mit dem Uebergang der Pille (layout.css, reduced-motion schaltet ihn ab)
 * zurueck auf null. `fromTop` null heisst: ohne Weg einblenden.
 */
function glidePillFrom(pill, fromTop, instant = false) {
  if (pill.style.opacity !== '0') return;
  if (fromTop != null && !instant) {
    pill.style.opacity = '';
    startGlideAt(pill, fromTop - pill.getBoundingClientRect().top);
  }
  pill.style.transform = '';
  pill.style.opacity = '';
}

/** Setzt eine Pille ohne Uebergang auf einen Startpunkt; der naechste Wert gleitet. */
function startGlideAt(pill, y) {
  pill.style.transition = 'none';
  pill.style.transform = `translateY(${y}px)`;
  pill.getBoundingClientRect();
  pill.style.transition = '';
}

/**
 * Positioniert den morphenden Indikator in der Sidebar auf dem aktiven Nav-Item.
 */
function positionSidebarIndicator(instant = false) {
  // NUR DIE SICHTBARE LEISTE MISST (Critique R22-F, F2.1): unter 1024px ist
  // die Seitenleiste `display: none` und ihr Indikator ohne Geometrie - das
  // Messen zwang trotzdem Stil und Layout der ganzen neuen Seite in den Frame
  // des Wechsels (Aufgaben mobil 4x CPU: 7-8 ms, je Aufruf). Wer die Schwelle
  // ueberquert, platziert ueber `resize`; placeNavIndicator markiert ohnehin
  // nur Gezeichnetes.
  if (!isDesktopViewport()) return;
  const container = document.querySelector('.nav-sidebar__items');
  const indicator = container?.querySelector('.nav-sidebar__indicator');
  if (!indicator) return;
  const active = container.querySelector('.nav-item[aria-current="page"]');
  const pinnedPill = document.querySelector('.nav-sidebar > .nav-item--pinned-end > .nav-sidebar__indicator--pinned');
  if (!active) {
    // Der gepinnte Eintrag (Einstellungen) ist aktiv: seine eigene Pille
    // gleitet von dort her, wo die Listenpille gerade stand, und die
    // Listenpille tritt ab. Ohne sichtbare Vorgaengerin erscheint sie still.
    if (pinnedPill?.parentElement?.getAttribute('aria-current') === 'page') {
      const from = indicator.style.opacity !== '0' && indicator.getClientRects().length
        ? indicator.getBoundingClientRect().top : null;
      glidePillFrom(pinnedPill, from, instant);
    }
    indicator.style.opacity = '0';
    return;
  }
  // Zurueck in die Liste: die Listenpille startet an der Stelle der
  // gepinnten (unterhalb der Liste, vom Scroller beschnitten) und gleitet
  // herauf - dieselbe Bewegung in die Gegenrichtung.
  // Nur ein schon platzierter Indikator gleitet - die erste Platzierung
  // springt weiter (placeNavIndicator).
  if (!instant && pinnedPill && pinnedPill.style.opacity !== '0' && indicator.dataset.placed === '1') {
    startGlideAt(indicator, pinnedPill.getBoundingClientRect().top - container.getBoundingClientRect().top + container.scrollTop);
  }
  if (pinnedPill) pinnedPill.style.opacity = '0';
  // Aktives Item in den Sichtbereich holen (Audit F-01): bei überlaufender
  // Liste lagen Item UND Pille sonst unsichtbar unterhalb der Falte — die
  // Navigation verlor ihren „Du bist hier"-Anker. Manuelles Scrollen statt
  // scrollIntoView, damit garantiert nur dieser Container scrollt. Nur wenn das
  // Item wirklich außerhalb liegt: rebuildNavigation() stellt die Scroll-Position
  // vorher wieder her, ein sichtbares Item wird also nie mehr verschoben.
  const margin = 8;
  const top = active.offsetTop;
  const bottom = top + active.offsetHeight;
  if (top < container.scrollTop + margin) {
    container.scrollTop = Math.max(0, top - margin);
  } else if (bottom > container.scrollTop + container.clientHeight - margin) {
    container.scrollTop = bottom - container.clientHeight + margin;
  }
  // Pille vertikal im Item zentrieren — aus realen Höhen, token-unabhängig.
  // offsetTop ist scroll-unabhängig relativ zum (position:relative) Container.
  const centerOffset = (active.offsetHeight - indicator.getBoundingClientRect().height) / 2;
  placeNavIndicator(indicator, () => {
    indicator.style.transform = `translateY(${top + centerOffset}px)`;
    indicator.style.opacity = '';
  }, instant);
}

// Seitliche Luft zur Slot-Kante und Maximalbreite der Aktiv-Kapsel. Eine
// slot-breite Pille lief im ersten/letzten Tab bis an die Bar-Kante, wo ihre
// Rundung gekappt wurde (#569-Nachtrag); begrenzt bleibt sie eine Kapsel hinter
// dem Icon statt einer randlosen Kachel.
const TAB_INDICATOR_INSET = 4;
const TAB_INDICATOR_MAX_WIDTH = 64;

/**
 * Positioniert den gleitenden Indikator in der mobilen Tab-Bar.
 *
 * Vertikal an der Icon-Well ausgerichtet (nicht über die ganze Bar-Höhe), damit
 * die Label-Grundlinie frei bleibt und die Kapsel weder in die Safe-Area noch
 * an die Bar-Kante läuft.
 */
/* DIE LAGE DER PILLE HAENGT AN DER KAPSEL, NICHT AM INHALT (Critique R24
 * S12, G0-Shell-P2-6). Im Seitenwechsel springt die Pille im Frame des neuen
 * Inhalts (`instant`) - ihre Messung lief damit IN der View Transition, direkt
 * nach dem Einsetzen der Zielseite, und legte diese ein zweites Mal aus
 * (gemessen 17 ms bei 4x CPU in der Rueckkehr zur Uebersicht). Die Kapsel
 * aendert sich dabei nicht. Gemerkt wird je Ziel die Lage relativ zur Kapsel,
 * gueltig, solange Kapselgroesse (ResizeObserver, `_tabGeomEpoch`) und
 * Kapselzustand (Klassen: minimiert, Rueckweg) gleich sind; gemessen wird sie
 * spaetestens beim Druck auf das Ziel, wenn das Layout noch sauber ist
 * (`warmTabGeometry`). */
let _tabGeomEpoch = 0;
const _tabGeom = new WeakMap();

function tabGeometry(nav, active) {
  const key = `${_tabGeomEpoch}|${nav.className}`;
  const cached = _tabGeom.get(active);
  if (cached?.key === key) return cached;
  const nr = nav.getBoundingClientRect();
  const ar = active.getBoundingClientRect();
  const well = active.querySelector('.nav-item__icon-well');
  const wr = well ? well.getBoundingClientRect() : ar;
  const width = Math.max(
    wr.width,
    Math.min(ar.width - TAB_INDICATOR_INSET * 2, TAB_INDICATOR_MAX_WIDTH),
  );
  const geometry = {
    key,
    width,
    height: wr.height,
    // clientTop: der Indikator sitzt in der Padding-Box der Bar, das Rect an der
    // Border-Kante - ohne den Abzug sitzt die Kapsel 1px zu tief.
    top: wr.top - nr.top - nav.clientTop,
    left: ar.left - nr.left + (ar.width - width) / 2,
  };
  _tabGeom.set(active, geometry);
  return geometry;
}

/** Misst das gedrueckte Ziel, solange das Layout noch das der alten Seite ist. */
function warmTabGeometry(event) {
  const item = event.target?.closest?.('.nav-bottom__items .nav-item');
  const nav = item?.closest('.nav-bottom');
  if (item && nav && !isDesktopViewport()) tabGeometry(nav, item);
}

function positionTabIndicator(instant = false) {
  // Dasselbe umgekehrt: ab 1024px ist die Tab-Leiste verborgen (layout.css).
  if (isDesktopViewport()) return;
  const nav = document.querySelector('.nav-bottom');
  const indicator = nav?.querySelector('.nav-bottom__indicator');
  if (!indicator || !nav) return;
  const active = document.querySelector(
    '.nav-bottom__items .nav-item[aria-current="page"], .nav-bottom__items .nav-item--active',
  );
  if (!active) {
    indicator.style.opacity = '0';
    return;
  }
  const { width, height, top, left } = tabGeometry(nav, active);
  placeNavIndicator(indicator, () => {
    indicator.style.width = `${width}px`;
    indicator.style.height = `${height}px`;
    indicator.style.transform = `translate(${left}px, ${top}px)`;
    indicator.style.opacity = '';
  }, instant);
}

function sidebarKitchenEl() {
  const item = {
    path: getLastKitchenRoute(),
    label: t('nav.kitchen'),
    icon: MODULE_ICON.kitchen,
    module: navItems().find((n) => n.path === getLastKitchenRoute())?.module || 'meals',
    navId: 'kitchen',
  };
  const a = navItemEl(item);
  a.id = 'sidebar-kitchen-nav';
  a.setAttribute('aria-label', kitchenNavAriaLabel(routerState.currentPath));
  a.setAttribute('title', t('nav.kitchen'));
  return a;
}

function moreItemEl({ path, navHref, label, icon, module: mod, accent, navId }) {
  const a = document.createElement('a');
  a.href = navHref ?? path;
  a.dataset.route = path;
  a.dataset.navId = navId ?? mod;
  if (navHref) a.dataset.navHref = navHref;
  a.className = 'more-item';
  if (accent) a.style.setProperty('--item-module-accent', accent);
  else if (mod) a.style.setProperty('--item-module-accent', moduleAccentVar(mod));
  const well = document.createElement('div');
  // Die Mulde der Seitenleiste (R23, D9), kein Siegel: eine Liste nennt das
  // Ziel, der Vollton gehoert den Absendern. Form und Ton stehen in layout.css.
  well.className = 'more-item__icon-well';
  well.appendChild(moduleIconEl(icon, 'more-item__icon'));
  const span = document.createElement('span');
  span.className = 'more-item__label';
  span.textContent = label;
  a.appendChild(well);
  a.appendChild(span);

  // Der Zaehlstand kommt spaeter (siehe paintMoreSheetBadges) und nur, wenn es
  // einen gibt. Die Zeile bleibt ohne ihn vollstaendig - ein Badge ist eine
  // Zugabe, kein Bestandteil. Er steht VOR dem Pfeil, wie in iOS.
  const count = _moduleCounts[navId ?? mod];
  if (count > 0) {
    a.appendChild(moreBadgeEl(count));
    a.setAttribute('aria-label', `${label}, ${t('nav.moreBadge', { count })}`);
  }
  const chevron = document.createElement('i');
  chevron.dataset.lucide = 'chevron-right';
  chevron.className = 'more-item__chevron';
  chevron.setAttribute('aria-hidden', 'true');
  a.appendChild(chevron);
  return a;
}

/**
 * Zaehlbadge einer Modulkachel: „was wartet", nie „was existiert".
 * Die nackte Ziffer haengt sich sonst an den Kachelnamen („Belohnungen1"):
 * ein aria-label auf dem <span> zaehlt bei der Namensberechnung des Links
 * NICHT (Rolle generic traegt keinen Namen), sein Ziffern-Text aber schon.
 * Deshalb ist das Badge aria-hidden, und die Ansage steht als aria-label auf
 * der Kachel selbst („Belohnungen, 1 offen") - dasselbe Muster wie
 * nav-badges.js und setSubTabBadge.
 */
function moreBadgeEl(count) {
  const badge = document.createElement('span');
  badge.className = 'more-item__badge';
  badge.textContent = count > 99 ? '99+' : String(count);
  badge.setAttribute('aria-hidden', 'true');
  return badge;
}

function kitchenSectionLabel(path) {
  const kitchenItems = navItems().filter((i) => i.kitchenGroup);
  const targetRoute = isKitchenRoute(path) ? path : getLastKitchenRoute();
  return kitchenItems.find((i) => i.path === targetRoute)?.label ?? t('nav.meals');
}

function kitchenNavAriaLabel(path) {
  if (isKitchenRoute(path)) {
    return t('nav.kitchenActiveLabel', { section: kitchenSectionLabel(path) });
  }
  // Inaktiv das Ziel offenlegen: der Küche-Tab führt zur zuletzt besuchten
  // Sektion (Meals/Recipes/Shopping). Ohne diese Ansage ist für Screenreader-
  // und Tastatur-Nutzer nicht vorhersagbar, wohin der Tab navigiert.
  return t('nav.kitchenGoLabel', { section: kitchenSectionLabel(path) });
}

/**
 * Aktiven Nav-Link hervorheben und More-Button als aktiv markieren
 * wenn die aktive Route im More-Sheet liegt.
 */
function setMoreButtonState(moreBtn, activeSecondary) {
  const inMoreSheet = !!activeSecondary;
  const moreLabel = activeSecondary
    ? t('nav.moreActiveLabel', { section: activeSecondary.label })
    : t('nav.more');

  moreBtn.classList.toggle('nav-item--active', inMoreSheet);
  if (inMoreSheet) {
    moreBtn.setAttribute('aria-current', 'page');
    if (activeSecondary.accent) {
      moreBtn.style.setProperty('--item-module-accent', activeSecondary.accent);
    } else if (activeSecondary.module) {
      moreBtn.style.setProperty('--item-module-accent', moduleAccentVar(activeSecondary.module));
    }
  } else {
    moreBtn.removeAttribute('aria-current');
    // In Ruhe OHNE Modulton: die Angabe faellt weg, und das Zeichen steht
    // tertiaer wie nach `moreNavButtonEl()` (Begruendung dort). Hier stand
    // `var(--color-accent)` - nach jeder Navigation sah der Ueberlauf damit
    // aus wie der aktive Tab, obwohl der Aufbau es richtig machte.
    moreBtn.style.removeProperty('--item-module-accent');
  }

  // Der Änderungsverlauf liegt auf Mobil im „Mehr"-Sheet: steht ein Update an,
  // muss der Name des Buttons das sagen - der Punkt daneben ist aria-hidden.
  moreBtn.setAttribute('aria-label', withUpdateHint(moreLabel, pendingUpdateVersion()));
  moreBtn.setAttribute('title', t('nav.more'));

  const moreBtnLabel = moreBtn.querySelector('.nav-item__label');
  if (moreBtnLabel) moreBtnLabel.textContent = t('nav.more');
  replaceNavIcon(moreBtn, '.nav-item__icon', 'more-horizontal');
}

function updateNav(rawPath, opts) {
  // Ein neuer Ort beginnt oben - mit ausgefahrener Kapsel (R19).
  navMinimizer?.expand();
  // EINE SEKTION JE ZIEL, an jedem Aufruf (Critique R19). Die Navigation
  // reicht `topLevelSection()` schon herein, der Neuaufbau der Leiste
  // (rebuildNavigation, nach Sprache, Modulen oder dem Nachladen der
  // Erweiterungen beim Kaltstart) aber den rohen Pfad: auf
  // /settings/personal/notifications fand "Mehr" dann kein Ziel und stand
  // ohne Aktivzustand da. Idempotent - ein schon gekuerzter Pfad bleibt.
  const path = topLevelSection(rawPath);
  const kitchenDestination = currentKitchenDestination();
  document.querySelectorAll('[data-route]').forEach((el) => {
    if (el.dataset.navId === 'kitchen' && kitchenDestination) {
      el.dataset.route = kitchenDestination.path;
      if (el.tagName === 'A') el.href = kitchenDestination.path;
    }
    el.removeAttribute('aria-current');
    const isActiveKitchenDestination = el.dataset.navId === 'kitchen' && isKitchenRoute(path);
    if (el.dataset.route === path || isActiveKitchenDestination) {
      el.setAttribute('aria-current', 'page');
    }
  });

  const kitchenNavBtn = document.querySelector('#kitchen-btn');
  if (kitchenNavBtn) {
    const isKitchen = isKitchenRoute(path);
    kitchenNavBtn.classList.toggle('nav-item--active', isKitchen);
    // Der Akzent ist konstant (--module-kitchen, in kitchenNavButtonEl gesetzt)
    // und wird hier nicht mehr je aktivem Sub-Tab nachgezogen.
    if (isKitchen) {
      kitchenNavBtn.setAttribute('aria-current', 'page');
    } else {
      kitchenNavBtn.removeAttribute('aria-current');
    }

    const kitchenBtnLabel = kitchenNavBtn.querySelector('.nav-item__label');
    if (kitchenBtnLabel) kitchenBtnLabel.textContent = t('nav.kitchen');
    kitchenNavBtn.setAttribute('aria-label', kitchenNavAriaLabel(path));
    kitchenNavBtn.setAttribute('title', t('nav.kitchen'));
  }

  const sidebarKitchenNav = document.querySelector('#sidebar-kitchen-nav');
  if (sidebarKitchenNav) {
    const isKitchen = isKitchenRoute(path);
    if (isKitchen) {
      sidebarKitchenNav.setAttribute('aria-current', 'page');
    } else {
      sidebarKitchenNav.removeAttribute('aria-current');
    }
    sidebarKitchenNav.setAttribute('aria-label', kitchenNavAriaLabel(path));
    sidebarKitchenNav.setAttribute('title', t('nav.kitchen'));
  }

  const moreBtn = document.querySelector('#more-btn');
  if (moreBtn) {
    const activeSecondary = secondaryMobileItems().find((item) => (
      item.navId === 'kitchen' ? isKitchenRoute(path) : item.path === path
    ));
    setMoreButtonState(moreBtn, activeSecondary);
  }

  // NUR, WAS NOCH NICHT GEZEICHNET IST (Critique R22-F, F2.1). Der Lauf ueber
  // `#app` nahm jedes schon gezeichnete `<svg data-lucide>` noch einmal
  // (lucide-scope.js waehlt `[data-lucide]`) - im Seitentausch also auch das
  // ganze Skelett der neuen Seite, Zeichen fuer Zeichen geklont. Gezeichnet
  // werden muessen nur die Platzhalter `<i>`, die die Navigation neu setzt.
  if (window.lucide) {
    const navRoot = document.getElementById('app');
    if (navRoot) {
      for (const node of navRoot.querySelectorAll('i[data-lucide]')) window.lucide.createIcons({ el: node });
    } else {
      window.lucide.createIcons();
    }
  }

  // IM TAUSCH SPRINGT DIE PILLE (Critique R22, D1): dort ruft der Seitenwechsel
  // updateNav auf, und der neue Inhalt steht im naechsten gezeichneten Frame.
  // Ein rAF liefe erst in diesem Frame und die Pille glitte danach noch; sie
  // gehoert aber an ihr Ziel, wenn der Inhalt da ist - nicht vorher, nicht danach.
  if (opts?.instant) {
    positionSidebarIndicator(true);
    positionTabIndicator(true);
    return;
  }
  requestAnimationFrame(() => {
    positionSidebarIndicator();
    positionTabIndicator();
  });
}

function renderError(container, err, { page = null, home = false } = {}) {
  // Der globale Fehlerbildschirm laeuft ueber dieselbe Grammatik wie jeder
  // Leerzustand im Modul. Er hatte `role="alert"` und einen Ausweg schon
  // richtig, aber seinen Titel als <div> - auf einem Bildschirm, der nichts
  // sonst enthaelt, war damit auch die Ueberschrift weg.
  //
  // „Ein unerwarteter Fehler ist aufgetreten" sagt niemandem, was kaputt ist -
  // die einzige verwertbare Information (Name, Meldung, Stack) lag frueher nur
  // in der Browserkonsole. Zugeklappt beigelegt stoert sie das Layout nicht,
  // ist aber ohne DevTools erreichbar und kopierbar.
  //
  // WAS KAPUTT IST, UND WAS NICHT (Re-Critique 2026-10-17, A1: "Fehlerseite
  // generisch"). Steht die Shell, ist nur EINE Seite gescheitert: der Titel
  // nennt sie mit ihrem Namen aus der Navigation, der Hinweis sagt, dass der
  // Rest weiterlaeuft, und neben "Neu laden" fuehrt ein zweiter Weg zur
  // Uebersicht - ein Neuladen derselben kaputten Seite ist nicht der einzige
  // Ausweg. Ohne Shell (Start gescheitert) bleibt der allgemeine Titel.
  const cause = unhandledErrorSentence(err);
  const reload = {
    label: t('common.reload'),
    attrs: { id: 'error-reload-btn' },
    onClick: () => location.reload(),
  };
  const state = emptyStateEl({
    variant: 'error',
    title: page ? t('common.pageFailedTitle', { page }) : t('common.errorOccurred'),
    // Ein Absatz, nicht der Hinweis-Kasten: der Satz gehoert zur Ursache.
    description: page ? `${cause} ${t('common.pageFailedHint')}` : cause,
    className: 'page-crash',
    details: { summary: t('common.errorDetails'), text: errorDetails(err) },
    actions: home
      ? [reload, { label: t('common.toOverview'), tone: 'secondary', attrs: { id: 'error-home-btn' }, onClick: () => navigate('/') }]
      : [reload],
  });
  // Fokusziel: nach einem Absturz soll die Ansage beim Screenreader ankommen
  // und die Tastatur nicht im abgeraeumten Baum haengen.
  state.tabIndex = -1;

  container.replaceChildren(state);
  if (window.lucide) window.lucide.createIcons({ el: state });
  state.focus({ preventScroll: true });
}

/**
 * Technische Fehlerbeschreibung für die aufklappbaren Details. Bewusst roh
 * (nicht übersetzt): der Text ist zum Weitergeben in einem Bugreport da.
 */
function errorDetails(err) {
  if (!err) return '';
  const head = [err.name, err.message].filter(Boolean).join(': ');
  const stack = typeof err.stack === 'string' ? err.stack.trim() : '';
  // Manche Engines wiederholen "Name: Message" als erste Stack-Zeile.
  if (stack) return stack.startsWith(head) ? stack : `${head}\n${stack}`;
  return head || String(err);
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
  onStale: () => { shellStale = true; },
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
  _hiddenModules = new Set();
  _moduleOrder = [];
  _mobileNavOrder = [];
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

// Session abgelaufen: der Listener steht in utils/router-navigate.js
// (createNavigate), der forgetSessionState() oben ruft und entscheidet, ob es
// zur Anmeldung geht (#1945).

// Navigation komplett neu rendern (z.B. nach Sprach- oder Modul-Toggle-Änderung).
// Behält Bottom-Bar-Buttons (Kitchen, More) und More-Sheet-Handle/Suche bei.
/**
 * Ein Ziel ist aus der Navigation verschwunden (Modul abgeschaltet oder
 * ausgeblendet): seine Zahl geht mit.
 *
 * Sonst lebt sie beim Wiedereinschalten wieder auf - und fuer das Inventar
 * heilt sich das nicht von selbst, weil `/dashboard` fuer dieses Modul keinen
 * Zaehler liefert: der alte Stand stuende dort, bis jemand die Seite besucht.
 */
function dropBadgesForRemovedRoutes() {
  for (const route of navBadgeRoutes()) {
    if (!document.querySelector(`.nav-sidebar [data-route="${route}"], .nav-bottom [data-route="${route}"]`)) {
      setNavBadge(route, 0);
    }
  }
}

function rebuildNavigation({ updateLabels = true } = {}) {
  const skipLink     = document.querySelector('.sr-only[href="#main-content"]');
  const navSidebar   = document.querySelector('.nav-sidebar');
  const navSidebarItems = document.querySelector('.nav-sidebar__items');
  const navBottom    = document.querySelector('.nav-bottom');
  const bottomItems  = document.querySelector('.nav-bottom__items');
  const moreSheet    = document.querySelector('#more-sheet');
  const moreBtnLabel = document.querySelector('#more-btn .nav-item__label');

  if (updateLabels) {
    if (skipLink)     skipLink.textContent = t('common.skipToContent');
    if (navSidebar)   navSidebar.setAttribute('aria-label', t('nav.main'));
    if (navBottom)    navBottom.setAttribute('aria-label', t('nav.navigation'));
    if (moreBtnLabel) moreBtnLabel.textContent = t('nav.more');
    syncSidebarAccount();
    syncSidebarTools();
  }

  if (navSidebarItems) {
    // replaceChildren recria toda a árvore da navegação (por exemplo, após
    // replaceChildren baut die Navigation komplett neu (Routenwechsel, Sprache,
    // Modulliste) und der Browser setzt die Scroll-Position dabei auf 0 zurück.
    // Ohne Sicherung sprang die Liste bei jedem Rebuild an den Anfang und das
    // Auto-Scroll unten riss sie sofort wieder zum aktiven Item — sichtbar als
    // Springen zwischen erstem und letztem Eintrag.
    const previousScrollTop = navSidebarItems.scrollTop;
    // Liste in den Scroller, Einstellungen dahinter - ueber denselben Helfer
    // wie der Erstaufbau. Hier lag der gepinnte Eintrag einmal mit im
    // Scroller, waehrend der alte daneben stehen blieb: „Einstellungen"
    // zweimal nach jedem Modul-Schalter (#2324).
    placeSidebarNavItems(navSidebarItems, sidebarNavItems());
    // Die Spalte, nicht nur der Scroller: der gepinnte Eintrag steht daneben.
    if (window.lucide) window.lucide.createIcons({ el: navSidebar ?? navSidebarItems });
    requestAnimationFrame(() => {
      navSidebarItems.scrollTop = Math.min(
        previousScrollTop,
        Math.max(0, navSidebarItems.scrollHeight - navSidebarItems.clientHeight),
      );
      positionSidebarIndicator();
    });
  }
  if (bottomItems) {
    const moreBtn = bottomItems.querySelector('#more-btn') ?? moreNavButtonEl();
    bottomItems.replaceChildren(...buildBottomNavItems(moreBtn));
    requestAnimationFrame(() => positionTabIndicator());
  }
  if (moreSheet) {
    const handle = moreSheet.querySelector('.more-sheet__handle');
    const searchBar = moreSheet.querySelector('#more-sheet-search');
    if (searchBar) {
      const placeholder = searchBar.querySelector('.more-sheet__search-placeholder');
      if (placeholder) placeholder.textContent = t('search.placeholder');
      searchBar.setAttribute('aria-label', t('search.placeholder'));
    }
    // Handle + Suchleiste bewahren (Event-Wiring); Body über die geteilte
    // Funktion neu bauen — identisch zu renderAppShell().
    moreSheet.replaceChildren(handle, ...(searchBar ? [searchBar] : []), ...buildMoreSheetBody());
    if (window.lucide) window.lucide.createIcons({ el: moreSheet });
  }

  document.querySelectorAll('[data-route]').forEach((el) => {
    el.addEventListener('click', (e) => {
      e.preventDefault();
      navigate(el.dataset.navHref ?? el.dataset.route);
    });
  });

  updateNav(routerState.currentPath);
  updateBranding(routerState.currentPath || '/');
  // Die Einstiege zum Änderungsverlauf sind gerade neu entstanden - ein noch
  // offener Hinweis muss ihnen folgen, sonst fällt er beim Sprachwechsel weg.
  applyUpdateBadge();
  // Aus demselben Grund die Zahlen an den Nav-Zielen: `replaceChildren()` oben
  // hat sie mit weggeworfen, und bis #868 kamen sie erst wieder, wenn das
  // zugehoerige Modul erneut rendert - nach einem Sprachwechsel also womoeglich
  // nie.
  applyNavBadges();
  // Und was gerade aus der Navigation gefallen ist, verliert seine Zahl.
  dropBadgesForRemovedRoutes();
}

// Profil geaendert (Name, Farbe, Bild): die Kontozeile der Seitenleiste zieht
// nach, ohne Neuaufbau der Shell. personal-account.js meldet den neuen Stand.
window.addEventListener('yuvomi:profile-changed', (e) => {
  if (routerState.currentUser && e.detail && typeof e.detail === 'object') {
    routerState.currentUser = { ...routerState.currentUser, ...e.detail };
  }
  syncSidebarAccount();
});

// Sprache geändert: Navigation und aktuelle Seite gemeinsam neu rendern.
window.addEventListener('locale-changed', () => {
  rebuildNavigation();
  refreshCurrentRoute();
});

window.addEventListener('app-name-changed', () => {
  updateBranding(routerState.currentPath || '/');
});

function refreshCurrentRoute() {
  if (!routerState.currentPath) return;
  setTimeout(() => {
    if (!routerState.currentPath) return;
    navigate(routerState.currentPath, false);
  }, 0);
}

window.addEventListener('date-format-changed', refreshCurrentRoute);
// Die Anzeigezone wirkt auf jede Uhrzeit auf dem Schirm - dasselbe Neuzeichnen
// wie beim Datums-/Zeitformat (#829 Teil 3).
window.addEventListener('timezone-changed', refreshCurrentRoute);
// Und der Zonen-Hinweis der Uebersicht erfaehrt hier, dass entschieden ist
// (#1607): das Auswahlfeld der Einstellungen schreibt an ihm vorbei. Das
// Neuzeichnen oben laeuft per setTimeout, liest also schon den neuen Stand.
window.addEventListener('timezone-changed', (event) => noteZoneDecision(event.detail?.timezone));
window.addEventListener('time-format-changed', refreshCurrentRoute);

window.addEventListener('resize', () => {
  positionSidebarIndicator();
  positionTabIndicator();
}, { passive: true });

/* DER INDIKATOR MISST ECHTE RECTS, ALSO MUSS ER JEDE BREITENAENDERUNG SEHEN -
 * und `resize` ist nur EINE ihrer Ursachen.
 *
 * Seit die Nav-Kapsel ihr hinteres Ende fuer den FAB freihaelt (`:has()` in
 * layout.css), aendert sich die Breite aller fuenf Slots, sobald ein FAB
 * erscheint oder verschwindet. Das passiert auch OHNE Navigation: budget.js
 * schaltet `fab.hidden` beim Tabwechsel, split-expenses.js beim Archivfilter.
 * Der Indikator stand danach auf den Koordinaten der alten Slotbreiten, bis
 * irgendwann ein Resize oder ein Routenwechsel kam (Codex-Review zu PR #719).
 *
 * Ein ResizeObserver AN DER KAPSEL statt Aufrufe an den beiden bekannten
 * Stellen: die Ursache ist die Breite, nicht die Liste der Module, die sie
 * gerade aendern. Der dritte Aufrufer waere sonst wieder einer, der es
 * vergisst. */
function observeNavCapsule() {
  if (typeof ResizeObserver !== 'function') return;
  const items = document.querySelector('.nav-bottom__items');
  if (!items || items.dataset.indicatorObserved === '1') return;
  items.dataset.indicatorObserved = '1';
  new ResizeObserver(() => {
    _tabGeomEpoch += 1;
    requestAnimationFrame(() => positionTabIndicator());
  }).observe(items);
  // Die Lage des Ziels steht vor dem Tausch fest (tabGeometry).
  items.addEventListener('pointerdown', warmTabGeometry, { capture: true, passive: true });
  // Dieselbe Kapsel, ihre HOEHE: umbrechende Labels machen sie hoeher als
  // --nav-height-mobile, und die Zone darunter muss mitwachsen (Review zu #1475).
  watchNavCapsuleHeight(items);
  // Und sie minimiert sich beim Lesen (iOS-26-Muster, R19): abwaerts flacher
  // und ohne Labels, aufwaerts, oben und am Seitenende wieder ganz. An der
  // JEWEILS aktuellen Kapsel - nach Logout/Login ist es eine neue (Review #2049).
  const nav = items.closest('.nav-bottom');
  if (nav) navMinimizer = bindNavMinimize(navMinimizer, nav);
}
observeNavCapsule();

// --------------------------------------------------------
// Virtuelle Tastatur: FAB ausblenden, solange sie offen ist.
// Nur auf Mobilgeräten relevant (< 1024px, siehe layout.css) - Desktop hat
// keine virtuelle Tastatur.
//
// ZWEI BEDINGUNGEN, NICHT EINE (#634): Ein geschrumpfter Viewport allein ist
// kein Beweis für eine Tastatur. Auf iOS schrumpft er auch, wenn die
// Adressleiste ausfährt, und die frühere Fassung schloss allein daraus auf
// „Tastatur offen". Schwerer als der Fehlschluss wog sein Rückweg: der Zustand
// hing an einem einzelnen `resize`, und blieb ein zweites aus, war die
// Primäraktion des Moduls dauerhaft weg - dieselbe Falle wie beim
// Scroll-Retract, den #634 entfernt hat. Der FAB ist der einzige Weg zum
// Anlegen (angedockt wird erst ab 1024px), also kostet ein
// Falsch-Positiv hier das ganze Modul.
//
// Eine Tastatur ist offen, wenn ein Texteingabefeld den Fokus hat. Das ist
// direkt beobachtbar statt geschätzt, und es hat einen Rückweg, der nicht
// ausbleiben kann: `focusout` feuert immer, und jede Navigation fokussiert
// #main-content, was die Bedingung ebenfalls auflöst. Die Viewport-Messung
// bleibt als zweite Bedingung - sie kann jetzt nur noch dazu führen, dass der
// FAB stehen bleibt, nie mehr dazu, dass er ohne Tastatur verschwindet.
// --------------------------------------------------------

/** Eingabetypen, die keine Tastatur öffnen: eigene Picker oder Knöpfe. */
const NON_TEXT_INPUT_TYPES = new Set([
  'button', 'checkbox', 'color', 'date', 'datetime-local', 'file', 'hidden',
  'image', 'month', 'radio', 'range', 'reset', 'submit', 'time', 'week',
]);

function isTextEntry(el) {
  if (!el) return false;
  if (el.isContentEditable) return true;
  if (el.tagName === 'TEXTAREA') return true;
  if (el.tagName !== 'INPUT') return false;
  return !NON_TEXT_INPUT_TYPES.has(el.type);
}

function syncKeyboardVisible() {
  const focused = isTextEntry(document.activeElement);
  const vv = window.visualViewport;
  // OHNE TIPPFELD NICHTS MESSEN (Critique R24 S12): `innerHeight` verlangt ein
  // aktuelles Layout. Jeder Fokuswechsel im Seitenwechsel (der Tipp auf die
  // Kapsel, das Wegraeumen der alten Seite) lief hier durch und legte die eben
  // eingesetzte Zielseite ein zweites Mal aus - gemessen 23 ms bei 4x CPU in
  // der Rueckkehr zur Uebersicht. Ohne Tippfeld ist die Antwort ohnehin "keine
  // Tastatur"; der Viewport wird erst danach gefragt (Kurzschluss).
  // Ohne visualViewport trägt der Fokus die Entscheidung allein.
  const shrunk = focused && (!vv || vv.height < window.innerHeight * 0.75);
  document.body.classList.toggle('keyboard-visible', focused && shrunk);
}

// `focusout` feuert, bevor der neue Fokus steht - erst danach messen, sonst
// blitzt der FAB beim Sprung von einem Feld zum nächsten kurz auf.
//
// `setTimeout` und nicht `requestAnimationFrame`: rAF ruht in verborgenen Tabs.
// Der Zustand verbirgt die Primäraktion, also darf sein Rückweg nicht an einem
// Ereignis hängen, das ausbleiben kann - dieselbe Regel, an der der
// Scroll-Retract gescheitert ist. Timer werden gedrosselt, aber sie laufen.
let keyboardSyncTimer = 0;
function scheduleKeyboardSync() {
  if (keyboardSyncTimer) return;
  keyboardSyncTimer = setTimeout(() => {
    keyboardSyncTimer = 0;
    syncKeyboardVisible();
  }, 0);
}

document.addEventListener('focusin', scheduleKeyboardSync);
document.addEventListener('focusout', scheduleKeyboardSync);
// Die Messung kommt auf iOS erst einige hundert Millisekunden nach dem Fokus -
// ohne diesen Listener bliebe die zweite Bedingung beim Öffnen ungeprüft.
window.visualViewport?.addEventListener('resize', syncKeyboardVisible);

// --------------------------------------------------------
// iOS PWA: Viewport-Zoom bei Tastatur-Erscheinen verhindern.
// iOS Safari/WKWebView zoomt ins Layout wenn ein Formularfeld fokussiert wird
// und stellt den Zoom nach Tastatur-Schliessen im Standalone-Modus nicht
// automatisch zurück → Menüpunkte verschwinden aus dem sichtbaren Bereich.
//
// Fix: maximum-scale=1 während des Focus setzt (verhindert Zoom),
// danach original Wert wiederherstellen (erhält manuelle Zoom-Möglichkeit
// für Barrierefreiheit). Nur auf iOS-Geräten aktiv.
// --------------------------------------------------------
if (/iPhone|iPad|iPod/.test(navigator.userAgent)) {
  const metaViewport = document.querySelector('meta[name="viewport"]');
  if (metaViewport) {
    const originalContent = metaViewport.getAttribute('content');
    const noZoomContent = originalContent.replace(/maximum-scale=\d+/, 'maximum-scale=1');

    document.addEventListener('focusin', ({ target }) => {
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) {
        metaViewport.setAttribute('content', noZoomContent);
      }
    });

    document.addEventListener('focusout', ({ target }) => {
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) {
        // Kurze Verzögerung: iOS braucht ~150ms um Layout nach Tastatur-
        // Schliessen wiederherzustellen, bevor scale zurückgesetzt wird.
        setTimeout(() => metaViewport.setAttribute('content', originalContent), 150);
      }
    });
  }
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

// Fuer eine Seite, die sich SELBST neu aufbaut, ohne dass der Router
// navigiert - die Uebersicht beim Betreten und Verlassen des Wand-Modus, nach
// „erneut versuchen" oder einer Aenderung aus einer Kachel. renderPage()
// laeuft dann nicht, und mit ihm fehlten beide Haelften des FAB-Wechsels
// (#1588):
//   - clearPageFab(): der Knopf des vorigen Aufbaus haengt schon in der
//     Shell-Ebene neben dem Container. Bringt der neue Aufbau keinen mit (die
//     Wand), stand der alte bedienbar auf der Wand, bis die Seite ihn nach
//     ihren Daten selbst raeumte.
//   - adoptPageFab(): bringt er einen mit, blieb der im Scrollport - ohne
//     Glyph (die Icons zeichnet sonst erst updateNav()), und die Tab-Kapsel
//     hielt ihr hinteres Ende nicht mehr frei, weil ihre Reserve an
//     `.fab-layer .page-fab` haengt: die Slots liefen unter den Knopf.
// Aufzurufen direkt nach dem synchronen Teil von render(), wie in renderPage().
function replaceShellPageFab() {
  clearPageFab();
  const fab = adoptPageFab();
  if (fab) {
    markFabShortcut(fab);
    window.lucide?.createIcons({ el: fab.closest('.page-fab-group') ?? fab });
  }
  return fab;
}

// Das gewaehlte Theme (Einstellungen).
/** @param {string} value 'light', 'dark' oder das System-Theme */
function applyChosenTheme(value) {
  // DER GEWAEHLTE WECHSEL BLENDET (Critique R18): alles Sichtbare laeuft im
  // Callback von swapTheme - als Blende ueber die Wurzel, wo der Browser sie
  // kann, sonst synchron wie bisher. Der Nachtwechsel des Wandmodus ruft
  // diese Funktion nie (utils/wall-mode.js) und bleibt ohne Blende.
  swapTheme(() => {
    if (value === 'dark') {
      document.documentElement.setAttribute('data-theme', 'dark');
    } else if (value === 'light') {
      document.documentElement.setAttribute('data-theme', 'light');
    } else {
      document.documentElement.removeAttribute('data-theme');
    }
    // Der Modul-Akzent liegt als aufgelöste Farbe im Inline-Style von <html> und
    // folgt der CSS-Kaskade daher NICHT. Ohne dieses Nachziehen behielte die
    // ganze Shell (Buttons, Fokusringe, FAB, aktive Nav-Pille) den Akzent des
    // vorherigen Themes. Begründung an applyModuleAccentForRoute.
    applyModuleAccentForRoute(currentRoute());
    // Die Statusbar im Standalone-Modus trägt dieselbe eingefrorene
    // Momentaufnahme, siehe refreshThemeColorForTheme.
    refreshThemeColorForTheme();
  });
  // Persistenz zuletzt und fehlertolerant: ein werfendes localStorage (Safari
  // Privatmodus, Quota) darf das sichtbare Anwenden nicht abbrechen. Vorher
  // stand diese Zeile zuerst - warf sie, fiel der Aufrufer in den
  // Einstellungen auf ein direktes data-theme zurück und liess den Akzent
  // stehen. Derselbe Schlüssel wird dort ohnehin über safeStorageSet
  // geschrieben, hier geht also nichts verloren.
  try {
    localStorage.setItem('yuvomi-theme', value);
  } catch {
    // Theme gilt für diese Sitzung, überlebt den Reload aber nicht.
  }
}

// Client-seitigen Sitzungszustand nach einem bewussten Logout zurücksetzen,
// damit die anschließende navigate('/login') nicht am currentUser-Guard
// hängenbleibt und kurz das Dashboard zeigt (#478). Der Server-Logout läuft
// separat über auth.logout().
function clearClientSession() {
  forgetSessionState();
  _navBuiltForUserId = null;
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
  openSearch: () => _openSearch?.(),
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
  moduleOrder: () => _moduleOrder.slice(),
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
