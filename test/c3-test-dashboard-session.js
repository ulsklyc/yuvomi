/**
 * Modul: Test-Infrastruktur fuer test-dashboard.js (C3, Phase 4).
 * Zweck: die Werkzeuge, mit denen die Suite das Verhalten der Uebersicht statt
 *        ihrer Schreibweise prueft: Attrappen fuer DOM und Globals, eine
 *        Uebersichts-Sitzung aus den echten Schritten (session/*.ts) ohne
 *        render(), und die Kaskade (test/css-cascade.js) fuer das gezeichnete
 *        Markup der Uebersicht.
 * Ausfuehren: keine eigene Suite - Helfer von test/test-dashboard.js.
 */
import * as nodeAssert from 'node:assert/strict';
import { matchesComplex, parseHtml, select, stylesheet } from './css-cascade.js';

/* EINE SITZUNG AUS DEN ECHTEN SCHRITTEN (session/*.ts), OHNE render().
 *
 * render() haengt seine Schritte per install*() an ein Sitzungsobjekt und ruft
 * sie in phase1-4. Die Faelle hier bauen dasselbe Objekt, installieren
 * dieselben Schritte und rufen den einen, um den es geht: es laeuft der Code
 * der Seite, geprueft wird, was er tut - was er in die Flaeche schreibt,
 * welchen Schritt er wann ausloest, was er fragt. Flaeche und Container sind
 * Attrappen; jedes Schreiben in die Flaeche steht als 'draw' in `log`. Was ein
 * Fall beobachten will, ersetzt er nach dem Installieren am Objekt (ein
 * Schritt ist ein Feld wie jedes andere). Die Globals der Seite (window,
 * document, getComputedStyle) setzt `withGlobals` fuer die Dauer des Falls. */
/** Ein Inline-Stil, der seine Custom Properties in `props` haelt. */
function fakeStyle() {
  /** @type {Map<string, string>} */
  const props = new Map();
  return {
    props,
    /** @param {string} k @param {unknown} v */
    setProperty: (k, v) => { props.set(k, String(v)); },
    /** @param {string} k */
    removeProperty: (k) => { props.delete(k); },
  };
}

/** @param {Record<string, any>} [extra] @returns {any} */
export function fakeNode(extra = {}) {
  const attrs = new Map();
  /** @type {Map<string, Function[]>} */
  const listeners = new Map();
  const classes = new Set();
  return {
    dataset: {},
    style: fakeStyle(),
    classList: {
      /** @param {string[]} names */ add: (...names) => names.forEach((n) => classes.add(n)),
      /** @param {string[]} names */ remove: (...names) => names.forEach((n) => classes.delete(n)),
      /** @param {string} n @param {boolean} [force] */ toggle: (n, force) => { const on = force ?? !classes.has(n); if (on) classes.add(n); else classes.delete(n); return on; },
      /** @param {string} n */ contains: (n) => classes.has(n),
      [Symbol.iterator]: () => classes[Symbol.iterator](),
    },
    listeners,
    hidden: false,
    isConnected: true,
    children: [],
    /** @param {string} type @param {Function} fn */ addEventListener(type, fn) { listeners.set(type, [...(listeners.get(type) ?? []), fn]); },
    removeEventListener() {},
    /** @param {string} n @param {unknown} v */ setAttribute(n, v) { attrs.set(n, String(v)); },
    /** @param {string} n */ getAttribute: (n) => attrs.get(n) ?? null,
    /** @param {string} n */ removeAttribute(n) { attrs.delete(n); },
    /** @param {string} n */ hasAttribute: (n) => attrs.has(n),
    toggleAttribute() {},
    querySelector: () => null,
    querySelectorAll: () => [],
    closest: () => null,
    matches: () => false,
    append() {}, appendChild() {}, prepend() {}, before() {}, after() {}, remove() {}, replaceChildren() {}, insertAdjacentHTML() {},
    contains: () => false,
    focus() {},
    getClientRects: () => [{}],
    getBoundingClientRect: () => ({ top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 }),
    ...extra,
  };
}

export const SESSION_STEPS = {
  slices: async () => (await import('../public/pages/dashboard/session/slices.ts')).installSlices,
  draw: async () => (await import('../public/pages/dashboard/session/draw.ts')).installDraw,
  grid: async () => (await import('../public/pages/dashboard/session/grid.ts')).installGrid,
  customize: async () => (await import('../public/pages/dashboard/session/customize.ts')).installCustomize,
  refresh: async () => (await import('../public/pages/dashboard/session/refresh.ts')).installRefresh,
};

/**
 * @param {{ grid?: any, steps?: Array<keyof typeof SESSION_STEPS>, [field: string]: any }} [options]
 */
export async function overviewSession({ grid = null, steps = /** @type {Array<keyof typeof SESSION_STEPS>} */ (Object.keys(SESSION_STEPS)), ...fields } = {}) {
  /** @type {any[]} */
  const log = [];
  let html = '';
  const shell = fakeNode({
    replaceChildren() { html = ''; },
    /** @param {string} _where @param {string} markup */ insertAdjacentHTML(_where, markup) { html += markup; log.push('draw'); },
    /** @param {string} sel */ querySelector: (sel) => (sel === '#dashboard-widget-grid' ? grid : null),
  });
  const container = fakeNode({
    /** @param {string} sel */ querySelector: (sel) => (sel === '#dashboard-shell' ? shell : sel === '#dashboard-widget-grid' ? grid : null),
  });
  const controller = new AbortController();
  /** @type {any} */
  const ses = {
    container, user: { id: 1, role: 'admin', display_name: 'Anna' }, routeSignal: null, controller, signal: controller.signal,
    wallMode: false, loadFailed: false, isCustomizing: false, data: {}, weather: null, currency: 'EUR', visibleMealTypes: [],
    glanceVisible: false, widgetConfig: [], savedWidgetConfig: [], phoneWidgetConfig: null, desktopWidgetConfig: null,
    followsDefault: true, followsPhoneDefault: true, canPublish: false, drawnTiles: [], drawnBodies: new Map(), drawnCockpit: '',
    drawnVisibility: '', renderedCustomizing: null, focusAfterRebuild: null, quietScrollTop: null, pendingHint: 0, editWiring: null,
    rowFillObserver: null, tileSizeObserver: null, headSizeObserver: null, gridHintObserver: null,
    disposeNoteCategories: () => {}, disposeFastingClock: () => {}, syncLeaveGuard: () => {}, rerender: async () => {},
    refreshAfterSheet: async () => {}, overviewRequest: (/** @type {string} */ q) => `/dashboard${q}`, markLoaded() {}, rememberOverview() {},
    ...fields,
  };
  for (const step of steps) (await SESSION_STEPS[step]())(ses);
  return { ses, log, shell, container, html: () => html, abort: () => controller.abort() };
}

/** Das Fenster und das Dokument der Seite als Attrappen, breite Buehne. @param {Record<string, any>} [extra] */
export function overviewGlobals(extra = {}) {
  return {
    window: fakeNode({
      yuvomi: { showToast() {}, isModuleDisabled: () => false, replacePageFab() {} },
      innerWidth: 1440, innerHeight: 900,
      matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
      requestAnimationFrame: () => 0, cancelAnimationFrame() {},
    }),
    document: fakeNode({ documentElement: fakeNode(), body: fakeNode(), activeElement: null, createElement: () => fakeNode(), getElementById: () => null }),
    // Ein Stil fuer jedes Element (drei Spalten im Raster); ein Fall setzt seinen
    // eigenen per Zuweisung, `withGlobals` stellt ihn danach zurueck.
    getComputedStyle: () => ({ display: 'flex', gridTemplateColumns: '300px 300px 300px', getPropertyValue: () => '' }),
    ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
    CSS: { escape: (/** @type {string} */ value) => String(value), supports: () => false },
    ...extra,
  };
}

/** @template T @param {Record<string, any>} globals @param {() => T | Promise<T>} fn */
export async function withGlobals(globals, fn) {
  const saved = Object.fromEntries(Object.keys(globals).map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  for (const [name, value] of Object.entries(globals)) Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  try {
    return await fn();
  } finally {
    for (const [name, desc] of Object.entries(saved)) {
      if (desc) Object.defineProperty(globalThis, name, desc);
      else delete (/** @type {any} */ (globalThis))[name];
    }
  }
}

// --------------------------------------------------------
// Kaskade: was an einem gezeichneten Element gilt, nicht wie die Regel heisst
// --------------------------------------------------------
// Die Stylesheet-Faelle stellen das Markup der echten Renderer in die Seite der
// Uebersicht und fragen test/css-cascade.js, welcher Wert dort bei einer
// Fensterbreite gewinnt (Bedingung, Spezifitaet, Reihenfolge), mit jedem var()
// bis zum Token in tokens.css. Ein Fall bleibt so gruen, wenn eine Regel
// gleichwertig umgeschrieben wird, und wird rot, wenn sich der Wert aendert.
export const DASH = stylesheet('../public/styles/dashboard.css');

/** Die Umgebung einer Fensterbreite. @param {number} viewport @param {import('./css-cascade.js').CssState} [state] */
export const atWidth = (viewport, state) => ({ env: { viewport }, state });

/** Markup in der Seite der Uebersicht (`.dashboard` > Raster), als Baum. @param {string} inner */
export function overviewTree(inner) {
  return parseHtml(`<div class="dashboard"><div class="dashboard__grid" id="dashboard-widget-grid">${inner}</div></div>`);
}

/** Das erste Element, das `selector` trifft - es muss im Markup stehen. @param {import('./css-cascade.js').CssNode} root @param {string} selector */
export function the(root, selector) {
  const [el] = select(root, selector);
  nodeAssert.ok(el, `Reichweite: ${selector} steht im gezeichneten Markup`);
  return el;
}

/** Ein Token aus tokens.css, aufgeloest. @param {string} name */
export const token = (name) => DASH.resolve(`var(${name})`);

/**
 * Lokale Erweiterung (css-cascade.js kennt keine Pseudo-Elemente): der Wert von
 * `prop` im `::after` eines Elements - die spaeteste Deklaration der Regeln,
 * deren `::after`-Selektor ohne das Pseudo-Element das Element trifft, mit der
 * hoechsten Spezifitaet gleichgesetzt (hier gibt es je Element nur eine solche Regel).
 * @param {import('./css-cascade.js').CssNode} el @param {string} prop @param {number} viewport
 */
export function afterValue(el, prop, viewport) {
  let found = null;
  for (const rule of DASH.rules) {
    if (!rule.at.every((a) => /^@media\s+\(min-width:\s*(\d+)px\)$/.test(a) && viewport >= Number(/(\d+)px/.exec(a)?.[1]))) continue;
    if (!rule.selectors.some((sel) => sel.endsWith('::after') && matchesComplex(sel.slice(0, -'::after'.length), el))) continue;
    for (const decl of rule.decls) if (decl.prop === prop) found = decl.value;
  }
  return found === null ? null : DASH.resolve(found, el, { env: { viewport } });
}

/**
 * Ein Knoten aus Markup, wie `elementsFromHtml` ihn liefert: Tag, Klassen,
 * Attribute und `data-*` des ersten Elements; das Markup selbst steht in `html`.
 * `matches()` kennt einfache Selektoren (`.klasse`, `[attr]`, Listen mit Komma).
 * @param {string} html @returns {any}
 */
export function htmlNode(html) {
  const tag = /^\s*<([a-z0-9-]+)([^>]*)>/i.exec(html);
  const node = fakeNode({ html, tagName: (tag?.[1] ?? 'div').toUpperCase() });
  for (const [, name, value = ''] of (tag?.[2] ?? '').matchAll(/([\w:-]+)(?:="([^"]*)")?/g)) {
    node.setAttribute(name, value);
    if (name.startsWith('data-')) node.dataset[name.slice(5).replace(/-([a-z])/g, (/** @type {string} */ _, /** @type {string} */ c) => c.toUpperCase())] = value;
  }
  for (const c of (node.getAttribute('class') ?? '').split(/\s+/).filter(Boolean)) node.classList.add(c);
  node.matches = (/** @type {string} */ sel) => sel.split(',').some((part) => {
    const want = part.trim();
    if (!/^[.[]/.test(want) || /\s/.test(want)) return false;
    return [...want.matchAll(/\.([\w-]+)|\[([\w-]+)\]/g)].every(([, cls, attr]) => (cls ? node.classList.contains(cls) : node.hasAttribute(attr)));
  });
  return node;
}

/** Ein Dokument, dessen `createElement` Markup in Knoten zerlegt (ein Element je Aufruf). */
export function htmlDocument() {
  return fakeNode({
    documentElement: fakeNode(), body: fakeNode(), activeElement: null, getElementById: () => null,
    createElement: () => {
      const holder = fakeNode();
      holder.insertAdjacentHTML = (/** @type {string} */ _where, /** @type {string} */ html) => { holder.children = html.trim() ? [htmlNode(html.trim())] : []; };
      return holder;
    },
  });
}

/**
 * Ein Raster, das seine Kinder wirklich umhaengt: Kacheln (`htmlNode` aus dem
 * Markup von renderWidgetWrapper) mit Geschwistern, Lage nach Platz im Raster
 * und eigenen Kindern. `log` bekommt 'move <id>', 'rect <id>' und 'animate <id>'.
 * @param {string[]} wrappers Markup je Kachel @param {string[]} log
 */
export function liveGrid(wrappers, log) {
  /** @type {any[]} */
  const children = [];
  const grid = fakeNode({ children, isConnected: true, before() {} });
  /** @param {any} tile */
  const adopt = (tile) => {
    const id = tile.dataset.widgetId;
    Object.defineProperty(tile, 'previousElementSibling', { get: () => children[children.indexOf(tile) - 1] ?? null, configurable: true });
    Object.defineProperty(tile, 'nextElementSibling', { get: () => children[children.indexOf(tile) + 1] ?? null, configurable: true });
    Object.defineProperty(tile, 'isConnected', { get: () => children.includes(tile), configurable: true });
    tile.closest = (/** @type {string} */ sel) => (/widget-wrapper|data-widget-id/.test(sel) ? tile : null);
    tile.getBoundingClientRect = () => { log.push(`rect ${id}`); const top = children.indexOf(tile) * 100; return { top, bottom: top + 90, left: 0, right: 300, width: 300, height: 90 }; };
    tile.animate = () => { log.push(`animate ${id}`); return { cancel() {}, finished: Promise.resolve(), playState: 'running' }; };
    tile.remove = () => { const at = children.indexOf(tile); if (at > -1) children.splice(at, 1); log.push(`gone ${id}`); };
    /** @type {any[]} */
    const inner = [];
    tile.children = inner;
    tile.append = (/** @type {any[]} */ ...nodes) => {
      for (const n of nodes) { inner.push(n); n.closest = (/** @type {string} */ sel) => (/data-widget-id|widget-wrapper/.test(sel) ? tile : null); n.remove = () => inner.splice(inner.indexOf(n), 1); }
    };
    tile.querySelectorAll = (/** @type {string} */ sel) => (sel === '[data-extension-widget-mount]' ? inner.filter((n) => n.hasAttribute('data-extension-widget-mount')) : []);
    return tile;
  };
  /** @param {any} node @param {any} ref */
  const put = (node, ref) => {
    const from = children.indexOf(node);
    if (from > -1) children.splice(from, 1);
    adopt(node);
    children.splice(ref ? children.indexOf(ref) : children.length, 0, node);
    log.push(`move ${node.dataset.widgetId}`);
  };
  Object.assign(grid, {
    moveBefore: put,
    insertBefore: put,
    get childElementCount() { return children.length; },
    /** @param {string} sel */
    querySelector: (sel) => children.find((t) => sel.includes(`data-widget-id="${t.dataset.widgetId}"`)) ?? null,
    /** @param {string} sel */
    querySelectorAll: (sel) => (sel.includes('.widget-wrapper[data-widget-id]') ? [...children] : []),
  });
  for (const html of wrappers) { const tile = adopt(htmlNode(html)); children.push(tile); }
  return grid;
}

/** Die Kachel-Attrappen der Gesten: Stil wie getComputedStyle ihn liest, drei Spalten. @param {any} grid */
export const gestureStyle = (grid) => (/** @type {any} */ el) => (el === grid
  ? { gridTemplateColumns: '300px 300px 300px', getPropertyValue: () => '' }
  : { display: 'flex', gridColumnStart: 'auto', gridColumnEnd: 'span 1', gridRowStart: 'auto', gridRowEnd: 'span 20', borderRadius: '12px', getPropertyValue: () => '' });

/** Eine Anpassen-Sitzung ueber einem echten Raster aus gezeichneten Kacheln. @param {import('../public/pages/dashboard/widgets.ts').WidgetConfig[]} drawn @param {Record<string, any>} fields @param {string[]} log */
export async function gestureSession(drawn, fields, log) {
  const { __test } = await import('../public/pages/dashboard/index.ts');
  const bodies = new Map(drawn.map((w) => [w.id, __test.renderWidgetBody(w, __test.dashboardTileRenderers(drawn, {}, null, 'EUR'))]));
  const grid = liveGrid(drawn.map((w) => __test.renderWidgetWrapper(w, bodies.get(w.id) ?? '', { editing: true, phoneCustomize: fields.desktopWidgetConfig != null })), log);
  const run = await overviewSession({ grid, steps: ['grid', 'customize'], isCustomizing: true, glanceVisible: true, drawnTiles: drawn, drawnBodies: bodies, ...fields });
  run.shell.querySelectorAll = (/** @type {string} */ sel) => (sel.includes('.widget-wrapper[data-widget-id]') ? grid.querySelectorAll(sel) : []);
  run.ses.rebuildDashboard = () => log.push('rebuild');
  run.ses.applyGridHintAfterPaint = () => {};
  const wire = run.ses.wireFreshTiles;
  run.ses.wireFreshTiles = (/** @type {any} */ shell, /** @type {any[]} */ wrappers) => { log.push(`fresh ${wrappers.map((el) => el.dataset.widgetId).join(',')}`); wire(shell, wrappers); };
  return { ...run, grid };
}
