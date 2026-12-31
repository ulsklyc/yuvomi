/**
 * Testhelfer: `navigate()` des Routers als Programm (#1640, #1657)
 *
 * router.ts haengt am Browser und laesst sich nicht importieren: beim Laden
 * registriert es Listener an `window` und zieht die halbe App nach. Bis #1640
 * hielt deshalb nur die REIHENFOLGE im Quelltext fest, was `navigate()` tut.
 *
 * Seit #1657 steht `navigate()` in public/utils/router-navigate.ts und wird
 * hier importiert wie jedes andere Modul: `createNavigate(state, deps)` bekommt
 * den Zustand des Routers (`currentUser`, `isNavigating`, ...) als les- und
 * schreibbare Felder und alles andere als Attrappe, die mitschreibt. Die
 * Entscheidungen selbst (`unknownPathDetour`, `publicPathDetour`,
 * `detourPaths`) sind die echten aus utils/unknown-route.ts.
 *
 * Die Namen unten sind der Vertrag des Moduls (NAVIGATE_STATE, NAVIGATE_DEPS).
 * Fehlt hier einer, wirft createNavigate() beim Erzeugen: der Helfer veraltet
 * laut, nicht still.
 */
import { unknownPathDetour, publicPathDetour, detourPaths } from '../public/utils/unknown-route.ts';
import { createNavigate, unlessAborted } from '../public/utils/router-navigate.ts';
import { createAccountDocument } from '../public/utils/account-document.ts';
import { rememberTapLink, takeTapLink } from '../public/utils/tap-link.ts';

/** Routen wie in der Tabelle des Routers: Pfad, Anmeldepflicht, Modul. */
export const HARNESS_ROUTES = Object.freeze([
  { path: '/login', requiresAuth: false, module: null },
  { path: '/setup', requiresAuth: false, module: null },
  { path: '/join', requiresAuth: false, module: null },
  { path: '/pair', requiresAuth: false, module: null },
  { path: '/', requiresAuth: true, module: 'dashboard' },
  { path: '/tasks', requiresAuth: true, module: 'tasks' },
  { path: '/budget', requiresAuth: true, module: 'budget' },
  { path: '/settings', requiresAuth: true, module: 'settings' },
  { path: '/settings/appearance', requiresAuth: true, module: 'settings' },
]);

/**
 * @param {object} [options]
 * @param {object|null} [options.user] - schon angemeldet (laufende Sitzung)
 * @param {object|null} [options.sessionUser] - was `auth.me()` beim Kaltstart liefert; null: 401
 * @param {unknown} [options.sessionError] - statt des 401: dieser Fehler (429, 503, Netz)
 * @param {() => Promise<object>} [options.me] - `auth.me()` selbst (etwa ueber den
 *   echten Service Worker, #2293); ersetzt sessionUser und sessionError
 * @param {boolean} [options.preferencesLoaded] - Vorgabe: ob `user` gesetzt ist
 * @param {boolean} [options.setupRequired]
 * @param {(module: string) => boolean} [options.canAccess]
 * @param {Iterable<string>} [options.disabledModules]
 * @param {{ pathname?: string, search?: string, hash?: string }} [options.location]
 * @param {() => Promise<boolean>} [options.leaveGuard] - Verlassen-Schutz; fehlt er, gibt es keinen
 * @param {(route: object) => Promise<void>} [options.onRender] - haelt das Rendern an
 * @param {(route: object) => Promise<void>} [options.onPageRender] - der Rest von
 *   `module.render()` NACH dem Tausch (Daten); haelt die Navigation an, bis er
 *   fertig ist oder sie ueberholt wird
 * @param {() => void} [options.armScreensaver] - die echte Komponente statt der Attrappe (#1919)
 * @param {(path: string, options: { restore: boolean }) => number} [options.scrollPositionFor] - der gemerkte Scrollstand des Ziels
 * @param {typeof HARNESS_ROUTES} [options.routes] - die Routentabelle; Vorgabe HARNESS_ROUTES
 * @param {(route: object) => boolean} [options.failRender] - das Seitenmodul laedt nicht: wie der
 *   catch in renderPage() zeichnet das nur den Fehler in den Inhalt, eine stehende Shell bleibt
 */
export function createNavigateHarness({
  user = null,
  sessionUser = null,
  sessionError = null,
  me = null,
  preferencesLoaded = Boolean(user),
  setupRequired = false,
  canAccess = () => true,
  disabledModules = [],
  location = {},
  leaveGuard = null,
  onRender = null,
  onPageRender = null,
  armScreensaver = null,
  failRender = null,
  scrollPositionFor = () => 0,
  routes = HARNESS_ROUTES,
} = {}) {
  /** Die vollen Laden, die ein anderes Konto ausloest. @type {string[]} */
  const loaded = [];
  /** Was nach aussen sichtbar wurde, in der Reihenfolge des Geschehens. */
  const log = { rendered: [], swapped: [], history: [], toasts: [], leaveAsked: [], authCalls: 0, unreachable: [], forgotten: 0, offlineSessions: [], reminders: 0, push: 0, nav: [], renderStarted: [], locked: 0, loaded };
  let shell = false;
  // Die echte Entscheidung (utils/account-document.ts).
  const accountDocument = createAccountDocument({
    clear: async () => {}, lock: () => { log.locked += 1; }, open: (path) => { loaded.push(path); },
  });
  accountDocument.claim(user, '/');

  const env = {
    // ── Zustand des Routers ──
    currentUser: user,
    currentPath: null,
    isNavigating: false,
    _preferencesLoaded: preferencesLoaded,
    _setupRequired: setupRequired,
    _pendingLoginRedirect: false,
    // Wie im Router: die abgeschalteten Module kommen mit den Praeferenzen.
    // Beim Kaltstart ist die Menge leer, bis syncPreferencesOnce() gelaufen ist.
    _disabledModules: new Set(preferencesLoaded ? disabledModules : []),
    _renderedModule: null,
    _renderedModuleName: null,
    // ── Tabelle und Entscheidungen: die echten ──
    ROUTES: routes,
    allRoutes: () => routes,
    unknownPathDetour,
    publicPathDetour,
    detourPaths,
    // Wie im Router: die Rechte kommen mit der Anmeldung (`auth.me()` setzt
    // sie), davor ist alles offen - public/permissions.ts gibt ohne Eintrag frei.
    canAccessNavModule: (module) => (env.currentUser ? canAccess(module) : true),
    // ── Browser ──
    location: { search: '', hash: '', ...location },
    history: {
      pushState: (_state, _title, address) => log.history.push(['push', address]),
      replaceState: (_state, _title, address) => log.history.push(['replace', address]),
    },
    // Ein echtes EventTarget: navigate() haengt seinen `auth:expired`-Listener
    // hier an (#1945), und `expire()` unten feuert ihn wie api.js.
    window: new EventTarget(),
    // Wie im Router steht `.nav-bottom` fuer die Shell der angemeldeten Sitzung.
    document: { querySelector: (sel) => (sel === '.nav-bottom' && shell ? {} : null), getElementById: () => null },
    // ── Verlassen-Schutz ──
    hasLeaveGuard: () => Boolean(leaveGuard),
    mayLeave: async (path) => { log.leaveAsked.push(path); return leaveGuard(); },
    whenHistorySettled: async () => {},
    historyStepPending: () => false,
    consumeOverlayMarker: () => false,
    leaveModalRoute: () => {},
    // ── Rueckweg eines Tipp-Links: der echte, Speicher aus globalThis ──
    rememberTapLink: (/** @type {{ pathname?: string, search?: string }} */ loc) => rememberTapLink(loc),
    takeTapLink: () => takeTapLink(),
    // ── Sitzung ──
    auth: {
      me: async () => {
        log.authCalls += 1;
        if (me) return me();
        if (env.sessionError) throw env.sessionError;
        if (!sessionUser) throw Object.assign(new Error('Sitzung abgelaufen.'), { status: 401 });
        return { user: sessionUser };
      },
    },
    // Fehlerzustand der Shell (utils/session-unreachable.ts): mitschreiben,
    // der Test ruft `retry` selbst.
    sessionError,
    showSessionUnreachable: (error, retry) => { log.unreachable.push({ error, retry }); },
    // Wie forgetSessionState() in router.ts, soweit navigate() es liest.
    forgetSessionState: () => {
      log.forgotten += 1;
      env.currentUser = null;
      env._preferencesLoaded = false;
    },
    syncPreferencesOnce: async () => {
      if (env._preferencesLoaded) return;
      env._preferencesLoaded = true;
      env._disabledModules = new Set(disabledModules);
    },
    startSessionPolling: () => {},
    armScreensaver: () => { armScreensaver?.(); },
    loadReminderStyles: () => {},
    initReminders: () => { log.reminders += 1; },
    initPush: () => { log.push += 1; },
    // Kaltstart aus dem Abzug (#2293): mitschreiben, wer gerade ungeprueft ist.
    holdOfflineSession: () => { log.offlineSessions.push(env.currentUser); },
    claimDocument: accountDocument.claim,
    documentLeft: accountDocument.isLeft,
    // ── Seite ──
    rememberScrollPosition: () => {},
    scrollPositionFor,
    /**
     * @param {any} route @param {string|null} _previousPath @param {number} _scrollTarget
     * @param {{ signal?: AbortSignal|null, onSwap?: (() => void)|null }} [options]
     */
    renderPage: async (route, _previousPath, _scrollTarget, { signal = null, onSwap = null } = {}) => {
      // Wie viele Navigationsstaende vor dem Laden schon gesetzt waren (R22, D1).
      log.renderStarted.push({ path: route.path, nav: log.nav.length });
      if (onRender) await onRender(route);
      // Wie renderPage(): ein waehrend des Ladens ueberholtes Ziel rendert
      // nichts mehr (R19, letzter Tipp gewinnt) und meldet das mit `false`.
      if (signal?.aborted) return false;
      // Wie der catch in renderPage(): Fehler in den Inhalt, die Shell bleibt.
      if (failRender?.(route)) return undefined;
      // Wie renderPage(): der Tausch ruft `onSwap` - dort setzt die
      // Navigation ihre Pille (R22, D1).
      onSwap?.();
      // Wie renderPage(): die Shell - und mit ihr die Toast-Flaeche - gibt es
      // nur auf Seiten mit Anmeldung.
      shell = route.requiresAuth;
      // Wie renderPage(): die Seite ist getauscht, ihr render() laeuft. Auf den
      // Rest wartet der Router nur, bis die Navigation ueberholt ist (Review
      // #2049) - dieselbe Funktion wie dort.
      if (onPageRender) {
        log.swapped.push(route.path);
        if (!(await unlessAborted(onPageRender(route), signal))) return true;
      }
      log.rendered.push(route.path);
      return true;
    },
    adoptPageFab: () => {},
    updateNav: (path, opts) => { log.nav.push({ path, instant: Boolean(opts?.instant) }); },
    topLevelSection: (path) => path,
    syncWallMode: () => {},
    applyModuleAccentForRoute: () => {},
    updateThemeColorForRoute: () => {},
    updateBranding: () => {},
    focusMainContentAfterNavigation: () => {},
    // Wie utils/toast-show.ts: ohne Flaeche geht der Toast still verloren.
    showToast: (message) => { log.toasts.push({ message, shown: shell }); },
    t: (key) => key,
  };

  // EIN Objekt fuer beides, wie bisher: die Tests lesen den Zustand an `env`
  // (`env.isNavigating`), und die Attrappen oben schreiben ihn dort.
  const navigate = createNavigate(env, env);

  // Sitzungsende, wie api.js es vor dem Wurf eines 401 meldet.
  const expire = () => env.window.dispatchEvent(new Event('auth:expired'));

  return { navigate, env, log, expire, setShell: (value) => { shell = value; } };
}
