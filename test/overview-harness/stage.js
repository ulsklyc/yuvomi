/**
 * Modul: Test-Infrastruktur - die Buehne einer Seite ohne Browser.
 * Zweck: EIN Weg, die Globals zu setzen, die eine Seite beim Laufen fragt
 *        (`window`, `document`, Speicher, Timer, Beobachter), und sie danach
 *        wieder herzustellen - statt dass jede Suite ihren eigenen Satz baut
 *        und vergisst, was sie nicht zuruecksetzt. Dazu die Netzschicht und
 *        die Rueckfragen der Shell ueber die Haken, die test/test-browser-loader.mjs
 *        liest (`__apiStub`, `__confirmModal`, `__openModal` ...).
 *
 * WARUM: Timer der Seite (Fokus nach dem Rundgang, der Viertelstundentakt der
 * Uebersicht) duerfen nicht ueber den Fall hinaus laufen: sie faenden danach
 * kein `window` mehr. Die Buehne merkt sich jeden Timer und loescht ihn beim
 * Aufraeumen.
 *
 * GRENZEN: `matchMedia` beantwortet Breite und Hoehe (`min-/max-width`,
 * `min-/max-height` in px oder rem) und die Merkmale aus `media`. Was sie nicht
 * versteht - andere Syntax, andere Einheit, ein Merkmal ohne Vorgabe -, WIRFT,
 * statt still "nicht erfuellt" zu sagen. `getComputedStyle`
 * hat kein Layout: es liefert, was der Fall vorgibt (`computed`), sonst leere
 * Werte. Ein Bild (`requestAnimationFrame`) laeuft einen Takt spaeter.
 *
 * Ausfuehren: keine eigene Suite - Teil von test/overview-harness/.
 */
import assert from 'node:assert/strict';
import { FakeDocument, element } from '../fake-dom.js';

/** `globalThis` als Ablage der Haken, die test-browser-loader.mjs liest. */
export const hooks = /** @type {Record<string, any>} */ (/** @type {unknown} */ (globalThis));

/**
 * Setzt globale Namen; die Rueckgabe stellt den alten Stand her (auch: nicht gesetzt).
 * @param {Record<string, unknown>} values
 * @returns {() => void}
 */
export function installGlobals(values) {
  const saved = Object.keys(values).map((name) => /** @type {const} */ ([name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  for (const [name, value] of Object.entries(values)) Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  return () => {
    for (const [name, descriptor] of saved.reverse()) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete hooks[name];
    }
  };
}

/**
 * `fn` mit diesen Globals, danach wie vorher.
 * @template T
 * @param {Record<string, unknown>} values
 * @param {() => T | Promise<T>} fn
 * @returns {Promise<T>}
 */
export async function withGlobals(values, fn) {
  const restore = installGlobals(values);
  try {
    return await fn();
  } finally {
    restore();
  }
}

/**
 * Der Aufbau eines Harness: scheitert er (schon das erste Zeichnen wirft), raeumt `cleanUp` ab,
 * bevor der Fehler weitergeht. Ohne das blieben Buehne, Globals und Rechte stehen, die naechsten
 * Faelle derselben Datei fielen mit, und die Ursache stuende nur im ersten.
 * @template T
 * @param {() => void | Promise<void>} cleanUp
 * @param {() => T | Promise<T>} build
 * @returns {Promise<T>}
 */
export async function orCleanUp(cleanUp, build) {
  try {
    return await build();
  } catch (err) {
    await cleanUp();
    throw err;
  }
}

/** Ein Ereignis als schlichtes Objekt: `type` und die Angaben aus `init` (die Buehne kennt kein `Event`). */
export class PlainEvent {
  /** @param {string} type @param {Record<string, unknown>} [init] */
  constructor(type, init = {}) {
    this.type = type;
    Object.assign(this, init);
  }
}

/**
 * Eine Uhr, die auf `now` steht (Ortszeit): `new Date()` und `Date.now()`
 * nennen diesen Zeitpunkt, jedes andere `new Date(x)` rechnet wie sonst.
 * Wer darauf wartet, misst mit `performance.now()` - die eingefrorene Uhr laeuft nicht.
 * @param {string} now
 * @returns {DateConstructor}
 */
export function frozenDate(now) {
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
 * Ein paar Takte warten, bis Antworten und Folgeaufrufe der Seite durch sind.
 * Nicht fuer einen Zeitgeber: die Takte koennen vor ihm um sein, dann `until()` (#3880).
 */
export const settle = async (rounds = 20) => { for (let i = 0; i < rounds; i += 1) await new Promise((resolve) => setImmediate(resolve)); };

/**
 * Waits until `ready()` holds, one timer turn at a time, so a debounced write
 * and every answer queued behind it can run. Fails after a bounded number of
 * turns instead of hanging.
 * @param {() => boolean} ready
 * @param {string} what
 */
export async function until(ready, what) {
  for (let turn = 0; turn < 2000; turn += 1) {
    if (ready()) return;
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  assert.fail(`timed out waiting for: ${what}`);
}

/**
 * Ein Speicher wie localStorage, mit `map` zum Nachsehen.
 * @param {[string, string][]} [entries]
 */
export function memoryStore(entries = []) {
  const map = new Map(entries);
  return {
    /** @param {string} k */
    getItem: (k) => (map.has(k) ? map.get(k) ?? null : null),
    /** @param {string} k @param {unknown} v */
    setItem: (k, v) => { map.set(k, String(v)); },
    /** @param {string} k */
    removeItem: (k) => { map.delete(k); },
    /** @param {number} i */
    key: (i) => [...map.keys()][i] ?? null,
    get length() { return map.size; },
    map,
  };
}

/**
 * `matchMedia` eines Fensters dieser Groesse und dieser Merkmale.
 * @param {number} width
 * @param {Record<string, string>} media etwa `{ pointer: 'coarse', 'prefers-reduced-motion': 'reduce' }`
 * @param {number} [height] wie die Vorgabe von `stage()`
 */
export function mediaQueries(width, media, height = 900) {
  const screen = { width, height };
  /** @type {Set<{ query: string, matches: boolean, listeners: Set<(e: { matches: boolean, media: string }) => void> }>} */
  const lists = new Set();
  /** Eine Laenge in px; rem rechnet mit 16px. Jede andere Einheit wirft. @param {string} value @param {string} query */
  const lengthOf = (value, query) => {
    const w = /^(\d+(?:\.\d+)?)(px|rem)$/.exec(value);
    if (!w) throw new Error(`mediaQueries: die Laenge "${value}" in "${query}" versteht die Buehne nicht (px oder rem)`);
    return Number(w[1]) * (w[2] === 'rem' ? 16 : 1);
  };
  /**
   * EINE BEDINGUNG, DIE DIE BUEHNE NICHT VERSTEHT, WIRFT. Frueher fiel sie still auf
   * `false`: eine Abfrage in Range-Syntax (`(width < 640px)`) oder in em haette nie
   * gepasst, und jeder Fall dahinter haette blind die andere Seite gemessen.
   * Dasselbe gilt fuer ein Merkmal, das niemand vorgegeben hat.
   * @param {string} feature
   */
  const holds = (feature) => {
    const part = feature.trim();
    if (part === 'screen' || part === 'all') return true;
    const m = /^\(\s*([\w-]+)\s*:\s*([^)]+?)\s*\)$/.exec(part);
    if (!m) throw new Error(`mediaQueries: die Bedingung "${part}" versteht die Buehne nicht ((merkmal: wert), screen, all)`);
    if (m[1] === 'min-width') return screen.width >= lengthOf(m[2], part);
    if (m[1] === 'max-width') return screen.width <= lengthOf(m[2], part);
    if (m[1] === 'min-height') return screen.height >= lengthOf(m[2], part);
    if (m[1] === 'max-height') return screen.height <= lengthOf(m[2], part);
    if (!Object.hasOwn(media, m[1])) throw new Error(`mediaQueries: das Merkmal "${m[1]}" versteht die Buehne nicht (in \`media\` vorgeben)`);
    return media[m[1]] === m[2];
  };
  // Erst jede Bedingung beantworten, dann verknuepfen: `some`/`every` allein
  // hoerten beim ersten Treffer auf und uebergingen eine unverstandene dahinter.
  const evaluate = (/** @type {string} */ query) => query.split(',').map((q) => q.split(/\s+and\s+/).map(holds).every(Boolean)).some(Boolean);
  /** @param {string} query */
  const matchMedia = (query) => {
    const list = { query, matches: evaluate(query), listeners: new Set() };
    lists.add(list);
    return {
      get matches() { return evaluate(query); },
      media: query,
      addEventListener(/** @type {string} */ type, /** @type {any} */ fn) { if (type === 'change') list.listeners.add(fn); },
      removeEventListener(/** @type {string} */ type, /** @type {any} */ fn) { if (type === 'change') list.listeners.delete(fn); },
      addListener(/** @type {any} */ fn) { list.listeners.add(fn); },
      removeListener(/** @type {any} */ fn) { list.listeners.delete(fn); },
    };
  };
  /** Das Fenster wird `next` breit: wie im Browser meldet jede Abfrage, deren Antwort kippt, `change`. */
  matchMedia.resize = (/** @type {number} */ next) => {
    screen.width = next;
    for (const list of lists) {
      const now = evaluate(list.query);
      if (now === list.matches) continue;
      list.matches = now;
      for (const fn of [...list.listeners]) fn({ matches: now, media: list.query });
    }
  };
  /** Wie viele `change`-Lauscher an den Listen dieser Abfrage haengen. */
  matchMedia.listening = (/** @type {string} */ query) => [...lists].filter((l) => l.query === query).reduce((n, l) => n + l.listeners.size, 0);
  return matchMedia;
}

/**
 * @typedef {{
 *   width?: number, height?: number, media?: Record<string, string>,
 *   local?: [string, string][], session?: [string, string][],
 *   computed?: (el: unknown) => Record<string, unknown>,
 *   rect?: (el: any) => (import('../fake-dom.js').Rect | null),
 *   yuvomi?: Record<string, unknown>, globals?: Record<string, unknown>,
 * }} StageOptions
 */

/** @typedef {{ doc: FakeDocument, window: ReturnType<typeof element>, localStore: ReturnType<typeof memoryStore>, sessionStore: ReturnType<typeof memoryStore>, history: { state: unknown }, restore: () => void, resize: (width: number) => void }} Stage */

/**
 * Baut die Buehne und setzt sie ein: ein Dokument aus test/fake-dom.js, ein
 * Fenster (selbst ein Ereignisziel: `window.listeners`), Speicher, Verlauf,
 * Beobachter und gemerkte Timer. `restore()` raeumt alles ab.
 * @param {StageOptions} [options]
 * @returns {Stage}
 */
export function stage({ width = 1280, height = 900, media = {}, local = [], session = [], computed, rect, yuvomi = {}, globals = {} } = {}) {
  const doc = new FakeDocument();
  // Kein Layout im Fake-DOM: wer Geometrie braucht, gibt sie je Element vor
  // (`document.rectOf`), schon vor dem ersten Zeichnen.
  if (rect) doc.rectOf = rect;
  const features = { pointer: 'fine', hover: 'hover', 'prefers-reduced-motion': 'no-preference', 'prefers-color-scheme': 'light', 'display-mode': 'browser', ...media };
  /** @type {ReturnType<typeof setTimeout>[]} */
  const timers = [];
  const realSetTimeout = globalThis.setTimeout;
  const realSetInterval = globalThis.setInterval;
  const setTimeoutTracked = (/** @type {Parameters<typeof setTimeout>} */ ...args) => { const h = realSetTimeout(...args); timers.push(h); return h; };
  const setIntervalTracked = (/** @type {Parameters<typeof setInterval>} */ ...args) => { const h = realSetInterval(...args); timers.push(h); return h; };
  const frame = (/** @type {(t: number) => void} */ cb) => setTimeoutTracked(() => cb(0), 0);
  const cancelFrame = (/** @type {ReturnType<typeof setTimeout>} */ h) => clearTimeout(h);
  const style = (/** @type {unknown} */ el) => new Proxy(/** @type {Record<string, any>} */ ({
    display: 'block', gridTemplateColumns: 'none', borderTopLeftRadius: '0px', getPropertyValue: () => '', ...computed?.(el),
  }), { get: (t, k) => (typeof k === 'string' && k in t ? t[k] : '') });
  const location = { pathname: '/', search: '', hash: '', href: 'http://localhost/', origin: 'http://localhost' };
  // Wie im Browser setzen pushState/replaceState mit einer URL auch die
  // Adresse: eine Seite, die erst umschreibt und dann `location` liest, sieht
  // die neue.
  const follow = (/** @type {unknown} */ url) => {
    if (url == null) return;
    const next = new URL(String(url), location.href);
    Object.assign(location, { pathname: next.pathname, search: next.search, hash: next.hash, href: next.href });
  };
  /** @type {{ state: unknown, pushState(state: unknown, title?: string, url?: string): void, replaceState(state: unknown, title?: string, url?: string): void, back(): void, go(): void }} */
  const history = { state: null, pushState(state, _title, url) { this.state = state; follow(url); }, replaceState(state, _title, url) { this.state = state; follow(url); }, back() {}, go() {} };
  const localStore = memoryStore(local);
  const sessionStore = memoryStore(session);
  const queries = mediaQueries(width, features, height);
  const win = element({
    innerWidth: width, innerHeight: height, devicePixelRatio: 1, scrollY: 0,
    matchMedia: queries,
    requestAnimationFrame: frame, cancelAnimationFrame: cancelFrame,
    getComputedStyle: style, scrollTo() {},
    yuvomi: { isModuleDisabled: () => false, navigate: async () => {}, showToast() {}, replacePageFab() {}, ...yuvomi },
    location, history, localStorage: localStore, sessionStorage: sessionStore,
  }, { tag: '#window', doc });
  const restoreGlobals = installGlobals({
    window: win,
    document: doc,
    CSS: { escape: (/** @type {unknown} */ v) => String(v).replace(/["\\]/g, '\\$&'), supports: () => false },
    getComputedStyle: style,
    requestAnimationFrame: frame,
    cancelAnimationFrame: cancelFrame,
    ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
    IntersectionObserver: class { observe() {} unobserve() {} disconnect() {} },
    MutationObserver: class { observe() {} disconnect() {} takeRecords() { return []; } },
    localStorage: localStore,
    sessionStorage: sessionStore,
    location,
    history,
    setTimeout: setTimeoutTracked,
    setInterval: setIntervalTracked,
    ...globals,
  });
  const restore = () => {
    for (const handle of timers) { clearTimeout(handle); clearInterval(handle); }
    doc.closed = true;
    restoreGlobals();
  };
  /**
   * Das Fenster wird `next` breit: `innerWidth` folgt, und jede Abfrage, die dabei
   * kippt, meldet `change`. Ein `resize`-Ereignis am Fenster schickt die Buehne nicht.
   */
  const resize = (/** @type {number} */ next) => { /** @type {any} */ (win).innerWidth = next; queries.resize(next); };
  return { doc, window: win, localStore, sessionStore, history, restore, resize };
}

/**
 * `fn` auf einer frischen Buehne, danach wie vorher.
 * @template T
 * @param {StageOptions} options
 * @param {(stage: Stage) => T | Promise<T>} fn
 * @returns {Promise<T>}
 */
export async function withStage(options, fn) {
  const s = stage(options);
  try {
    return await fn(s);
  } finally {
    s.restore();
  }
}

/**
 * Die Netzschicht (`/api.js` des Loaders): `get(path)` beantwortet jede Anfrage,
 * `asked` schreibt mit - ein GET als Pfad, alles andere als `METHODE pfad`.
 * @param {{ get?: (path: string) => unknown, put?: (path: string, body?: unknown) => unknown, patch?: (path: string, body?: unknown) => unknown, post?: (path: string, body?: unknown) => unknown }} answers
 */
export function apiStub({ get = () => ({ data: null }), put = () => ({ data: {} }), patch = () => ({ data: null }), post = () => ({ data: null }) } = {}) {
  /** @type {string[]} */
  const asked = [];
  /** @type {(method: string, fn: (path: string, body?: unknown) => unknown) => (path: string, body?: unknown) => Promise<unknown>} */
  const log = (method, fn) => async (path, body) => { asked.push(method === 'GET' ? String(path) : `${method} ${path}`); return fn(String(path), body); };
  return { stub: { get: log('GET', get), put: log('PUT', put), patch: log('PATCH', patch), post: log('POST', post) }, asked };
}

/**
 * Die Antworten auf Rueckfragen (`confirmModal`): `answer` je Frage, mitgeschrieben in `asked`.
 * Aufraeumen: `withOverview` loescht den Haken; sonst `delete hooks.__confirmModal`.
 * @param {boolean} answer
 */
export function answerConfirms(answer) {
  /** @type {{ answer: boolean, asked: string[] }} */
  const state = { answer, asked: [] };
  hooks.__confirmModal = async (/** @type {string} */ question) => { state.asked.push(question); return state.answer; };
  return state;
}

/**
 * Der Optionen-Dialog einer Kachel (`openModal` des Loaders): faengt Inhalt und
 * Speichern; beim Speichern sind genau `picked` angehakt (Feld `name`). Die
 * Rueckgabe sagt, ob der Dialog aufging und was er zeigte; `restore()` nimmt
 * die Haken zurueck.
 * @param {string} name das `name` der Haken, etwa `waste-type`
 * @param {Array<string | number>} picked
 */
export function answerOptionsModal(name, picked) {
  const seen = { opened: false, content: '' };
  const restore = installGlobals({
    __closeModal: () => true,
    __openModal: (/** @type {{ content: string, onSave: (panel: unknown) => void }} */ config) => {
      seen.opened = true;
      seen.content = config.content;
      /** @type {(event: { preventDefault(): void }) => void} */
      let submit = () => {};
      config.onSave({
        querySelector: (/** @type {string} */ sel) => (sel === '#widget-options-form'
          ? { addEventListener: (/** @type {string} */ _t, /** @type {typeof submit} */ fn) => { submit = fn; } }
          : { addEventListener() {} }),
        querySelectorAll: (/** @type {string} */ sel) => (sel === `input[name="${name}"]:checked` ? picked.map((v) => ({ value: String(v) })) : []),
      });
      submit({ preventDefault() {} });
    },
  });
  return Object.assign(seen, { restore });
}

/**
 * `fn` mit den Rechten eines Admins (alle Module, alle Kacheln), danach ohne.
 * @template T
 * @param {() => T | Promise<T>} fn
 * @returns {Promise<T>}
 */
export async function asAdmin(fn) {
  const { setPermissions, clearPermissions } = await import('../../public/permissions.ts');
  setPermissions({ admin: true, modules: {}, widgets: {}, capabilities: {} });
  try {
    return await fn();
  } finally {
    clearPermissions();
  }
}
