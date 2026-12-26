/**
 * Modul: Test-Infrastruktur - das Inventar ohne Browser.
 * Zweck: Die Inventar-Suiten pruefen Verhalten statt Schreibweise: die echte
 *        `render()` aus public/pages/inventory/index.ts zeichnet in den Baum
 *        aus test/fake-dom.js, auf der Buehne aus test/overview-harness/stage.js
 *        (Globals, Timer, Speicher, matchMedia nach Breite), mit der
 *        Netzschicht und den Modal-Haken des Loaders (test/test-browser-loader.mjs)
 *        und dem ECHTEN Baustein utils/master-detail.ts. Gemessen wird in der
 *        Suite: was gezeichnet ist, was ein Tipp oeffnet, welche Adresse
 *        entsteht, wann die Liste neu steht.
 *
 * GRENZEN: Das Netz antwortet je Pfad aus `answers` (genauer Pfad zuerst, dann
 * der Pfad ohne Query), sonst mit `{ data: [] }`; ein Schreibweg antwortet mit
 * `{ data: {} }`. Ob die Detailspalte steht, entscheidet `split` (die
 * gerechnete Darstellung von `.split-view__detail`, sonst `block`); `resize()`
 * schaltet sie um und meldet es dem ResizeObserver des Bausteins, wie der
 * Browser beim Ziehen am Fensterrand. `opened` sammelt, was openModal()
 * bekam, `sheets` jedes Blatt (openDetailView). Ein Loeschen bleibt bis
 * `restore()` in seiner Ruecknahmefrist; dort laeuft sie ab. Layout gibt es nicht.
 *
 * Ausfuehren: keine eigene Suite - Helfer der Inventar-Suiten; sie
 * registrieren test/test-browser-loader.mjs selbst.
 */
import { setPermissions, clearPermissions } from '../public/permissions.ts';
import { installGlobals, settle, stage, orCleanUp } from './overview-harness/stage.js';

/** @typedef {import('./fake-dom.js').FakeElement} FakeElement */
/** @typedef {import('./overview-harness/stage.js').StageOptions} StageOptions */

/**
 * Ein Gegenstand, wie GET /inventory/items ihn liefert.
 * @param {Record<string, unknown>} [over]
 */
export const itemRow = (over = {}) => ({
  id: 42, name: 'Fernseher', category: 'electronics', category_name: 'Elektronik', status: 'active', condition: 'good',
  location_id: null, location_path: null, purchase_price: 999, currency: 'EUR', attachments: [], linked_entries: [], tracked_dates: [],
  ...over,
});

/** Drei Gegenstaende in zwei Kategorien; die dritte Kategorie ist leer. */
export const ITEMS = [
  itemRow(),
  itemRow({ id: 8, name: 'Monitor' }),
  itemRow({ id: 7, name: 'Auto', category: 'vehicles', category_name: 'Fahrzeuge' }),
];
export const CATEGORIES = [
  { key: 'electronics', name: 'Elektronik' }, { key: 'vehicles', name: 'Fahrzeuge' }, { key: 'sports', name: 'Sport' },
];

/**
 * @typedef {{
 *   items?: Record<string, unknown>[],
 *   categories?: Record<string, unknown>[],
 *   search?: string,
 *   split?: boolean,
 *   query?: string,
 *   answers?: Record<string, unknown | ((path: string) => unknown)>,
 *   hold?: boolean,
 * } & StageOptions} InventoryRenderOptions
 */

/** Der Modulzustand der Seite (geladen mit der Seite). @type {any} */
let pageState = null;
/** Sein Anfang, wie das Laden des Moduls ihn setzt. @type {Record<string, unknown> | null} */
let pageStart = null;

/**
 * Zeichnet das Inventar mit Schreibrecht unter `/inventory${search}`.
 * `asked` schreibt jeden Abruf mit (GET als Pfad, sonst `METHODE pfad`),
 * `opened` jeden openModal()-Aufruf, `sheets` jedes Blatt. Mit `hold`
 * antwortet das Netz nie: render() bleibt im Ladezustand. `restore()` raeumt
 * alles ab.
 * @param {InventoryRenderOptions} [options]
 */
export async function renderInventory({
  items = ITEMS, categories = CATEGORIES, search = '', split = true, query = '', answers = {}, hold = false, ...stageOptions
} = {}) {
  const mode = { split };
  /** @type {Array<() => void>} */
  const observers = [];
  const s = stage({
    ...stageOptions,
    computed: (el) => (/** @type {any} */ (el)?.classList?.contains?.('split-view__detail') ? { display: mode.split ? 'flex' : 'none' } : {}),
    globals: {
      // Der Baustein meldet den Wechsel der Darstellung ueber seinen ResizeObserver.
      ResizeObserver: class {
        /** @param {() => void} cb */
        constructor(cb) { this.cb = cb; }
        observe() { observers.push(this.cb); }
        unobserve() {}
        disconnect() { const at = observers.indexOf(this.cb); if (at > -1) observers.splice(at, 1); }
      },
      ...stageOptions.globals,
    },
  });
  for (const loc of [s.window.location, globalThis.location]) {
    loc.pathname = '/inventory';
    loc.search = search;
    loc.href = `http://localhost/inventory${search}`;
  }
  s.doc.body.insertAdjacentHTML('beforeend', '<main class="app-content" id="main-content"><div class="page-transition"></div></main>');
  const container = /** @type {FakeElement} */ (s.doc.querySelector('#main-content > div'));
  /** @type {Record<string, unknown | ((path: string) => unknown)>} */
  const all = {
    '/inventory/items': () => ({ data: structuredClone(items) }),
    '/inventory/categories': () => ({ data: structuredClone(categories) }),
    '/inventory/locations': { data: [] },
    '/preferences': { data: { currency: 'EUR' } },
    ...answers,
  };
  /** @param {string} path */
  const answer = (path) => {
    const hit = path in all ? all[path] : all[path.split('?')[0]];
    if (hit === undefined) return /^\/inventory\/items\/\d+\/history$/.test(path) ? { data: { timeline: [] } } : { data: [] };
    return typeof hit === 'function' ? hit(path) : structuredClone(hit);
  };
  /** @type {string[]} */
  const asked = [];
  const never = () => new Promise(() => {});
  /** @param {string} method */
  const writer = (method) => async (/** @type {string} */ path) => { asked.push(`${method} ${path}`); return { data: {} }; };
  const apiStub = {
    get: async (/** @type {string} */ path) => { asked.push(String(path)); return hold ? never() : answer(String(path)); },
    post: writer('POST'), patch: writer('PATCH'), put: writer('PUT'), delete: writer('DELETE'),
  };
  /** @type {any[]} */
  const opened = [];
  /** @type {any[]} */
  const sheets = [];
  /** @type {Array<{ commit: () => Promise<void> }>} */
  const undos = [];
  const restoreHooks = installGlobals({
    __apiStub: apiStub,
    __openModal: (/** @type {unknown} */ opts) => { opened.push(opts); },
    __openDetailView: (/** @type {unknown} */ opts) => { sheets.push(opts); },
    // Loeschen wartet auf das Ende seiner Ruecknahmefrist; beim Abraeumen
    // laeuft sie ab, sonst hielte das Modul den Gegenstand fuer den naechsten
    // Fall als "gerade geloescht" zurueck (pendingItemDeletes).
    __undoStub: (/** @type {{ commit: () => Promise<void> }} */ opts) => { undos.push(opts); },
  });
  const controller = new AbortController();
  const restore = async () => {
    for (const undo of undos.splice(0)) await undo.commit();
    controller.abort();
    if (pageState && pageStart) Object.assign(pageState, structuredClone(pageStart));
    clearPermissions();
    restoreHooks();
    s.restore();
  };
  const { page, rendering } = await orCleanUp(restore, async () => {
    setPermissions({ admin: false, modules: { inventory: 'write', budget: 'write' }, widgets: {}, capabilities: {} });
    const page = await import('../public/pages/inventory/index.ts');
    pageState = page.__test.state;
    pageStart ??= structuredClone(pageState);
    Object.assign(pageState, structuredClone(pageStart), { query });
    const rendering = page.render(/** @type {any} */ (container), { signal: controller.signal });
    await settle(40);
    return { page, rendering };
  });
  return {
    container, doc: s.doc, asked, opened, sheets, stage: s, state: pageState, rendering, inventory: page.__test,
    /**
     * Tippt auf das erste Element, das `selector` in der Seite trifft (Pflicht), und laesst die Seite nachziehen.
     * @param {string} selector
     */
    async tap(selector) {
      const el = container.querySelector(selector) ?? s.doc.querySelector(selector);
      if (!el) throw new Error(`nichts zum Tippen: ${selector}`);
      el.click();
      await settle(20);
      return /** @type {FakeElement} */ (el);
    },
    /**
     * Schaltet die Detailspalte (breit/schmal) und meldet es wie der Browser.
     * @param {boolean} wide
     */
    async resize(wide) {
      mode.split = wide;
      for (const cb of [...observers]) cb();
      await settle(20);
    },
    restore,
  };
}

/**
 * `fn` mit der gezeichneten Seite, danach abgeraeumt.
 * @template T
 * @param {InventoryRenderOptions} options
 * @param {(page: Awaited<ReturnType<typeof renderInventory>>) => T | Promise<T>} fn
 * @returns {Promise<T>}
 */
export async function withInventory(options, fn) {
  const page = await renderInventory(options);
  try {
    return await fn(page);
  } finally {
    await page.restore();
  }
}

export { settle };
