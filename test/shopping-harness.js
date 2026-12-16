/**
 * Modul: Test-Infrastruktur - die Einkaufsseite ohne Browser.
 * Zweck: Die Einkauf-Suiten pruefen Verhalten statt Schreibweise: die echte
 *        `render()` aus public/pages/shopping/index.ts zeichnet in den Baum aus
 *        test/fake-dom.js, auf der Buehne aus test/overview-harness/stage.js
 *        (Globals, Timer, Speicher, matchMedia nach Breite), mit der
 *        Netzschicht und den Modal-Haken des Loaders
 *        (test/test-browser-loader.mjs). Gemessen wird in der Suite: was
 *        gezeichnet ist, was ein Tipp schickt, was ein Dialog zeigt, was die
 *        Kaskade (test/css-cascade.js) am gezeichneten Element ausrechnet.
 *
 * GRENZEN: Das Netz antwortet je Pfad aus `answers` (genauer Pfad zuerst, dann
 * der Pfad ohne Query), sonst mit `{ data: [] }`; `/shopping` antwortet mit
 * `lists`, `/shopping/<id>/items` mit `items` (alle Spalten wie gemessen,
 * test/page-golden/shopping.js). Ein Schreibweg (POST, PATCH, PUT, DELETE)
 * antwortet ueber `write(method, path, body)`, sonst mit `{ data: {} }`.
 * `asked` schreibt jeden Abruf mit (GET als Pfad, sonst `METHODE pfad`),
 * `bodies` die Koerper der Schreibwege. Ein Dialog oeffnet nicht von selbst:
 * `trailing` sammelt, was die Seite in die Zone der Kuechen-Leiste legt, `opened`, was openModal() bekam, `openDialog()` zeichnet den
 * letzten in ein Panel und ruft `onSave`. `toasts` sammelt showToast,
 * `undos` scheduleUndoableDelete, `confirms` die Rueckfragen (Antwort
 * `confirm`). Layout gibt es nicht (Breite nur fuer matchMedia).
 *
 * Ausfuehren: keine eigene Suite - Helfer der Einkauf-Suiten; sie
 * registrieren test/test-browser-loader.mjs selbst.
 */
import { setPermissions, clearPermissions } from '../public/permissions.js';
import { installGlobals, settle, stage } from './overview-harness/stage.js';

/** @typedef {import('./fake-dom.js').FakeElement} FakeElement */
/** @typedef {import('./overview-harness/stage.js').StageOptions} StageOptions */

const STAMP = '2026-03-09T09:30:00Z';

/**
 * Eine Liste, wie GET /shopping sie liefert.
 * @param {Record<string, unknown>} [over]
 */
export const listRow = (over = {}) => ({
  id: 1, name: 'Wocheneinkauf', created_by: 1, created_at: STAMP, updated_at: STAMP,
  item_total: 0, item_checked: 0, accepts_new_items: 1, ...over,
});

/**
 * Ein Artikel, wie GET /shopping/:id/items ihn liefert (jede Spalte, gemessen).
 * @param {Record<string, unknown>} [over]
 */
export const itemRow = (over = {}) => ({
  id: 1, list_id: 1, name: 'Milch', quantity: null, category: 'Sonstiges', is_checked: 0, added_from_meal: null,
  created_at: STAMP, updated_at: STAMP, external_uid: null, external_source: 'local',
  external_account_id: null, notes: null, url: null, external_object_url: null, outbound_dirty: 0,
  outbound_attempts: 0, sort_order: 0, price_cents: null, estimated_price_cents: null, store_id: null, outbound_move: 0,
  outbound_move_attempts: 0, outbound_move_since: null, outbound_move_by: null, seen_on_server: 0,
  tags: [], ...over,
});

/** Die Kategorien, wie der Server sie liefert (die Vorgaben des Seeds). */
export const CATEGORIES = [
  ['Obst & Gemüse', 'apple'], ['Backwaren', 'wheat'], ['Milchprodukte', 'milk'], ['Fleisch & Fisch', 'beef'],
  ['Tiefkühl', 'snowflake'], ['Getränke', 'cup-soda'], ['Haushalt', 'spray-can'], ['Drogerie', 'pill'],
  ['Sonstiges', 'shopping-basket'],
].map(([name, icon], i) => ({ id: i + 1, name, icon, sort_order: i, created_at: STAMP }));

/**
 * @typedef {{
 *   access?: 'write' | 'read',
 *   lists?: Record<string, unknown>[],
 *   items?: Record<string, unknown>[],
 *   answers?: Record<string, unknown | ((path: string) => unknown)>,
 *   write?: (method: string, path: string, body?: unknown) => unknown,
 *   confirm?: boolean,
 *   user?: Record<string, unknown>,
 *   search?: string,
 *   now?: string,
 * } & StageOptions} ShoppingRenderOptions
 */

/** Der Modulzustand der Seite (geladen mit der Seite). @type {any} */
let pageState = null;
/** Sein Anfang, wie das Laden des Moduls ihn setzt. @type {Record<string, unknown> | null} */
let pageStart = null;

/**
 * Zeichnet die Einkaufsseite mit Modulrecht `access` (Kueche: shopping, meals, pantry).
 * `restore()` raeumt alles ab.
 * @param {ShoppingRenderOptions} [options]
 */
export async function renderShopping({
  access = 'write', lists = [listRow()], items = [itemRow()], answers = {}, write = () => ({ data: {} }),
  confirm = true, user = { id: 1, role: 'admin' }, search = '', now = '2026-10-08T12:00:00', ...stageOptions
} = {}) {
  /** @type {unknown[][]} */
  const toasts = [];
  const s = stage({
    ...stageOptions,
    globals: { Date: frozenDate(now), ...stageOptions.globals },
    yuvomi: { ...stageOptions.yuvomi, showToast: (/** @type {unknown[]} */ ...args) => { toasts.push(args); } },
  });
  for (const loc of [s.window.location, globalThis.location]) {
    loc.pathname = '/shopping';
    loc.search = search;
    loc.href = `http://localhost/shopping${search}`;
  }
  s.doc.body.insertAdjacentHTML('beforeend', '<main class="app-content" id="main-content"><div class="page-transition"></div></main><div id="bulk-pill-layer"></div>');
  const container = /** @type {FakeElement} */ (s.doc.querySelector('#main-content > div'));
  /** @type {Record<string, unknown | ((path: string) => unknown)>} */
  const all = {
    '/shopping': () => ({ data: structuredClone(lists) }),
    '/shopping/categories': { data: CATEGORIES },
    '/shopping/stores': { data: [] },
    '/shopping/versions': { data: [] },
    '/preferences': { data: {} },
    ...answers,
  };
  /** @param {string} path */
  const answer = (path) => {
    const bare = path.split('?')[0];
    if (!(path in all) && !(bare in all)) {
      const m = /^\/shopping\/(\d+)\/items$/.exec(bare);
      if (m) {
        const id = Number(m[1]);
        const list = lists.find((l) => l.id === id) ?? null;
        return { data: structuredClone(items.filter((i) => (i.list_id ?? 1) === id)), list, categories: CATEGORIES, version: 1 };
      }
      return { data: [] };
    }
    const hit = path in all ? all[path] : all[bare];
    return typeof hit === 'function' ? hit(path) : structuredClone(hit);
  };
  /** @type {string[]} */
  const asked = [];
  /** @type {Array<[string, string, unknown]>} */
  const bodies = [];
  let inflight = 0;
  let lastAsk = performance.now();
  /** @template T @param {() => T | Promise<T>} fn @returns {Promise<T>} */
  const track = async (fn) => {
    inflight += 1;
    lastAsk = performance.now();
    try { return await fn(); } finally { inflight -= 1; lastAsk = performance.now(); }
  };
  /** @param {string} method */
  const writer = (method) => (/** @type {string} */ path, /** @type {unknown} */ body) => track(() => {
    asked.push(`${method} ${path}`);
    bodies.push([method, String(path), body]);
    return write(method, String(path), body);
  });
  const apiStub = {
    get: (/** @type {string} */ path) => track(() => { asked.push(String(path)); return answer(String(path)); }),
    getWithSource: (/** @type {string} */ path) => track(() => {
      asked.push(String(path));
      return { data: answer(String(path)), fromCache: false };
    }),
    post: writer('POST'), patch: writer('PATCH'), put: writer('PUT'), delete: writer('DELETE'),
  };
  /** @type {any[]} */
  const opened = [];
  /** @type {any[]} */
  const undos = [];
  /** @type {string[]} */
  const confirms = [];
  /** @type {unknown[]} */
  const trailing = [];
  const kitchenTabs = await import('../public/utils/kitchen-tabs.js');
  const restoreHooks = installGlobals({
    __apiStub: apiStub,
    __openModal: (/** @type {unknown} */ opts) => { opened.push(opts); },
    __confirmModal: async (/** @type {string} */ question) => { confirms.push(question); return confirm; },
    __undoStub: (/** @type {unknown} */ opts) => { undos.push(opts); },
    __renderKitchenTabsBar: kitchenTabs.renderKitchenTabsBar,
    __setKitchenTabsTrailing: (/** @type {unknown} */ content) => { trailing.push(content); kitchenTabs.setKitchenTabsTrailing(/** @type {any} */ (content)); },
    Event: PlainEvent,
  });
  setPermissions({ admin: false, modules: { shopping: access, meals: access, pantry: access }, widgets: {}, capabilities: {} });
  /** @type {any} */
  let page;
  const route = new AbortController();
  const undo = () => {
    route.abort();
    // Was die Seite ueber den Aufbau hinaus haelt (offene Loeschungen,
    // Absichten, Ladeordnung, Sammel-Pille), geht mit: ein vorgemerktes
    // Loeschen blendete die Zeile im naechsten Fall sonst aus.
    const shop = page?.__test;
    shop?.abortLiveUpdatesForTest?.();
    shop?.intents?.clear?.();
    shop?.pendingRemovals?.clear?.();
    shop?.resetLoadOrderForTest?.();
    shop?.resetPillMachine?.();
    shop?.resetPlacementHold?.();
    if (pageState && pageStart) Object.assign(pageState, structuredClone(pageStart));
    clearPermissions();
    restoreHooks();
    s.restore();
  };
  try {
    const g = /** @type {any} */ (globalThis);
    g.HTMLElement ??= class {};
    g.customElements ??= { define() {}, get() {} };
    page = await import('../public/pages/shopping/index.ts');
    pageState = page.__test.state;
    pageStart ??= structuredClone(pageState);
    Object.assign(pageState, structuredClone(pageStart));
    await page.render(/** @type {any} */ (container), { user, signal: route.signal });
    await rowsDrawn(container);
  } catch (err) {
    undo();
    throw err;
  }
  return {
    container, doc: s.doc, asked, bodies, opened, toasts, undos, confirms, trailing, stage: s, state: pageState, shop: page.__test,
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
     * Haengt die aufgeschobenen Eintraege eines Popover-Menues ein, wie es das Oeffnen tut
     * (expandPopoverMenu in utils/popover-menu.js), und gibt das Panel zurueck.
     * @param {string} id die id des Panels
     */
    menu(id) {
      const panel = /** @type {FakeElement} */ (container.querySelector(`#${id}`));
      if (!panel) throw new Error(`kein Menue #${id}`);
      const tpl = /** @type {any} */ (panel.querySelector('template[data-popover-entries]'));
      if (tpl) tpl.replaceWith(tpl.content);
      return panel;
    },
    /** Zeichnet den letzten Dialog in ein Panel am Dokument, laesst `prepare(panel)` nachruesten (etwa `configure` an einem Custom Element, das die Buehne nicht kennt) und ruft `onSave(panel)` wie das Modal. */
    async openDialog(prepare = (/** @type {FakeElement} */ _panel) => {}) {
      const config = opened.at(-1);
      if (!config) throw new Error('kein Dialog geoeffnet');
      const content = typeof config.mount === 'function' ? '' : (config.content ?? '');
      s.doc.body.insertAdjacentHTML('beforeend', `<div class="modal-overlay" id="shared-modal-overlay"><div class="modal-panel"><div class="modal-panel__body">${content}</div></div></div>`);
      const panel = /** @type {FakeElement} */ ([...s.doc.querySelectorAll('.modal-panel')].at(-1));
      if (typeof config.mount === 'function') config.mount(panel.querySelector('.modal-panel__body'), { signal: new AbortController().signal });
      prepare(panel);
      await config.onSave?.(panel);
      await settle(20);
      return { panel, config };
    },
    /** Wartet, bis die Seite 150 ms lang nichts gefragt hat und kein Abruf mehr laeuft (hoechstens 3 s). */
    async quiet() {
      const until = performance.now() + 3000;
      while (performance.now() < until) {
        await settle(10);
        if (inflight === 0 && performance.now() - lastAsk > 150) return;
        await new Promise((resolve) => { setTimeout(resolve, 25); });
      }
      throw new Error('die Seite kommt nicht zur Ruhe');
    },
    restore: undo,
  };
}

/**
 * Wartet, bis die Liste ihre Zeilen gezeichnet hat (`.row-pending` weg, hoechstens 2 s).
 * @param {FakeElement} container
 */
export async function rowsDrawn(container) {
  const until = performance.now() + 2000;
  for (;;) {
    await settle(10);
    if (!container.querySelector('.row-pending')) return;
    if (performance.now() > until) throw new Error('die Liste zeichnet ihre Zeilen nicht');
    await new Promise((resolve) => { setTimeout(resolve, 10); });
  }
}

/** Ein Ereignis als schlichtes Objekt: `type` und die Angaben aus `init`. */
class PlainEvent {
  /** @param {string} type @param {Record<string, unknown>} [init] */
  constructor(type, init = {}) {
    this.type = type;
    Object.assign(this, init);
  }
}

/**
 * Eine Uhr, die auf `now` steht (Ortszeit).
 * @param {string} now
 * @returns {DateConstructor}
 */
function frozenDate(now) {
  const RealDate = Date;
  const at = new RealDate(now).getTime();
  class FrozenDate extends RealDate {
    /** @param {any[]} args */
    constructor(...args) {
      if (args.length) super(.../** @type {[any]} */ (args));
      else super(at);
    }
    static now() { return at; }
  }
  return /** @type {DateConstructor} */ (/** @type {unknown} */ (FrozenDate));
}

/**
 * `fn` mit der gezeichneten Seite, danach abgeraeumt.
 * @template T
 * @param {ShoppingRenderOptions} options
 * @param {(page: Awaited<ReturnType<typeof renderShopping>>) => T | Promise<T>} fn
 * @returns {Promise<T>}
 */
export async function withShopping(options, fn) {
  const page = await renderShopping(options);
  try {
    const result = await fn(page);
    await page.quiet();
    return result;
  } finally {
    page.restore();
  }
}

export { settle };
