/**
 * Modul: Test-Infrastruktur - die Kontakte ohne Browser.
 * Zweck: Die echte `render()` aus public/pages/contacts/index.ts zeichnet in den
 *        Baum aus test/fake-dom.js, auf der Buehne aus test/overview-harness/stage.js
 *        (Globals, Timer, matchMedia nach Breite), mit der Netzschicht und den
 *        Haken des Loaders (test/test-browser-loader.mjs) und dem ECHTEN Baustein
 *        utils/master-detail.ts. Gemessen wird in der Suite: was gezeichnet ist,
 *        was ein Tipp oeffnet, was ein Speichern an den Server schickt.
 *
 * GRENZEN: Das Netz antwortet je Pfad aus `answers` (genauer Pfad zuerst, dann
 * ohne Query), sonst mit `{ data: [] }`; POST/PUT antworten mit dem Kontakt
 * aus dem Rumpf. Ob die Detailspalte steht, entscheidet `split` (die gerechnete
 * Darstellung von `.split-view__detail`); `resize()` schaltet sie um und meldet
 * es dem ResizeObserver des Bausteins. `opened` sammelt, was openModal() bekam,
 * `sheets` jede Leseansicht (openDetailView, mit `pane` in der Spalte),
 * `updates` ihre nachgetragenen Zeilen,
 * `fieldErrors` jede Meldung am Feld, `toasts` jeden Toast, `faded` jede Leiste
 * mit Scroll-Fade. Ein Modal mit `content` (das Filterblatt) steht sofort als
 * `#shared-modal-overlay .modal-panel` am Dokument; einen Dialog mit `mount`
 * zeichnet `openDialog()`. Mit `hold` wartet GET /contacts auf `load()`.
 * Layout gibt es nicht.
 *
 * Ausfuehren: keine eigene Suite - Helfer von test-contacts-page.js; sie
 * registriert test/test-browser-loader.mjs selbst.
 */
import { setPermissions, clearPermissions } from '../public/permissions.ts';
import { clearResourceStore } from '../public/utils/resource-store.ts';
import { installGlobals, settle, stage, PlainEvent, orCleanUp } from './overview-harness/stage.js';

// Die Seite zieht Web Components mit, die zur Ladezeit von HTMLElement ableiten.
globalThis.HTMLElement = globalThis.HTMLElement ?? /** @type {any} */ (class {});
globalThis.customElements = globalThis.customElements ?? /** @type {any} */ ({ define() {}, get() {} });

/** @typedef {import('./fake-dom.js').FakeElement} FakeElement */
/** @typedef {import('./overview-harness/stage.js').StageOptions} StageOptions */

/**
 * Ein Kontakt, wie GET /contacts ihn liefert.
 * @param {Record<string, unknown>} [over]
 */
export const contactRow = (over = {}) => ({
  id: 42, name: 'Dr. Anna Weber', first_name: 'Anna', last_name: 'Weber', category: 'doctor',
  phone: '+49 231 4452210', email: 'praxis@example.org', address: null, notes: null,
  birthday: null, birthday_id: null, family_user_id: null, family_active: 0, has_photo: 0,
  phones: [], emails: [],
  ...over,
});

/** Drei Kontakte in zwei Kategorien; `other` ist leer. */
export const CONTACTS = [
  contactRow(),
  contactRow({ id: 7, name: 'Ben Brandt', first_name: 'Ben', last_name: 'Brandt', category: 'family', phone: null, email: null }),
  contactRow({ id: 9, name: 'Carla Zander', first_name: 'Carla', last_name: 'Zander', category: 'family', phone: '+49 30 1', email: null }),
];

export const CATEGORIES = [
  { key: 'doctor', icon: 'stethoscope', name: 'Arzt' },
  { key: 'family', icon: 'heart', name: 'Familie' },
  { key: 'other', icon: 'tag', name: 'Sonstiges' },
];

/**
 * @typedef {{
 *   contacts?: Record<string, unknown>[],
 *   categories?: Record<string, unknown>[],
 *   search?: string,
 *   split?: boolean,
 *   access?: 'write' | 'read',
 *   preset?: Record<string, unknown>,
 *   answers?: Record<string, unknown | ((path: string) => unknown)>,
 *   hold?: boolean,
 *   keepResourceStore?: boolean,
 * } & StageOptions} ContactsRenderOptions
 */

/** Der Modulzustand der Seite (er ueberlebt den Seitenwechsel). @type {any} */
let pageState = null;
/** Sein Anfang, wie das Laden des Moduls ihn setzt. @type {Record<string, unknown> | null} */
let pageStart = null;

/**
 * Zeichnet die Kontakte unter `/contacts${search}`. `preset` setzt Felder des
 * Modulzustands VOR render() - so, wie ein frueherer Besuch sie hinterliess.
 * `asked` schreibt jeden Abruf mit (GET als Pfad, sonst `METHODE pfad`),
 * `bodies` die Rumpfe der Schreibwege in derselben Reihenfolge.
 * @param {ContactsRenderOptions} [options]
 */
export async function renderContacts({
  contacts = CONTACTS, categories = CATEGORIES, search = '', split = true, access = 'write', preset = {},
  answers = {}, hold = false, keepResourceStore = false, ...stageOptions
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
      Event: PlainEvent,
      ...stageOptions.globals,
    },
  });
  for (const loc of [s.window.location, globalThis.location]) {
    loc.pathname = '/contacts';
    loc.search = search;
    loc.href = `http://localhost/contacts${search}`;
  }
  s.doc.body.insertAdjacentHTML('beforeend', '<main class="app-content" id="main-content"><div class="page-transition"></div></main>');
  const container = /** @type {FakeElement} */ (s.doc.querySelector('#main-content > div'));
  /** @type {Record<string, unknown | ((path: string) => unknown)>} */
  const all = {
    '/contacts': () => ({ data: structuredClone(contacts) }),
    '/contacts/categories': () => ({ data: structuredClone(categories) }),
    '/contacts/meta': { data: { categoryColors: [] } },
    '/preferences': { data: {} },
    ...answers,
  };
  /** @param {string} path */
  const answer = (path) => {
    const hit = path in all ? all[path] : all[path.split('?')[0]];
    if (hit === undefined) {
      const one = /^\/contacts\/(\d+)$/.exec(path);
      if (one) return { data: structuredClone(contacts.find((c) => c.id === Number(one[1])) ?? null) };
      return { data: [] };
    }
    return typeof hit === 'function' ? hit(path) : structuredClone(hit);
  };
  /** @type {string[]} */
  const asked = [];
  /** @type {Record<string, unknown>[]} */
  const bodies = [];
  /** @param {string} method */
  const writer = (method) => async (/** @type {string} */ path, /** @type {Record<string, unknown>} */ body) => {
    asked.push(`${method} ${path}`);
    bodies.push(body);
    if (method === 'POST' && path === '/contacts') return { data: { ...contactRow(), ...body, id: 99 } };
    const one = /^\/contacts\/(\d+)$/.exec(path);
    if (method === 'PUT' && one) {
      const was = contacts.find((c) => c.id === Number(one[1])) ?? {};
      return { data: { ...was, ...body, category: body?.category ?? was.category, id: Number(one[1]) } };
    }
    return { data: {} };
  };
  /** @type {() => void} */
  let release = () => {};
  const held = hold ? new Promise((resolve) => { release = () => resolve(undefined); }) : null;
  const apiStub = {
    get: async (/** @type {string} */ path) => {
      asked.push(String(path));
      if (held && String(path) === '/contacts') await held;
      return answer(String(path));
    },
    post: writer('POST'), patch: writer('PATCH'), put: writer('PUT'), delete: writer('DELETE'),
  };
  /** @type {any[]} */
  const opened = [];
  /** @type {any[]} */
  const sheets = [];
  /** @type {any[][]} */
  const updates = [];
  /** @type {Array<[unknown, string]>} */
  const fieldErrors = [];
  /** @type {Array<[string, string]>} */
  const toasts = [];
  /** @type {unknown[]} */
  const faded = [];
  /** @type {Array<{ commit: (o: { keepalive?: boolean }) => Promise<void> }>} */
  const undos = [];
  const restoreHooks = installGlobals({
    __apiStub: apiStub,
    __openModal: (/** @type {any} */ opts) => {
      opened.push(opts);
      // Das Filterblatt (utils/filter-sheet.ts) sucht sein Panel gleich nach dem Oeffnen.
      if (typeof opts?.content === 'string') {
        s.doc.querySelector('#shared-modal-overlay')?.remove();
        s.doc.body.insertAdjacentHTML('beforeend', `<div class="modal-overlay" id="shared-modal-overlay"><div class="modal-panel">${opts.content}</div></div>`);
      }
    },
    __closeModal: () => { s.doc.querySelector('#shared-modal-overlay')?.remove(); return true; },
    __openDetailView: (/** @type {unknown} */ opts) => { sheets.push(opts); },
    __updateDetailView: (/** @type {any[]} */ sections) => { updates.push(sections); },
    __reportFieldError: (/** @type {unknown} */ el, /** @type {string} */ message) => { fieldErrors.push([el, message]); },
    __scrollFadeStub: (/** @type {unknown} */ el) => { faded.push(el); },
    __undoStub: (/** @type {{ commit: (o: { keepalive?: boolean }) => Promise<void> }} */ opts) => { undos.push(opts); },
  });
  const yuvomi = (s.window.yuvomi ??= {});
  const savedToast = yuvomi.showToast;
  yuvomi.showToast = (/** @type {string} */ message, /** @type {string} */ type) => { toasts.push([message, type]); return true; };
  const controller = new AbortController();
  const restore = async () => {
    for (const undo of undos.splice(0)) await undo.commit({});
    controller.abort();
    if (pageState && pageStart) Object.assign(pageState, { ...pageStart, selected: new Set() });
    if (savedToast === undefined) delete yuvomi.showToast;
    else yuvomi.showToast = savedToast;
    clearPermissions();
    if (!keepResourceStore) clearResourceStore();
    restoreHooks();
    s.restore();
  };
  const { page, rendering } = await orCleanUp(restore, async () => {
    setPermissions({ admin: false, modules: { contacts: access }, widgets: {}, capabilities: {} });
    const page = await import('../public/pages/contacts/index.ts');
    pageState = page.__test.state;
    pageStart ??= { ...pageState, contacts: [], categories: [], selected: new Set() };
    Object.assign(pageState, { ...pageStart, selected: new Set() }, preset);
    const rendering = page.render(/** @type {any} */ (container), { signal: controller.signal });
    await settle(40);
    return { page, rendering };
  });
  return {
    container, doc: s.doc, asked, bodies, opened, sheets, updates, fieldErrors, toasts, faded, stage: s, state: pageState,
    rendering, contacts: page.__test,
    /** Laesst ein gehaltenes GET /contacts antworten. */
    async load() { release(); await settle(40); },
    /**
     * Tippt auf das erste Element, das `selector` in der Seite (oder am Dokument) trifft - Pflicht.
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
     * Schaltet die Detailspalte (breit/schmal) und meldet es wie der Browser.
     * @param {boolean} wide
     */
    async resize(wide) {
      mode.split = wide;
      for (const cb of [...observers]) cb();
      await settle(20);
    },
    /**
     * Zeichnet den letzten Dialog mit `mount` wie das Modal (mount, dann onSave)
     * in ein Panel am Dokument.
     */
    async openDialog() {
      const config = [...opened].reverse().find((o) => typeof o?.mount === 'function');
      if (!config) throw new Error('kein Dialog geoeffnet');
      s.doc.querySelector('#shared-modal-overlay')?.remove();
      s.doc.body.insertAdjacentHTML('beforeend', '<div class="modal-overlay" id="shared-modal-overlay"><div class="modal-panel"><div class="modal-panel__body"></div></div></div>');
      const panel = /** @type {FakeElement} */ (s.doc.querySelector('#shared-modal-overlay .modal-panel'));
      config.mount(panel.querySelector('.modal-panel__body'), { signal: new AbortController().signal });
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
 * @param {ContactsRenderOptions} options
 * @param {(page: Awaited<ReturnType<typeof renderContacts>>) => T | Promise<T>} fn
 * @returns {Promise<T>}
 */
export async function withContacts(options, fn) {
  const page = await renderContacts(options);
  try {
    return await fn(page);
  } finally {
    await page.restore();
  }
}

export { settle };
