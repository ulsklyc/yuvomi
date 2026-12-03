/**
 * Testhelfer: die Uebersicht als laufende Sitzung, ohne Browser.
 *
 * `render()` aus public/pages/dashboard/index.ts laeuft echt (Laden, Aufbau,
 * Verdrahtung); nur das Dokument ist eine Attrappe. Sie kennt genau das, was
 * die Seite hineingeschrieben hat: ein Knopf existiert nur unter der Id oder
 * dem Datenattribut aus dem zuletzt geschriebenen Markup, und jeder Knoten
 * schreibt mit, welche Zuhoerer an ihm haengen. Dasselbe Muster wie der
 * Wand-Fall in test-dashboard.js ("render() reicht screensaver_enabled ...").
 *
 * Gemessen wird damit, was ein Nutzer ausloest: ein Klick auf einen Knopf aus
 * dem Markup ruft den Handler, den render() daran gehaengt hat; Esc am
 * Dokument geht an den Zuhoerer, den der Aufbau dort angemeldet hat. Die
 * Antwort des Modals (`confirmModal`) kommt aus `globalThis.__confirmModal`
 * (test-browser-loader.mjs).
 *
 * Dazu die Attrappen der uebrigen Faelle der Suite (Rundgang, Zeilen-Tipp,
 * Aufklapp-Knoepfe, die Leihblaetter der Anlegen-Wege), damit die Suite selbst
 * nur Faelle und Zusicherungen traegt.
 */

/** @typedef {import('../public/pages/dashboard/session/types.ts').SessionUser} SessionUser */
/** @typedef {(event: Record<string, unknown>) => unknown} Listener */
/**
 * Ein Knoten, der seine Zuhoerer und Attribute mitschreibt. Was die Seite an
 * ihm liest, steht hier; was ein einzelner Fall braucht (Geschwister, ein
 * eigenes `focus`), haengt er dazu.
 * @typedef {{
 *   id?: string, tagName?: string, textContent?: string,
 *   dataset: Record<string, string | undefined>, style: Record<string, string>,
 *   children: FakeNode[], hidden: boolean, isConnected: boolean,
 *   classList: { add(...names: string[]): void, remove(...names: string[]): void, toggle(name: string, on?: boolean): void, contains(name: string): boolean },
 *   listeners: Map<string, Listener[]>,
 *   addEventListener(type: string, fn: Listener, options?: { signal?: AbortSignal, once?: boolean }): void,
 *   removeEventListener(): void,
 *   dispatch(type: string, event?: Record<string, unknown>): void,
 *   setAttribute(name: string, value: unknown): void, getAttribute(name: string): string | null,
 *   removeAttribute(name: string): void, hasAttribute(name: string): boolean,
 *   toggleAttribute(name: string, force?: boolean): void,
 *   querySelector(selector: string): unknown, querySelectorAll(selector: string): unknown[],
 *   closest(selector: string): unknown, matches(selector: string): boolean,
 *   contains(el: unknown): boolean, focus(options?: FocusOptions): void,
 *   insertAdjacentHTML(position: string, html: string): void, replaceChildren(): void,
 *   [key: string]: unknown,
 * }} FakeNode
 */

/** `globalThis` als Ablage der Stubs, die test-browser-loader.mjs liest (`__apiStub`, `__confirmModal` ...). */
const stubs = /** @type {Record<string, unknown>} */ (/** @type {unknown} */ (globalThis));

/**
 * @param {Record<string, unknown>} [extra]
 * @returns {FakeNode}
 */
export function makeNode(extra = {}) {
  /** @type {Map<string, string>} */
  const attrs = new Map();
  /** @type {Map<string, Listener[]>} */
  const listeners = new Map();
  /** @type {FakeNode} */
  const node = {
    dataset: {},
    style: {},
    children: [],
    hidden: false,
    isConnected: true,
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    listeners,
    addEventListener(type, fn, options) {
      if (options?.signal?.aborted) return;
      listeners.set(type, [...(listeners.get(type) ?? []), fn]);
      options?.signal?.addEventListener('abort', () => {
        listeners.set(type, (listeners.get(type) ?? []).filter((f) => f !== fn));
      }, { once: true });
    },
    removeEventListener() {},
    dispatch(type, event = {}) {
      for (const fn of listeners.get(type) ?? []) fn({ type, target: node, currentTarget: node, preventDefault() {}, ...event });
    },
    setAttribute(name, value) { attrs.set(name, String(value)); },
    getAttribute: (name) => attrs.get(name) ?? null,
    removeAttribute(name) { attrs.delete(name); },
    hasAttribute: (name) => attrs.has(name),
    toggleAttribute(name, force) { if (force ?? !attrs.has(name)) attrs.set(name, ''); else attrs.delete(name); },
    querySelector: () => null,
    querySelectorAll: () => [],
    closest: () => null,
    matches: () => false,
    append() {},
    appendChild: (/** @type {unknown} */ el) => el,
    before() {},
    insertBefore() {},
    getClientRects: () => [],
    remove() {},
    replaceChildren() {},
    insertAdjacentHTML() {},
    contains: () => false,
    focus() {},
    getBoundingClientRect: () => ({ top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 }),
  };
  return Object.assign(node, extra);
}

/**
 * Setzt globale Namen fuer die Dauer eines Falls; `restore()` stellt den alten Stand her.
 * @param {Record<string, unknown>} values
 */
function installGlobals(values) {
  const saved = Object.keys(values).map((name) => /** @type {const} */ ([name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  for (const [name, value] of Object.entries(values)) Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  return () => {
    for (const [name, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete stubs[name];
    }
  };
}

const settle = async () => { for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve)); };

/**
 * @typedef {{ user?: SessionUser | null, dashboard?: Record<string, unknown>, prefs?: Record<string, unknown>, openDialog?: (() => unknown) | null }} OverviewOptions
 * @typedef {Awaited<ReturnType<typeof startOverview>>} OverviewPage
 */

/**
 * Startet die Uebersicht fuer `user` mit der Antwort `dashboard` und den
 * Praeferenzen `prefs`. Gibt die Attrappe zurueck: `html()` ist das Markup der
 * Shell, `byId(id)` und `all(attr)` die Knoepfe daraus, `fab` der Speed-Dial,
 * `key()` eine Taste am Dokument, `restore()` raeumt auf.
 * @param {OverviewOptions} [options]
 */
export async function startOverview({ user = null, dashboard = {}, prefs = {}, openDialog = null } = {}) {
  const realSetTimeout = globalThis.setTimeout;
  const realSetInterval = globalThis.setInterval;
  /** @type {ReturnType<typeof setTimeout>[]} */
  const timeouts = [];
  /** @type {ReturnType<typeof setInterval>[]} */
  const intervals = [];

  let shellHtml = '';
  /** @type {Map<string, FakeNode>} */
  let byId = new Map();
  /** @type {Map<string, FakeNode[]>} */
  let byAttr = new Map();
  const reset = () => { shellHtml = ''; byId = new Map(); byAttr = new Map(); };
  /** @param {string} id */
  const idNode = (id) => {
    if (!shellHtml.includes(`id="${id}"`)) return null;
    const node = byId.get(id) ?? makeNode({ id });
    byId.set(id, node);
    return node;
  };
  /** Ein Knoten je Vorkommen des Attributs im Markup. @param {string} attr */
  const attrNodes = (attr) => {
    const count = shellHtml.split(attr).length - 1;
    const known = byAttr.get(attr);
    if (known && known.length === count) return known;
    const nodes = Array.from({ length: count }, () => makeNode());
    byAttr.set(attr, nodes);
    return nodes;
  };
  /** @param {string} selector */
  const query = (selector) => {
    const id = /^#([\w-]+)$/.exec(selector)?.[1];
    return id ? idNode(id) : null;
  };
  /** @param {string} selector */
  const queryAll = (selector) => {
    const attr = /^\[(data-[\w-]+)\]$/.exec(selector)?.[1];
    return attr ? attrNodes(attr) : [];
  };
  /** @param {string} _position @param {string} html */
  const write = (_position, html) => { shellHtml += html; };
  const shell = makeNode({ replaceChildren: reset, insertAdjacentHTML: write, querySelector: query, querySelectorAll: queryAll });
  const container = makeNode({
    replaceChildren: reset,
    insertAdjacentHTML: write,
    querySelector: (/** @type {string} */ selector) => (selector === '#dashboard-shell' ? shell : query(selector)),
    querySelectorAll: queryAll,
  });

  const fab = makeNode({ id: 'fab-main' });
  const fabGroup = makeNode();
  const announcer = makeNode({ textContent: '' });
  fab.closest = (sel) => (sel === '.page-fab-group' ? fabGroup : null);
  const body = makeNode();
  const documentNode = makeNode({
    documentElement: makeNode(),
    body,
    activeElement: body,
    // elementsFromHtml (rebuild.ts) parst eine Kachel in einen Halter: ein
    // Knoten je Aufruf genuegt, die Geste haengt ihn nur um.
    createElement: () => {
      const holder = makeNode();
      holder.insertAdjacentHTML = () => { holder.children = [makeNode({ isConnected: false })]; };
      return holder;
    },
    // Die Ansage-Region der Shell (announceDashboard schreibt hinein).
    getElementById: (/** @type {string} */ id) => (id === 'fab-main' ? fab : id === 'route-announcer' ? announcer : null),
    // Ein offener Dialog behaelt sein Esc (R20): die Seite fragt danach.
    querySelector: (/** @type {string} */ selector) => (openDialog && selector.includes('dialog[open]') ? openDialog() : null),
  });
  /** @type {string[]} */
  const asked = [];
  /** @type {{ state: unknown, pushState(state: unknown): void, replaceState(state: unknown): void, back(): void, go(): void }} */
  const history = { state: null, pushState(state) { this.state = state; }, replaceState(state) { this.state = state; }, back() {}, go() {} };
  const restoreGlobals = installGlobals({
    window: makeNode({
      yuvomi: { showToast() {}, isModuleDisabled: () => false, navigate() {} },
      requestAnimationFrame: () => 0,
      cancelAnimationFrame() {},
      innerWidth: 1280,
      innerHeight: 800,
      matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    }),
    document: documentNode,
    localStorage: { getItem: () => '1', setItem() {}, removeItem() {} },
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    location: { pathname: '/', search: '', hash: '', href: 'http://overview.test/' },
    history,
    MutationObserver: class { observe() {} disconnect() {} },
    ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
    CSS: { escape: (/** @type {unknown} */ value) => String(value) },
    requestAnimationFrame: undefined,
    getComputedStyle: () => ({ display: 'block', gridTemplateColumns: 'none', getPropertyValue: () => '' }),
    setTimeout: (/** @type {Parameters<typeof setTimeout>} */ ...args) => { const handle = realSetTimeout(...args); timeouts.push(handle); return handle; },
    setInterval: (/** @type {Parameters<typeof setInterval>} */ ...args) => { const handle = realSetInterval(...args); intervals.push(handle); return handle; },
    __apiStub: {
      get: async (/** @type {string} */ path) => {
        asked.push(path);
        if (path === '/preferences') return { data: prefs };
        if (path.startsWith('/dashboard')) return structuredClone(dashboard);
        return { data: null };
      },
      put: async (/** @type {string} */ path) => { asked.push(`PUT ${path}`); return { data: {} }; },
    },
  });
  const controller = new AbortController();
  const restore = () => {
    controller.abort();
    for (const handle of timeouts) clearTimeout(handle);
    for (const handle of intervals) clearInterval(handle);
    restoreGlobals();
  };
  try {
    const { render } = await import('../public/pages/dashboard/index.ts');
    await render(/** @type {HTMLElement} */ (/** @type {unknown} */ (container)), { user, signal: controller.signal });
    await settle();
  } catch (err) {
    restore();
    throw err;
  }
  return {
    html: () => shellHtml,
    byId: idNode,
    all: attrNodes,
    container,
    shell,
    fab,
    announcer,
    document: documentNode,
    asked,
    settle,
    /** Klickt den Knopf mit dieser Id, wie der Nutzer: jeder Handler daran laeuft. @param {string} id */
    async click(id) {
      const node = idNode(id);
      if (!node) throw new Error(`kein #${id} im Markup`);
      for (const fn of node.listeners.get('click') ?? []) await fn({ type: 'click', target: node, currentTarget: node, preventDefault() {} });
      await settle();
    },
    /** Eine Taste am Dokument, wie der Browser sie zustellt. @param {string} key */
    async key(key) {
      const event = { type: 'keydown', key, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
      for (const fn of documentNode.listeners.get('keydown') ?? []) await fn(event);
      await settle();
      return event;
    },
    restore,
  };
}

/**
 * Ein Tipp auf ein Bedienelement der Anpassen-Flaeche: der Zuhoerer an der
 * Shell (wireDashboardEditMode) bekommt den Klick, wie im Browser. `dataset`
 * sind die Datenattribute des Knopfs, `matches` die Selektoren, die er erfuellt,
 * `menu` das Popover, in dem er steht (oder null).
 * @param {OverviewPage} page
 * @param {Record<string, string>} dataset
 * @param {{ matches?: string[], menu?: object | null }} [options]
 */
export function pressControl(page, dataset, { matches = [], menu = null } = {}) {
  const btn = makeNode({ dataset });
  btn.matches = (selector) => matches.includes(selector);
  btn.closest = (selector) => (selector === '.popover-menu' ? menu : matches.some((m) => selector.includes(m)) ? btn : null);
  page.shell.contains = (el) => el === btn;
  page.shell.dispatch('click', { target: btn });
  return btn;
}

/** Eine Anpassen-Geste, wie ein Tipp auf „Ausblenden" an einer Kachel. @param {OverviewPage} page @param {string} id */
export function hideTile(page, id) {
  pressControl(page, { widgetHide: id }, { matches: ['[data-widget-hide]'] });
}

/**
 * Startet die Uebersicht, gibt sie `fn` und raeumt danach auf, auch die Modal-Antworten.
 * @param {OverviewOptions} options
 * @param {(page: OverviewPage) => Promise<void>} fn
 */
export async function withOverview(options, fn) {
  const page = await startOverview(options);
  try {
    await fn(page);
  } finally {
    page.restore();
    delete stubs.__confirmModal;
    delete stubs.__openModal;
  }
}

/**
 * Die Antworten auf Rueckfragen (confirmModal): `answer` je Frage, mitgeschrieben in `asked`.
 * @param {boolean} answer
 */
export function answerConfirms(answer) {
  /** @type {{ answer: boolean, asked: string[] }} */
  const state = { answer, asked: [] };
  stubs.__confirmModal = async (/** @type {string} */ question) => { state.asked.push(question); return state.answer; };
  return state;
}

/** Ein Knoten des Rundgang-Dokuments: Klassen, Kinder und Fokus. */
class TourEl {
  /** @param {string} tag @param {{ focused: { el: TourEl, opts?: FocusOptions }[], doc?: TourEl }} world */
  constructor(tag, world) {
    this.world = world;
    this.tagName = String(tag).toUpperCase();
    /** @type {TourEl[]} */
    this.children = [];
    this.className = '';
    this.id = '';
    /** @type {Record<string, string>} */
    this.dataset = {};
    /** @type {Record<string, string>} */
    this.attrs = {};
    /** @type {Record<string, ((event: unknown) => void)[]>} */
    this.listeners = {};
    this.style = { setProperty() {}, removeProperty() {} };
    this.isConnected = true;
    this.offsetHeight = 0;
    this.offsetWidth = 0;
    this.textContent = '';
    this.tabIndex = 0;
    /** @type {TourEl | null} */
    this.activeElement = null;
  }

  get classList() {
    const list = () => this.className.split(/\s+/).filter(Boolean);
    const classes = {
      add: (/** @type {string[]} */ ...names) => { this.className = [...new Set([...list(), ...names])].join(' '); },
      remove: (/** @type {string[]} */ ...names) => { this.className = list().filter((n) => !names.includes(n)).join(' '); },
      toggle: (/** @type {string} */ name, /** @type {boolean | undefined} */ on) => { if (on ?? !list().includes(name)) classes.add(name); else classes.remove(name); },
      contains: (/** @type {string} */ name) => list().includes(name),
    };
    return classes;
  }

  /** @param {TourEl} child */
  appendChild(child) { this.children.push(child); return child; }
  /** @param {TourEl[]} kids */
  replaceChildren(...kids) { this.children = kids; }
  insertAdjacentHTML() {}
  /** @param {string} name @param {unknown} value */
  setAttribute(name, value) { this.attrs[name] = String(value); }
  /** @param {string} name */
  getAttribute(name) { return this.attrs[name] ?? null; }
  /** @param {string} type @param {(event: unknown) => void} fn */
  addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); }
  removeEventListener() {}
  /** @param {string} sel @returns {TourEl[]} */
  querySelectorAll(sel) {
    const cls = /^\.([\w-]+)$/.exec(sel)?.[1];
    /** @type {TourEl[]} */
    const out = [];
    /** @param {TourEl} node */
    const walk = (node) => { for (const c of node.children) { if (cls && c.classList.contains(cls)) out.push(c); walk(c); } };
    if (cls) walk(this);
    return out;
  }
  /** @param {string} sel @returns {TourEl | null} */
  querySelector(sel) { return this.querySelectorAll(sel)[0] ?? null; }
  /** @param {FocusOptions} [opts] */
  focus(opts) { this.world.focused.push({ el: this, opts }); if (this.world.doc) this.world.doc.activeElement = this; }
  getBoundingClientRect() { return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }; }
  remove() {}
  contains() { return false; }
  closest() { return null; }
}

/**
 * Startet den echten Rundgang (showOnboarding) in einem Dokument aus TourEl,
 * wartet seinen Erstfokus ab und tippt einmal "Weiter". Gibt zurueck, was den
 * Fokus bekam: `first` nach dem Start, `second` nach dem Tipp (`title`,
 * `primary` oder die Klasse), dazu den gedrueckten Hauptknopf.
 * @param {{ keyboard: boolean, touch: boolean }} input
 */
export async function runTour({ keyboard, touch }) {
  const { showOnboarding } = await import('../public/pages/dashboard/onboarding.ts');
  /** @type {{ focused: { el: TourEl, opts?: FocusOptions }[], doc?: TourEl }} */
  const world = { focused: [] };
  const doc = Object.assign(new TourEl('#document', world), {
    body: new TourEl('body', world),
    createElement: (/** @type {string} */ tag) => new TourEl(tag, world),
    getElementById: () => null,
  });
  world.doc = doc;
  doc.querySelector = () => null;
  doc.querySelectorAll = () => [];
  const win = Object.assign(new TourEl('#window', world), {
    innerWidth: 1280,
    innerHeight: 800,
    matchMedia: (/** @type {string} */ q) => ({ matches: touch ? /pointer: coarse/.test(q) : /min-width: 1024px/.test(q), addEventListener() {}, removeEventListener() {} }),
  });
  const app = new TourEl('div', world);
  /** @type {{ state: unknown, pushState(state: unknown): void, replaceState(state: unknown): void, back(): void, go(): void }} */
  const history = { state: null, pushState(state) { this.state = state; }, replaceState(state) { this.state = state; }, back() {}, go() {} };
  const restore = installGlobals({
    document: doc,
    window: win,
    history,
    location: { pathname: '/', search: '', hash: '', href: 'http://tour.test/' },
    MutationObserver: class { observe() {} disconnect() {} },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    getComputedStyle: () => ({ borderTopLeftRadius: '0px', getPropertyValue: () => '' }),
    __lastInputKeyboard: keyboard,
  });
  try {
    showOnboarding(/** @type {HTMLElement} */ (/** @type {unknown} */ (app)));
    await new Promise((resolve) => setTimeout(resolve, 70));
    const first = world.focused.at(-1);
    const primary = app.querySelector('.btn--primary');
    for (const fn of primary?.listeners.click ?? []) fn({ type: 'click' });
    const second = world.focused.at(-1);
    /** @param {{ el: TourEl } | undefined} entry */
    const kind = (entry) => (entry?.el.classList.contains('onboarding-title') ? 'title' : entry?.el.classList.contains('btn--primary') ? 'primary' : String(entry?.el.className));
    return { first: kind(first), second: kind(second), firstOpts: first?.opts, secondEl: second?.el, primary };
  } finally {
    restore();
  }
}

/** @typedef {(container: HTMLElement, refresh: null, options?: { editing?: boolean, user?: SessionUser | null }) => void} WireLinks */

/**
 * Eine Zeile mit `data-route`, verdrahtet von `wireLinks` (links.ts) und einmal
 * angetippt. Gibt zurueck, welche Blaetter aufgingen (`__openDetailView`) und
 * wohin navigiert wurde; `event` ist die Antwort auf GET /calendar/<id>.
 * @param {WireLinks} wireLinks
 * @param {string} route
 * @param {{ editing?: boolean, event?: { id: number } | null }} [options]
 */
export async function tapRow(wireLinks, route, { editing = false, event = null } = {}) {
  const row = makeNode({ tagName: 'BUTTON', id: '', dataset: { route } });
  const root = { querySelectorAll: (/** @type {string} */ sel) => (sel === '[data-route]' ? [row] : []), querySelector: () => null };
  /** @type {string[]} */
  const navigated = [];
  /** @type {unknown[]} */
  const sheets = [];
  const restore = installGlobals({
    window: { ...(globalThis.window ?? {}), yuvomi: { navigate: (/** @type {string} */ to) => navigated.push(to), showToast() {} }, matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) },
    __apiStub: { get: async (/** @type {string} */ path) => (event && path === `/calendar/${event.id}` ? { data: event } : { data: [] }) },
    __openDetailView: (/** @type {unknown} */ opts) => { sheets.push(opts); },
  });
  try {
    wireLinks(/** @type {HTMLElement} */ (/** @type {unknown} */ (root)), null, { editing, user: /** @type {SessionUser} */ ({ id: 1, role: 'admin' }) });
    for (const fn of row.listeners.get('click') ?? []) await fn({ type: 'click' });
    await settle();
    return { sheets, navigated };
  } finally {
    restore();
  }
}

/**
 * Ein Aufklapp-Knopf (`selector`, etwa `[data-today-more]`) samt der Region,
 * die er steuert, so wie `wireLinks` sie im Blatt findet. `click()` ist der
 * Handler, den die Verdrahtung angehaengt hat (oder null).
 * @param {string} selector
 * @param {string} regionId
 * @param {Record<string, string>} [dataset]
 */
export function toggleFixture(selector, regionId, dataset = {}) {
  const region = makeNode({ hidden: true });
  region.removeAttribute = (name) => { if (name === 'hidden') region.hidden = false; };
  region.setAttribute = (name) => { if (name === 'hidden') region.hidden = true; };
  region.toggleAttribute = (name, on) => { if (name === 'hidden') region.hidden = Boolean(on); };
  const button = makeNode({ dataset });
  button.setAttribute('aria-expanded', 'false');
  button.setAttribute('aria-controls', regionId);
  const label = { textContent: dataset.moreLabel ?? '' };
  button.querySelector = (sel) => (sel === 'span' ? label : null);
  let focused = false;
  button.focus = () => { focused = true; };
  const root = {
    querySelectorAll: (/** @type {string} */ sel) => (sel === selector ? [button] : []),
    querySelector: (/** @type {string} */ sel) => (sel === `#${regionId}` ? region : null),
  };
  return {
    root: /** @type {HTMLElement} */ (/** @type {unknown} */ (root)),
    region,
    button,
    label,
    focused: () => focused,
    click: () => button.listeners.get('click')?.[0]?.({ type: 'click', currentTarget: button }) ?? null,
  };
}

/**
 * Ein geliehenes Stylesheet, wie ein Modul es fuer sein Blatt in <head> haengt.
 * @typedef {{
 *   rel: string, href: string, dataset: Record<string, string>, isConnected: boolean, sheet: null,
 *   listeners: Record<string, () => void>, onload?: () => void,
 *   getAttribute(name: string): unknown, addEventListener(type: string, fn: () => void): void,
 *   fire(type: string): void, remove(): void,
 * }} LentSheet
 */

/**
 * Die Seite unter einem Blatt, das ein Modul ueber der Uebersicht oeffnet:
 * ein Dokument mit <head> (dort haengen Leihblaetter), `window.yuvomi`, die
 * API-Antworten aus `get` und die Spione fuer Detailblatt und Modal. Mit
 * `sheetLoads: 'next-tick'` laedt ein Blatt einen Takt spaeter - wie im
 * Browser nie im selben Task; sonst erst, wenn der Fall `fire('load')` ruft.
 * @param {{ get: (path: string) => unknown, sheetLoads?: 'manual' | 'next-tick' }} options
 */
export function awayPage({ get, sheetLoads = 'manual' }) {
  /** @type {LentSheet[]} */
  const head = [];
  /** @type {unknown[]} */
  const details = [];
  /** @type {unknown[]} */
  const modals = [];
  /** @returns {LentSheet} */
  const makeLink = () => {
    /** @type {LentSheet} */
    const link = {
      rel: '', href: '', dataset: {}, isConnected: false, sheet: null, listeners: {},
      getAttribute: (name) => /** @type {Record<string, unknown>} */ (/** @type {unknown} */ (link))[name] ?? null,
      addEventListener: (type, fn) => { link.listeners[type] = fn; },
      fire: (type) => { link.listeners[type]?.(); },
      remove: () => { head.splice(head.indexOf(link), 1); link.isConnected = false; },
    };
    return link;
  };
  const fakeDoc = {
    head: {
      appendChild: (/** @type {LentSheet} */ el) => {
        head.push(el);
        el.isConnected = true;
        if (sheetLoads === 'next-tick') setImmediate(() => { el.onload?.(); el.fire('load'); });
        return el;
      },
    },
    styleSheets: [],
    querySelectorAll: () => [],
    querySelector: () => null,
    getElementById: () => null,
    createElement: makeLink,
    addEventListener() {}, removeEventListener() {},
    documentElement: { dataset: {} },
  };
  const restore = installGlobals({
    document: fakeDoc,
    window: {
      ...(globalThis.window ?? {}),
      matchMedia: globalThis.window?.matchMedia ?? (() => ({ matches: false, addEventListener() {}, removeEventListener() {} })),
      yuvomi: { showToast: () => {}, navigate: () => {} },
    },
    __apiStub: { get: async (/** @type {string} */ path) => get(path) },
    __openDetailView: (/** @type {unknown} */ opts) => { details.push(opts); },
    __openModal: (/** @type {unknown} */ opts) => { modals.push(opts); },
    // tasks.js und notes.js ziehen Custom Elements mit.
    HTMLElement: globalThis.HTMLElement ?? class {},
    customElements: globalThis.customElements ?? { define() {}, get() {} },
  });
  return { head, details, modals, restore };
}
