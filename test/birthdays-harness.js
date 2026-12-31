/**
 * Modul: Test-Infrastruktur - die Geburtstage ohne Browser.
 * Zweck: Die Geburtstage-Suiten pruefen Verhalten statt Schreibweise: die echte
 *        `render()` aus public/pages/birthdays/index.ts zeichnet in den Baum
 *        aus test/fake-dom.js, auf der Buehne aus test/overview-harness/stage.js
 *        (Globals, Timer, Speicher, matchMedia nach Breite), mit der
 *        Netzschicht und den Modal-Haken des Loaders (test/test-browser-loader.mjs)
 *        und dem ECHTEN Baustein utils/master-detail.ts. Gemessen wird in der
 *        Suite: was gezeichnet ist, was ein Tipp oeffnet, welche Adresse
 *        entsteht. Vorlage: test/inventory-harness.js.
 *
 * GRENZEN: Das Netz antwortet je Pfad aus `answers` (genauer Pfad zuerst, dann
 * der Pfad ohne Query), sonst mit `{ data: [] }`; ein Schreibweg antwortet mit
 * `{ data: {} }`. Ob die Detailspalte steht, entscheidet `split` (die
 * gerechnete Darstellung von `.split-view__detail`). `opened` sammelt, was
 * openModal() bekam, `sheets` jedes Blatt und jede Detailspalte
 * (openDetailView), `motion` jeden Ruf an utils/list-motion.ts (Stub des
 * Loaders: `[name, host oder Zeile, opts]`). Ein Loeschen bleibt bis
 * `restore()` in seiner Ruecknahmefrist; dort laeuft sie ab. Die Rechte setzt
 * `modules` (Vorgabe: Kalender und Kontakte schreibend). Layout gibt es nicht.
 *
 * Ausfuehren: keine eigene Suite - Helfer der Geburtstage-Suiten; sie
 * registrieren test/test-browser-loader.mjs selbst.
 */
import { setPermissions, clearPermissions } from '../public/permissions.ts';
import { installGlobals, settle, stage, orCleanUp } from './overview-harness/stage.js';
import { parseHtml } from './fake-dom.js';
import { mountedMarkup } from './lit-markup.js';

/** @typedef {import('./fake-dom.js').FakeElement} FakeElement */
/** @typedef {import('./overview-harness/stage.js').StageOptions} StageOptions */

/**
 * Ein Geburtstag, wie GET /birthdays ihn liefert.
 * @param {Record<string, unknown>} [over]
 */
export const birthdayRow = (over = {}) => ({
  id: 9, name: 'Oma Erna', birth_date: '1950-04-03', next_birthday: '2027-04-03', next_age: 77, days_until: 111,
  notes: null, name_day: null, reminder_offset: null, photo_data: null, contact_id: null,
  ...over,
});

/** Zwei Geburtstage. */
export const BIRTHDAYS = [
  birthdayRow(),
  birthdayRow({ id: 4, name: 'Onkel Mike', birth_date: '1985-11-02', next_birthday: '2026-12-20', next_age: 41, days_until: 7 }),
];

/**
 * @typedef {{
 *   birthdays?: Record<string, unknown>[],
 *   members?: Record<string, unknown>[],
 *   search?: string,
 *   split?: boolean,
 *   modules?: Record<string, string>,
 *   capabilities?: Record<string, string>,
 *   userId?: number,
 *   answers?: Record<string, unknown | ((path: string) => unknown)>,
 * } & StageOptions} BirthdaysRenderOptions
 */

/** Der Modulzustand der Seite (geladen mit der Seite). @type {any} */
let pageState = null;
/** Sein Anfang, wie das Laden des Moduls ihn setzt. @type {Record<string, unknown> | null} */
let pageStart = null;

/**
 * Zeichnet die Geburtstage unter `/birthdays${search}`. `asked` schreibt jeden
 * Abruf mit (GET als Pfad, sonst `METHODE pfad`), `opened` jeden
 * openModal()-Aufruf, `sheets` jeden openDetailView()-Aufruf. `restore()`
 * raeumt alles ab.
 * @param {BirthdaysRenderOptions} [options]
 */
export async function renderBirthdays({
  birthdays = BIRTHDAYS, members = [], search = '', split = true, modules = { calendar: 'write', contacts: 'write' }, capabilities = {}, userId = 1, answers = {}, ...stageOptions
} = {}) {
  const mode = { split };
  /** @type {Array<() => void>} */
  const observers = [];
  const s = stage({
    ...stageOptions,
    computed: (el) => (/** @type {any} */ (el)?.classList?.contains?.('split-view__detail') ? { display: mode.split ? 'flex' : 'none' } : {}),
    globals: {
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
    loc.pathname = '/birthdays';
    loc.search = search;
    loc.href = `http://localhost/birthdays${search}`;
  }
  s.doc.body.insertAdjacentHTML('beforeend', '<main class="app-content" id="main-content"><div class="page-transition"></div></main>');
  const container = /** @type {FakeElement} */ (s.doc.querySelector('#main-content > div'));
  /** @type {Record<string, unknown | ((path: string) => unknown)>} */
  const all = {
    '/birthdays': () => ({ data: structuredClone(birthdays) }),
    '/family/members': () => ({ data: structuredClone(members) }),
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
  /** @param {string} method */
  const writer = (method) => async (/** @type {string} */ path, /** @type {unknown} */ body) => {
    asked.push(`${method} ${path}`);
    written.push(body);
    return { data: {} };
  };
  /** @type {any[]} */
  const written = [];
  const apiStub = {
    get: async (/** @type {string} */ path) => { asked.push(String(path)); return answer(String(path)); },
    post: writer('POST'), patch: writer('PATCH'), put: writer('PUT'), delete: writer('DELETE'),
  };
  /** @type {any[]} */
  const opened = [];
  /** @type {any[]} */
  const sheets = [];
  /** @type {Array<[string, any, any]>} */
  const motion = [];
  /** @type {Array<{ commit: (o?: unknown) => Promise<void> }>} */
  const undos = [];
  const restoreHooks = installGlobals({
    __apiStub: apiStub,
    __openModal: (/** @type {unknown} */ opts) => { opened.push(opts); },
    __openDetailView: (/** @type {unknown} */ opts) => { sheets.push(opts); },
    __motionStub: (/** @type {string} */ name, /** @type {any} */ target, /** @type {any} */ opts) => { motion.push([name, target, opts]); },
    __undoStub: (/** @type {{ commit: (o?: unknown) => Promise<void> }} */ opts) => { undos.push(opts); },
  });
  const controller = new AbortController();
  const restore = async () => {
    for (const undo of undos.splice(0)) await undo.commit({ keepalive: false });
    controller.abort();
    if (pageState && pageStart) Object.assign(pageState, structuredClone(pageStart));
    clearPermissions();
    restoreHooks();
    s.restore();
  };
  const { page, rendering } = await orCleanUp(restore, async () => {
    setPermissions({ admin: false, modules, widgets: {}, capabilities });
    const page = await import('../public/pages/birthdays/index.ts');
    pageState = page.__test.state;
    pageStart ??= structuredClone({ ...pageState, _container: null, _md: null, _search: null });
    Object.assign(pageState, structuredClone(pageStart));
    const rendering = page.render(/** @type {any} */ (container), { signal: controller.signal, user: { id: userId } });
    await settle(40);
    return { page, rendering };
  });
  return {
    container, doc: s.doc, asked, written, opened, sheets, motion, stage: s, state: pageState, rendering, birthdays: page.__test,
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
    restore,
  };
}

/**
 * `fn` mit der gezeichneten Seite, danach abgeraeumt.
 * @template T
 * @param {BirthdaysRenderOptions} options
 * @param {(page: Awaited<ReturnType<typeof renderBirthdays>>) => T | Promise<T>} fn
 * @returns {Promise<T>}
 */
export async function withBirthdays(options, fn) {
  const page = await renderBirthdays(options);
  try {
    return await fn(page);
  } finally {
    await page.restore();
  }
}

/**
 * Der Geburtstags-Dialog, wie `openBirthdayModal` ihn zeichnet, als Baum
 * (test/fake-dom.js `parseHtml`). Ohne Seite: nur der Dialog, mit den Rechten
 * aus `modules` (Vorgabe: Kalender und Kontakte schreibend). `null`, wenn
 * kein Dialog aufgeht.
 * @param {{ mode?: 'create' | 'edit', birthday?: Record<string, unknown> | null, members?: Record<string, unknown>[], modules?: Record<string, string> }} [options]
 */
export async function birthdayEditor({ mode = 'create', birthday = null, members = [], modules = { calendar: 'write', contacts: 'write' } } = {}) {
  const page = await import('../public/pages/birthdays/index.ts');
  /** @type {any} */
  let opts = null;
  const restoreHooks = installGlobals({ __openModal: (/** @type {unknown} */ o) => { opts = o; } });
  setPermissions({ admin: false, modules, widgets: {}, capabilities: {} });
  const prevMembers = page.__test.state.members;
  page.__test.state.members = /** @type {any} */ (members);
  try {
    page.__test.openBirthdayModal(/** @type {any} */ ({ mode, birthday }));
  } finally {
    page.__test.state.members = prevMembers;
    clearPermissions();
    restoreHooks();
  }
  return opts ? { opts, root: parseHtml(mountedMarkup(opts)) } : null;
}

export { settle };
