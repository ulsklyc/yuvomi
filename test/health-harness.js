/**
 * Modul: Test-Infrastruktur - die Gesundheitsseite ohne Browser.
 * Zweck: Die Gesundheits-Suiten pruefen Verhalten statt Schreibweise: die echte
 *        `render()` aus public/pages/health/index.ts zeichnet in den Baum aus
 *        test/fake-dom.js, auf der Buehne aus test/overview-harness/stage.js
 *        (Globals, Timer, Speicher), mit der Netzschicht und dem Modal-Haken des
 *        Loaders (test/test-browser-loader.mjs). Gemessen wird in der Suite: was
 *        gezeichnet ist, was ein Tipp ausloest (Anfrage, Dialog), was der Riegel
 *        anhaelt.
 *
 * GRENZEN: Das Netz antwortet je Pfad aus `answers` (genauer Pfad zuerst, dann
 * der Pfad ohne Query), sonst mit einer leeren Liste. Ein Dialog oeffnet nicht:
 * `opened` sammelt, was openModal() bekam. Layout gibt es nicht (Breite nur fuer
 * matchMedia).
 *
 * Ausfuehren: keine eigene Suite - Helfer der Gesundheits-Suiten; sie
 * registrieren test/test-browser-loader.mjs selbst.
 */
import { setPermissions, clearPermissions } from '../public/permissions.ts';
import { apiStub, installGlobals, settle, stage, orCleanUp } from './overview-harness/stage.js';

/** @typedef {import('./fake-dom.js').FakeElement} FakeElement */
/** @typedef {import('./overview-harness/stage.js').StageOptions} StageOptions */

/**
 * @typedef {{
 *   route?: string,
 *   access?: 'write' | 'read',
 *   capabilities?: Record<string, string>,
 *   user?: { id: number, role?: string, display_name?: string },
 *   answers?: Record<string, unknown | ((path: string) => unknown)>,
 *   writes?: { post?: (path: string, body?: unknown) => unknown, put?: (path: string, body?: unknown) => unknown, patch?: (path: string, body?: unknown) => unknown },
 * } & StageOptions} HealthRenderOptions
 */

/** Der Modulzustand der Seite (geladen mit der Seite). @type {any} */
let healthState = null;

/**
 * Zeichnet die Gesundheitsseite an `route`, mit Modulrecht `access`.
 * `asked` schreibt jede Anfrage mit (GET als Pfad, sonst `METHODE pfad`),
 * `opened` jeden openModal()-Aufruf. `restore()` raeumt alles ab.
 * @param {HealthRenderOptions} [options]
 */
export async function renderHealth({ route = '/health', access = 'write', capabilities = {}, user = { id: 1, role: 'admin', display_name: 'Ada' }, answers = {}, writes = {}, ...stageOptions } = {}) {
  const s = stage(stageOptions);
  const [pathname, search = ''] = route.split('?');
  for (const loc of [s.window.location, globalThis.location]) {
    loc.pathname = pathname;
    loc.search = search ? `?${search}` : '';
    loc.href = `http://localhost${route}`;
  }
  s.doc.body.insertAdjacentHTML('beforeend', '<div id="route-announcer" aria-live="polite"></div><div id="toast-container-polite"></div>'
    + '<div class="page-fab-group"><button id="fab-main" class="page-fab"></button></div><main class="app-content" id="main-content"><div></div></main>');
  const container = /** @type {FakeElement} */ (s.doc.querySelector('#main-content > div'));
  // Die Seite stellt Intervalle ueber `window` (der Bedarfs-Ticker): `intervals`
  // nennt ihre Takte in ms; die Buehne raeumt sie mit ab.
  /** @type {number[]} */
  const intervals = [];
  Object.assign(s.window, {
    setInterval: (/** @type {() => void} */ fn, /** @type {number} */ ms) => { intervals.push(ms); return globalThis.setInterval(fn, ms); },
    clearInterval: (/** @type {ReturnType<typeof setInterval>} */ h) => globalThis.clearInterval(h),
    setTimeout: (/** @type {() => void} */ fn, /** @type {number} */ ms) => globalThis.setTimeout(fn, ms),
    clearTimeout: (/** @type {ReturnType<typeof setTimeout>} */ h) => globalThis.clearTimeout(h),
  });
  /** @param {string} path */
  const answer = (path) => {
    const hit = path in answers ? answers[path] : answers[path.split('?')[0]];
    if (hit === undefined) return { data: [] };
    return typeof hit === 'function' ? hit(path) : structuredClone(hit);
  };
  const api = apiStub({ get: async (path) => answer(path), ...writes });
  const del = async (/** @type {string} */ path) => { api.asked.push(`DELETE ${path}`); return { data: null }; };
  /** @type {unknown[]} */
  const opened = [];
  const restoreHooks = installGlobals({
    __apiStub: { ...api.stub, delete: del },
    __openModal: (/** @type {unknown} */ opts) => { opened.push(opts); },
  });
  const restore = () => {
    // Der Ticker ist Modulzustand: ohne das hielte er den naechsten Fall fuer gestartet.
    if (healthState) healthState.prnTicker = null;
    clearPermissions();
    restoreHooks();
    s.restore();
  };
  await orCleanUp(restore, async () => {
    setPermissions({ admin: false, modules: { health: access }, widgets: {}, capabilities });
    const { render } = await import('../public/pages/health/index.ts');
    healthState = (await import('../public/pages/health/state.ts')).healthState;
    await render(/** @type {any} */ (container), { user: /** @type {any} */ (user) });
    await settle(40);
  });
  return {
    container, doc: s.doc, asked: api.asked, opened, intervals, stage: s,
    /** Die Anfragen, die schreiben (alles ausser GET). */
    writesAsked: () => api.asked.filter((a) => /^(POST|PUT|PATCH|DELETE) /.test(a)),
    restore,
  };
}

/**
 * `fn` mit der gezeichneten Seite, danach abgeraeumt.
 * @template T
 * @param {HealthRenderOptions} options
 * @param {(page: Awaited<ReturnType<typeof renderHealth>>) => T | Promise<T>} fn
 * @returns {Promise<T>}
 */
export async function withHealth(options, fn) {
  const page = await renderHealth(options);
  try {
    return await fn(page);
  } finally {
    page.restore();
  }
}

export { settle };
