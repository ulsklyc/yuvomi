/**
 * Modul: Test-Infrastruktur - die Notizenseite als Programm (Phase 4, Notizen PR 3).
 * Zweck: Die echte `render()` aus public/pages/notes/index.ts zeichnet in den Baum aus
 *        test/fake-dom.js, auf der Buehne aus test/overview-harness/stage.js, mit der
 *        Netzschicht und den Haken des Loaders (test/test-browser-loader.mjs) und dem ECHTEN
 *        Markdown-Renderer. `asked` nennt, was die Seite abfragt (GET als Pfad, sonst
 *        `METHODE pfad`), `bodies` die geschriebenen Koerper, `opened`, was openModal() bekam,
 *        `undos` die Loeschungen in ihrer Ruecknahmefrist. `openDialog()` zeichnet den letzten
 *        Dialog wie das Modal (mount, dann onSave) in ein Panel am Dokument.
 *        `answers` (GET je Pfad) und `refusals` (Ablehnung je `METHODE pfad`) darf ein Fall tauschen.
 *        `faded` nennt die Leisten mit Scroll-Fade (Loader-Stub) und ob ihr Griff abgeraeumt ist.
 * Ausfuehren: nur als Helfer (test-notes-page.js und die Suiten, die die Seite messen).
 */
import { setPermissions, clearPermissions } from '../public/permissions.ts';
import { renderMarkdownLight } from '../public/utils/html.ts';
import { installGlobals, settle, stage, PlainEvent, orCleanUp } from './overview-harness/stage.js';

// category-manager.ts (aus dem Kategorie-Dialog) erbt beim Laden von HTMLElement.
globalThis.HTMLElement = globalThis.HTMLElement ?? /** @type {any} */ (class {});
globalThis.customElements = globalThis.customElements ?? /** @type {any} */ ({ define() {}, get() {} });

/** @typedef {import('./fake-dom.js').FakeElement} FakeElement */

export const ME = 7;
export const OTHER = 8;

/** Eine Notiz, wie GET /notes sie liefert. @param {Record<string, unknown>} [over] */
export const noteRow = (over = {}) => ({
  id: 5, title: 'Einkauf', content: '- [ ] Milch\n- [x] Brot', color: '#EFE3BE', pinned: 0,
  created_by: ME, creator_name: 'Ada', creator_color: '#4455AA', creator_avatar: null,
  categories: [], visibility: 'all', locked: 0, updated_at: '2026-12-01T10:00:00Z',
  ...over,
});

export const NOTES = [
  noteRow(),
  noteRow({ id: 6, title: 'Fremd', created_by: OTHER, creator_name: 'Bea', locked: 1 }),
];

/**
 * @typedef {{
 *   search?: string,
 *   notes?: Record<string, unknown>[],
 *   categories?: Record<string, unknown>[],
 *   canManageHousehold?: boolean,
 *   access?: 'write' | 'read',
 *   capabilities?: Record<string, string>,
 *   width?: number,
 *   media?: Record<string, string>,
 *   filterCategoryIds?: number[],
 *   holdLoad?: boolean,
 * }} NotesRenderOptions
 */

/**
 * Zeichnet die Notizen unter `/notes${search}`.
 * @param {NotesRenderOptions} [options]
 */
export async function renderNotes({
  search = '', notes = NOTES, categories = [], canManageHousehold = false, access = 'write', capabilities = {}, width = 1280,
  media = {}, filterCategoryIds = [], holdLoad = false,
} = {}) {
  const s = stage({ width, media });
  for (const loc of [s.window.location, globalThis.location]) {
    loc.pathname = '/notes';
    loc.search = search;
    loc.href = `http://localhost/notes${search}`;
  }
  s.doc.body.insertAdjacentHTML('beforeend', '<main class="app-content" id="main-content"><div class="page-transition"></div></main>');
  const container = /** @type {FakeElement} */ (s.doc.querySelector('#main-content > div'));
  /** @type {string[]} */
  const asked = [];
  /** @type {Record<string, unknown>[]} */
  const bodies = [];
  /** @type {any[]} */
  const opened = [];
  /** @type {Array<{ commit: (o?: unknown) => Promise<void> }>} */
  const undos = [];
  /** Antworten auf GET, je Pfad; ein Fall darf sie vor einem Neuladen tauschen. @type {Record<string, unknown>} */
  const answers = {
    '/notes': { data: notes },
    '/notes/categories': { data: categories, meta: { can_manage_household: canManageHousehold } },
  };
  /** Ablehnungen je `METHODE pfad` (etwa ein 409), die der Fall vor dem Tipp setzt. @type {Record<string, Error & { status?: number }>} */
  const refusals = {};
  /** @param {string} method */
  const writer = (method) => async (/** @type {string} */ path, /** @type {Record<string, unknown>} */ body) => {
    asked.push(`${method} ${path}`);
    bodies.push(body);
    const refusal = refusals[`${method} ${path}`];
    if (refusal) throw refusal;
    if (method === 'PATCH') return { data: { content: '- [x] Milch\n- [x] Brot', updated_at: '2026-12-02T10:00:00Z' } };
    if (method === 'PUT' || method === 'POST') {
      // Wie der Server: die Notiz kommt mit ihren Kategorien als Objekte zurueck.
      const ids = /** @type {number[]} */ (body?.category_ids ?? []);
      const chosen = categories.filter((c) => ids.includes(Number(c.id)));
      return { data: { ...noteRow(), ...body, categories: chosen, id: method === 'POST' ? 99 : Number(path.split('/').at(-1)) } };
    }
    return { data: {} };
  };
  /** @type {() => void} */
  let release = () => {};
  const held = holdLoad ? new Promise((resolve) => { release = () => resolve(undefined); }) : null;
  const apiStub = {
    get: async (/** @type {string} */ path) => {
      asked.push(String(path));
      if (held && String(path) === '/notes') await held;
      return structuredClone(answers[String(path)] ?? { data: [] });
    },
    post: writer('POST'), put: writer('PUT'), patch: writer('PATCH'), delete: writer('DELETE'),
  };
  /** Die Leisten, die den Scroll-Fade bekamen, und ob ihr Griff abgeraeumt wurde. @type {Array<{ el: unknown, destroyed: boolean }>} */
  const faded = [];
  const restoreHooks = installGlobals({
    matchMedia: s.window.matchMedia,
    __scrollFadeStub: (/** @type {unknown} */ el) => {
      const entry = { el, destroyed: false };
      faded.push(entry);
      return { update() {}, destroy() { entry.destroyed = true; } };
    },
    __apiStub: apiStub,
    __openModal: (/** @type {unknown} */ opts) => { opened.push(opts); },
    __undoStub: (/** @type {{ commit: (o?: unknown) => Promise<void> }} */ opts) => { undos.push(opts); },
    // Der Loader reicht den Text sonst nur durch: ohne den echten Renderer
    // stuende kein Kaestchen auf der Karte, und "nicht bedienbar" waere trivial.
    __renderMarkdownLight: renderMarkdownLight,
    Event: PlainEvent,
  });
  const controller = new AbortController();
  /** @type {Promise<unknown>} */
  let drawing = Promise.resolve();
  const page = await import('../public/pages/notes/index.ts');
  const state = page.__test.state;
  const restore = async () => {
    release();
    await drawing.catch(() => {});
    for (const undo of undos.splice(0)) await undo.commit({ keepalive: false });
    controller.abort();
    state.notes = [];
    state.categories = [];
    state.filterCategoryIds = [];
    state.filterCreator = '';
    state.filterQuery = '';
    state.canManageHousehold = false;
    clearPermissions();
    restoreHooks();
    s.restore();
  };
  await orCleanUp(restore, async () => {
    setPermissions({ admin: false, modules: { notes: access }, widgets: {}, capabilities });
    state.filterCategoryIds = [...filterCategoryIds];
    drawing = page.render(/** @type {any} */ (container), { user: { id: ME, role: 'member' }, signal: controller.signal });
    if (!held) await drawing;
    await settle(40);
  });
  return {
    container, doc: s.doc, asked, bodies, opened, undos, answers, refusals, faded, state, notes: page.__test, signal: controller.signal,
    /** Laesst die mit `holdLoad` zurueckgehaltene Liste kommen und wartet, bis die Seite gezeichnet hat. */
    async load() {
      release();
      await drawing;
      await settle(40);
    },
    /**
     * Tippt auf das erste Element, das `selector` in der Seite (sonst im Dokument) trifft.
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
     * Zeichnet den letzten Dialog wie das Modal: ein Panel am Dokument, `mount` in seinen
     * Koerper, dann `onSave(panel)`, das die Seite zum Verdrahten nutzt.
     */
    async openDialog() {
      const config = opened.at(-1);
      if (!config) throw new Error('kein Dialog geoeffnet');
      s.doc.body.insertAdjacentHTML('beforeend', '<div class="modal-overlay" id="shared-modal-overlay"><div class="modal-panel"><div class="modal-panel__body"></div></div></div>');
      const panel = /** @type {FakeElement} */ ([...s.doc.querySelectorAll('.modal-panel')].at(-1));
      config.mount?.(panel.querySelector('.modal-panel__body'), { signal: new AbortController().signal });
      await config.onSave?.(panel);
      await settle(20);
      return { panel, config };
    },
    restore,
  };
}

/**
 * `fn` mit der gezeichneten Seite, danach abgeraeumt.
 * @template T
 * @param {NotesRenderOptions} options
 * @param {(page: Awaited<ReturnType<typeof renderNotes>>) => T | Promise<T>} fn
 * @returns {Promise<T>}
 */
export async function withNotes(options, fn) {
  const page = await renderNotes(options);
  try {
    return await fn(page);
  } finally {
    await page.restore();
  }
}

export { settle };
