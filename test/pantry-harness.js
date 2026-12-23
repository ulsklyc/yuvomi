/**
 * Modul: Test-Infrastruktur - die Vorratsseite ohne Browser.
 * Zweck: Die Vorrats-Suiten pruefen Verhalten statt Schreibweise: die echte
 *        `render()` aus public/pages/pantry/index.ts zeichnet in den Baum aus
 *        test/fake-dom.js, auf der Buehne aus test/overview-harness/stage.js
 *        (Globals, Timer, Speicher, matchMedia nach Breite), mit der
 *        Netzschicht und den Modal-Haken des Loaders
 *        (test/test-browser-loader.mjs) und der echten Kuechen-Leiste.
 *
 * GRENZEN: GET /pantry antwortet mit `items`, `products`, `locations` und
 * `categories`, GET /shopping mit `lists`, jeder andere Abruf mit einer leeren
 * Liste; jeder Schreibweg mit `{ data: {} }`. `asked` schreibt jeden Abruf mit
 * (GET als Pfad, sonst `METHODE pfad`), `bodies` die Koerper der Schreibwege.
 * Ein Dialog oeffnet nicht von selbst: `opened` sammelt, was openModal() bekam,
 * `openDialog()` zeichnet den letzten in ein Panel und ruft `onSave`. `undos`
 * sammelt scheduleUndoableDelete, `collapsed` die Elemente, die ausklappen
 * (sofort fertig, oder erst mit dem Promise `collapse`).
 * Layout gibt es nicht (Breite nur fuer matchMedia). Die Schreib-Warteschlange je Charge
 * (Entnahme, Schritte, verlorene Antworten) misst test/pantry-take-harness.js.
 *
 * Ausfuehren: keine eigene Suite - Helfer der Vorrats-Suiten; sie registrieren
 * test/test-browser-loader.mjs selbst.
 */
import { setPermissions, clearPermissions } from '../public/permissions.ts';
import { installGlobals, settle, stage, frozenDate, PlainEvent } from './overview-harness/stage.js';

/** @typedef {import('./fake-dom.js').FakeElement} FakeElement */
/** @typedef {import('./overview-harness/stage.js').StageOptions} StageOptions */

const STAMP = '2026-03-09T09:30:00Z';

/** Zwei Lagerorte, wie GET /pantry sie liefert. */
export const LOCATIONS = [['Kühlschrank', 'refrigerator'], ['Keller', 'warehouse']]
  .map(([name, icon], i) => ({ id: i + 1, name, icon, sort_order: i, created_at: STAMP }));

const CATEGORIES = [['Milchprodukte', 'milk'], ['Sonstiges', 'shopping-basket']]
  .map(([name, icon], i) => ({ id: i + 1, name, icon, sort_order: i, created_at: STAMP }));

/**
 * Eine Charge, wie GET /pantry sie liefert (jede Spalte, gemessen in test/page-golden/pantry.js).
 * @param {Record<string, unknown>} [over]
 */
export const batchRow = (over = {}) => {
  const row = {
    id: 1, name: 'Milch', quantity: 2, unit: 'l', location_id: 1, category: 'Milchprodukte', expires_on: null,
    min_quantity: null, notes: null, created_by: 1, created_at: STAMP, updated_at: STAMP, product_id: 1, ...over,
  };
  const place = LOCATIONS.find((loc) => loc.id === row.location_id);
  return { ...row, location_name: place?.name ?? null, location_icon: place?.icon ?? null };
};

/**
 * Das Produkt ueber den Chargen, wie GET /pantry es liefert.
 * @param {Record<string, unknown>} [over]
 */
export const productRow = (over = {}) => ({
  id: 1, name: 'Milch', unit: 'l', category: 'Milchprodukte', min_quantity: null,
  batch_count: 1, total_quantity: 2, match_count: 0, ...over,
});

/**
 * @typedef {{
 *   modules?: Record<string, 'write' | 'read' | 'none'>,
 *   items?: Record<string, unknown>[],
 *   products?: Record<string, unknown>[],
 *   lists?: Record<string, unknown>[],
 *   search?: string,
 *   now?: string,
 *   collapse?: Promise<void>,
 * } & StageOptions} PantryRenderOptions
 */

/** Der Anfang des Modulzustands, wie das Laden der Seite ihn setzt. @type {Record<string, unknown> | null} */
let pageStart = null;

/**
 * Zeichnet die Vorratsseite mit den Modulrechten `modules`. `restore()` raeumt alles ab.
 * @param {PantryRenderOptions} [options]
 */
export async function renderPantry({
  modules = { pantry: 'write', shopping: 'write', meals: 'write' }, items = [batchRow()], products = [productRow()],
  lists = [{ id: 7, name: 'Wocheneinkauf' }], search = '', now = '2026-10-08T12:00:00', collapse, ...stageOptions
} = {}) {
  /** @type {unknown[][]} */
  const toasts = [];
  const s = stage({
    ...stageOptions,
    globals: { Date: frozenDate(now), ...stageOptions.globals },
    yuvomi: { ...stageOptions.yuvomi, showToast: (/** @type {unknown[]} */ ...args) => { toasts.push(args); } },
  });
  for (const loc of [s.window.location, globalThis.location]) {
    loc.pathname = '/pantry';
    loc.search = search;
    loc.href = `http://localhost/pantry${search}`;
  }
  s.doc.body.insertAdjacentHTML('beforeend', '<main class="app-content" id="main-content"><div class="page-transition"></div></main><div id="bulk-pill-layer"></div>');
  const container = /** @type {FakeElement} */ (s.doc.querySelector('#main-content > div'));
  /** @type {string[]} */
  const asked = [];
  /** @type {Array<[string, string, any]>} */
  const bodies = [];
  const get = async (/** @type {string} */ path) => {
    asked.push(path);
    if (path === '/pantry') return structuredClone({ data: items, products, locations: LOCATIONS, categories: CATEGORIES });
    return { data: path === '/shopping' ? structuredClone(lists) : [] };
  };
  const writer = (/** @type {string} */ method) => async (/** @type {string} */ path, /** @type {unknown} */ body) => {
    asked.push(`${method} ${path}`);
    bodies.push([method, path, body]);
    return { data: {} };
  };
  /** @type {any[]} */
  const opened = [];
  /** @type {any[]} */
  const undos = [];
  /** @type {FakeElement[]} */
  const collapsed = [];
  const kitchenTabs = await import('../public/utils/kitchen-tabs.ts');
  const restoreHooks = installGlobals({
    __apiStub: { get, post: writer('POST'), patch: writer('PATCH'), put: writer('PUT'), delete: writer('DELETE') },
    __openModal: (/** @type {{ content?: string }} */ opts) => {
      opened.push(opts);
      if (opts.content?.includes('class="pantry-location-options"')) {
        s.doc.body.insertAdjacentHTML('beforeend', '<div id="shared-modal-overlay"><div class="modal-panel"></div></div>');
        s.doc.querySelector('#shared-modal-overlay .modal-panel')?.insertAdjacentHTML('beforeend', opts.content);
      }
    },
    __undoStub: (/** @type {unknown} */ opts) => { undos.push(opts); },
    __collapseOutStub: (/** @type {FakeElement} */ el) => { collapsed.push(el); return collapse; },
    __renderKitchenTabsBar: kitchenTabs.renderKitchenTabsBar,
    __mountKitchenSearchTrailing: kitchenTabs.mountKitchenSearchTrailing,
    Event: PlainEvent,
  });
  setPermissions({ admin: false, modules, widgets: {}, capabilities: {} });
  /** @type {any} */
  let door;
  const restore = () => {
    // Was die Seite ueber den Aufbau hinaus haelt, geht mit: eine vorgemerkte
    // Loeschung oder Absicht veraenderte sonst die Liste des naechsten Falls.
    door?.intents.clear();
    door?.pendingDeletes.clear();
    door?.pendingProductDeletes.clear();
    door?.expandedProducts.clear();
    door?.resetLoadOrderForTest();
    door?.setContainerForTest(null);
    if (door && pageStart) Object.assign(door.state, structuredClone(pageStart));
    clearPermissions();
    restoreHooks();
    s.restore();
  };
  try {
    const g = /** @type {any} */ (globalThis);
    g.HTMLElement ??= class {};
    g.customElements ??= { define() {}, get() {} };
    const page = await import('../public/pages/pantry/index.ts');
    door = page.__test;
    pageStart ??= structuredClone(door.state);
    Object.assign(door.state, structuredClone(pageStart));
    await page.render(/** @type {any} */ (container), { user: { id: 1 } });
    await settle(20);
  } catch (err) {
    restore();
    throw err;
  }
  /** Das erste Element, das `selector` trifft, in der Seite oder der Shell (Pflicht). @param {string} selector */
  const at = (selector) => {
    const el = container.querySelector(selector) ?? s.doc.querySelector(selector);
    if (!el) throw new Error(`nicht gezeichnet: ${selector}`);
    return /** @type {FakeElement} */ (el);
  };
  return {
    container, doc: s.doc, asked, bodies, opened, toasts, undos, collapsed, state: door.state, door, at, restore,
    /** Tippt auf das erste Element, das `selector` trifft, und laesst die Seite nachziehen. @param {string} selector */
    async tap(selector) {
      at(selector).click();
      await settle(20);
    },
    /**
     * Wischt waagerecht um `dx` px ueber das Element `selector` (der Finger setzt auf `from` auf, sonst auf ihm selbst);
     * `lift: false` laesst ihn liegen, damit der Versatz der Karte messbar bleibt.
     * @param {string} selector @param {number} dx @param {{ from?: string, lift?: boolean }} [options]
     */
    async swipe(selector, dx, { from = selector, lift = true } = {}) {
      const row = at(selector);
      const target = at(from);
      const touch = (/** @type {string} */ type, /** @type {number} */ x) => row.dispatchEvent(/** @type {any} */ ({
        // Wie der Browser: beim Loslassen liegt der Finger nicht mehr in `touches`.
        type, target, bubbles: false, touches: type === 'touchend' ? [] : [{ clientX: x, clientY: 300 }], preventDefault() {},
      }));
      touch('touchstart', 200);
      touch('touchmove', 200 + dx / 2);
      touch('touchmove', 200 + dx);
      if (lift) {
        touch('touchend', 200 + dx);
        // Die Loeschseite laeuft erst aus (--duration-md, ohne Tokens 200ms) und ruft dann die Aktion.
        await new Promise((resolve) => setTimeout(resolve, 260));
      }
      await settle(20);
    },
    /** Zeichnet den letzten Dialog in ein Panel am Dokument und ruft `onSave(panel)` wie das Modal. */
    openDialog() {
      const config = opened.at(-1);
      if (!config) throw new Error('kein Dialog geoeffnet');
      const content = typeof config.mount === 'function' ? '' : (config.content ?? '');
      s.doc.body.insertAdjacentHTML('beforeend', `<div class="modal-overlay" id="shared-modal-overlay"><div class="modal-panel"><div class="modal-panel__body">${content}</div></div></div>`);
      const panel = /** @type {FakeElement} */ ([...s.doc.querySelectorAll('.modal-panel')].at(-1));
      if (typeof config.mount === 'function') config.mount(panel.querySelector('.modal-panel__body'), { signal: new AbortController().signal });
      config.onSave?.(panel);
      return { panel, config };
    },
  };
}

/**
 * `fn` mit der gezeichneten Seite, danach abgeraeumt.
 * @template T
 * @param {PantryRenderOptions} options
 * @param {(page: Awaited<ReturnType<typeof renderPantry>>) => T | Promise<T>} fn
 * @returns {Promise<T>}
 */
export async function withPantry(options, fn) {
  const page = await renderPantry(options);
  try {
    return await fn(page);
  } finally {
    page.restore();
  }
}
