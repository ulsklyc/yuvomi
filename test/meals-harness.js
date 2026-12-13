/**
 * Modul: Test-Infrastruktur - der Essensplan ohne Browser.
 * Zweck: Die Mahlzeiten-Suiten pruefen Verhalten statt Schreibweise: die echte
 *        `render()` aus public/pages/meals/index.ts zeichnet in den Baum aus
 *        test/fake-dom.js, auf der Buehne aus test/overview-harness/stage.js
 *        (Globals, Timer, Speicher, matchMedia nach Breite), mit der
 *        Netzschicht und den Modal-Haken des Loaders
 *        (test/test-browser-loader.mjs). Gemessen wird in der Suite: was
 *        gezeichnet ist, in welcher Reihenfolge die Seite fragt, was ein Tipp
 *        oeffnet, was die Kaskade (test/css-cascade.js) am gezeichneten
 *        Element ausrechnet.
 *
 * GRENZEN: Das Netz antwortet je Pfad aus `answers` (genauer Pfad zuerst, dann
 * der Pfad ohne Query), sonst mit einer leeren Liste; `/meals?week=` antwortet
 * mit `meals`. `onFirstRequest(container)` laeuft beim ERSTEN Abruf der Seite,
 * also an ihrem ersten await - was dort steht, steht vor dem ersten Laden.
 * Ein Dialog oeffnet nicht von selbst: `opened` sammelt, was openModal()
 * bekam, `openDialog()` zeichnet ihn in ein Panel und ruft `onSave`.
 * Layout gibt es nicht (Breite nur fuer matchMedia).
 *
 * Ausfuehren: keine eigene Suite - Helfer der Mahlzeiten-Suiten; sie
 * registrieren test/test-browser-loader.mjs selbst.
 */
import { setPermissions, clearPermissions } from '../public/permissions.js';
import { apiStub, installGlobals, settle, stage } from './overview-harness/stage.js';

/** @typedef {import('./fake-dom.js').FakeElement} FakeElement */
/** @typedef {import('./overview-harness/stage.js').StageOptions} StageOptions */

/**
 * Eine Mahlzeit, wie /meals?week= sie liefert.
 * @param {Record<string, unknown>} [over]
 */
export const mealRow = (over = {}) => ({
  id: 1, title: 'Linsensuppe', date: '2026-10-07', meal_type: 'lunch', recipe_id: null, recipe_url: null, notes: null,
  recurrence_template_id: null, recurrence_end_date: null, cook_user_id: null, cook_name: null, cook_color: null,
  ingredients: [], ...over,
});

/**
 * @typedef {{
 *   access?: 'write' | 'read',
 *   now?: string,
 *   weekStart?: string,
 *   meals?: Record<string, unknown>[],
 *   recipes?: Record<string, unknown>[],
 *   answers?: Record<string, unknown | ((path: string) => unknown)>,
 *   onFirstRequest?: (container: FakeElement, path: string) => void,
 * } & StageOptions} MealsRenderOptions
 */

/** Der Modulzustand der Seite (geladen mit der Seite). @type {any} */
let pageState = null;
/** Sein Anfang, wie das Laden des Moduls ihn setzt. @type {Record<string, unknown> | null} */
let pageStart = null;

/**
 * Zeichnet den Essensplan mit Modulrecht `access` (Kueche: meals, shopping, pantry).
 * `asked` schreibt jeden Abruf mit (GET als Pfad, sonst `METHODE pfad`),
 * `opened` jeden openModal()-Aufruf. `restore()` raeumt alles ab.
 * @param {MealsRenderOptions} [options]
 */
export async function renderMeals({
  access = 'write', now = '2026-10-08T12:00:00', weekStart = 'monday', meals = [], recipes = [], answers = {},
  onFirstRequest, ...stageOptions
} = {}) {
  const s = stage({ ...stageOptions, globals: { Date: frozenDate(now), ...stageOptions.globals } });
  for (const loc of [s.window.location, globalThis.location]) {
    loc.pathname = '/meals';
    loc.search = '';
    loc.href = 'http://localhost/meals';
  }
  s.doc.body.insertAdjacentHTML('beforeend', '<main class="app-content" id="main-content"><div></div></main>');
  const container = /** @type {FakeElement} */ (s.doc.querySelector('#main-content > div'));
  /** @type {Record<string, unknown | ((path: string) => unknown)>} */
  const all = {
    '/preferences': { data: { week_start: weekStart } },
    '/meals': (/** @type {string} */ path) => {
      const week = new URLSearchParams(path.split('?')[1]).get('week');
      return { data: structuredClone(meals), weekStart: week };
    },
    '/recipes': { data: recipes },
    ...answers,
  };
  let first = true;
  /** @param {string} path */
  const answer = (path) => {
    if (first) {
      first = false;
      onFirstRequest?.(container, path);
    }
    const hit = path in all ? all[path] : all[path.split('?')[0]];
    if (hit === undefined) return { data: [] };
    return typeof hit === 'function' ? hit(path) : structuredClone(hit);
  };
  const api = apiStub({ get: async (path) => answer(path), post: async () => ({ data: {} }), put: async () => ({ data: {} }) });
  // Die ECHTE Kuechen-Leiste (relativ geladen, am Stub des Loaders vorbei): sie setzt `.has-kitchen-tabs`.
  const kitchenTabs = await import('../public/utils/kitchen-tabs.js');
  /** @type {any[]} */
  const opened = [];
  const restoreHooks = installGlobals({
    __apiStub: api.stub,
    __openModal: (/** @type {unknown} */ opts) => { opened.push(opts); },
    __renderKitchenTabsBar: kitchenTabs.renderKitchenTabsBar,
    // `new Event(...)` der Seite (Chip-Auswahl): ein schlichtes Objekt, wie fake-dom.js es fuehrt -
    // das Event von Node traegt `target` nur als Getter.
    Event: PlainEvent,
  });
  setPermissions({ admin: false, modules: { meals: access, shopping: access, pantry: access }, widgets: {}, capabilities: {} });
  const { render } = await import('../public/pages/meals/index.ts');
  pageState = (await import('../public/pages/meals/state.ts')).state;
  pageStart ??= structuredClone(pageState);
  await render(/** @type {any} */ (container), { user: /** @type {any} */ ({ id: 1, role: 'admin' }) });
  await settle(40);
  return {
    container, doc: s.doc, asked: api.asked, opened, stage: s, state: pageState,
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
     * Zeichnet den letzten Dialog in ein Panel am Dokument und ruft `onSave(panel)` wie das Modal.
     */
    openDialog() {
      const config = opened.at(-1);
      if (!config) throw new Error('kein Dialog geoeffnet');
      const content = typeof config.mount === 'function' ? '' : config.content;
      s.doc.body.insertAdjacentHTML('beforeend', `<div class="modal-overlay" id="shared-modal-overlay"><div class="modal-panel"><div class="modal-panel__body">${content}</div></div></div>`);
      const panel = /** @type {FakeElement} */ ([...s.doc.querySelectorAll('.modal-panel')].at(-1));
      if (typeof config.mount === 'function') config.mount(panel.querySelector('.modal-panel__body'), { signal: new AbortController().signal });
      config.onSave?.(panel);
      return { panel, config };
    },
    restore() {
      if (pageState && pageStart) Object.assign(pageState, structuredClone(pageStart));
      clearPermissions();
      restoreHooks();
      s.restore();
    },
  };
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
 * Eine Uhr, die auf `now` steht (Ortszeit): `new Date()` und `Date.now()`
 * nennen diesen Zeitpunkt, jedes andere `new Date(x)` rechnet wie sonst.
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
 * @param {MealsRenderOptions} options
 * @param {(page: Awaited<ReturnType<typeof renderMeals>>) => T | Promise<T>} fn
 * @returns {Promise<T>}
 */
export async function withMeals(options, fn) {
  const page = await renderMeals(options);
  try {
    return await fn(page);
  } finally {
    page.restore();
  }
}

export { settle };
