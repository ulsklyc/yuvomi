/**
 * Modul: Test-Infrastruktur - die Kalender-Seite ohne Browser.
 * Zweck: Die echte `render()` aus public/pages/calendar/index.ts zeichnet in den
 *        Baum aus test/fake-dom.js, auf der Buehne aus
 *        test/overview-harness/stage.js, mit der Netzschicht und den
 *        Modal-Haken des Loaders (test/test-browser-loader.mjs). Gemessen wird
 *        in der Suite: was gezeichnet ist, was ein Tipp, eine Taste oder ein
 *        Schalter aendert, was gefragt wird.
 *
 * GRENZEN: Das Netz antwortet je Pfad aus `answers` (genauer Pfad zuerst, dann
 * der Pfad ohne Query), sonst mit `{ data: [] }`; ein Schreibweg antwortet mit
 * `{ data: {} }`. `opened` sammelt, was openModal() bekam; sein Inhalt steht im
 * Dokument (`.modal-panel`), seine Verdrahtung (`onSave`) laeuft nicht. `details`
 * sammelt die geoeffneten Leseansichten, `updates` ihre nachgetragenen Zeilen. Layout gibt es nicht, ausser der Fall
 * gibt es ueber `rect` vor; `resized()` meldet den Beobachtern eine neue
 * Groesse. Die Uhr steht auf `now` (Ortszeit), damit "heute" ein fester Tag ist.
 *
 * Ausfuehren: keine eigene Suite - Helfer von test:calendar-page.
 */
import { setPermissions, clearPermissions } from '../public/permissions.ts';
import { FakeElement } from './fake-dom.js';
import { frozenDate, installGlobals, settle, stage, PlainEvent } from './overview-harness/stage.js';

/** @typedef {import('./overview-harness/stage.js').StageOptions} StageOptions */

/** Heute auf der Buehne: ein Donnerstag. */
export const TODAY = '2026-09-24';

/**
 * Ein Termin, wie GET /calendar ihn liefert.
 * @param {number} id @param {string} start @param {string} end @param {Record<string, unknown>} [over]
 */
export const eventRow = (id, start, end, over = {}) => ({
  id, title: `Termin ${id}`, start_datetime: start, end_datetime: end, all_day: start.includes('T') ? 0 : 1,
  assigned_users: [], color: null, icon: null, can_edit: true, ...over,
});

/**
 * @typedef {{
 *   view?: string, access?: 'write' | 'read' | 'none', modules?: Record<string, string>,
 *   events?: Record<string, unknown>[], tasks?: Record<string, unknown>[], users?: Record<string, unknown>[],
 *   calendars?: Record<string, unknown>[], preferences?: Record<string, unknown>,
 *   answers?: Record<string, unknown | ((path: string) => unknown)>,
 *   user?: Record<string, unknown> | null, search?: string, now?: string,
 *   during?: (page: { container: FakeElement, asked: string[] }) => void,
 * } & StageOptions} CalendarRenderOptions
 */

/** `instanceof` der Seite gegen die Elemente des Baums; `popover` kennt der Browser. */
class PageElement { static [Symbol.hasInstance](/** @type {unknown} */ el) { return el instanceof FakeElement; } }
/** @type {any} */ (PageElement.prototype).popover = null;
class PageInput { static [Symbol.hasInstance](/** @type {any} */ el) { return el instanceof FakeElement && el.tagName === 'INPUT'; } }

/** Der Anfang des Modulzustands, wie das Laden ihn setzt. @type {{ state: any, calState: any } | null} */
let start = null;

/**
 * Zeichnet die Kalenderseite. `during` laeuft nach dem synchronen Teil, vor den Daten.
 * @param {CalendarRenderOptions} [options]
 */
export async function renderCalendar({
  view, access = 'write', modules = {}, events = [], tasks = [], users = [], calendars = [], preferences = {}, answers = {},
  user = { id: 1, role: 'member' }, search = '', now = `${TODAY}T10:00:00`, during, local = [], ...stageOptions
} = {}) {
  /** @type {string[]} */
  const asked = [];
  /** @type {any[]} */
  const opened = [];
  /** @type {string[]} */
  const visited = [];
  /** @type {any[]} */
  const details = [];
  /** @type {any[][]} */
  const updates = [];
  /** @type {Set<() => void>} */
  const observers = new Set();
  const s = stage({
    ...stageOptions,
    globals: {
      ResizeObserver: class {
        /** @param {() => void} fn */
        constructor(fn) { this.fn = fn; }
        observe() { observers.add(this.fn); }
        unobserve() { observers.delete(this.fn); }
        disconnect() { observers.delete(this.fn); }
      },
      ...stageOptions.globals,
    }, local: [...(view ? [/** @type {[string, string]} */ (['yuvomi:calendar:view', view])] : []), ...local],
    yuvomi: { navigate: async (/** @type {string} */ path) => { visited.push(path); }, ...stageOptions.yuvomi },
  });
  for (const loc of [s.window.location, globalThis.location]) Object.assign(loc, { pathname: '/calendar', search, href: `http://localhost/calendar${search}` });
  s.doc.body.insertAdjacentHTML('beforeend', '<div class="app-shell"><main class="app-content" id="main-content"><div class="page-transition"></div></main></div>');
  const container = /** @type {FakeElement} */ (s.doc.querySelector('#main-content > div'));
  /** @type {Record<string, unknown | ((path: string) => unknown)>} */
  const all = {
    '/calendar': () => ({ data: events }), '/tasks': () => ({ data: tasks }), '/auth/users': { data: users }, '/family/members': { data: users },
    '/calendar/calendars': { data: calendars }, '/preferences': { data: preferences }, '/documents/meta/options': { data: {} }, ...answers,
  };
  const answer = (/** @type {string} */ path) => {
    const hit = path in all ? all[path] : all[path.split('?')[0]];
    const got = hit === undefined ? { data: [] } : typeof hit === 'function' ? hit(path) : hit;
    return structuredClone(got);
  };
  let inflight = 0;
  /** @template T @param {string} what @param {() => T} fn */
  const ask = async (what, fn) => {
    asked.push(what);
    inflight += 1;
    try { await null; return fn(); } finally { inflight -= 1; }
  };
  const writer = (/** @type {string} */ method) => (/** @type {string} */ path) => ask(`${method} ${path}`, () => ({ data: {} }));
  const restoreHooks = installGlobals({
    __apiStub: {
      get: (/** @type {string} */ path) => ask(path, () => answer(path)),
      getWithSource: (/** @type {string} */ path) => ask(path, () => ({ data: answer(path), fromCache: false })),
      post: writer('POST'), patch: writer('PATCH'), put: writer('PUT'), delete: writer('DELETE'),
    },
    __openModal: (/** @type {any} */ opts) => {
      opened.push(opts);
      s.doc.querySelector('#shared-modal-overlay')?.remove();
      s.doc.body.insertAdjacentHTML('beforeend', `<div id="shared-modal-overlay" class="modal-overlay"><div class="modal-panel">${opts.content ?? ''}</div></div>`);
    },
    __closeModal: () => { s.doc.querySelector('#shared-modal-overlay')?.remove(); return true; },
    __openDetailView: (/** @type {unknown} */ opts) => { details.push(opts); },
    __updateDetailView: (/** @type {any[]} */ sections) => { updates.push(sections); },
    matchMedia: /** @type {any} */ (s.window).matchMedia,
    customElements: /** @type {any} */ (globalThis).customElements ?? { define() {}, get() {} },
    HTMLElement: PageElement,
    HTMLInputElement: PageInput,
    Event: PlainEvent,
    CustomEvent: PlainEvent,
    Date: frozenDate(now),
  });
  setPermissions({ admin: false, modules: { calendar: access, ...modules }, widgets: {}, capabilities: {} });
  /** @type {any} */
  let calState = null;
  /** @type {any} */
  let calHooks = null;
  /** @type {any} */
  let state = null;
  /** @type {Map<string, unknown> | null} */
  let neighbors = null;
  const undo = () => {
    if (start) {
      Object.assign(calState, start.calState);
      Object.assign(state, start.state);
    }
    neighbors?.clear();
    clearPermissions();
    restoreHooks();
    s.restore();
  };
  const quiet = async () => {
    // Calm for longer than a staged change of view waits: a frame and a timer per part.
    for (let calm = 0, round = 0; calm < 10; round += 1) {
      if (round > 400) throw new Error('die Seite kommt nicht zur Ruhe');
      await new Promise((resolve) => { setTimeout(resolve, 1); });
      await settle(5);
      calm = inflight ? 0 : calm + 1;
    }
  };
  /** @type {any} */
  let page;
  try {
    page = await import('../public/pages/calendar/index.ts');
    ({ calHooks, calState, state } = await import('../public/pages/calendar/state.ts'));
    neighbors = (await import('../public/pages/calendar/views/period-swipe.ts'))._neighborData;
    start ??= { state: { ...state }, calState: { ...calState } };
    const done = page.render(/** @type {any} */ (container), { user });
    try {
      during?.({ container, asked });
    } finally {
      await done; // also after a red `during`: the page must not draw on into the next case
    }
    await quiet();
  } catch (err) {
    undo();
    throw err;
  }
  return {
    container, doc: s.doc, stage: s, asked, opened, details, updates, visited, state, calState, calHooks, calendar: page.__test, quiet, restore: undo,
    /** Die Groesse der beobachteten Flaechen hat sich geaendert. */
    resized() { for (const fn of [...observers]) fn(); },
    /** Ein Tastendruck auf `el`. @param {FakeElement} el @param {string} key */
    press: (el, key) => el.dispatchEvent({ type: 'keydown', key }),
    /** @param {string} sel @returns {FakeElement} */
    at(sel) {
      const el = container.querySelector(sel);
      if (!el) throw new Error(`nicht gezeichnet: ${sel}`);
      return el;
    },
  };
}

/**
 * `fn` mit der gezeichneten Seite, danach abgeraeumt.
 * @template T
 * @param {CalendarRenderOptions} options
 * @param {(page: Awaited<ReturnType<typeof renderCalendar>>) => T | Promise<T>} fn
 * @returns {Promise<T>}
 */
export async function withCalendar(options, fn) {
  const page = await renderCalendar(options);
  try {
    const result = await fn(page);
    await page.quiet();
    return result;
  } finally {
    page.restore();
  }
}
