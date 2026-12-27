/**
 * Modul: Test-Infrastruktur - die Uebersicht als laufendes Programm.
 * Zweck: Zwei Treiber, nicht mehr: `renderOverview()` faehrt die echte
 *        `render()` aus public/pages/dashboard/index.ts auf der Buehne
 *        (test/overview-harness/stage.js), `overviewSession()` haengt einzelne
 *        Schritte aus pages/dashboard/session/*.ts (install*) an ein
 *        Sitzungsobjekt, ohne render(). Beide zeichnen in den Baum aus
 *        test/fake-dom.js; gemessen wird, was die Seite TUT - welche Karte am
 *        ersten Bild steht, was sie abruft, was ein Klick an einem Knopf aus
 *        ihrem Markup ausloest -, nicht, wie der Aufbau geschrieben ist.
 *
 * WARUM ZWEI: render() laedt, zeichnet und verdrahtet alles; ein Fall, der nur
 * den Neuaufbau, die stille Nachfrage oder eine Geste meint, baut sich mit
 * `overviewSession()` genau die Sitzung, die er braucht, und ersetzt danach
 * am Objekt, was er beobachten will (ein Schritt ist ein Feld wie jedes andere).
 *
 * GRENZEN: Jede Zeichnung beginnt kalt - der gemerkte Stand einer frueheren
 * (`__test.setOverviewMemo`) wird vorher und nachher geloescht, ausser der
 * Fall reicht ihn mit `memo`. Layout gibt es nicht (siehe fake-dom.js).
 *
 * Ausfuehren: keine eigene Suite - Teil von test/overview-harness/.
 */
import { FakeDocument, parseHtml } from '../fake-dom.js';
import { apiStub, hooks, installGlobals, settle, stage } from './stage.js';

/** @typedef {import('../fake-dom.js').FakeElement} FakeElement */
/** @typedef {import('../../public/pages/dashboard/session/types.ts').SessionUser} SessionUser */
/** @typedef {import('./stage.js').StageOptions} StageOptions */

/**
 * @typedef {{
 *   user?: SessionUser | Record<string, unknown> | null,
 *   dashboard?: Record<string, unknown> | ((path: string) => unknown),
 *   prefs?: Record<string, unknown>,
 *   answers?: Record<string, unknown>,
 *   memo?: Record<string, unknown> | null,
 *   hold?: boolean, wall?: boolean,
 *   openDialog?: (() => unknown) | null,
 *   before?: (() => void | Promise<void>) | null,
 * } & StageOptions} OverviewOptions
 */

/**
 * Die Uebersicht ueber render() zeichnen. Die Antwort von /dashboard ist
 * `dashboard` (oder `dashboard(path)`), /preferences liefert `prefs`, jeder
 * Pfad in `answers` seine Antwort. Mit `hold` bleibt /dashboard zurueck, bis
 * `loaded()` sie freigibt - so ist das erste Bild (vor den Daten) messbar.
 * `memo` ist ein gemerkter Stand (die Daten), mit dem die Seite beginnt.
 * Ohne `local` gilt der Rundgang als gesehen.
 * @param {OverviewOptions} [options]
 */
export async function renderOverview({ user = null, dashboard = {}, prefs = {}, answers = {}, memo = null, hold = false, wall = false, openDialog = null, before = null, local = [['yuvomi-onboarded', '1']], ...stageOptions } = {}) {
  const s = stage({ local, ...stageOptions });
  const { doc } = s;
  if (wall) doc.documentElement.setAttribute('data-wall-mode', '');
  doc.body.insertAdjacentHTML('beforeend', '<div id="route-announcer" aria-live="polite"></div><div id="toast-container-polite"></div>'
    + '<div class="page-fab-group"><button id="fab-main" class="page-fab"></button></div><main class="app-content" id="main-content"><div></div></main>');
  const container = /** @type {FakeElement} */ (doc.querySelector('#main-content > div'));
  if (openDialog) {
    const query = doc.querySelector.bind(doc);
    doc.querySelector = (sel) => (sel.includes('dialog[open]') ? /** @type {any} */ (openDialog()) : query(sel));
  }
  /** @type {() => void} */
  let release = () => {};
  const held = hold ? new Promise((resolve) => { release = () => resolve(undefined); }) : null;
  const api = apiStub({
    get: async (path) => {
      if (path.startsWith('/dashboard')) {
        await held;
        return typeof dashboard === 'function' ? dashboard(path) : structuredClone(dashboard);
      }
      if (path in answers) return answers[path];
      return path === '/preferences' ? { data: prefs } : { data: null };
    },
  });
  /** @type {Array<[string, unknown]>} */
  const swaps = [];
  const restoreHooks = installGlobals({
    __apiStub: api.stub,
    __motionStub: (/** @type {string} */ name, /** @type {unknown} */ _host, /** @type {{ direction?: number }} */ opts) => swaps.push([name, opts?.direction]),
  });
  const { render, __test } = await import('../../public/pages/dashboard/index.ts');
  const { todayKey } = await import('../../public/shared/date.ts');
  __test.setOverviewMemo(memo ? /** @type {any} */ ({
    key: __test.overviewMemoKey(/** @type {any} */ (user)), at: new Date(), day: todayKey(), data: structuredClone(memo), weatherRes: { data: null }, prefs, lastLoadedAt: new Date(),
  }) : null);
  const route = new AbortController();
  const restore = () => {
    route.abort();
    __test.setOverviewMemo(null);
    restoreHooks();
    s.restore();
  };
  /** @type {Promise<void>} */
  let done;
  try {
    await before?.();
    done = render(/** @type {HTMLElement} */ (/** @type {unknown} */ (container)), { user: /** @type {any} */ (user), signal: route.signal });
    if (hold) await new Promise((resolve) => setImmediate(resolve));
    else { await done; await settle(); }
  } catch (err) {
    restore();
    throw err;
  }
  /** @returns {FakeElement | null} */
  const tour = () => doc.querySelector('.onboarding-overlay');
  /** @returns {FakeElement[]} */
  const buttons = () => tour()?.querySelector('.onboarding-actions')?.children ?? [];
  const labels = () => buttons().map((b) => b.textContent);
  return {
    doc, window: s.window, container, swaps, settle,
    /** Was die Seite abgerufen hat: ein GET als Pfad, sonst `METHODE pfad`. */
    asked: api.asked,
    localStore: s.localStore, sessionStore: s.sessionStore,
    get shell() { return /** @type {FakeElement} */ (container.querySelector('#dashboard-shell')); },
    get fab() { return /** @type {FakeElement} */ (doc.getElementById('fab-main')); },
    get announcer() { return /** @type {FakeElement} */ (doc.getElementById('route-announcer')); },
    /** Das Markup der Seite, wie es jetzt im Baum steht. */
    html: () => container.innerHTML,
    /** @param {string} id */
    byId: (id) => doc.getElementById(id),
    /** Alle Elemente mit diesem Attribut. @param {string} attr */
    all: (attr) => doc.querySelectorAll(`[${attr}]`),
    /** Ein Klick am Element mit dieser Id, wie der Nutzer: er steigt auf, jeder Handler laeuft. @param {string} id */
    async click(id) {
      const node = doc.getElementById(id);
      if (!node) throw new Error(`kein #${id} im Markup`);
      node.dispatchEvent({ type: 'click', detail: 1, button: 0 });
      await Promise.all(node.lastDispatch ?? []);
      await settle();
    },
    /** Eine Taste am Dokument, wie der Browser sie zustellt. @param {string} key */
    async key(key) {
      const event = { type: 'keydown', key, defaultPrevented: false };
      doc.dispatchEvent(event);
      await Promise.all(doc.documentElement.lastDispatch ?? []);
      await settle();
      return event;
    },
    /** Ein Ereignis am Dokument (etwa `visibilitychange`). @param {string} type */
    fire: (type) => doc.dispatchEvent({ type }),
    /** Der Rundgang (`.onboarding-overlay`), seine Knoepfe und ein Druck darauf. */
    tour, labels,
    /** @param {string} label */
    press(label) {
      const button = buttons().find((b) => b.textContent === label);
      if (!button) throw new Error(`Knopf ${label} fehlt, da sind: ${labels()}`);
      button.click();
    },
    async waitForTour() {
      for (let i = 0; i < 60 && !tour(); i += 1) await new Promise((r) => setTimeout(r, 10));
      if (!tour()) throw new Error('der Rundgang ging nicht auf');
    },
    /** Gibt die zurueckgehaltene Antwort von /dashboard frei und wartet den Aufbau ab. */
    loaded: async () => { release(); await done; await settle(); },
    /** Die Seite wird verlassen: ihr Signal faellt, Buehne und gemerkter Stand bleiben. */
    leave: () => route.abort(),
    restore,
  };
}

/** @typedef {Awaited<ReturnType<typeof renderOverview>>} OverviewPage */

/**
 * Zeichnet die Uebersicht, gibt sie `fn` und raeumt danach auf, auch die Modal-Antworten.
 * @param {OverviewOptions} options
 * @param {(page: OverviewPage) => Promise<void> | void} fn
 */
export async function withOverview(options, fn) {
  const page = await renderOverview(options);
  try {
    await fn(page);
  } finally {
    page.restore();
    delete hooks.__confirmModal;
    delete hooks.__openModal;
  }
}

export const SESSION_STEPS = {
  slices: async () => (await import('../../public/pages/dashboard/session/slices.ts')).installSlices,
  draw: async () => (await import('../../public/pages/dashboard/session/draw.ts')).installDraw,
  grid: async () => (await import('../../public/pages/dashboard/session/grid.ts')).installGrid,
  customize: async () => (await import('../../public/pages/dashboard/session/customize.ts')).installCustomize,
  refresh: async () => (await import('../../public/pages/dashboard/session/refresh.ts')).installRefresh,
  config: async () => (await import('../../public/pages/dashboard/session/config.ts')).installConfig,
};

/**
 * Eine Sitzung aus den echten Schritten (session/*.ts), ohne render(). Die
 * Flaeche (`#dashboard-shell`) steht im Dokument der Buehne (sonst in einem
 * eigenen) unter `main.app-content`; jedes Schreiben hinein steht als 'draw'
 * in `log`. `grid` ersetzt das Raster, das die Schritte unter
 * `#dashboard-widget-grid` suchen (eine Attrappe des Falls); `fields`
 * ueberschreiben das Sitzungsobjekt.
 * @param {{ grid?: any, steps?: Array<keyof typeof SESSION_STEPS>, [field: string]: any }} [options]
 */
export async function overviewSession({ grid = null, steps = ['slices', 'draw', 'grid', 'customize', 'refresh'], ...fields } = {}) {
  const doc = globalThis.document instanceof FakeDocument ? globalThis.document : new FakeDocument();
  /** @type {any[]} */
  const log = [];
  const scroller = doc.createElement('main');
  scroller.className = 'app-content';
  doc.body.appendChild(scroller);
  const container = scroller.appendChild(doc.createElement('div'));
  const shell = container.appendChild(doc.createElement('div'));
  shell.id = 'dashboard-shell';
  const write = shell.insertAdjacentHTML.bind(shell);
  shell.insertAdjacentHTML = (where, markup) => { write(where, markup); log.push('draw'); };
  // Ein Template kommt als Fragment (utils/lit-draw.ts, draw()).
  const replace = shell.replaceChildren.bind(shell);
  shell.replaceChildren = (...nodes) => { replace(...nodes); if (nodes.length) log.push('draw'); };
  if (grid) {
    for (const node of [shell, container]) {
      const query = node.querySelector.bind(node);
      node.querySelector = (sel) => (sel === '#dashboard-widget-grid' ? grid : query(sel));
    }
  }
  const controller = new AbortController();
  /** @type {any} */
  const ses = {
    container, user: { id: 1, role: 'admin', display_name: 'Anna' }, routeSignal: null, controller, signal: controller.signal,
    wallMode: false, loadFailed: false, isCustomizing: false, data: {}, weather: null, currency: 'EUR', visibleMealTypes: [],
    glanceVisible: false, widgetConfig: [], savedWidgetConfig: [], phoneWidgetConfig: null, desktopWidgetConfig: null,
    followsDefault: true, followsPhoneDefault: true, canPublish: false, drawnTiles: [], drawnBodies: new Map(), drawnCockpit: '',
    drawnVisibility: '', renderedCustomizing: null, focusAfterRebuild: null, quietScrollTop: null, pendingHint: 0, editWiring: null,
    rowFillObserver: null, tileSizeObserver: null, headSizeObserver: null, gridHintObserver: null, refreshInFlight: null, refreshAgain: false,
    disposeNoteCategories: () => {}, disposeFastingClock: () => {}, syncLeaveGuard: () => {}, rerender: async () => {},
    refreshAfterSheet: async () => {}, overviewRequest: (/** @type {string} */ q) => `/dashboard${q}`, markLoaded() {}, rememberOverview() {},
    ...fields,
  };
  for (const step of steps) (await SESSION_STEPS[step]())(ses);
  // Flaeche und Container als `any`: ein Fall ersetzt an ihnen, was er beobachten will.
  return { ses, log, doc, shell: /** @type {any} */ (shell), container: /** @type {any} */ (container), scroller, html: () => shell.innerHTML, abort: () => controller.abort() };
}

/**
 * Markup in der Seite der Uebersicht (`.dashboard` > Raster), als Baum fuer die Kaskade.
 * @param {string} inner
 */
export function overviewMarkup(inner) {
  return parseHtml(`<div class="dashboard"><div class="dashboard__grid" id="dashboard-widget-grid">${inner}</div></div>`);
}
