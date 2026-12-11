/**
 * Modul: Test-Infrastruktur - die Entsorgung ohne Browser.
 * Zweck: Die Entsorgungs-Suiten pruefen Verhalten statt Schreibweise: die echte
 *        `render()` aus public/pages/waste/index.ts zeichnet in den Baum aus
 *        test/fake-dom.js, auf der Buehne aus test/overview-harness/stage.js
 *        (Globals, Timer, Speicher, matchMedia nach Breite), mit der
 *        Netzschicht und den Modal-Haken des Loaders
 *        (test/test-browser-loader.mjs). Gemessen wird in der Suite: was
 *        gezeichnet ist, was ein Tipp oeffnet und schickt, was die Kaskade
 *        (test/css-cascade.js) am gezeichneten Element ausrechnet.
 *
 * GRENZEN: Das Netz antwortet je Pfad aus `answers` (genauer Pfad zuerst, dann
 * der Pfad ohne Query), sonst mit einer leeren Liste; die vier Ladepfade der
 * Seite antworten mit `types`, `schedules`, `occurrences`, `sources`.
 * `onFirstRequest(container)` laeuft beim ERSTEN Abruf, also am ersten await
 * von render() - was dort steht, steht vor dem ersten Laden. Ein Dialog
 * oeffnet nicht von selbst: `opened` sammelt, was openModal() bekam,
 * `openDialog()` zeichnet den letzten in ein Panel und ruft `onSave(panel)`
 * wie das Modal. Layout gibt es nicht (Breite nur fuer matchMedia).
 *
 * Ausfuehren: keine eigene Suite - Helfer der Entsorgungs-Suiten; sie
 * registrieren test/test-browser-loader.mjs selbst.
 */
import { setPermissions, clearPermissions } from '../public/permissions.js';
import { apiStub, installGlobals, settle, stage } from './overview-harness/stage.js';

/** @typedef {import('./fake-dom.js').FakeElement} FakeElement */
/** @typedef {import('./overview-harness/stage.js').StageOptions} StageOptions */

/** Eine Abfallart, wie /waste/types sie liefert. @param {Record<string, unknown>} [over] */
export const typeRow = (over = {}) => ({
  id: 1, name: 'Restmuell', icon: 'trash-2', color: '#6B7280', archived: 0, sort_order: 1, ...over,
});

/** Eine Serie, wie /waste/schedules sie liefert. @param {Record<string, unknown>} [over] */
export const scheduleRow = (over = {}) => ({
  id: 1, type_id: 1, recurrence_kind: 'weekly', anchor_date: '2026-10-06', interval: 2, weekdays: 'TU',
  month_day: null, valid_until: null, active: 1, ...over,
});

/** Eine Quelle, wie /waste/sources sie liefert. @param {Record<string, unknown>} [over] */
export const sourceRow = (over = {}) => ({
  id: 1, kind: 'file', name: 'kalender.ics', needs_mapping: false, last_error: null, ...over,
});

/**
 * @typedef {{
 *   access?: 'write' | 'read',
 *   now?: string,
 *   types?: Record<string, unknown>[],
 *   schedules?: Record<string, unknown>[],
 *   occurrences?: Record<string, unknown>[],
 *   sources?: Record<string, unknown>[],
 *   answers?: Record<string, unknown | ((path: string) => unknown)>,
 *   fail?: boolean,
 *   onFirstRequest?: (container: FakeElement, path: string) => void,
 * } & StageOptions} WasteRenderOptions
 */

/**
 * Zeichnet die Entsorgung mit Modulrecht `access`. `asked` schreibt jeden
 * Abruf mit (GET als Pfad, sonst `METHODE pfad`), `sent` die Koerper der
 * schreibenden, `opened` jeden openModal()-Aufruf. `fail` laesst das Laden
 * der Abfallarten scheitern. `restore()` raeumt alles ab.
 * @param {WasteRenderOptions} [options]
 */
export async function renderWaste({
  access = 'write', now = '2026-10-07T12:00:00', types = [], schedules = [], occurrences = [], sources = [],
  answers = {}, fail = false, onFirstRequest, ...stageOptions
} = {}) {
  const s = stage({ ...stageOptions, globals: { Date: frozenDate(now), ...stageOptions.globals } });
  for (const loc of [s.window.location, globalThis.location]) {
    loc.pathname = '/waste';
    loc.search = '';
    loc.href = 'http://localhost/waste';
  }
  s.doc.body.insertAdjacentHTML('beforeend', '<main class="app-content" id="main-content"><div></div></main>');
  const container = /** @type {FakeElement} */ (s.doc.querySelector('#main-content > div'));
  /** @type {Record<string, unknown | ((path: string) => unknown)>} */
  const all = {
    '/waste/types': () => {
      if (fail) throw Object.assign(new Error('Internal server error.'), { status: 500, data: { error: 'Internal server error.' } });
      return { data: structuredClone(types) };
    },
    '/waste/schedules': { data: schedules },
    '/waste/occurrences': { data: occurrences },
    '/waste/sources': { data: sources },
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
  /** @type {Array<[string, string, unknown]>} */
  const sent = [];
  /** @param {string} method */
  const write = (method) => async (/** @type {string} */ path, /** @type {unknown} */ body) => {
    sent.push([method, path, body]);
    const hit = all[`${method} ${path}`];
    return typeof hit === 'function' ? hit(path) : (hit ?? { data: {} });
  };
  const api = apiStub({ get: async (path) => answer(path), post: write('POST'), put: write('PUT'), patch: write('PATCH') });
  /** @type {any[]} */
  const opened = [];
  const restoreHooks = installGlobals({
    __apiStub: { ...api.stub, delete: write('DELETE') },
    __openModal: (/** @type {unknown} */ opts) => { opened.push(opts); },
    Event: PlainEvent,
  });
  setPermissions({ admin: false, modules: { waste: access }, widgets: {}, capabilities: {} });
  const { render } = await import('../public/pages/waste/index.ts');
  await render(/** @type {any} */ (container));
  await settle(40);
  return {
    container, doc: s.doc, asked: api.asked, sent, opened, stage: s,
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
      s.doc.body.insertAdjacentHTML('beforeend', '<div class="modal-overlay" id="shared-modal-overlay"><div class="modal-panel"><div class="modal-panel__body"></div></div></div>');
      const panel = /** @type {FakeElement} */ ([...s.doc.querySelectorAll('.modal-panel')].at(-1));
      const body = /** @type {FakeElement} */ (panel.querySelector('.modal-panel__body'));
      if (typeof config.mount === 'function') config.mount(body, { signal: new AbortController().signal });
      else body.insertAdjacentHTML('beforeend', String(config.content ?? ''));
      config.onSave?.(panel);
      return { panel, config };
    },
    restore() {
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
 * @param {WasteRenderOptions} options
 * @param {(page: Awaited<ReturnType<typeof renderWaste>>) => T | Promise<T>} fn
 * @returns {Promise<T>}
 */
export async function withWaste(options, fn) {
  const page = await renderWaste(options);
  try {
    return await fn(page);
  } finally {
    page.restore();
  }
}

export { settle };
