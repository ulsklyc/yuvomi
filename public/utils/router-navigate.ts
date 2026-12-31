/**
 * navigate() des Routers als eigenes Modul (#1657).
 *
 * router.ts haengt am Browser und laesst sich nicht importieren: beim Laden
 * registriert es Listener an `window` und zieht die halbe App nach. Dieses
 * Modul importiert deshalb nichts, was am Browser haengt (die einzige Einfuhr
 * sind reine Funktionen ohne eigene Importe). Alles, was eine Navigation
 * braucht, kommt von aussen: der Zustand als EIN Objekt, das der Router und diese Funktion
 * teilen, der Rest als Abhaengigkeiten. router.ts reicht die echten herein,
 * test/router-navigate-harness.js aufzeichnende Stellvertreter.
 *
 * Die zwei Listen unten SIND der Vertrag. createNavigate() prueft sie beim
 * Erzeugen: ein Name, der fehlt, wirft sofort - beim Start der App und nicht
 * erst auf dem einen Weg, der ihn braucht. Ein Name, den navigate() neu
 * benutzt und der hier nicht steht, ist im Modul ein ReferenceError.
 * `console` und `URLSearchParams` gibt es im Browser wie in Node, sie bleiben
 * global.
 */

import { connectRequestPath, signInPathFrom } from './connect-return.ts';

type NavRoute = {
  path: string;
  requiresAuth?: boolean;
  module?: string | null;
};
type NavigateUser = { access_scope: string };
type NavigateDocument = {
  querySelector(selector: string): unknown;
  getElementById(id: string): HTMLElement | null;
};
type NavigateWindow = {
  addEventListener: EventTarget['addEventListener'];
  _closeMoreSheet?: (options: { restoreFocus: boolean }) => void;
};
type NavigateLocation = { pathname?: string; search: string; hash: string };
type NavigateHistory = {
  pushState(data: unknown, title: string, url: string): void;
  replaceState(data: unknown, title: string, url: string): void;
};
type NavigateDetour = { target: string; notify: boolean };
type DetourRoutes = { known: Iterable<string>; landable?: Iterable<string> };
type PublicDetourRoutes = { known: Iterable<string>; open: Iterable<string>; landable?: Iterable<string> };
type DetourContext = { pushState: boolean; location: { search: string; hash: string } };
type AuthResult = { user: object | null; offlineSnapshot?: boolean };
type ModuleUpdateContext = { user: object | null; path: string; query: URLSearchParams; signal: AbortSignal };
type ModuleUpdateResult = boolean | string | void | undefined;
type RenderedModuleLike = {
  update?: (context: ModuleUpdateContext) => ModuleUpdateResult | Promise<ModuleUpdateResult>;
};
type NavigateState = {
  currentUser: object | null;
  currentPath: string | null;
  isNavigating: boolean;
  _preferencesLoaded: boolean;
  _setupRequired: boolean;
  _pendingLoginRedirect: boolean;
  _disabledModules: { has(value: string): boolean };
  _renderedModule: RenderedModuleLike | null;
  _renderedModuleName: string | null;
};
type RenderPageOptions = { signal: AbortSignal | null; onSwap: (() => void) | null };
type RenderPageResult = boolean | void | undefined;
type NavigateDeps = {
  ROUTES: readonly NavRoute[];
  allRoutes: () => readonly NavRoute[];
  unknownPathDetour: (path: unknown, routes?: DetourRoutes) => NavigateDetour | null;
  publicPathDetour: (path: unknown, routes: PublicDetourRoutes) => NavigateDetour | null;
  detourPaths: (detour: NavigateDetour, path: string, context: DetourContext) => { path: string; address: string };
  canAccessNavModule: (module: string) => boolean;
  location: NavigateLocation;
  history: NavigateHistory;
  window: NavigateWindow;
  document: NavigateDocument;
  hasLeaveGuard: () => boolean;
  mayLeave: (path: string) => boolean | Promise<boolean>;
  whenHistorySettled: () => unknown;
  historyStepPending: () => boolean;
  consumeOverlayMarker: () => boolean;
  leaveModalRoute: () => unknown;
  rememberTapLink: (location: NavigateLocation) => void;
  takeTapLink: () => string | null;
  auth: { me: () => Promise<unknown> };
  syncPreferencesOnce: () => unknown;
  startSessionPolling: () => unknown;
  loadReminderStyles: () => unknown;
  initReminders: () => unknown;
  initPush: () => unknown;
  armScreensaver: () => unknown;
  showSessionUnreachable: (error: unknown, retry: () => unknown) => unknown;
  forgetSessionState: () => unknown;
  holdOfflineSession: () => unknown;
  claimDocument: (user: object | null, path: string) => boolean;
  documentLeft: () => boolean;
  rememberScrollPosition: (path: string, scrollTop: number) => unknown;
  scrollPositionFor: (path: string, options: { restore: boolean }) => number;
  renderPage: (
    route: NavRoute,
    previousPath: string | null,
    scrollTarget: number,
    options: RenderPageOptions,
  ) => Promise<RenderPageResult> | RenderPageResult;
  adoptPageFab: () => unknown;
  updateNav: (path: string, options?: { instant?: boolean }) => unknown;
  topLevelSection: (path: string) => string;
  syncWallMode: (path: string) => unknown;
  applyModuleAccentForRoute: (route: NavRoute) => unknown;
  updateThemeColorForRoute: (route: NavRoute) => unknown;
  updateBranding: (path: string) => unknown;
  focusMainContentAfterNavigation: (path: string) => unknown;
  showToast: (message: string, tone?: 'default' | 'success' | 'danger' | 'warning' | 'info', duration?: number) => unknown;
  t: (key: string) => string;
  [key: string]: unknown;
};
type QueuedNavigation = {
  args: [path: string, userOrPushState: object | boolean, pushState: boolean];
  resolve: () => void;
};

/**
 * Schreibbarer Zustand. Er lebt in shell/router/state.ts (`routerState`) und NUR dort:
 * hier wird nichts kopiert, jeder Zugriff geht ueber `state.<name>`, weil der
 * Router dieselben Felder ausserhalb einer Navigation liest und schreibt
 * (auth:expired, renderPage(), syncPreferencesOnce(), der Start).
 */
export const NAVIGATE_STATE = Object.freeze([
  'currentUser',
  'currentPath',
  'isNavigating',
  '_preferencesLoaded',
  '_setupRequired',
  '_pendingLoginRedirect',
  '_disabledModules',
  '_renderedModule',
  '_renderedModuleName',
]);

/** Was navigate() ruft oder liest, ohne es je zuzuweisen. */
export const NAVIGATE_DEPS = Object.freeze([
  // Tabelle und Entscheidungen
  'ROUTES', 'allRoutes', 'unknownPathDetour', 'publicPathDetour', 'detourPaths', 'canAccessNavModule',
  // Browser
  'location', 'history', 'window', 'document',
  // Verlassen-Schutz und Overlay-History
  'hasLeaveGuard', 'mayLeave', 'whenHistorySettled', 'historyStepPending', 'consumeOverlayMarker', 'leaveModalRoute',
  // Rueckweg eines Tipp-Links durch die Anmeldung (#1712)
  'rememberTapLink', 'takeTapLink',
  // Sitzung
  'auth', 'syncPreferencesOnce', 'startSessionPolling', 'loadReminderStyles', 'initReminders', 'initPush',
  'armScreensaver', 'showSessionUnreachable', 'forgetSessionState', 'holdOfflineSession',
  'claimDocument', 'documentLeft',
  // Seite
  'rememberScrollPosition', 'scrollPositionFor', 'renderPage', 'adoptPageFab', 'updateNav', 'topLevelSection',
  'syncWallMode', 'applyModuleAccentForRoute', 'updateThemeColorForRoute', 'updateBranding',
  'focusMainContentAfterNavigation', 'showToast', 't',
]);

/**
 * Der Pfad, den ein Element mit `data-route` vorwaermen laesst (#1821).
 *
 * `prefetchRoute()` findet eine Route nur an ihrem Pfad. Die Query fiel bisher
 * allein von `data-nav-href` ab; eine Inhaltszeile der Uebersicht traegt ihr
 * Ziel aber in `data-route` und samt Query (`/shopping?list=7`,
 * `/calendar?open=3&date=..`, `/pantry?filter=low`) - sie waermte nichts vor.
 * `data-nav-href` gewinnt, wie beim Klick-Handler der Navigation daneben.
 *
 * @param dataset
 * @returns
 */
export function prefetchPathOf(dataset: { navHref?: string; route?: string } | null | undefined): string | null {
  const target = dataset?.navHref ?? dataset?.route;
  if (typeof target !== 'string') return null;
  return target.split(/[?#]/)[0] || null;
}

/**
 * So lange wartet die Navigation hoechstens auf den Tausch, bevor sie den
 * Tipp vorab quittiert (Critique R22, D1) - dieselbe Frist, die das alte Bild
 * auf den ersten Render wartet (`FIRST_RENDER_WAIT_MS` in
 * utils/view-transition.ts; dieses Modul importiert nichts vom Browser, test:motion haelt
 * beide gleich).
 */
export const NAV_ACK_MS = 150;

/** Grund eines ueberholten Seitenaufbaus - einmal erzeugt, ohne Stapel der Navigation. */
const NAVIGATION_SUPERSEDED = typeof DOMException === 'function'
  ? new DOMException('A newer navigation took over.', 'AbortError')
  : undefined;

/**
 * Zeigt `target` auf die Adresse, die gerade steht - Pfad UND Query (R20)?
 *
 * Der Tipp auf den aktiven Tab (oder dieselbe Zeile im Mehr-Blatt, in der
 * Seitenleiste) baute die Seite neu, sprang hart nach oben und legte einen
 * zweiten History-Eintrag mit derselben Adresse an: Zurueck tat danach
 * sichtbar nichts (Re-Critique 2026-10-17, a1 P2-1). Wie der Tab einer
 * iOS-Leiste fuehrt er jetzt nur nach oben. Ein Hash zaehlt nicht mit, eine
 * andere Query schon: `/tasks?open=3` -> `/tasks` ist ein echter Rueckweg.
 *
 * @param target
 * @param loc
 */
export function isCurrentAddress(target: string | null | undefined, loc: { pathname?: string; search?: string } | null | undefined): boolean {
  if (typeof target !== 'string' || typeof loc?.pathname !== 'string') return false;
  const address = target.split('#')[0];
  return address === loc.pathname + (loc.search || '');
}

/**
 * Steht der Fokus nach einer Navigation schon IN der neuen Seite (#1821)?
 *
 * Der Router setzt den Fokus einen Frame nach dem Aufbau auf `<main>`, damit
 * Tastatur und Screenreader in der neuen Seite ankommen statt auf dem Link, der
 * sie geoeffnet hat. Wer in diesem Frame schon in der Seite steht - eine Zeile
 * der Uebersicht, ein Feld, das die Seite selbst fokussiert hat -, ist
 * angekommen; ihn auf `<main>` zurueckzuholen nahm der Zeile den Fokus, und
 * Enter tat nichts mehr. Der Frame ist kurz, solange der Tab sichtbar ist, und
 * beliebig lang, wenn er es nicht ist (rAF ruht im Hintergrund).
 *
 * @param main
 * @param active - `document.activeElement`
 */
export function focusAlreadyInPage(main: { contains(el: unknown): boolean } | null | undefined, active: unknown): boolean {
  return Boolean(main && active && active !== main && main.contains(active));
}

/**
 * Fokus nach einer Navigation: einen Frame nach dem Aufbau auf `<main>`.
 *
 * Die Funktion steht HIER und nicht in router.ts, damit sie als Programm
 * laeuft (router.ts laesst sich nicht importieren): der Router reicht nur noch
 * seine Browser-Teile herein. Zwei Faelle lassen den Fokus, wo er ist, und
 * beide werden IM Frame gefragt, nicht davor - dazwischen liegt genau die
 * Zeit, in der jemand in die Seite tabbt oder die Seite einen Dialog oeffnet:
 *
 * - er liegt schon in der neuen Seite (focusAlreadyInPage);
 * - ein Overlay ist offen. Eine Navigation schliesst alle Overlays; steht nach
 *   dem Aufbau eines im Register, hat die NEUE Seite es geoeffnet (`?open=`
 *   bei Notizen, Kontakten, Geburtstagen, Aufgaben). Das Overlay liegt
 *   ausserhalb von `<main>` und haelt den Fokus selbst - `main.focus()` zoege
 *   ihn hinter den offenen Dialog, und Tab liefe durch die Seite dahinter.
 *
 * Alles andere - der Link in Seitenleiste oder Tableiste, `<body>`, ein
 * Element der alten Seite - gibt den Fokus an `<main>` ab. Das ist der Zweck
 * der Funktion und darf mit den beiden Ausnahmen nicht verloren gehen.
 *
 * @param path
 * @param env
 */
export function focusMainAfterNavigation(path: string, { document, requestAnimationFrame, hasOpenOverlay }: { document: Document; requestAnimationFrame: (cb: () => void) => unknown; hasOpenOverlay: () => boolean }): void {
  if (path === '/login' || path === '/setup') return;
  const main = document.getElementById('main-content');
  if (!main || typeof main.focus !== 'function') return;
  requestAnimationFrame(() => {
    if (hasOpenOverlay()) return;
    if (focusAlreadyInPage(main, document.activeElement)) return;
    main.focus({ preventScroll: true });
  });
}

/**
 * Wartet auf `promise`, bis es fertig ist ODER `signal` abbricht (Review
 * #2049). renderPage() wartete blank auf `module.render()`, auch wenn die
 * Navigation laengst ueberholt war - und Seiten wie der Kalender rufen ihr
 * erstes api.get() ohne Signal: ein haengender Abruf hielt den neueren Tipp
 * unbegrenzt auf, denn der wartende startet erst im finally von navigate().
 *
 * Ein Fehler VOR dem Abbruch bleibt ein Fehler (renderPage zeigt ihn). Einer
 * DANACH - die Seite bricht ihr Laden ab - wird geschluckt: niemand wartet
 * mehr darauf, und als unbehandelte Ablehnung waere er nur Rauschen.
 *
 * @param promise
 * @param signal
 * @returns true, wenn fertig; false, wenn abgebrochen
 */
export function unlessAborted(promise: unknown, signal: AbortSignal | null | undefined): Promise<boolean> {
  const work = Promise.resolve(promise);
  if (!signal) return work.then(() => true);
  if (signal.aborted) {
    work.catch(() => {});
    return Promise.resolve(false);
  }
  return new Promise<boolean>((resolve, reject) => {
    const onAbort = () => resolve(false);
    signal.addEventListener('abort', onAbort, { once: true });
    work.then(
      () => { signal.removeEventListener('abort', onAbort); resolve(true); },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        if (signal.aborted) resolve(false);
        else reject(err);
      },
    );
  });
}

/**
 * @param state - der geteilte Zustand, Felder wie in NAVIGATE_STATE
 * @param deps - Abhaengigkeiten, Namen wie in NAVIGATE_DEPS
 *   (createNavigate prueft beim Aufruf, dass jede da ist; `object` liess tsc
 *   jede einzelne als fehlende Eigenschaft melden)
 * @returns
 */
export function createNavigate(state: NavigateState, deps: NavigateDeps): (path: string, userOrPushState?: object | boolean, pushState?: boolean) => Promise<void> {
  const missing = [
    ...NAVIGATE_STATE.filter((name) => !(name in state)),
    ...NAVIGATE_DEPS.filter((name) => deps[name] === undefined),
  ];
  if (missing.length) throw new Error(`createNavigate: es fehlt ${missing.join(', ')}`);
  const {
    ROUTES, allRoutes, unknownPathDetour, publicPathDetour, detourPaths, canAccessNavModule,
    location, history, window, document,
    hasLeaveGuard, mayLeave, whenHistorySettled, historyStepPending, consumeOverlayMarker, leaveModalRoute,
    auth, syncPreferencesOnce, startSessionPolling, loadReminderStyles, initReminders, initPush,
    armScreensaver, showSessionUnreachable, forgetSessionState, holdOfflineSession, claimDocument, documentLeft,
    rememberScrollPosition, scrollPositionFor, renderPage, adoptPageFab, updateNav, topLevelSection,
    syncWallMode, applyModuleAccentForRoute, updateThemeColorForRoute, updateBranding,
    focusMainContentAfterNavigation, showToast, t, rememberTapLink, takeTapLink,
  } = deps;

  /**
   * Der Umweg fuer eine Adresse ohne Route (#1607), oder null. Regeln in
   * utils/unknown-route.ts. Bekannt ist, was allRoutes() kennt - also erst
   * verlaesslich, wenn die Erweiterungsrouten geladen sind (nach der Anmeldung).
   * Landeplatz ist jede Route ausser einem abgeschalteten oder gesperrten Modul
   * und den zwei Seiten, von denen eine angemeldete Sitzung sofort wieder
   * wegfuehrt. Die Route eines solchen Moduls SELBST ist bekannt und bleibt den
   * Modul-Guards in navigate().
   *
   * OHNE SITZUNG (#1640) urteilt nur der oeffentliche Teil der Tabelle: `/pair`
   * und `/join` sind bekannt, bevor sich jemand angemeldet hat, also fuehrt
   * `/pair/extra` auf `/pair` statt ueber die Uebersicht auf die Anmeldung. Alles
   * andere bleibt offen bis hinter den Auth-Guard - dort erst stehen die
   * Erweiterungsrouten und die Rechte.
   */
  function unknownDetourFor(path: string): NavigateDetour | null {
    const routes = allRoutes();
    const known = routes.map((r) => r.path);
    const landable = routes
      .filter((r) => r.path === '/' || (r.path !== '/login' && r.path !== '/setup'
        && !(r.module && (state._disabledModules.has(r.module) || !canAccessNavModule(r.module)))))
      .map((r) => r.path);
    if (!state.currentUser) {
      return publicPathDetour(path, {
        known,
        open: routes.filter((r) => !r.requiresAuth).map((r) => r.path),
        landable,
      });
    }
    return unknownPathDetour(path, { known, landable });
  }

  /**
   * Navigiert zu einem Pfad und rendert die entsprechende Seite.
   * @param path
   * @param userOrPushState - Direkt ein User-Objekt nach Login,
   *   oder boolean (pushState) für interne Navigation
   * @param pushState - false beim initialen Load und popstate
   */
  /*
   * DER LETZTE TIPP GEWINNT (Critique R19, Nachlese 1b). Bis hierher verwarf
   * navigate() jeden Aufruf, solange eine Navigation lief - wer waehrend des
   * Ladens einer Seite ein zweites Ziel antippte, blieb auf dem ersten (im
   * Browser gemessen: 1 von 24 schnellen Doppeltipps).
   *
   * Jetzt wartet der neue Wunsch als EINER (`queued`; ein noch neuerer
   * ersetzt ihn), und die laufende Navigation wird abgebrochen (`running`):
   * renderPage() rendert ein ueberholtes Seitenmodul nach seinem Laden nicht
   * mehr, und eine schon gezeichnete Seite bekommt ihr Signal entzogen. Danach
   * startet der wartende Wunsch - durch dieselben Weichen, denselben
   * Verlassen-Schutz und dieselbe Sperre wie jeder andere. Hat die ueberholte
   * Navigation schon einen History-Eintrag geschrieben, ERSETZT der naechste
   * ihn: Zurueck fuehrt nicht auf eine Seite, die nie zu sehen war. Ein
   * Sitzungsende (`_pendingLoginRedirect`) geht dem Wartenden vor.
   */
  let running: AbortController | null = null;
  let queued: QueuedNavigation | null = null;
  let replaceNextEntry = false;

  function startQueued(): void {
    const next = queued;
    queued = null;
    if (next) navigate(...next.args).then(next.resolve, next.resolve);
  }

  async function navigate(path: string, userOrPushState: object | boolean = true, pushState = true): Promise<void> {
    // Das Dokument ist fuer ein anderes Konto aufgegeben: hier zeichnet nichts mehr.
    if (documentLeft()) return;
    if (state.isNavigating) {
      queued?.resolve();
      // Ein fester Grund statt einer neuen Ausnahme je Abbruch (deren Stapel
      // hielte die laufende Navigation fest, siehe PAGE_LEFT in shell/router/scroll-ports.ts).
      running?.abort(NAVIGATION_SUPERSEDED);
      return new Promise<void>((resolve) => { queued = { args: [path, userOrPushState, pushState], resolve }; });
    }
    const run = new AbortController();
    // UNBEKANNTE ADRESSE (#1607): statt still die Uebersicht unter der toten
    // Adresse zu zeichnen, laeuft DIESE Navigation mit dem naechsten bekannten
    // Vorfahren weiter. Bewusst kein zweites navigate(): das gab im finally die
    // Sperre frei, waehrend das innere noch lud, und fragte den Verlassen-Schutz
    // zweimal (Review #1638). takeDetour berichtigt nur den Pfad; Adresse und
    // Hinweis folgen erst hinter Schutz und Sperre.
    let detourAddress: string | null = null;
    let unknownNotice = false;
    const takeDetour = (push: boolean): boolean => {
      const detour = unknownDetourFor(path);
      if (!detour) return false;
      const corrected = detourPaths(detour, path, { pushState: push, location });
      path = corrected.path;
      detourAddress = corrected.address;
      unknownNotice = detour.notify;
      return true;
    };
    // Kaltstart und Zurueck/Vor: die tote Adresse IST der laufende Eintrag und
    // wird ersetzt, Zurueck fuehrt danach nicht wieder auf sie. Bei einem Wechsel
    // in der App schreibt der regulaere Eintrag weiter unten die berichtigte.
    const commitDetourAddress = (push: boolean | object): void => {
      if (!push && detourAddress) history.replaceState({ path }, '', detourAddress);
    };
    // In einer laufenden Sitzung steht die Modulliste schon (sie kommt mit den
    // Praeferenzen) - dann VOR dem Verlassen-Schutz, damit er nach dem Ziel
    // fragt, auf dem die Navigation endet. Sonst nach dem zweiten Lookup unten.
    // Ohne Sitzung (#1640) ebenfalls hier, aber nur fuer oeffentliche Vorfahren:
    // der Lookup unten fiele sonst auf die Uebersicht zurueck, die eine Sitzung
    // verlangt, und `/pair/extra` endete auf der Anmeldung statt auf `/pair`.
    if (typeof userOrPushState !== 'object' && (!state.currentUser || state._preferencesLoaded)) takeDetour(userOrPushState);
    // VERLASSEN-SCHUTZ (utils/leave-guard.ts, Re-Critique 2026-09-28 A7 P2-1):
    // eine Seite mit ungespeicherter Arbeit - der Anpassen-Modus der Uebersicht -
    // fragt, bevor sie verschwindet. Jeder Weg endet hier: Seitenleiste,
    // Tab-Leiste, Mehr-Blatt, Befehlspalette, Zurueck (popstate). Nur fuer
    // Wechsel einer angemeldeten Sitzung: das Anmelden (Objekt) und ein
    // Sitzungsablauf fragen nicht. Ohne Waechter kein await: zwischen der
    // Pruefung oben und `isNavigating = true` darf keine Luecke entstehen.
    if (state.currentUser && typeof userOrPushState !== 'object' && hasLeaveGuard() && !(await mayLeave(path))) {
      // Ein Zurueck hat die Adresse schon gewechselt - sie gehoert wieder der
      // Seite, die stehen bleibt.
      // Erst wenn die Rueckfrage ihren History-Eintrag zurueckgegeben hat
      // (whenHistorySettled in utils/overlay-history.ts) - sonst truege deren
      // spaetes back() die Adresse gleich wieder weg.
      if (userOrPushState === false && state.currentPath) {
        const stay = state.currentPath;
        await whenHistorySettled();
        history.pushState({ path: stay }, '', stay);
      }
      return;
    }
    state.isNavigating = true;
    running = run;
    commitDetourAddress(userOrPushState);

    // Offenes „Mehr“-Sheet beim Navigieren immer schließen - robust und
    // unabhängig vom Klick-Bubbling (das reißt, wenn die Navigation
    // zwischendurch rebuildNavigation() auslöst, z. B. beim Settings-Ziel).
    if (window._closeMoreSheet) window._closeMoreSheet({ restoreFocus: false });

    try {
      // Überlastung: navigate(path, user) nach Login vs navigate(path, false) beim Init
      if (typeof userOrPushState === 'object' && userOrPushState !== null) {
        // EIN DOKUMENT GEHOERT EINEM KONTO (utils/account-document.ts): meldet sich ein anderes
        // an, oeffnet ein volles Laden das Ziel, und diese Navigation endet hier.
        if (!claimDocument(userOrPushState, path)) return;
        state.currentUser = userOrPushState;
        state._setupRequired = false;
        // EINMAL DIE SITZUNG ABFRAGEN, BEVOR DIE SEITE LAEDT (#2293). Nur die
        // Antwort von `/auth/me` traegt den Sitzungsablauf, neben dem der
        // Service Worker Listen ablegt (sw.js); ohne sie bliebe nach einer
        // Anmeldung die ganze Sitzung ohne Offline-Stand. Ein Fehler hier
        // haelt die Anmeldung nicht auf.
        await auth.me().catch(() => null);
        // Ab hier gibt es jemanden, dessen Bildschirmschoner es sein kann
        // (#1919). VOR dem await: laeuft die Sitzung dabei ab, entschaerft
        // `auth:expired` ihn wieder. Fuer jedes Konto, auch Gast und Display.
        armScreensaver();
        await syncPreferencesOnce();
        startSessionPolling();
        // currentUser kann während des await oben auf null gesetzt worden sein
        // (auth:expired bei 401 von /preferences), daher Guard gegen null.
        if (state.currentUser && !['split_guest', 'display'].includes((state.currentUser as NavigateUser).access_scope)) {
          loadReminderStyles();
          initReminders();
          initPush();
        }
        // Nach der Anmeldung zurueck auf den Tipp-Link, der zu ihr fuehrte (#1712).
        if (path === '/') path = takeTapLink() ?? path;
      } else {
        pushState = userOrPushState;
      }

      // Alten Pfad merken, bevor currentPath aktualisiert wird - Kaltstart oder Wechsel
      const previousPath = state.currentPath;
      // EINE VERBINDUNGSANFRAGE UEBERLEBT DIE ANMELDUNG (#4166). Ab hier traegt
      // `path` ihre Id, auch beim Kaltstart (der reicht nur den Pfad herein):
      // Auth-Guard, Kontowechsel und erneuter Versuch lesen nur noch `path`.
      // `/login?connect=` einer angemeldeten Sitzung wird hier zur Anfrage
      // selbst; ihre Adresse tritt an die Stelle der Anmeldeadresse.
      const request = connectRequestPath(path, {
        opened: pushState ? null : location.search,
        signedIn: Boolean(state.currentUser),
      });
      const fromSignIn = request !== null && path.split('?')[0] === '/login';
      if (request) path = request;
      if (fromSignIn) {
        detourAddress = request;
        commitDetourAddress(pushState);
      }
      let basePath = path.split('?')[0];
      state.currentPath = basePath;

      // Scrollstand der Seite festhalten, die gerade verlassen wird - er ist die
      // Antwort auf ein späteres Browser-Zurück. Bewusst vor den Guards: was hier
      // sichtbar ist, gilt unabhängig davon, ob die Navigation gleich umgeleitet
      // wird. Der Scrollport ist #main-content selbst (== .app-content).
      if (previousPath) {
        rememberScrollPosition(previousPath, document.getElementById('main-content')?.scrollTop ?? 0);
      }
      // Vorwärts heißt oben anfangen, Zurück/Vor heißt weitermachen. Details und
      // die Begründung gegen eine Nav-Reihenfolge in utils/scroll-restore.ts.
      let scrollTarget = scrollPositionFor(basePath, { restore: !pushState });

      // First-Run-Weiche: Solange kein Account existiert und niemand eingeloggt ist,
      // alle Routen außer /setup auf /setup umleiten.
      if (state._setupRequired && !state.currentUser && basePath !== '/setup') {
        state.currentPath = null;
        state.isNavigating = false;
        navigate('/setup');
        return;
      }
      // Setup bereits erledigt -> /setup ist nicht mehr erreichbar.
      if (!state._setupRequired && basePath === '/setup') {
        state.currentPath = null;
        state.isNavigating = false;
        navigate('/login');
        return;
      }

      let route: NavRoute = allRoutes().find((r) => r.path === basePath) ?? ROUTES.find((r) => r.path === '/')!;

      // DIESE Navigation laeuft auf einem anderen Pfad weiter (#1640), wie beim
      // Umweg oben: kein zweites navigate(). Das gab im finally die Sperre frei,
      // waehrend das innere noch lud, und liess den Eintrag der Adresse stehen,
      // von der die Weiche gleich wieder wegfuehrt - Zurueck landete in ihr.
      // Kaltstart und Zurueck/Vor ersetzen den laufenden Eintrag, ein Wechsel in
      // der App schreibt weiter unten das berichtigte Ziel.
      const continueOn = (target: string): void => {
        path = target;
        basePath = target.split('?')[0];
        state.currentPath = basePath;
        scrollTarget = scrollPositionFor(basePath, { restore: !pushState });
        route = allRoutes().find((r) => r.path === basePath) ?? route;
        detourAddress = target;
        commitDetourAddress(pushState);
      };

      // Split-Guest-Weiche: Gäste einer Ausgabenteilung sehen nur das Budget-Modul.
      // ABER: hat der Nutzer zusätzlich eine Familienrolle OHNE Budget-Recht, würde
      // ein bedingungsloser Wechsel auf '/budget' vom Modul-Guard (canAccessNavModule)
      // sofort wieder auf '/' geworfen - und '/' schickt zurück auf '/budget':
      // Endlosschleife bis Stack-Overflow (#480). Daher nur umleiten, wenn Budget
      // tatsächlich zugänglich ist; sonst greift der reguläre Rechte-Guard und der
      // Nutzer landet auf einer für ihn erlaubten Seite.
      // Zugaenglich heisst auch: im Haushalt nicht abgeschaltet (#1640). Der
      // Modul-Guard wirft von einem abgeschalteten '/budget' auf '/', die Weiche
      // von '/' wieder zurueck - dieselbe Schleife - und hinter dem Auth-Guard
      // prueft nach der Weiche niemand mehr die Abschaltung.
      if ((state.currentUser as NavigateUser | null)?.access_scope === 'split_guest'
          && route.path !== '/budget'
          && canAccessNavModule('budget')
          && !state._disabledModules.has('budget')) {
        continueOn('/budget');
      }

      // Modul-Guard: deaktivierte ODER per Rechte gesperrte Module leiten auf das
      // Dashboard um (Rechte-Guard #467; die verbindliche 403-Sperre liegt am Server).
      if (route.module
          && route.path !== '/'
          && (state._disabledModules.has(route.module) || !canAccessNavModule(route.module))) {
        state.currentPath = null;
        state.isNavigating = false;
        navigate('/');
        return;
      }

      // Auth-Guard
      if (route.requiresAuth && !state.currentUser) {
        try {
          const result = await auth.me() as AuthResult;
          // Wie beim Anmelden oben: die Sitzung kann in einem anderen Tab gewechselt haben.
          if (!claimDocument(result.user, path)) return;
          state.currentUser = result.user;
          // Wie beim Anmelden oben (#1919). Hier wird auch ein gekoppeltes
          // Wanddisplay scharf: es hat keine Nutzersitzung, aber `/auth/me`
          // antwortet ihm mit seinem Konto.
          armScreensaver();
          await syncPreferencesOnce();
          // KALTSTART OHNE VERBINDUNG (#2293). Der Service Worker antwortete mit
          // dem Abzug der letzten Sitzung (sw.js API_SNAPSHOTS): die Seite zeigt
          // den gespeicherten Stand, aber NIEMAND hat die Sitzung geprueft. Der
          // Router sagt das an und prueft nach, sobald der Server antwortet;
          // Erinnerungen, Push und Modulabfrage starten erst dann.
          if (result?.offlineSnapshot === true) {
            if (state.currentUser) holdOfflineSession();
          } else {
            startSessionPolling();
            // currentUser kann während des await oben auf null gesetzt worden sein
            // (auth:expired bei 401 von /preferences), daher Guard gegen null.
            if (state.currentUser && !['split_guest', 'display'].includes((state.currentUser as NavigateUser).access_scope)) {
              loadReminderStyles();
              initReminders();
              initPush();
            }
          }
        } catch (err) {
          state.currentPath = null; // Reset damit navigate('/login') nicht geblockt wird
          state.isNavigating = false;
          // _pendingLoginRedirect leeren: der catch ruft navigate('/login') direkt auf,
          // der finally soll keinen zweiten Aufruf starten (würde isNavigating=true setzen,
          // während die Login-Seite rendert, und so post-login navigate blockieren).
          state._pendingLoginRedirect = false;
          // NUR EIN 401 HEISST "NICHT ANGEMELDET" (Critique R19, 2026-10-16).
          // Bis hierher fuehrte jeder Fehler zur Anmeldung: eine Bremse (429),
          // ein Serverfehler, ein Netzabbruch beim Kaltstart - mit gueltigen
          // Cookies. Alles ausser dem 401 zeigt jetzt den Fehlerzustand der
          // Shell, der selbst erneut versucht (utils/session-unreachable.ts).
          // Derselbe Pfad und dieselbe Art wie dieser Aufruf, damit ein Erfolg
          // dort landet, wo die Navigation hinwollte.
          if ((err as { status?: number } | null)?.status !== 401) {
            const retryPath = path;
            const retryPush = pushState;
            showSessionUnreachable(err, () => navigate(retryPath, retryPush));
            return;
          }
          rememberTapLink(location);
          // Doch niemand angemeldet: die Anmeldung tritt wieder an die Stelle des
          // Eintrags, den die Anfrage oben uebernommen hat.
          if (fromSignIn && !pushState) replaceNextEntry = true;
          navigate(state._setupRequired ? '/setup' : signInPathFrom(path));
          return;
        }
        // Single Sign-On kommt mit einem vollen Laden auf '/' zurueck (#1712).
        const tapReturn = basePath === '/' ? takeTapLink() : null;
        if (tapReturn) continueOn(tapReturn);
      }

      route = allRoutes().find((r) => r.path === basePath) ?? route;

      // Unbekannte Adresse, zweite Stelle (Kaltstart, Anmeldung): ERST HIER
      // sind die Erweiterungsrouten geladen (syncThirdPartyModules im Auth-Guard),
      // davor waere jede "unbekannt". Einen Verlassen-Schutz gibt es auf diesem
      // Weg nicht - es steht noch keine Seite. Die Guards danach urteilen ueber
      // die berichtigte Route.
      if (takeDetour(pushState)) {
        basePath = path.split('?')[0];
        state.currentPath = basePath;
        scrollTarget = scrollPositionFor(basePath, { restore: !pushState });
        route = allRoutes().find((r) => r.path === basePath) ?? route;
        commitDetourAddress(pushState);
      }

      // Split-Guest-Weiche: Gäste einer Ausgabenteilung sehen nur das Budget-Modul.
      // ABER: hat der Nutzer zusätzlich eine Familienrolle OHNE Budget-Recht, würde
      // ein bedingungsloser Wechsel auf '/budget' vom Modul-Guard (canAccessNavModule)
      // sofort wieder auf '/' geworfen - und '/' schickt zurück auf '/budget':
      // Endlosschleife bis Stack-Overflow (#480). Daher nur umleiten, wenn Budget
      // tatsächlich zugänglich ist; sonst greift der reguläre Rechte-Guard und der
      // Nutzer landet auf einer für ihn erlaubten Seite.
      // Zugaenglich heisst auch: im Haushalt nicht abgeschaltet (#1640). Der
      // Modul-Guard wirft von einem abgeschalteten '/budget' auf '/', die Weiche
      // von '/' wieder zurueck - dieselbe Schleife - und hinter dem Auth-Guard
      // prueft nach der Weiche niemand mehr die Abschaltung.
      if ((state.currentUser as NavigateUser | null)?.access_scope === 'split_guest'
          && route.path !== '/budget'
          && canAccessNavModule('budget')
          && !state._disabledModules.has('budget')) {
        continueOn('/budget');
      }

      // Modul-Guard, zweite Stelle: nach frisch geladenen Rechten UND Praeferenzen
      // (Deep-Link auf ein gesperrtes oder abgeschaltetes Modul → Dashboard). #467
      //
      // Dieselbe Regel wie am Modul-Guard oben. Die Abschaltung fehlte hier: beim
      // Kaltstart laeuft der Guard oben, bevor die Praeferenzen geladen sind -
      // `_disabledModules` ist dann noch leer - und hier pruefte nur das Recht.
      // Der Direktlink auf ein abgeschaltetes Modul wurde gezeichnet.
      //
      // Wie die Gast-Weiche darueber laeuft DIESE Navigation weiter, statt eine
      // zweite zu starten (#1640). Das Ziel '/' nimmt die Bedingung selbst aus:
      // es kann weder abgeschaltet noch gesperrt sein, eine Schleife gibt es nicht.
      if (route.module
          && route.path !== '/'
          && (state._disabledModules.has(route.module) || !canAccessNavModule(route.module))) {
        continueOn('/');
      }

      if (!route.requiresAuth && state.currentUser && basePath === '/login') {
        state.currentPath = null;
        state.isNavigating = false;
        navigate('/');
        return;
      }

      /* ERST LANDET DAS BACK() EINES EBEN GESCHLOSSENEN DIALOGS (#3161).
       * Ein Tipp, der hinter einer laufenden Navigation wartet, bricht sie
       * ab; mit ihr endet die alte Seite, und ihr Dialog gibt seinen
       * History-Marker mit einem back() zurueck (utils/overlay-history.ts).
       * Das wirkt asynchron. Schriebe dieser Wechsel davor seinen Eintrag,
       * truege das spaete back() die Adresse danach wieder auf die alte
       * Seite, waehrend die neue gezeichnet wird (in CI gemessen: '/' ueber
       * den Aufgaben). Gewartet wird nur, wenn ein eigener Schritt unterwegs
       * ist; sonst bleibt der Wechsel ohne Pause. VOR dem Verbrauch von
       * `replaceNextEntry`: wird dieser Wechsel beim Warten ueberholt, erbt
       * der naechste die Ersetzung (Codex an #3167). */
      if (pushState && historyStepPending()) {
        await whenHistorySettled();
        if (run.signal.aborted) return;
      }

      // Nur die direkt folgende Navigation tritt an die Stelle einer ueberholten.
      const replaceEntry = replaceNextEntry;
      replaceNextEntry = false;
      if (pushState) {
        /* EIN DIALOG UEBERLEBT KEINE NAVIGATION (#871). Er stuende sonst ueber
         * der falschen Seite - genau der gemeldete Zustand, nur andersherum
         * erreicht. `consumeOverlayMarker()` schliesst deshalb, was noch offen
         * ist, und meldet zurueck, ob der aktuelle History-Eintrag unser
         * Platzhalter war.
         *
         * WAR ER ES, TRITT DIE NEUE SEITE AN SEINE STELLE. Laege sie darueber,
         * zeigte der Rueckweg zuerst auf einen Eintrag mit derselben Adresse -
         * eine Geste, die sichtbar nichts tut. */
        /* DIESELBE ADRESSE IST KEIN NEUER SCHRITT (R20). Ein zweiter Eintrag
         * mit der Adresse, die schon steht, macht Zurueck zu einer Geste ohne
         * sichtbare Wirkung - derselbe Fehler wie beim Dialog-Platzhalter.
         * Zuerst consumeOverlayMarker(): es schliesst auch dann offene Dialoge. */
        const address = detourAddress ?? path;
        if (consumeOverlayMarker() || replaceEntry || isCurrentAddress(address, location)) history.replaceState({ path }, '', address);
        else history.pushState({ path }, '', address);
      }
      // DIE ALTE SEITE IST AB HIER VERLASSEN, auch wenn ihr Signal erst nach dem
      // Laden des Zielmoduls faellt (renderPage): Oeffnungswuensche, Kontexte
      // und ein noch offener Dialog enden jetzt (components/modal/). Nach
      // consumeOverlayMarker(), das den Dialog mit seinem History-Eintrag
      // schliesst; auch fuer Zurueck und Soft-Navigation.
      leaveModalRoute();

      // Soft-Navigation innerhalb desselben Moduls (z. B. Settings-Blatt → Blatt
      // oder Browser-Zurück innerhalb der Einstellungen): Das bereits gerenderte
      // Modul tauscht nur seinen Detailbereich aus - keine App-Shell-Teardown,
      // keine Slide-Transition, kein erneuter Auth-Refresh. Gibt update() false
      // zurück (z. B. Redirect nötig), fällt die Navigation auf das volle Rendern
      // zurück.
      if (
        route.module
        && route.module === state._renderedModuleName
        && typeof state._renderedModule?.update === 'function'
      ) {
        let handled: boolean | string | void | undefined = false;
        try {
          // UEBERHOLBAR WIE renderPage() (Review #2049, Runde 2). update()
          // wartet auf Daten - Schedules Reiterwechsel auf activateView() und
          // dessen Abruf ohne Signal. Blank abgewartet hielt das den naechsten
          // Tipp auf, denn der wartende startet erst im finally. Das Signal
          // reist mit; endet das Warten mit dem Abbruch, kehrt diese
          // Navigation zurueck, ohne Scroll, FAB oder Nav anzufassen - und
          // ohne ein spaetes false noch auf ein volles Rendern umzulenken.
          const updating = state._renderedModule.update({
            user: state.currentUser,
            path: basePath,
            query: new URLSearchParams(path.split('?')[1] ?? ''),
            signal: run.signal,
          });
          if (!(await unlessAborted(updating, run.signal))) return;
          handled = await updating;
        } catch (error) {
          console.error('[Router] Soft-Update fehlgeschlagen, vollständiges Rendern folgt:', error);
          handled = false;
        }
        if (run.signal.aborted) return;
        if (handled) {
          // Auch die Soft-Navigation wechselt den Inhalt (Settings-Blatt, Health-Tab)
          // und muss den Scrollport nachziehen - hier zwangsläufig NACH dem Render,
          // weil kein Teardown existiert, an den man sich hängen könnte.
          //
          // AUSSER, DAS MODUL HAT SEINEN STAND SELBST GESETZT (R23): update()
          // antwortet dann `'own-scroll'`. Der Schichtplan stellt die Uebersicht
          // beim Reiterwechsel auf die laufende Stunde und haelt einen
          // angedockten Kopf angedockt - diese Zeile setzte beides danach auf 0
          // zurueck (Kopf klappte auf, die Stunde war weg). Zurueck/Vor stellt
          // weiter den gemerkten Stand her.
          const main = document.getElementById('main-content');
          if (main && !(handled === 'own-scroll' && pushState)) main.scrollTop = scrollTarget;
          // Ein Tabwechsel kann einen neuen FAB anlegen (Health-Tabs) - der muss
          // denselben Weg aus dem Scrollport nehmen wie beim vollen Rendern.
          adoptPageFab();
          updateNav(topLevelSection(basePath));
          return;
        }
      }

      // Der Wand-Modus ist ein Zustand DES DASHBOARDS, kein eigener Eintrag in
      // dieser Tabelle - er muss die Route also von hier erfahren. Vor dem
      // Modul-Akzent, weil er nachts das Theme auf dunkel zwingt und der Akzent
      // als aufgeloeste Farbe im Inline-Style landet: umgekehrt truege die Shell
      // den Hellmodus-Wert in eine dunkle Nacht (dieselbe Reihenfolge-Falle wie
      // bei applyTheme).
      syncWallMode(basePath);

      // Küchen-Routen lösen auf --module-kitchen auf, nicht auf ihr eigenes
      // --module-*: die Küche ist im Routing vier Module, in Navigation, Akzent
      // und Statusbar eines (kitchenGroup). Sonst wechselte der 3px-Streifen der
      // Tab-Leiste und der FAB beim Tabwechsel die Farbe - dieselbe Botschaft wie
      // ein echter Modulwechsel (Critique 2026-07-29). Begründung am Token in
      // tokens.css, Wortlaut bei moduleAccentToken().
      applyModuleAccentForRoute(route);

      // Beim allerersten Laden wird die Shell erst in renderPage gebaut; dann
      // greift allein die autoritative Aktualisierung nach dem Render.
      //
      // PILLE UND INHALT WECHSELN IM SELBEN FRAME (Critique R22, D1). Die Pille
      // glitt seit dem Tipp und stand nach rund 120 ms am Ziel, der Inhalt kam
      // 80-165 ms nach dem Tipp und blendete danach noch 200 ms - die Leiste
      // meldete einen Ort, den der Inhalt noch nicht zeigte. Jetzt setzt der
      // Tausch selbst die Navigation (`onSwap`, im Update-Callback der View
      // Transition, also im Frame des neuen Inhalts), und die Pille springt.
      // Quittiert ist der Tipp bis dahin durch den Druckzustand des Ziels. Laedt
      // das Seitenmodul laenger als die Frist des alten Bildes (erster Besuch
      // ueber ein langsames Netz), zieht die Navigation nach der Frist vorab
      // nach - ein Tipp ohne sichtbare Antwort wirkt sonst wie ein Haenger.
      const hasShell = Boolean(document.querySelector('.nav-bottom'));
      let navShown = false;
      const showNav = ({ instant = false }: { instant?: boolean } = {}): void => {
        clearTimeout(navAck as number | undefined);
        if (navShown || run.signal.aborted) return;
        navShown = true;
        updateNav(topLevelSection(basePath), { instant });
        updateThemeColorForRoute(route);
      };
      const navAck = hasShell ? setTimeout(() => showNav(), NAV_ACK_MS) : null;

      let shown: RenderPageResult;
      try {
        shown = await renderPage(route, previousPath, scrollTarget, {
          signal: run.signal,
          onSwap: hasShell ? () => showNav({ instant: true }) : null,
        });
      } finally {
        clearTimeout(navAck as number | undefined);
      }
      if (run.signal.aborted) {
        // Ueberholt. Hat renderPage() nichts gezeichnet (`false`), gilt die
        // Seite, die zu sehen ist, und der Eintrag dieser Navigation gehoert dem
        // naechsten Ziel. Steht die Seite schon, bleibt beides - Nav, Titel und
        // Fokus zieht ohnehin die naechste Navigation nach.
        if (shown === false) {
          if (state.currentPath === basePath) state.currentPath = previousPath;
          if (pushState) replaceNextEntry = true;
        }
        return;
      }
      // Autoritative Aktualisierung nach dem Render: deckt den Erstlade-Fall ab und
      // markiert ggf. seiten-interne [data-route]-Links (idempotent).
      // Settings-Blätter teilen sich den /settings Nav-Eintrag (aria-current).
      updateNav(topLevelSection(basePath));
      updateThemeColorForRoute(route);
      updateBranding(basePath);
      focusMainContentAfterNavigation(basePath);
    } finally {
      // Hat eine Weiche oben schon die naechste Navigation gestartet, gehoert
      // ihr der Wartende - nicht diesem finally.
      const handOver = running === run;
      state.isNavigating = false;
      if (handOver) running = null;
      // Im finally, weil auch die Soft-Navigation (Settings-Blatt) frueh
      // zurueckkehrt - und nach dem Rendern, weil es die Toast-Flaeche beim
      // Kaltstart erst mit der Shell gibt. Deshalb leitet die Gast-Weiche oben
      // nicht mehr ueber ein zweites navigate() weiter (#1640): dieses finally
      // lief dann VOR dessen Rendern, und der Hinweis fand keine Flaeche.
      // Eine ueberholte Navigation meldet ihre Adresse nicht mehr.
      if (unknownNotice && !run.signal.aborted) showToast(t('common.unknownAddress'), 'default', 5000);
      // auth:expired kann waehrend einer Navigation gefeuert haben (z.B. wenn ein
      // paralleler API-Call 401 zurueckgab). Jetzt wo die Navigation abgeschlossen
      // ist, holen wir die Login-Weiterleitung nach.
      if (state._pendingLoginRedirect) {
        state._pendingLoginRedirect = false;
        queued?.resolve();
        queued = null;
        toSignIn();
      } else if (handOver) {
        startQueued();
      }
    }
  }

  /**
   * Nach einem Sitzungsende zur Anmeldung - es sei denn, die Seite, die steht,
   * braucht gar keine Sitzung (#1945).
   *
   * DIE EINE STELLE, DIE DAS ENTSCHEIDET, fuer beide Wege: sofort aus
   * `auth:expired` und nachgeholt im finally einer laufenden Navigation. Bis
   * hierher fuehrten beide bedingungslos auf `/login`, und navigate() kennt
   * keinen Ausstieg fuer dieselbe Adresse: es zeichnete die Anmeldeseite neu -
   * ein halb getippter Name samt Passwort war weg (im Browser gemessen). Waehrend
   * die Einrichtung aussteht, leitet `/login` auf `/setup` um und zeichnete diese
   * Seite neu. Dasselbe gilt fuer jede oeffentliche Seite (`/join`, `/pair`,
   * Passwort vergessen/zuruecksetzen): ohne Sitzung gibt es dort nichts, was
   * eine Sitzung braeuchte, und das Formular bleibt stehen. Unbekannt (Kaltstart,
   * noch keine Seite) heisst: zur Anmeldung, wie bisher.
   *
   * `currentPath` ist das ZIEL, nicht das Gezeichnete (Review #2070): laedt das
   * Modul einer oeffentlichen Seite nicht, zeichnet renderPage() nur den Fehler
   * in den Inhalt, und die Shell der Sitzung steht weiter. Ob sie steht, sagt
   * `.nav-bottom` - dasselbe Zeichen, an dem renderPage() und navigate() sie
   * erkennen. Steht sie, geht es zur Anmeldung, die sie abraeumt.
   *
   * Woher die Verbindungsanfrage kommt (#4166), sagt die ADRESSE, nicht
   * `currentPath`: der traegt keine Query. Wer die Anfrage gerade verlaesst,
   * dessen Adresse ist schon die naechste, und er bekommt die blosse Anmeldung.
   */
  function toSignIn(): void {
    const standing = allRoutes().find((r) => r.path === state.currentPath);
    if (standing && !standing.requiresAuth && !document.querySelector('.nav-bottom')) return;
    rememberTapLink(location);
    navigate(signInPathFrom(`${location.pathname ?? ''}${location.search}`));
  }

  // Sitzung abgelaufen (api.js feuert das Ereignis vor dem Wurf eines 401).
  // Der Listener steht HIER und nicht in router.ts, damit der Test genau ihn
  // ausloest und nicht eine Nachbildung (test/router-navigate-harness.js).
  window.addEventListener('auth:expired', () => {
    forgetSessionState();
    if (state.isNavigating) {
      // Waehrend einer Navigation nicht sofort: ihr finally holt es nach.
      state._pendingLoginRedirect = true;
    } else {
      toSignIn();
    }
  });

  return navigate;
}
