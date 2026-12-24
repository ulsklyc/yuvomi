/**
 * Modul: Test-Infrastruktur - der Schichtplan ohne Browser.
 * Zweck: Die Schichtplan-Suiten pruefen Verhalten statt Schreibweise: die echte
 *        `render()` aus public/pages/schedule/index.ts zeichnet in den Baum aus
 *        test/fake-dom.js, auf der Buehne aus test/overview-harness/stage.js
 *        (Globals, Timer, Speicher, matchMedia nach Breite), mit der
 *        Netzschicht und den Modal-Haken des Loaders
 *        (test/test-browser-loader.mjs). Gemessen wird in der Suite: was
 *        gezeichnet ist, was ein Tipp laedt, was ein Speichern schickt.
 *
 * GRENZEN: Das Netz antwortet je Pfad aus `answers` (genauer Pfad zuerst, dann
 * der Pfad ohne Query), sonst mit `{ data: [] }`. Eine Antwort darf ein Promise
 * sein: so haelt ein Fall eine Ladung fest und laesst sie in seiner
 * Reihenfolge antworten. Ein Schreibweg antwortet ueber
 * `write(method, path, body)`, sonst mit `{ data: {} }`. `asked` schreibt jeden
 * Abruf mit (GET als Pfad, sonst `METHODE pfad`). `opened` sammelt, was
 * openModal() bekam (`dialog()` zeichnet den letzten), `closed` jedes
 * closeModal(), `toasts` showToast, `confirms` die Rueckfragen (`asks` mit
 * Art: `modal` = confirmModal, das ein offenes Formular schliesst, `over` =
 * confirmOverModal, das es parkt - und den Optionen),
 * `fieldErrors` jede Meldung am Feld. `navigated` haelt jede Navigation, die
 * die Seite beim Router bestellt (shell/navigation.ts); gefolgt wird ihr nicht -
 * ein Fall reicht sie selbst an `update({ path })` weiter, wie der Router.
 *
 * LUCIDE: die Buehne bringt eine Attrappe des GESCOPTEN `createIcons` mit
 * (public/lucide-scope.js: `scoped`, wirkt nur unter `el`). Sie ersetzt jedes
 * `<i data-lucide>` unter `el` durch `<svg class="lucide lucide-NAME">` - so
 * sieht ein Fall, ob ein Symbol materialisiert ist. Layout gibt es nicht.
 *
 * Ausfuehren: keine eigene Suite - Helfer der Schichtplan-Suiten; sie laufen
 * mit test/test-browser-loader.mjs.
 */
import { setPermissions, clearPermissions } from '../public/permissions.ts';
import { registerNavigation } from '../public/shell/navigation.ts';
import { installGlobals, settle, stage, frozenDate, PlainEvent } from './overview-harness/stage.js';

/** @typedef {import('./fake-dom.js').FakeElement} FakeElement */
/** @typedef {import('./overview-harness/stage.js').StageOptions} StageOptions */

/**
 * FormData, wie der Browser es aus einem Formular liest: benannte Felder, die
 * nicht `disabled` sind (auch nicht ueber ein gesperrtes fieldset); Schalter
 * und Radios nur angehakt (Wert `value` oder "on"); Knoepfe und Dateien nicht;
 * ein benanntes Custom Element (form-assoziiert) mit seinem `value`.
 */
export class FormDataOfForm {
  /** @param {any} [form] */
  constructor(form) {
    /** @type {Array<[string, string]>} */
    this.entries_ = [];
    if (!form) return;
    for (const el of form.querySelectorAll('input, select, textarea, [name]')) {
      const name = el.getAttribute('name');
      if (!name || el.disabled || el.closest('fieldset[disabled]')) continue;
      const tag = String(el.tagName).toLowerCase();
      if (!['input', 'select', 'textarea'].includes(tag)) {
        // Ein form-assoziiertes Custom Element (yuvomi-datepicker,
        // `formAssociated` + setFormValue) traegt seinen Wert unter `name`.
        if (tag.includes('-')) this.entries_.push([name, String(el.value ?? el.getAttribute('value') ?? '')]);
        continue;
      }
      const type = (el.getAttribute('type') ?? '').toLowerCase();
      if (['button', 'submit', 'reset', 'image', 'file'].includes(type)) continue;
      if ((type === 'checkbox' || type === 'radio') && !el.checked) continue;
      this.entries_.push([name, (type === 'checkbox' || type === 'radio') ? (el.getAttribute('value') ?? 'on') : String(el.value ?? '')]);
    }
  }
  /** @param {string} name */
  get(name) { return this.entries_.find(([n]) => n === name)?.[1] ?? null; }
  /** @param {string} name */
  getAll(name) { return this.entries_.filter(([n]) => n === name).map(([, v]) => v); }
  /** @param {string} name */
  has(name) { return this.entries_.some(([n]) => n === name); }
  entries() { return this.entries_[Symbol.iterator](); }
  [Symbol.iterator]() { return this.entries_[Symbol.iterator](); }
}

/**
 * Eine Schichtart, wie GET /schedule/shift-types sie liefert.
 * @param {Record<string, unknown>} [over]
 */
export const shiftTypeRow = (over = {}) => ({
  id: 1, name: 'Fruehdienst', short_code: 'F', color: '#2f7d4f', icon: null, start_time: '06:00', end_time: '14:00',
  is_all_day: 0, break_minutes: 30, sort_order: 0, user_id: 1, fields: [], ...over,
});

/**
 * Die Attrappe des gescopten `lucide.createIcons` (public/lucide-scope.js).
 * `calls` zaehlt die Aufrufe, je mit dem Element `el`.
 */
export function scopedLucide() {
  /** @type {unknown[]} */
  const calls = [];
  /** @param {{ el?: any }} [opts] */
  const createIcons = ({ el } = {}) => {
    calls.push(el);
    if (!el?.querySelectorAll) return;
    for (const i of [...el.querySelectorAll('i[data-lucide]')]) {
      const name = i.getAttribute('data-lucide');
      i.insertAdjacentHTML('afterend', `<svg class="lucide lucide-${name}" aria-hidden="true"></svg>`);
      i.remove();
    }
  };
  createIcons.scoped = true;
  // Der zweite Weg des Bundles (utils/lucide-icons.ts, iconElement): das Plus
  // des FAB kommt fertig gezeichnet, ohne Platzhalter (#3415).
  // Nicht aufzaehlbar: die Symbolwahl (iconNames()) findet weiter keine Liste.
  const icons = Object.defineProperty({}, 'Plus', { value: 'plus' });
  const createElement = () => document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  return { createIcons, createElement, icons, calls };
}

/**
 * @typedef {{
 *   access?: 'write' | 'read',
 *   types?: Record<string, unknown>[],
 *   answers?: Record<string, unknown | ((path: string) => unknown)>,
 *   write?: (method: string, path: string, body?: unknown) => unknown,
 *   confirm?: boolean,
 *   user?: Record<string, unknown>,
 *   path?: string,
 *   now?: string,
 *   waitForRender?: boolean,
 * } & StageOptions} ScheduleRenderOptions
 */

/**
 * Der Modulzustand aus schedule/state.ts (`scheduleMod`), wie das Laden des
 * Moduls ihn setzt: aus einer eigenen, nie gezeichneten Instanz desselben
 * Moduls (Anfrage-Zusatz in der URL), nicht aus einer Liste hier.
 * @returns {Promise<Record<string, unknown>>}
 */
async function pristineScheduleMod() {
  const fresh = await import(/** @type {string} */ (`../public/pages/schedule/state.ts?pristine`));
  return structuredClone({ ...fresh.scheduleMod });
}

/**
 * Zeichnet den Schichtplan mit Modulrecht `access`. `restore()` raeumt alles ab.
 * @param {ScheduleRenderOptions} [options]
 */
export async function renderSchedule({
  access = 'write', types = [], answers = {}, write = () => ({ data: {} }), confirm = true,
  user = { id: 1, role: 'admin' }, path = '/schedule', now = '2026-10-14T12:00:00', waitForRender = true, ...stageOptions
} = {}) {
  /** @type {unknown[][]} */
  const toasts = [];
  const lucide = scopedLucide();
  const s = stage({
    ...stageOptions,
    globals: { Date: frozenDate(now), lucide, ...stageOptions.globals },
    yuvomi: { ...stageOptions.yuvomi, showToast: (/** @type {unknown[]} */ ...args) => { toasts.push(args); } },
  });
  /** @type {any} */ (s.window).lucide = lucide;
  for (const loc of [s.window.location, globalThis.location]) {
    loc.pathname = path;
    loc.search = '';
    loc.href = `http://localhost${path}`;
  }
  s.doc.body.insertAdjacentHTML('beforeend', '<main class="app-content" id="main-content"><div class="page-transition"></div></main>');
  const container = /** @type {FakeElement} */ (s.doc.querySelector('#main-content > div'));
  /** @type {Record<string, unknown | ((path: string) => unknown)>} */
  const all = {
    '/auth/users': { data: [{ id: 1, display_name: 'Admin', role: 'admin' }] },
    '/schedule/shift-types': () => ({ data: structuredClone(types) }),
    '/schedule/household-members': { data: [{ id: 1, display_name: 'Admin' }] },
    '/schedule/preferences': { data: { reminderOffsetMinutes: null, weeklyHours: null, overtimeEnabled: true } },
    '/schedule/entries': { data: { entries: [], warnings: [] } },
    // Leer beantwortet: die Listen, die jeder Reiter laedt, und die
    // Feiertage. Jeder andere Pfad braucht eine Antwort des Falls.
    '/schedule/patterns': { data: [] },
    '/schedule/overrides': { data: [] },
    '/schedule/extras': { data: [] },
    '/schedule/custom-fields': { data: [] },
    '/calendar/holidays': { data: [] },
    '/preferences': { data: {} },
    ...answers,
  };
  // Ein Pfad ohne Antwort ist ein Fehler des Falls, kein stilles Leer: er
  // landet hier, und withSchedule verlangt die Liste am Ende leer (ein Wurf in
  // api.get verschwaende in der Ladefehler-Behandlung der Seite).
  /** @type {string[]} */
  const unanswered = [];
  /** @param {string} asked */
  const answer = (asked) => {
    const bare = asked.split('?')[0];
    if (!(asked in all) && !(bare in all)) { unanswered.push(asked); return { data: [] }; }
    const hit = asked in all ? all[asked] : all[bare];
    return typeof hit === 'function' ? hit(asked) : structuredClone(hit);
  };
  /** @type {string[]} */
  const asked = [];
  /** @type {Array<[string, string, unknown]>} */
  const bodies = [];
  /** @param {string} method */
  const writer = (method) => async (/** @type {string} */ p, /** @type {unknown} */ body) => {
    asked.push(`${method} ${p}`);
    bodies.push([method, String(p), body]);
    return write(method, String(p), body);
  };
  const apiStub = {
    get: async (/** @type {string} */ p) => { asked.push(String(p)); return answer(String(p)); },
    getWithSource: async (/** @type {string} */ p) => { asked.push(String(p)); return { data: await answer(String(p)), fromCache: false }; },
    post: writer('POST'), patch: writer('PATCH'), put: writer('PUT'), delete: writer('DELETE'),
  };
  /** @type {any[]} */
  const opened = [];
  /** @type {string[]} */
  const confirms = [];
  /** @type {unknown[]} */
  const closed = [];
  /** @type {Array<{ kind: 'modal' | 'over', question: string, opts: Record<string, unknown> }>} */
  const asks = [];
  /** @type {Array<{ field: string, message: string }>} */
  const fieldErrors = [];
  const restoreHooks = installGlobals({
    __apiStub: apiStub,
    __openModal: (/** @type {unknown} */ opts) => { opened.push(opts); },
    __closeModal: (/** @type {unknown} */ opts) => { closed.push(opts ?? {}); s.doc.querySelector('#shared-modal-overlay')?.remove(); },
    __confirmModal: async (/** @type {string} */ question, /** @type {any} */ opts) => { confirms.push(question); asks.push({ kind: 'modal', question, opts: opts ?? {} }); return confirm; },
    __confirmOverModal: async (/** @type {string} */ question, /** @type {any} */ opts) => { confirms.push(question); asks.push({ kind: 'over', question, opts: opts ?? {} }); return confirm; },
    __reportFieldError: (/** @type {any} */ el, /** @type {string} */ message) => { fieldErrors.push({ field: String(el?.id ?? ''), message }); },
    Event: PlainEvent,
    FormData: FormDataOfForm,
  });
  setPermissions({ admin: false, modules: { schedule: access }, widgets: {}, capabilities: {} });
  /** @type {string[]} */
  const navigated = [];
  registerNavigation({
    navigate: async (/** @type {string} */ p) => { navigated.push(p); },
    openSearch() {}, replacePageFab: () => null, clearSession() {}, takeStartPreferences: () => null,
  });
  /** @type {any} */
  let page;
  /** @type {any} */
  let scheduleMod = null;
  /** @type {Record<string, unknown> | null} */
  let scheduleStart = null;
  /** @type {Promise<void>} */
  let rendered = Promise.resolve();
  const undo = () => {
    if (scheduleMod && scheduleStart) {
      for (const key of Object.keys(scheduleMod)) if (!(key in scheduleStart)) delete scheduleMod[key];
      Object.assign(scheduleMod, structuredClone(scheduleStart));
    }
    clearPermissions();
    restoreHooks();
    s.restore();
  };
  try {
    const g = /** @type {any} */ (globalThis);
    g.HTMLElement ??= class {};
    g.customElements ??= { define() {}, get() {} };
    page = await import('../public/pages/schedule/index.ts');
    ({ scheduleMod } = await import('../public/pages/schedule/state.ts'));
    scheduleStart = await pristineScheduleMod();
    Object.assign(scheduleMod, structuredClone(scheduleStart));
    rendered = page.render(/** @type {any} */ (container), { user });
    if (waitForRender) {
      await rendered;
      await settle(20);
    }
  } catch (err) {
    undo();
    throw err;
  }
  return {
    container, doc: s.doc, asked, unanswered, bodies, navigated, opened, closed, asks, toasts, confirms, fieldErrors, lucide, stage: s, mod: scheduleMod, door: page.__test,
    /** Der Aufbau der Seite (mit `waitForRender: false` noch unterwegs). */
    rendered,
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
     * Zeichnet den letzten Dialog (openModal) in ein Panel am Dokument, wie das
     * Modal es tut: `mount(body)` oder `content`, danach `onSave(panel)`.
     * Getippt wird ueber `tap`, das auch im Dokument sucht. Gibt das Panel zurueck.
     */
    async dialog() {
      const config = opened.at(-1);
      if (!config) throw new Error('kein Dialog geoeffnet');
      const content = typeof config.mount === 'function' ? '' : String(config.content ?? '');
      s.doc.querySelector('#shared-modal-overlay')?.remove();
      s.doc.body.insertAdjacentHTML('beforeend', `<div class="modal-overlay" id="shared-modal-overlay"><div class="modal-panel"><div class="modal-panel__body">${content}</div></div></div>`);
      const panel = /** @type {FakeElement} */ ([...s.doc.querySelectorAll('.modal-panel')].at(-1));
      if (typeof config.mount === 'function') config.mount(panel.querySelector('.modal-panel__body'), { signal: new AbortController().signal });
      // Wie modal.js: onSave(panel, lifecycle) mit dem Signal des Dialogs.
      await config.onSave?.(panel, { signal: new AbortController().signal });
      await settle(20);
      return panel;
    },
    /**
     * Ein zweiter Besuch der Seite wie eine Client-Route im Router: derselbe
     * Modulzustand (keine Ruecksetzung wie vor dem ersten Zeichnen), neue
     * Adresse, der Container neu gezeichnet. `types` ersetzt die Antwort der
     * Schichtarten fuer diesen und spaetere Ladevorgaenge.
     * @param {string} nextPath
     * @param {{ types?: Record<string, unknown>[] }} [over]
     */
    async revisit(nextPath, over = {}) {
      if (over.types) types = over.types;
      for (const loc of [s.window.location, globalThis.location]) {
        loc.pathname = nextPath;
        loc.search = '';
        loc.href = `http://localhost${nextPath}`;
      }
      container.replaceChildren();
      await page.render(/** @type {any} */ (container), { user });
      await settle(20);
    },
    restore: undo,
  };
}

/**
 * `fn` mit der gezeichneten Seite, danach abgeraeumt.
 * @template T
 * @param {ScheduleRenderOptions} options
 * @param {(page: Awaited<ReturnType<typeof renderSchedule>>) => T | Promise<T>} fn
 * @returns {Promise<T>}
 */
export async function withSchedule(options, fn) {
  const page = await renderSchedule(options);
  let result;
  try {
    result = await fn(page);
  } finally {
    page.restore();
  }
  if (page.unanswered.length) throw new Error(`unbeantwortet: ${[...new Set(page.unanswered)].join(', ')}`);
  return result;
}

/** Ein Versprechen, das der Fall von aussen einloest: `{ promise, resolve, reject }`. */
export function deferred() {
  /** @type {(value?: unknown) => void} */
  let resolve = () => {};
  /** @type {(reason?: unknown) => void} */
  let reject = () => {};
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

export { settle };
