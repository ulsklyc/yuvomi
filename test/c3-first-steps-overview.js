/**
 * Modul: Test-Infrastruktur - die Uebersicht als Programm.
 * Zweck: Die echte `render()` aus public/pages/dashboard/index.ts auf einem
 *        Attrappen-DOM, die Netzschicht ueber `globalThis.__apiStub` und die
 *        Shell ueber `window.yuvomi` (beides aus test/test-browser-loader.mjs;
 *        die Suite registriert den Loader). Damit messen Suiten, was die Seite
 *        beim Aufbau TUT - welche Karte am ersten Bild steht, was sie dem
 *        Zahlenspeicher der Navigation reicht, was sie sich fuer das naechste
 *        Skelett merkt -, statt zu lesen, wie der Aufbau geschrieben ist.
 *
 *        Das Attrappen-DOM kann, was der Aufbau anfasst, und nicht mehr: Markup
 *        bleibt Text (ein Element aus `insertAdjacentHTML` ist ein Element mit
 *        diesem Text), nur per DOM-API gebaute Knoten sind Kinder. Fragen nach
 *        Knoten im Markup beantwortet `nodes` (Selektor -> Element).
 * Ausfuehren: keine eigene Suite - Helfer, importiert von test-first-steps.js,
 *        test-dashboard-event-limit.js und test-wall-tasks.js.
 */
import assert from 'node:assert/strict';

/** @typedef {(event: { preventDefault(): void, target?: unknown, type?: string }) => void} FakeListener */

/** Ein Element, das genau so viel kann, wie der Aufbau der Uebersicht anfasst. */
export class FakeEl {
  /** @param {string} tag */
  constructor(tag) {
    this.tagName = String(tag).toUpperCase();
    /** @type {FakeEl[]} */
    this.children = [];
    this.html = '';
    /** @type {Record<string, string>} */
    this.dataset = {};
    this.style = { setProperty() {}, removeProperty() {}, getPropertyValue: () => '' };
    /** @type {Record<string, FakeListener[]>} */
    this.listeners = {};
    /** @type {Set<string>} */
    this.classes = new Set();
    /** @type {Record<string, string>} */
    this.attrs = {};
    this.textContent = '';
    /** @type {FakeEl | null} */
    this.parentNode = null;
    this.isConnected = true;
  }
  get className() { return [...this.classes].join(' '); }
  set className(value) { this.classes = new Set(String(value).split(/\s+/).filter(Boolean)); }
  get classList() {
    const set = this.classes;
    return {
      /** @param {...string} names */
      add: (...names) => names.forEach((n) => set.add(n)),
      /** @param {...string} names */
      remove: (...names) => names.forEach((n) => set.delete(n)),
      /** @param {string} name @param {boolean} [force] */
      toggle: (name, force) => { const on = force === undefined ? !set.has(name) : Boolean(force); if (on) set.add(name); else set.delete(name); return on; },
      /** @param {string} name */
      contains: (name) => set.has(name),
    };
  }
  /** @param {string} k @param {unknown} v */
  setAttribute(k, v) { this.attrs[k] = String(v); }
  /** @param {string} k */
  getAttribute(k) { return this.attrs[k] ?? null; }
  /** @param {string} k */
  hasAttribute(k) { return k in this.attrs; }
  /** @param {string} k */
  removeAttribute(k) { delete this.attrs[k]; }
  /** @param {FakeEl} child */
  appendChild(child) { child.parentNode = this; this.children.push(child); return child; }
  /** @param {FakeEl} child */
  prepend(child) { child.parentNode = this; this.children.unshift(child); }
  /** @param {FakeEl} child */
  insertBefore(child) { this.prepend(child); return child; }
  /** @param {...FakeEl} nodes */
  replaceChildren(...nodes) { this.children = []; this.html = ''; nodes.forEach((n) => this.appendChild(n)); }
  /** @param {string} _pos @param {string} html */
  insertAdjacentHTML(_pos, html) { this.html += html; }
  /** Ein Element aus Markup: sein erstes Kind traegt dasselbe Markup. */
  get firstElementChild() { const el = new FakeEl('section'); el.html = this.html; return el; }
  get childElementCount() { return this.children.length; }
  /** @param {FakeEl} next */
  replaceWith(next) {
    const parent = this.parentNode;
    if (!parent) return;
    parent.children[parent.children.indexOf(this)] = next;
    next.parentNode = parent;
    this.parentNode = null;
  }
  remove() {
    const parent = this.parentNode;
    if (parent) parent.children.splice(parent.children.indexOf(this), 1);
    this.parentNode = null;
  }
  /** @param {string} type @param {FakeListener} fn */
  addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); }
  removeEventListener() {}
  click() { for (const fn of this.listeners.click ?? []) fn({ preventDefault() {}, target: this }); }
  focus() { /** @type {{ activeElement: unknown }} */ (/** @type {unknown} */ (globalThis.document)).activeElement = this; }
  /** @param {string} selector */
  matches(selector) { return selector.startsWith('.') && selector.slice(1).split('.').every((c) => this.classes.has(c)); }
  /** @param {string} selector @returns {FakeEl[]} */
  querySelectorAll(selector) {
    /** @type {FakeEl[]} */
    const out = [];
    /** @param {FakeEl} node */
    const walk = (node) => { for (const c of node.children) { if (c.matches(selector)) out.push(c); walk(c); } };
    walk(this);
    return out;
  }
  /** @param {string} selector @returns {FakeEl | null} */
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
  closest() { return null; }
  contains() { return false; }
  getBoundingClientRect() { return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }; }
  getClientRects() { return []; }
  get offsetWidth() { return 0; }
  get offsetHeight() { return 0; }
}

/** @param {[string, string][]} [entries] */
export function memoryStore(entries = []) {
  const map = new Map(entries);
  return {
    /** @param {string} k */
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    /** @param {string} k @param {unknown} v */
    setItem: (k, v) => map.set(k, String(v)),
    /** @param {string} k */
    removeItem: (k) => map.delete(k),
    map,
  };
}

/**
 * Die Uebersicht zeichnen. Die Antwort von /dashboard (`dashboard(path)`) bleibt
 * zurueck, bis `loaded()` sie freigibt - so ist das erste Bild (vor den Daten)
 * messbar. Die Attrappen bleiben nach dem Fall stehen: Timer der Seite (Fokus
 * nach dem Rundgang, Ausblenden des Overlays) laufen nach und duerfen sie finden.
 * @param {object} options
 * @param {object} options.user die angemeldete Person (SessionUser)
 * @param {[string, string][]} [options.local] localStorage
 * @param {[string, string][]} [options.session] sessionStorage
 * @param {(path: string) => unknown} [options.dashboard] Antwort je abgerufenem Pfad
 * @param {unknown} [options.preferences] Antwort von /preferences (`data`)
 * @param {Record<string, unknown>} [options.answers] weitere Antworten je Pfad
 * @param {Record<string, (...args: any[]) => unknown>} [options.yuvomi] weitere Shell-Funktionen
 * @param {boolean} [options.wall] die Wand ist an der Wurzel vermerkt
 * @param {Record<string, FakeEl>} [options.nodes] Knoten im Markup, nach Selektor
 * @param {Record<string, FakeEl>} [options.byId] was `document.getElementById` findet
 * @param {(() => (void | Promise<void>)) | null} [options.before] laeuft nach dem Aufbau der
 *   Attrappen und vor `render()` (etwa: die Glocke der Shell startet zuerst)
 */
export async function overviewPage({ user, local = [], session = [], dashboard = () => ({}), preferences = {}, yuvomi = {}, wall = false, nodes = {}, byId = {}, before = null, answers = {} }) {
  /** @param {string} key @param {unknown} value */
  const set = (key, value) => Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  const localStore = memoryStore(local);
  const sessionStore = memoryStore(session);
  /** @type {[string, unknown][]} */
  const swaps = [];
  /** @type {string[]} */
  const requests = [];
  set('localStorage', localStore);
  set('sessionStorage', sessionStore);
  set('location', { href: 'http://localhost/', pathname: '/', search: '' });
  set('history', { state: null, pushState() {}, back() {} });
  set('MutationObserver', class { observe() {} disconnect() {} });
  set('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  // Ohne Layout: kein Raster mit Spalten, keine berechneten Werte.
  set('getComputedStyle', () => ({ gridTemplateColumns: 'none', getPropertyValue: () => '', borderTopLeftRadius: '0px' }));
  set('window', {
    yuvomi: { isModuleDisabled: () => false, ...yuvomi },
    matchMedia: () => ({ matches: false }),
    addEventListener() {}, removeEventListener() {},
    innerWidth: 1200, innerHeight: 800, location: globalThis.location,
    /** @param {() => void} fn */
    requestAnimationFrame: (fn) => setTimeout(fn, 0),
    /** @param {ReturnType<typeof setTimeout>} id */
    cancelAnimationFrame: (id) => clearTimeout(id),
  });
  /** @type {Record<string, FakeListener[]>} */
  const docListeners = {};
  set('document', {
    activeElement: null, hidden: false, visibilityState: 'visible',
    /** @param {string} type @param {FakeListener} fn */
    addEventListener: (type, fn) => { (docListeners[type] ??= []).push(fn); }, removeEventListener() {},
    documentElement: Object.assign(new FakeEl('html'), { hasAttribute: /** @param {string} name */ (name) => wall && name === 'data-wall-mode' }),
    body: new FakeEl('body'),
    /** @param {string} tag */
    createElement: (tag) => new FakeEl(tag),
    /** @param {string} _ns @param {string} tag */
    createElementNS: (_ns, tag) => new FakeEl(tag),
    /** @param {string} id */
    getElementById: (id) => byId[id] ?? null, querySelector: () => null, querySelectorAll: () => [],
  });
  set('__motionStub', /** @param {string} name @param {unknown} _host @param {{ direction?: number }} [opts] */ (name, _host, opts) => swaps.push([name, opts?.direction]));
  /** @type {() => void} */
  let release = () => {};
  const held = new Promise((resolve) => { release = () => resolve(undefined); });
  set('__apiStub', {
    /** @param {string} path */
    get: async (path) => {
      requests.push(String(path));
      if (String(path).startsWith('/dashboard')) { await held; return dashboard(String(path)); }
      if (path in answers) return answers[path];
      return path === '/preferences' ? { data: preferences } : { data: null };
    },
    /** @param {...unknown} args */
    put: async (...args) => { requests.push(`PUT ${args[0]}`); return { data: null }; },
    /** @param {...unknown} args */
    patch: async (...args) => { requests.push(`PATCH ${args[0]}`); return { data: null }; },
  });

  const host = new FakeEl('div');
  const container = new FakeEl('main');
  const ownQuery = container.querySelector.bind(container);
  container.querySelector = /** @param {string} selector */ (selector) => (selector === '.dashboard' ? host : nodes[selector] ?? ownQuery(selector));
  const route = new AbortController();
  const { render, __test } = await import('../public/pages/dashboard/index.ts');
  // Jede Zeichnung beginnt kalt: ein gemerkter Stand einer frueheren ersetzte den Abruf.
  __test.setOverviewMemo(null);
  await before?.();
  const done = render(/** @type {any} */ (container), { user: /** @type {any} */ (user), signal: route.signal });
  await new Promise((resolve) => setTimeout(resolve, 0));
  const card = () => host.children.find((c) => /class="first-steps"/.test(c.html)) ?? null;
  const count = () => card()?.html.match(/first-steps__count">([^<]*)</)?.[1] ?? null;
  const tour = () => container.children.find((c) => c.classes.has('onboarding-overlay')) ?? null;
  /** @returns {FakeEl[]} */
  const buttons = () => tour()?.querySelector('.onboarding-actions')?.children ?? [];
  const labels = () => buttons().map((b) => b.textContent);
  /** @param {string} label */
  const press = (label) => {
    const button = buttons().find((b) => b.textContent === label);
    assert.ok(button, `Knopf ${label} fehlt, da sind: ${labels()}`);
    button?.click();
  };
  return {
    host, container, card,
    /** Ein Ereignis am Dokument ausloesen (etwa `visibilitychange`). */
    /** @param {string} type */
    fire: (type) => { for (const fn of docListeners[type] ?? []) fn({ type, preventDefault() {} }); },
    count, tour, labels, press, swaps, requests, localStore, sessionStore,
    loaded: async () => { release(); await done; },
    waitForTour: async () => { for (let i = 0; i < 60 && !tour(); i += 1) await new Promise((r) => setTimeout(r, 10)); assert.ok(tour(), 'der Rundgang ging nicht auf'); },
    close: () => route.abort(),
  };
}
