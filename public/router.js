/**
 * Modul: Client-Side Router
 * Zweck: SPA-Routing über History API ohne Framework, Auth-Guard, Seiten-Übergänge
 * Abhängigkeiten: api.js, shell/router/ (die Teile des Routers, Phase 4 R4)
 */

import { registerRouterPorts } from '/shell/router/ports.ts';
import { initSearch } from '/shell/router/search-palette.ts';
import { buildMoreSheetBody } from '/shell/router/more-sheet.ts';
import { confirmAndLogout, syncSidebarAccount, syncSidebarTools } from '/shell/router/sidebar-account.ts';
import { showHelpModal } from '/shell/router/shortcuts.ts';
import { renderAppShell } from '/shell/router/app-shell.ts';
import { rebuildNavigation, updateNav, refreshCurrentRoute } from '/shell/router/nav-update.ts';
import { createNavigate } from '/utils/router-navigate.ts';
import { routerState, startHandoff, shellState, safeLocalStorage } from '/shell/router/state.ts';
import { ROUTES, allRoutes, currentRoute } from '/shell/router/routes.ts';
import { unknownPathDetour, publicPathDetour, detourPaths } from '/utils/unknown-route.ts';
import { canAccessNavModule } from '/permissions.ts';
import { hasLeaveGuard, mayLeave } from '/utils/leave-guard.ts';
import { whenHistorySettled, historyStepPending, consumeOverlayMarker, hasOpenOverlay, handleBackNavigation, closeAllOverlays } from '/utils/overlay-history.ts';
import { leaveModalRoute } from '/components/modal.js';
import { syncPreferencesOnce, startSessionPolling, initPushAndReport, stopThirdPartyModulePolling, displaySettingsSync, syncThirdPartyModules } from '/shell/router/session-sync.ts';
import { loadReminderStyles, offlineSession } from '/shell/router/offline.ts';
import { init as initReminders, stop as stopReminders } from '/reminders.ts';
import { armScreensaver, disarmScreensaver } from '/components/photo-screensaver.js';
import { showSessionUnreachable } from '/utils/session-unreachable.ts';
import { rememberLeavingPage, scrollTargetFor, updateNavForEntry, noteShownEntry } from '/shell/router/scroll-ports.ts';
import { renderPage } from '/shell/router/render-page.ts';
import { adoptPageFab, replaceShellPageFab } from '/shell/router/fab-dock.ts';
import { topLevelSection, updateBranding, setAppVersion, setAppName } from '/shell/router/branding.ts';
import { syncWallMode } from '/utils/wall-mode.ts';
import { applyModuleAccentForRoute, updateThemeColorForRoute, darkSchemeQuery, refreshThemeColorForTheme, applyChosenTheme, setThemeColor } from '/shell/router/page-style.ts';
import { focusMainContentAfterNavigation } from '/shell/router/focus.ts';
import { showToast, feedbackScope } from '/utils/toast-show.ts';
import { t, initI18n } from '/i18n.js';
import { isAbortError, api } from '/api.js';
import { unhandledErrorSentence } from '/utils/friendly-error.ts';
import { createUpdateFlow, isUserBusy } from '/utils/app-update.ts';
import { reloadOnce, prefetchRoute } from '/shell/router/page-loader.ts';
import { UPDATE_RELOAD_DELAY_MS, onServiceWorkerUpdate, clearApiCache } from '/sw-register.ts';
import { handleMasterDetailPopstate } from '/utils/master-detail.ts';
import { forgetZonePrefs } from '/utils/household-zone-hint.ts';
import { applyModuleColorOverrides } from '/utils/module-color-overrides.ts';
import { forgetLayoutHint } from '/utils/dashboard-layout-hint.ts';
import { forgetScrollPositions } from '/utils/scroll-restore.ts';
import { resetModuleCounts, invalidateModuleCounts, primeModuleCountsFrom, refreshModuleCounts } from '/shell/router/nav-counts.ts';
import { resetNavBadges } from '/utils/nav-badges.ts';
import { stopPush } from '/push.ts';
import { forgetAllRecent } from '/utils/search-sections.ts';
import { ensurePopoverApi } from '/utils/popover-support.ts';
import { initExtensionI18n } from '/utils/extension-i18n.ts';
import { renderError } from '/shell/router/error-card.ts';
import * as shellNavigation from '/shell/navigation.ts';
import * as shellModules from '/shell/modules.ts';
import { isModuleDisabled, setDisabledModules, setHiddenModules, setModuleOrder, setMobileNavOrder, refreshThirdPartyModules, navItems } from '/shell/router/nav-items.ts';
import * as shellTheme from '/shell/theme.ts';
import '/components/datepicker/index.ts';

// The parts under shell/router/ import downwards only; what a lower one calls above itself is
// registered here, before the first page (shell/router/ports.ts).
registerRouterPorts({ rebuildNavigation, updateNav, refreshCurrentRoute, renderAppShell, renderError, showHelpModal, navItems, syncThirdPartyModules, confirmAndLogout, syncSidebarAccount, syncSidebarTools, refreshModuleCounts, buildMoreSheetBody, initSearch });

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
