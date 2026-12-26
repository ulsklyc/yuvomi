/**
 * Modul: Test-Infrastruktur - die Dokumentenseite ohne Browser.
 * Zweck: Die Dokumente-Suiten pruefen Verhalten statt Schreibweise: die echte
 *        `render()` aus public/pages/documents/index.ts zeichnet in den Baum
 *        aus test/fake-dom.js, auf der Buehne aus test/overview-harness/stage.js
 *        (Globals, Timer, Speicher), mit der Netzschicht und den Modal-Haken
 *        des Loaders (test/test-browser-loader.mjs). Gemessen wird in der
 *        Suite: was gezeichnet ist, was ein Tipp ausloest (Anfrage, Dialog,
 *        Pille), was die Kaskade (test/css-cascade.js) am gezeichneten
 *        Element ausrechnet.
 *
 * GRENZEN: Das Netz antwortet je Pfad aus `answers` (genauer Pfad zuerst, dann
 * der Pfad ohne Query), sonst mit einer leeren Liste. Ein Dialog oeffnet nicht
 * von selbst: `opened` sammelt, was openModal() bekam, und `openDialog()`
 * zeichnet seinen Inhalt (`content` oder `mount`) in ein Panel, hebt die Fusszeile ans Panel und ruft
 * dessen `onSave` wie das Modal.
 * Layout gibt es nicht (Breite nur fuer matchMedia).
 *
 * Ausfuehren: keine eigene Suite - Helfer der Dokumente-Suiten; sie
 * registrieren test/test-browser-loader.mjs selbst.
 */
import { setPermissions, clearPermissions } from '../public/permissions.ts';
import { mountFooter } from '../public/components/modal/footer.ts';
import { apiStub, installGlobals, settle, stage, orCleanUp } from './overview-harness/stage.js';

/** @typedef {import('./fake-dom.js').FakeElement} FakeElement */
/** @typedef {import('./overview-harness/stage.js').StageOptions} StageOptions */

/** Ein lokales PDF des Admins, wie /documents es liefert. */
export const SAMPLE_DOCUMENT = Object.freeze({
  id: 1, name: 'Police Hausrat', description: null, category: 'insurance', folder_id: null, folder_name: null,
  original_name: 'scan.pdf', mime_type: 'application/pdf', file_size: 120_000, storage_backend: 'local',
  visibility: 'family', status: 'active', updated_at: '2026-09-25 10:00:00', created_by: 1, expires_at: null,
});

/**
 * Ein Dokument wie SAMPLE_DOCUMENT, mit `over` darueber.
 * @param {Record<string, unknown>} [over]
 */
export const documentRow = (over = {}) => ({ ...SAMPLE_DOCUMENT, ...over });

/**
 * @typedef {{
 *   route?: string,
 *   access?: 'write' | 'read',
 *   user?: { id: number, role?: string, display_name?: string },
 *   documents?: Record<string, unknown>[],
 *   archived?: Record<string, unknown>[],
 *   folders?: Record<string, unknown>[],
 *   options?: Record<string, unknown>,
 *   members?: Record<string, unknown>[],
 *   answers?: Record<string, unknown | ((path: string) => unknown)>,
 *   writes?: { post?: (path: string, body?: unknown) => unknown, put?: (path: string, body?: unknown) => unknown, patch?: (path: string, body?: unknown) => unknown, delete?: (path: string) => unknown },
 *   hooks?: Record<string, unknown>,
 *   now?: string,
 * } & StageOptions} DocumentsRenderOptions
 */

const MEMBERS = [{ id: 1, display_name: 'Ada', role: 'admin' }, { id: 2, display_name: 'Bo', role: 'member' }];

/** Der Modulzustand der Seite (geladen mit der Seite). @type {any} */
let pageState = null;
/** Sein Anfang, wie das Laden des Moduls ihn setzt (vor dem ersten Zeichnen). @type {Record<string, unknown> | null} */
let pageStart = null;

/**
 * Zeichnet die Dokumentenseite an `route`, mit Modulrecht `access`.
 * `asked` schreibt jede Anfrage mit (GET als Pfad, sonst `METHODE pfad`, der
 * Rumpf in `bodies`), `opened` jeden openModal()-Aufruf. `restore()` raeumt
 * alles ab.
 * @param {DocumentsRenderOptions} [options]
 */
export async function renderDocuments({
  route = '/documents', access = 'write', user = { id: 1, role: 'admin', display_name: 'Ada' },
  documents = [SAMPLE_DOCUMENT], archived = [], folders = [], options = {}, members = MEMBERS,
  answers = {}, writes = {}, hooks = {}, now, ...stageOptions
} = {}) {
  const s = stage(now ? { ...stageOptions, globals: { Date: frozenDate(now), ...stageOptions.globals } } : stageOptions);
  const [pathname, search = ''] = route.split('?');
  for (const loc of [s.window.location, globalThis.location]) {
    loc.pathname = pathname;
    loc.search = search ? `?${search}` : '';
    loc.href = `http://localhost${route}`;
  }
  s.doc.body.insertAdjacentHTML('beforeend', '<div id="route-announcer" aria-live="polite"></div><div class="shell-bottom-stack"><div class="bulk-pill-layer" id="bulk-pill-layer"></div><div id="toast-container-polite"></div></div>'
    + '<main class="app-content" id="main-content"><div></div></main>');
  const container = /** @type {FakeElement} */ (s.doc.querySelector('#main-content > div'));
  /** @type {Record<string, unknown | ((path: string) => unknown)>} */
  const all = {
    '/documents?status=active': { data: documents },
    '/documents?status=archived': { data: archived },
    '/documents/folders': { data: folders },
    '/documents/meta/options': { data: { is_admin: user.role === 'admin', max_file_size: 5 * 1024 * 1024, allowed_mime_types: ['application/pdf', 'image/jpeg'], dms_accounts: [], active_upload_backend: 'local', ...options } },
    '/family/members': { data: members },
    '/auth/users': { data: members },
    ...answers,
  };
  /** @param {string} path */
  const answer = (path) => {
    const hit = path in all ? all[path] : all[path.split('?')[0]];
    if (hit === undefined) return { data: [] };
    return typeof hit === 'function' ? hit(path) : structuredClone(hit);
  };
  /** @type {Map<string, unknown>} der Rumpf je schreibender Anfrage (`METHODE pfad`) */
  const bodies = new Map();
  /** @param {string} method @param {((path: string, body?: unknown) => unknown) | undefined} fn */
  const keep = (method, fn) => (/** @type {string} */ path, /** @type {unknown} */ body) => {
    bodies.set(`${method} ${path}`, body);
    return fn ? fn(path, body) : { data: {} };
  };
  const api = apiStub({ get: async (path) => answer(path), post: keep('POST', writes.post), put: keep('PUT', writes.put), patch: keep('PATCH', writes.patch) });
  const del = async (/** @type {string} */ path) => { api.asked.push(`DELETE ${path}`); return writes.delete ? writes.delete(path) : { data: null }; };
  /** @type {any[]} */
  const opened = [];
  const restoreHooks = installGlobals({
    __apiStub: { ...api.stub, delete: del },
    __openModal: (/** @type {unknown} */ opts) => { opened.push(opts); },
    ...hooks,
  });
  const restore = () => {
    resetPageState(pageState);
    clearPermissions();
    restoreHooks();
    s.restore();
  };
  await orCleanUp(restore, async () => {
    setPermissions({ admin: false, modules: { documents: access }, widgets: {}, capabilities: {} });
    const { render } = await import('../public/pages/documents/index.ts');
    pageState = (await import('../public/pages/documents/state.ts')).state;
    pageStart ??= { ...pageState, selected: null, expanded: null };
    await render(/** @type {any} */ (container), { user: /** @type {any} */ (user) });
    await settle(40);
  });
  return {
    container, doc: s.doc, asked: api.asked, bodies, opened, stage: s, state: pageState,
    /**
     * Tippt `text` ins Suchfeld der Seite und wartet die Entprellung ab.
     * @param {string} text
     */
    async search(text) {
      const input = /** @type {FakeElement} */ (container.querySelector('#documents-search'));
      await typeInto(input, text);
    },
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
    /** Die Anfragen, die schreiben (alles ausser GET). */
    writesAsked: () => api.asked.filter((a) => /^(POST|PUT|PATCH|DELETE) /.test(a)),
    /**
     * Zeichnet den Inhalt des letzten Dialogs in ein Panel am Dokument und
     * ruft `onSave(panel)` wie das Modal. Gibt Panel und Optionen zurueck.
     */
    openDialog() {
      const config = opened.at(-1);
      if (!config) throw new Error('kein Dialog geoeffnet');
      // Ein Dialog mit `mount` zeichnet seinen Rumpf selbst (lit), einer mit `content` bringt ihn als String.
      const content = typeof config.mount === 'function' ? '' : config.content;
      // Es gibt nur ein Overlay: das naechste Fenster ersetzt das vorige, sonst traegt die ID doppelt.
      s.doc.querySelector('#shared-modal-overlay')?.remove();
      s.doc.body.insertAdjacentHTML('beforeend', `<div class="modal-overlay" id="shared-modal-overlay"><div class="modal-panel"><div class="modal-panel__body">${content}</div></div></div>`);
      const panel = /** @type {FakeElement} */ (s.doc.querySelector('#shared-modal-overlay .modal-panel'));
      if (typeof config.mount === 'function') config.mount(panel.querySelector('.modal-panel__body'), { signal: new AbortController().signal });
      // Die Funktion des echten Modals: die Fusszeile steht am Panel, nicht im Formular (#543).
      mountFooter(/** @type {any} */ (panel));
      config.onSave?.(panel);
      return { panel, config };
    },
    restore,
  };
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
 * Der Modulzustand ueberlebt eine Seite (wie im Browser den Seitenwechsel):
 * zwischen zwei Faellen faengt er wieder bei seinem Anfang an, so wie das
 * Laden des Moduls ihn gesetzt hat.
 * @param {any} st
 */
function resetPageState(st) {
  if (!st || !pageStart) return;
  // Was die Seite erst spaeter angelegt hat, kennt der Anfang nicht (#3192).
  for (const key of Object.keys(st)) if (!(key in pageStart)) delete st[key];
  for (const [key, value] of Object.entries(pageStart)) {
    if (key === 'selected' || key === 'expanded') st[key].clear();
    else st[key] = Array.isArray(value) ? [] : value;
  }
}

/**
 * `fn` mit der gezeichneten Seite, danach abgeraeumt.
 * @template T
 * @param {DocumentsRenderOptions} options
 * @param {(page: Awaited<ReturnType<typeof renderDocuments>>) => T | Promise<T>} fn
 * @returns {Promise<T>}
 */
export async function withDocuments(options, fn) {
  const page = await renderDocuments(options);
  try {
    return await fn(page);
  } finally {
    page.restore();
  }
}

/**
 * Tippt `text` in ein Suchfeld und laesst die Entprellung sofort ablaufen. Die
 * Frist steht in der Seite: gefangen wird der Timer, den die Eingabe stellt,
 * statt neben ihm eine eigene Zeit abzuwarten.
 * @param {FakeElement} input
 * @param {string} text
 */
export async function typeInto(input, text) {
  /** @type {(() => unknown)[]} */
  const due = [];
  const restore = installGlobals({ setTimeout: (/** @type {() => unknown} */ fn) => { due.push(fn); return 0; } });
  try {
    input.value = text;
    input.dispatchEvent({ type: 'input', bubbles: true });
  } finally {
    restore();
  }
  if (!due.length) throw new Error('die Eingabe hat keine Suche angestossen');
  for (const fn of due) fn();
  await settle(20);
}

/**
 * Die unbehandelten Ablehnungen, die `fn` hinterlaesst. Die Zuhoerer des Laeufers ruhen nur so lange.
 * @param {() => Promise<unknown>} fn
 * @returns {Promise<unknown[]>}
 */
export async function looseRejections(fn) {
  /** @type {unknown[]} */
  const loose = [];
  const keep = (/** @type {unknown} */ reason) => { loose.push(reason); };
  const listeners = process.listeners('unhandledRejection');
  process.removeAllListeners('unhandledRejection');
  process.on('unhandledRejection', keep);
  try {
    await fn();
    await settle(1);
  } finally {
    process.off('unhandledRejection', keep);
    for (const listener of listeners) process.on('unhandledRejection', /** @type {any} */ (listener));
  }
  return loose;
}

export { settle };
