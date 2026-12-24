/**
 * Modul: Test-Infrastruktur - die Haushaltshilfe ohne Browser.
 * Zweck: Die Haushaltshilfe-Suiten pruefen Verhalten statt Schreibweise: die
 *        echte `render()` aus public/pages/housekeeping/index.ts zeichnet in
 *        den Baum aus test/fake-dom.js, auf der Buehne aus
 *        test/overview-harness/stage.js (Globals, Timer, Speicher, matchMedia
 *        nach Breite), mit der Netzschicht und den Modal-Haken des Loaders
 *        (test/test-browser-loader.mjs). Gemessen wird in der Suite: was
 *        gezeichnet ist, was ein Tipp oeffnet und schickt, wohin der Fokus
 *        geht, welcher Satz wann erscheint.
 *
 * GRENZEN: Das Netz antwortet je Pfad aus `answers` (genauer Pfad zuerst, dann
 * der Pfad ohne Query), sonst mit `{ data: [] }`; ein Schreibweg (POST, PATCH,
 * PUT, DELETE) antwortet ueber `write(method, path, body)`, sonst mit
 * `{ data: {} }`. closeModal() markiert die Dialoge als schliessend
 * (`.modal-overlay--closing`), entfernt sie aber nicht. `toasts` sammelt jeden showToast-Aufruf. Ein Dialog oeffnet
 * nicht von selbst: `opened` sammelt, was openModal() bekam, `openDialog()`
 * zeichnet den letzten in ein Panel und ruft `onSave`. Layout gibt es nicht
 * (Breite nur fuer matchMedia).
 *
 * Ausfuehren: keine eigene Suite - Helfer der Haushaltshilfe-Suiten; sie
 * registrieren test/test-browser-loader.mjs selbst.
 */
import { setPermissions, clearPermissions } from '../public/permissions.ts';
import { installGlobals, settle, stage, orCleanUp } from './overview-harness/stage.js';

/** @typedef {import('./fake-dom.js').FakeElement} FakeElement */
/** @typedef {import('./overview-harness/stage.js').StageOptions} StageOptions */

/**
 * Eine Haushaltshilfe, wie GET /housekeeping/workers sie liefert.
 * @param {Record<string, unknown>} [over]
 */
export const workerRow = (over = {}) => ({
  id: 7, display_name: 'Maria Silva', rate_type: 'daily', daily_rate: 45, hourly_rate: null, payment_schedule: 'weekly',
  current_session: null, today_session: null, ...over,
});

/**
 * Ein Besuch, wie GET /housekeeping/visits ihn liefert (Admin-Sicht).
 * @param {Record<string, unknown>} [over]
 */
export const visitRow = (over = {}) => ({
  id: 31, worker_id: 7, worker_name: 'Maria Silva', check_in: '2026-09-02T08:00:00.000Z', check_out: '2026-09-02T11:00:00.000Z',
  total_amount: 45, daily_rate: 45, extras: 0, paid_at: null, rate_type: /** @type {const} */ ('daily'),
  can_edit: true, can_delete: true, can_mark_paid: true, can_mark_unpaid: false, ...over,
});

/**
 * Eine Hausarbeit, wie GET /housekeeping/decay-tasks sie liefert.
 * @param {Record<string, unknown>} [over]
 */
export const taskRow = (over = {}) => ({
  id: 1, name: 'Fenster', area: 'Wohnzimmer', frequency_days: 14, last_completed: '2026-09-01T08:00:00.000Z', ...over,
});

/**
 * @typedef {{
 *   access?: 'write' | 'read',
 *   tab?: 'dashboard' | 'tasks' | 'reports' | 'staff',
 *   workers?: Record<string, unknown>[],
 *   visits?: Record<string, unknown>[],
 *   tasks?: Record<string, unknown>[],
 *   answers?: Record<string, unknown | ((path: string) => unknown)>,
 *   write?: (method: string, path: string, body?: unknown) => unknown,
 *   hold?: boolean,
 *   matchMedia?: (query: string) => unknown,
 * } & StageOptions} HousekeepingRenderOptions
 */

/** Der Modulzustand der Seite (geladen mit der Seite). @type {any} */
let pageState = null;
/** Sein Anfang, wie das Laden des Moduls ihn setzt. @type {Record<string, unknown> | null} */
let pageStart = null;

/**
 * Zeichnet die Haushaltshilfe mit Modulrecht `access` als Admin des Haushalts
 * (`can_manage`). `asked` schreibt jeden Abruf mit (GET als Pfad, sonst
 * `METHODE pfad`), `opened` jeden openModal()-Aufruf, `toasts` jeden Toast.
 * Mit `hold` antwortet das Netz nie: render() bleibt im Ladezustand.
 * `restore()` raeumt alles ab.
 * @param {HousekeepingRenderOptions} [options]
 */
export async function renderHousekeeping({
  access = 'write', tab = 'dashboard', workers = [workerRow()], visits = [visitRow()], tasks = [taskRow()], answers = {},
  write = () => ({ data: {} }), hold = false, matchMedia, ...stageOptions
} = {}) {
  /** @type {unknown[][]} */
  const toasts = [];
  const s = stage({ ...stageOptions, yuvomi: { showToast: (/** @type {unknown[]} */ ...args) => { toasts.push(args); }, ...stageOptions.yuvomi } });
  if (matchMedia) Object.assign(s.window, { matchMedia });
  for (const loc of [s.window.location, globalThis.location]) {
    loc.pathname = '/housekeeping';
    loc.search = '';
    loc.href = 'http://localhost/housekeeping';
  }
  s.doc.body.insertAdjacentHTML('beforeend', '<main class="app-content" id="main-content"><div class="page-transition"></div></main>');
  const container = /** @type {FakeElement} */ (s.doc.querySelector('#main-content > div'));
  /** @type {Record<string, unknown | ((path: string) => unknown)>} */
  const all = {
    '/housekeeping/dashboard': { data: { visits_this_month: visits.length, last_visit: null, pending_tasks: 0, finished_tasks_this_month: 0, monthly_payments: [], pending_payments: 0 } },
    '/housekeeping/decay-tasks': () => ({ data: structuredClone(tasks) }),
    '/housekeeping/visits': () => ({ data: { month: '2026-09', visits: structuredClone(visits), totals: { pending: 0, paid: 0 } } }),
    '/housekeeping/task-templates': { data: [] },
    '/housekeeping/workers': () => ({ data: structuredClone(workers), can_manage: true }),
    '/preferences': { data: { currency: 'EUR' } },
    ...answers,
  };
  /** @param {string} path */
  const answer = (path) => {
    const hit = path in all ? all[path] : all[path.split('?')[0]];
    if (hit === undefined) return { data: [] };
    return typeof hit === 'function' ? hit(path) : structuredClone(hit);
  };
  /** @type {string[]} */
  const asked = [];
  const never = () => new Promise(() => {});
  /** @param {string} method */
  const writer = (method) => async (/** @type {string} */ path, /** @type {unknown} */ body) => {
    asked.push(`${method} ${path}`);
    return write(method, String(path), body);
  };
  const apiStub = {
    get: async (/** @type {string} */ path) => { asked.push(String(path)); return hold ? never() : answer(String(path)); },
    post: writer('POST'), patch: writer('PATCH'), put: writer('PUT'), delete: writer('DELETE'),
  };
  /** @type {any[]} */
  const opened = [];
  const restoreHooks = installGlobals({
    __apiStub: apiStub,
    __openModal: (/** @type {unknown} */ opts) => { opened.push(opts); },
    // Wie das Modal: ein schliessender Dialog bleibt bis zum Ende seiner
    // Ausgangsanimation im Dokument, als `.modal-overlay--closing`.
    __closeModal: () => { for (const overlay of s.doc.querySelectorAll('.modal-overlay')) overlay.classList.add('modal-overlay--closing'); },
    // `new Event(...)` der Seite: ein schlichtes Objekt, wie fake-dom.js es fuehrt -
    // das Event von Node traegt `target` nur als Getter.
    Event: PlainEvent,
  });
  const restore = () => {
    if (pageState && pageStart) Object.assign(pageState, structuredClone(pageStart));
    clearPermissions();
    restoreHooks();
    s.restore();
  };
  const { page, rendering } = await orCleanUp(restore, async () => {
    setPermissions({ admin: false, modules: { housekeeping: access }, widgets: {}, capabilities: {} });
    const page = await import('../public/pages/housekeeping/index.ts');
    pageState = page.__test.state();
    pageStart ??= structuredClone(pageState);
    Object.assign(pageState, structuredClone(pageStart), { tab });
    const rendering = page.render(/** @type {any} */ (container));
    await settle(40);
    return { page, rendering };
  });
  return {
    container, doc: s.doc, asked, opened, toasts, stage: s, state: pageState, rendering, hk: page.__test,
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
    /**
     * Schickt das Formular `selector` (Pflicht) ab wie der Browser: `values`
     * setzt Werte vorher, `form.elements` liefert der Fake-DOM. Wartet, bis
     * die Seite nachgezogen hat.
     * @param {string} selector
     * @param {Record<string, string>} [values]
     */
    async submit(selector, values = {}) {
      const form = s.doc.querySelector(selector);
      if (!form) throw new Error(`kein Formular: ${selector}`);
      for (const field of form.querySelectorAll('[name]')) {
        const name = String(field.getAttribute('name'));
        const value = name in values ? values[name] : (/** @type {any} */ (field).value ?? field.getAttribute('value') ?? '');
        Object.assign(field, { value, focus() {} });
      }
      form.dispatchEvent(/** @type {any} */ ({ type: 'submit' }));
      await settle(40);
    },
    restore,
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
 * `fn` mit der gezeichneten Seite, danach abgeraeumt.
 * @template T
 * @param {HousekeepingRenderOptions} options
 * @param {(page: Awaited<ReturnType<typeof renderHousekeeping>>) => T | Promise<T>} fn
 * @returns {Promise<T>}
 */
export async function withHousekeeping(options, fn) {
  const page = await renderHousekeeping(options);
  try {
    return await fn(page);
  } finally {
    page.restore();
  }
}

export { settle };
