/**
 * Modul: Test-Infrastruktur - die Aufgaben-Seite ohne Browser.
 * Zweck: Die Aufgaben-Suiten pruefen Verhalten statt Schreibweise: die echte
 *        `render()` aus public/pages/tasks/index.ts zeichnet in den Baum aus
 *        test/fake-dom.js, auf der Buehne aus test/overview-harness/stage.js
 *        (Globals, Timer, Speicher, matchMedia nach Breite), mit der
 *        Netzschicht und den Modal-Haken des Loaders (test/test-browser-loader.mjs).
 *        Gemessen wird in der Suite: was gezeichnet ist, was ein Tipp schickt,
 *        welcher Satz wann erscheint.
 *
 * GRENZEN: Das Netz antwortet je Pfad aus `answers` (genauer Pfad zuerst, dann
 * der Pfad ohne Query), sonst mit `{ data: [] }`; ein Schreibweg (POST, PATCH,
 * PUT, DELETE) antwortet ueber `write(method, path, body)`, sonst mit
 * `{ data: {} }`. `toasts` sammelt jeden showToast-Aufruf als
 * `[text, kind, duration, onUndo]`. Ein Dialog oeffnet nicht von selbst:
 * `opened` sammelt, was openModal() bekam. Layout gibt es nicht (Breite nur
 * fuer matchMedia).
 *
 * Ausfuehren: keine eigene Suite - Helfer der Aufgaben-Suiten; sie
 * registrieren test/test-browser-loader.mjs selbst.
 */
import { setPermissions, clearPermissions } from '../public/permissions.ts';
import { installGlobals, settle, stage, PlainEvent } from './overview-harness/stage.js';

/** @typedef {import('./fake-dom.js').FakeElement} FakeElement */
/** @typedef {import('./overview-harness/stage.js').StageOptions} StageOptions */

/**
 * Eine Aufgabe, wie GET /tasks sie liefert.
 * @param {Record<string, unknown>} [over]
 */
export const taskRow = (over = {}) => ({
  id: 7, title: 'Muell rausbringen', status: 'open', category: 'household', priority: 'none',
  due_date: null, due_time: null, visibility: 'all', subtasks: [], tags: [], assigned_to: null,
  created_by: 1, is_recurring: 0, sort_order: null, ...over,
});

/**
 * @typedef {{
 *   access?: 'write' | 'read',
 *   tasks?: Record<string, unknown>[],
 *   users?: Record<string, unknown>[],
 *   answers?: Record<string, unknown | ((path: string) => unknown)>,
 *   write?: (method: string, path: string, body?: unknown) => unknown,
 *   user?: Record<string, unknown>,
 *   search?: string,
 *   signal?: AbortSignal,
 * } & StageOptions} TasksRenderOptions
 */

/** Der Modulzustand der Seite (geladen mit der Seite). @type {any} */
let pageState = null;
/** Sein Anfang, wie das Laden des Moduls ihn setzt. @type {Record<string, unknown> | null} */
let pageStart = null;

/**
 * Zeichnet die Aufgaben-Seite mit Modulrecht `access`. `asked` schreibt jeden
 * Abruf mit (GET als Pfad, sonst `METHODE pfad`), `opened` jeden
 * openModal()-Aufruf, `toasts` jeden Toast. `restore()` raeumt alles ab.
 * @param {TasksRenderOptions} [options]
 */
export async function renderTasks({
  access = 'write', tasks = [taskRow()], users = [], answers = {}, write = () => ({ data: {} }),
  user = { id: 1, role: 'member' }, search = '', signal, ...stageOptions
} = {}) {
  /** @type {unknown[][]} */
  const toasts = [];
  // Der Sammler steht NACH den Angaben des Aufrufers: ein eigenes `yuvomi`
  // ergaenzt die Shell, ersetzt aber nie den Toast-Sammler (`toasts` bliebe leer).
  const s = stage({ ...stageOptions, yuvomi: { ...stageOptions.yuvomi, showToast: (/** @type {unknown[]} */ ...args) => { toasts.push(args); } } });
  for (const loc of [s.window.location, globalThis.location]) {
    loc.pathname = '/tasks';
    loc.search = search;
    loc.href = `http://localhost/tasks${search}`;
  }
  s.doc.body.insertAdjacentHTML('beforeend', '<main class="app-content" id="main-content"><div class="page-transition"></div></main>');
  const container = /** @type {FakeElement} */ (s.doc.querySelector('#main-content > div'));
  /** @type {Record<string, unknown | ((path: string) => unknown)>} */
  const all = {
    '/tasks': () => ({ data: structuredClone(tasks) }),
    '/tasks/meta/options': { data: { users: structuredClone(users), categories: [], tags: [], default_points: 0 } },
    '/preferences': { data: {} },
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
  // Laufende Abrufe und der Zeitpunkt des letzten: quiet() wartet, bis die
  // Seite nichts mehr fragt - sonst liefe eine spaete Folge (Neuladen nach dem
  // Abhaken, Rueckgaengig) nach restore() gegen das stumme Netz des Loaders
  // und schriebe den geteilten Modulzustand des naechsten Falls leer.
  let inflight = 0;
  let lastAsk = Date.now();
  /** @template T @param {() => T | Promise<T>} fn @returns {Promise<T>} */
  const track = async (fn) => {
    inflight += 1;
    lastAsk = Date.now();
    try { return await fn(); } finally { inflight -= 1; lastAsk = Date.now(); }
  };
  /** @param {string} method */
  const writer = (method) => (/** @type {string} */ path, /** @type {unknown} */ body) => track(() => {
    asked.push(`${method} ${path}`);
    return write(method, String(path), body);
  });
  const apiStub = {
    get: (/** @type {string} */ path) => track(() => { asked.push(String(path)); return answer(String(path)); }),
    // Wie api.js: der Rumpf steht in `data`, daneben die Herkunft (render() liest `metaData.data`).
    getWithSource: (/** @type {string} */ path) => track(async () => {
      asked.push(String(path));
      const body = /** @type {any} */ (await answer(String(path)));
      // Nur die Meta-Antwort steht am Server ohne Umschlag; die Faelle schreiben sie wie die anderen mit einem.
      const bare = String(path).startsWith('/tasks/meta/options');
      return { data: (bare ? body?.data : body) ?? null, fromCache: body?.fromCache === true };
    }),
    post: writer('POST'), patch: writer('PATCH'), put: writer('PUT'), delete: writer('DELETE'),
  };
  /** @type {any[]} */
  const opened = [];
  const restoreHooks = installGlobals({
    __apiStub: apiStub,
    __openModal: (/** @type {unknown} */ opts) => { opened.push(opts); },
    Event: PlainEvent,
  });
  setPermissions({ admin: false, modules: { tasks: access }, widgets: {}, capabilities: {} });
  const undo = () => {
    if (pageState && pageStart) Object.assign(pageState, structuredClone(pageStart));
    clearPermissions();
    restoreHooks();
    s.restore();
  };
  // Scheitert der Aufbau (Ladefehler, Zeitlimit beim Zeichnen), raeumt er
  // selbst ab: sonst blieben die Hooks gesetzt und das naechste installGlobals
  // saehe PlainEvent als "Original".
  /** @type {any} */
  let page;
  try {
    // Die Seite laedt Komponenten, die sich beim Import als Element anmelden
    // (category-manager.ts): einmal fuer den Prozess, das Modul bleibt geladen.
    const g = /** @type {any} */ (globalThis);
    g.HTMLElement ??= class {};
    g.customElements ??= { define() {}, get() {} };
    page = await import('../public/pages/tasks/index.ts');
    pageState = page.__test.state;
    pageStart ??= structuredClone(pageState);
    Object.assign(pageState, structuredClone(pageStart));
    await page.render(/** @type {any} */ (container), { user, signal });
    await rowsDrawn(container);
  } catch (err) {
    undo();
    throw err;
  }
  return {
    container, doc: s.doc, asked, opened, toasts, stage: s, state: pageState, tasks: page.__test,
    /** Wartet, bis die Seite 150 ms lang nichts gefragt hat und kein Abruf mehr laeuft (hoechstens 3 s). */
    async quiet() {
      const until = Date.now() + 3000;
      while (Date.now() < until) {
        await settle(10);
        if (inflight === 0 && Date.now() - lastAsk > 150) return;
        await new Promise((resolve) => { setTimeout(resolve, 25); });
      }
      throw new Error('die Seite kommt nicht zur Ruhe');
    },
    restore: undo,
  };
}

/**
 * Wartet, bis die Liste ihre Zeilen gezeichnet hat: sie haengt sie in Takten
 * ein und haelt bis dahin Platzhalter (`.row-pending`) - ein fester Takt
 * reichte nicht in jedem Lauf (hoechstens 2 s).
 * @param {FakeElement} container
 */
export async function rowsDrawn(container) {
  const until = Date.now() + 2000;
  for (;;) {
    await settle(10);
    if (!container.querySelector('.row-pending')) return;
    if (Date.now() > until) throw new Error('die Liste zeichnet ihre Zeilen nicht');
    await new Promise((resolve) => { setTimeout(resolve, 10); });
  }
}

/**
 * `fn` mit der gezeichneten Seite, danach abgeraeumt.
 * @template T
 * @param {TasksRenderOptions} options
 * @param {(page: Awaited<ReturnType<typeof renderTasks>>) => T | Promise<T>} fn
 * @returns {Promise<T>}
 */
export async function withTasks(options, fn) {
  const page = await renderTasks(options);
  try {
    const result = await fn(page);
    await page.quiet();
    return result;
  } finally {
    page.restore();
  }
}

export { settle };
