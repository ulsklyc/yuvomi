/**
 * Modul: Test-Infrastruktur - die gezeichnete App fuer Kaskaden-Suiten.
 * Zweck: EIN Weg zu dem Markup, an dem eine Suite das Stylesheet misst: die
 *        echte Shell (Leiste, Kapsel, Mehr-Blatt) aus public/shell/router/ und
 *        jede Seite, die ein Harness zeichnen kann, dazu die Blaetter in der
 *        Reihenfolge, in der public/index.html sie laedt.
 *
 * WARUM: "keine Seite tut X" ist eine Aussage ueber alle Seiten. Als Regex auf
 * den Stylesheets zaehlte sie Regeln, die niemand trifft, und uebersah die, die
 * anders heissen. Hier wird je Seite gefragt, was am gezeichneten Element gilt.
 *
 * GRENZE: kein Layout. Dialoge, Einstellungsblaetter und der Kalender-Koerper
 * werden nicht gezeichnet.
 *
 * Ausfuehren: keine eigene Suite. Das npm-Skript der Suite traegt
 * `--loader ./test/test-browser-loader.mjs`.
 */
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { register } from 'node:module';
import { matchesComplex, parseHtml } from './fake-dom.js';
import { DESKTOP, PHONE, at, px, rootTokens, splitTop, stylesheet } from './css-cascade.js';
import { readFileSync } from './read-source.js';
import { stage } from './overview-harness/stage.js';

/** @typedef {import('./fake-dom.js').FakeElement} FakeElement */

// `import.meta.glob` ist eine Zusage von Vite; zum Zeichnen der Shell braucht es sie nicht.
// Und die Shell nimmt ihre eigenen Bausteine echt, wo der Loader den SEITEN einen Stub gibt.
register(`data:text/javascript,${encodeURIComponent(`
  const root = ${JSON.stringify(new URL('../public/', import.meta.url).href)};
  const REAL = ['/utils/kitchen-tabs.ts', '/utils/collapsing-header.ts', '/reminders.ts'];
  export async function resolve(specifier, context, nextResolve) {
    if (REAL.includes(specifier) && context.parentURL?.startsWith(root + 'shell/')) return nextResolve(root + specifier.slice(1), context);
    return nextResolve(specifier, context);
  }
  export async function load(url, context, nextLoad) {
    const loaded = await nextLoad(url, context);
    if (!url.startsWith(root) || !loaded.source) return loaded;
    const source = String(loaded.source);
    return source.includes('import.meta.glob') ? { ...loaded, source: source.replaceAll('import.meta.glob', '(() => ({}))') } : loaded;
  }
`)}`);

/** Die Blaetter der Shell in Ladereihenfolge (public/index.html). */
export const SHELL_SHEETS = ['tokens.css', 'reset.css', 'pwa.css', 'layout.css', 'glass.css', 'filter-chip.css', 'sub-tabs.css', 'page-search.css', 'kitchen-tabs.css',
  'list-row.css', 'markdown-toolbar.css', 'panel.css', 'user-multi-select.css', 'detail-view.css', 'typography.css'];

/** Die Blaetter der Bausteine; die App reiht sie an `<meta name="component-styles">` ein, sobald einer steht (utils/component-style.ts). */
export const COMPONENT_SHEETS = ['datepicker.css', 'category-manager.css', 'icon-picker.css', 'document-attach.css', 'screensaver.css'];
/** Alles in Kaskadenfolge, dahinter das Seitenblatt `own`. @param {string} own */
const importsFor = (own) => {
  const slot = SHELL_SHEETS.indexOf('detail-view.css');
  return [...SHELL_SHEETS.slice(0, slot), ...COMPONENT_SHEETS, ...SHELL_SHEETS.slice(slot), ...(own ? [own] : [])].map((f) => `@import url('/styles/${f}');`).join('\n');
};

/** Dieselbe Kaskade wie `appCss`, frisch gelesen: der Aufrufer darf ihre Regeln aendern. @param {string} [own] */
export const freshCss = (own = '') => stylesheet(`../public/styles/${own || 'layout.css'}`, importsFor(own));

/** @type {Map<string, ReturnType<typeof stylesheet>>} */
const cascades = new Map();
/**
 * Die Kaskade einer Seite: die Blaetter der Shell und der Bausteine, dahinter ihr eigenes.
 * @param {string} [own] Seitenblatt, etwa `tasks.css`; ohne: nur die Shell
 */
export function appCss(own = '') {
  let css = cascades.get(own);
  if (!css) {
    css = freshCss(own);
    cascades.set(own, css);
  }
  return css;
}

/**
 * `base`, in dem jeder Container der Blaetter so breit ist wie das Fenster - am Telefon stimmt das
 * bis auf die Raender. `containers` nennt abweichende Breiten.
 * @param {ReturnType<typeof stylesheet>} css
 * @param {typeof import('./css-cascade.js').PHONE} base
 * @param {Record<string, number | null>} [containers]
 */
export function within(css, base, containers = {}) {
  const names = css.rules.flatMap((r) => r.at).map((a) => /^@container\s+(?:([a-zA-Z][\w-]*)\s+)?\(/.exec(a)).filter((m) => m != null).map((m) => m[1] ?? '*');
  return { ...base, containers: { ...Object.fromEntries(names.map((n) => [n, base.viewport])), ...containers } };
}

/** Eine Laenge ohne Kerbe und Home-Indikator: `env(safe-area-inset-*)` wird 0. @param {string | null | undefined} value */
export const flat = (value) => String(value).replace(/env\([^()]*\)/g, '0px');

let scopes = 0;
/**
 * Ein Zustand, der `:has()` mit beliebig vielen Schritten und `:only-child` am gezeichneten Baum
 * beantwortet (`hasState()` aus css-cascade.js kennt nur einen Schritt); jede andere Pseudoklasse
 * nennt `more` je Element, sonst gilt sie nicht.
 * @param {Map<any, Set<string>>} [more]
 * @returns {(el: any, name: string, arg?: string) => boolean}
 */
export function live(more) {
  /** @type {(el: any, name: string, arg?: string) => boolean} */
  const state = (el, name, arg) => {
    if (name === 'only-child') return el.parentElement?.children.length === 1;
    if (name !== 'has') return Boolean(more?.get(el)?.has(name));
    // Der Bezugspunkt des relativen Selektors: fuer die Dauer der Frage traegt `el` eine Marke.
    const mark = `data-has-scope-${scopes += 1}`;
    el.attrs.set(mark, '');
    try {
      return splitTop(arg ?? '').some((rel) => {
        const later = /^[+~]/.test(rel) ? (el.parentElement?.children ?? []).slice(el.parentElement.children.indexOf(el) + 1) : [];
        const pool = later.length ? later.flatMap((/** @type {any} */ n) => [n, ...n.descendants()]) : [...el.descendants()];
        return pool.some((/** @type {any} */ c) => matchesComplex(`[${mark}] ${rel}`, c, /** @type {any} */ (state)));
      });
    } finally {
      el.attrs.delete(mark);
      scopes -= 1;
    }
  };
  return state;
}

/**
 * `live()` fuer ein Markup, das sich nicht mehr aendert: die Kaskade merkt sich damit je Element ihre
 * Antwort. Nach jeder Aenderung am Baum (Klasse, `data-theme`, Stil) braucht es eine neue.
 */
export const snapshot = () => Object.assign(live(), { snapshot: true });

/**
 * Die Elemente unter `root`, an denen eine Regel `prop` auf einen Wert setzt, den `wanted` trifft:
 * der Vorfilter fuer Fragen an eine ganze Seite. Ob die Regel GEWINNT, fragt der Aufrufer danach.
 * @param {ReturnType<typeof stylesheet>} css
 * @param {FakeElement} root
 * @param {string} prop
 * @param {RegExp} wanted
 * @returns {FakeElement[]}
 */
export function candidates(css, root, prop, wanted) {
  const selectors = css.rules.filter((r) => r.decls.some((/** @type {any} */ d) => d.prop === prop && wanted.test(d.value)))
    .flatMap((r) => r.selectors).filter((s) => !/::/.test(s));
  const state = live();
  return [root, ...root.descendants()].filter((el) => selectors.some((s) => matchesComplex(s, /** @type {any} */ (el), /** @type {any} */ (state))));
}

/**
 * Ein Muster fuer Werte, die von der Custom Property `name` abhaengen - direkt oder ueber andere.
 * Fuer `candidates()`: so fragt ein Fall nur Elemente, deren Wert sich mit ihr bewegen KANN.
 * @param {ReturnType<typeof stylesheet>} css @param {string} name
 */
export function dependsOn(css, name) {
  const names = new Set([name]);
  const uses = (/** @type {string} */ value) => [...names].some((n) => new RegExp(`${n}(?![\\w-])`).test(value));
  const customs = [...rootTokens()].concat(css.rules.flatMap((r) => r.decls.filter((/** @type {any} */ d) => d.prop.startsWith('--')).map((/** @type {any} */ d) => /** @type {[string, string]} */ ([d.prop, d.value]))));
  for (let before = 0; before !== names.size;) {
    before = names.size;
    for (const [prop, value] of customs) if (!names.has(prop) && uses(value)) names.add(prop);
  }
  return new RegExp(`(?:${[...names].join('|')})(?![\\w-])`);
}

/** Ein Element als kurze Fundstelle. @param {any} el */
export const nameOf = (el) => `<${el.tag}${el.id ? ` id="${el.id}"` : ''} class="${el.className}">`;

const ADMIN = { id: 1, role: 'admin', access_scope: 'household', display_name: 'Ada', username: 'ada' };

/**
 * `fn` mit der gezeichneten Shell: Seitenleiste, Scrollport, FAB-Ebene, Kapsel und Mehr-Blatt.
 * Im Scrollport steht eine Seite mit eigenem inneren Port (`page`), wenn der Fall sie nennt.
 * @param {{ width?: number, path?: string, wall?: boolean, page?: string, disabled?: string[] }} options
 * @param {(shell: { doc: import('./fake-dom.js').FakeDocument, app: FakeElement, $: (sel: string) => FakeElement, updateNav: (path: string) => void, observed: { el: FakeElement, report: (height: number) => void }[] }) => unknown} fn
 */
export async function withShell({ width = 390, path = '/', wall = false, page = '<div class="page-transition"></div>', disabled = [] }, fn) {
  const coarse = width < 1024;
  /** Was die Shell mit einem ResizeObserver beobachtet; `report` meldet eine gemessene Hoehe. @type {{ el: FakeElement, report: (height: number) => void }[]} */
  const observed = [];
  class ResizeObserver {
    /** @param {(entries: any[]) => void} cb */
    constructor(cb) { this.cb = cb; }
    /** @param {FakeElement} el */
    observe(el) { observed.push({ el, report: (height) => this.cb([{ target: el, borderBoxSize: [{ blockSize: height }], contentRect: { height } }]) }); }
    unobserve() {}
    disconnect() {}
  }
  const s = stage({ width, media: coarse ? { pointer: 'coarse', hover: 'none' } : {},
    globals: { ResizeObserver, Element: class {}, HTMLElement: class {}, customElements: { define() {}, get() {} }, CustomEvent: class { constructor(/** @type {string} */ type) { this.type = type; } } } });
  // Ein SVG hat im Browser ein `className` mit `baseVal`; die Shell setzt es, wenn sie ein Zeichen tauscht.
  const plainNS = s.doc.createElementNS.bind(s.doc);
  s.doc.createElementNS = (/** @type {string} */ ns, /** @type {string} */ tag) => {
    const el = plainNS(ns, tag);
    Object.defineProperty(el, 'className', { get: () => ({ get baseVal() { return el.getAttribute('class') ?? ''; }, set baseVal(v) { el.setAttribute('class', v); }, toString: () => el.getAttribute('class') ?? '' }) });
    return el;
  };
  try {
    if (wall) s.doc.documentElement.setAttribute('data-wall-mode', '');
    const { registerRouterPorts } = await import('../public/shell/router/ports.ts');
    const { routerState } = await import('../public/shell/router/state.ts');
    const { navItems } = await import('../public/shell/router/nav-items.ts');
    const { buildMoreSheetBody } = await import('../public/shell/router/more-sheet.ts');
    const { updateNav } = await import('../public/shell/router/nav-update.ts');
    const { renderAppShell } = await import('../public/shell/router/app-shell.ts');
    const { setPermissions, clearPermissions } = await import('../public/permissions.ts');
    const before = { ...routerState };
    try {
      setPermissions({ admin: true, modules: {} });
      Object.assign(routerState, { currentUser: ADMIN, currentPath: path, _disabledModules: new Set(disabled) });
      registerRouterPorts(/** @type {any} */ ({ navItems, buildMoreSheetBody, initSearch: () => null, syncSidebarAccount() {}, syncSidebarTools() {}, refreshModuleCounts: async () => false }));
      const app = s.doc.createElement('div');
      app.id = 'app';
      app.className = 'app-shell';
      s.doc.body.append(app);
      renderAppShell(/** @type {any} */ (app));
      const $ = (/** @type {string} */ sel) => {
        const el = app.querySelector(sel);
        assert.ok(el, `Reichweite: ${sel} steht in der gezeichneten Shell`);
        return el;
      };
      $('#main-content').insertAdjacentHTML('beforeend', page);
      return await fn({ doc: s.doc, app, $, observed, updateNav: (/** @type {string} */ to) => updateNav(to, { instant: true }) });
    } finally {
      clearPermissions();
      Object.assign(routerState, before);
    }
  } finally {
    s.restore();
  }
}

/**
 * Jede Seite, die ein Harness zeichnet: Name, ihr Blatt und der Aufruf. `width` ist die
 * Fensterbreite, in der die Seite gebaut wird (nicht die, gegen die gemessen wird).
 * @type {readonly { name: string, sheet: string, draw: (width: number, fn: (container: FakeElement, doc: any) => unknown) => Promise<unknown> }[]}
 */
export const PAGES = Object.freeze([
  ['birthdays', 'birthdays.css', 'withBirthdays', {}],
  ['budget', 'budget.css', 'withBudget', { tab: 'budget' }],
  ['contacts', 'contacts.css', 'withContacts', {}],
  ['documents', 'documents.css', 'withDocuments', {}],
  ['health', 'health.css', 'withHealth', {}],
  ['housekeeping', 'housekeeping.css', 'withHousekeeping', {}],
  ['inventory', 'inventory.css', 'withInventory', {}],
  ['meals', 'meals.css', 'withMeals', {}],
  ['notes', 'notes.css', 'withNotes', {}],
  ['pantry', 'pantry.css', 'withPantry', {}],
  ['recipes', 'recipes.css', 'withRecipes', {}],
  ['rewards', 'rewards.css', 'withRewards', {}],
  ['schedule', 'schedule.css', 'withSchedule', {}],
  ['shopping', 'shopping.css', 'withShopping', {}],
  ['tasks', 'tasks.css', 'withTasks', {}],
  ['waste', 'waste.css', 'withWaste', {}],
].map(([name, sheet, helper, options]) => ({
  name: /** @type {string} */ (name),
  sheet: /** @type {string} */ (sheet),
  draw: async (/** @type {number} */ width, /** @type {any} */ fn) => {
    const harness = await import(`./${name}-harness.js`);
    return harness[/** @type {string} */ (helper)]({ .../** @type {object} */ (options), width }, (/** @type {any} */ page) => fn(page.container, page.doc));
  },
})).concat([{
  name: 'dashboard',
  sheet: 'dashboard.css',
  draw: async (/** @type {number} */ width, /** @type {any} */ fn) => {
    const { withOverview } = await import('./overview-harness/index.js');
    return withOverview({ width, user: ADMIN }, (page) => fn(page.container, page.doc));
  },
}]));

/**
 * `fn` mit einer dieser Seiten.
 * @template T
 * @param {string} name
 * @param {number} width
 * @param {(container: FakeElement, doc: any) => T | Promise<T>} fn
 * @returns {Promise<T>}
 */
export async function withPage(name, width, fn) {
  const page = PAGES.find((p) => p.name === name);
  assert.ok(page, `Reichweite: ${name} hat ein Harness`);
  /** @type {any} */
  let result;
  await page.draw(width, async (container, doc) => { result = await fn(container, doc); });
  return result;
}

/** Das erste Element einer Seite, das `sel` trifft - Pflicht. @param {FakeElement} root @param {string} sel */
export function one(root, sel) {
  const el = root.querySelector(sel);
  assert.ok(el, `Reichweite: ${sel} steht im gezeichneten Markup`);
  return el;
}

/** Was die Schrift eines Elements bestimmt - die uebrigen Regeln kosten je Element nur Zeit. */
const TYPE_PROPS = /^(--.*|font|font-size|font-weight|font-variant-numeric|letter-spacing|hyphens|hyphenate-limit-chars|-webkit-hyphenate-limit-(?:before|after)|overflow-wrap|word-break|white-space|text-overflow|display|-webkit-line-clamp|line-clamp|overflow|clip-path|visibility|color|background|background-color)$/;
/** @type {Map<string, ReturnType<typeof stylesheet>>} */
const typeCascades = new Map();
/**
 * Dieselbe Kaskade wie `appCss`, auf die Schrift beschraenkt. `font: inherit` steht darin als
 * seine Langformen, sonst bliebe unsichtbar, dass ein Knopf-Reset Groesse und Gewicht mitnimmt.
 * @param {string} [own]
 */
export function typeCss(own = '') {
  let css = typeCascades.get(own);
  if (!css) {
    css = freshCss(own);
    for (const rule of css.rules) {
      rule.decls = rule.decls.filter((/** @type {any} */ d) => TYPE_PROPS.test(d.prop))
        .flatMap((/** @type {any} */ d) => (d.prop === 'font' && d.value === 'inherit' ? ['font-size', 'font-weight', 'font-variant-numeric'].map((prop) => ({ ...d, prop })) : [d]));
    }
    css.rules.splice(0, css.rules.length, ...css.rules.filter((r) => r.decls.length));
    typeCascades.set(own, css);
  }
  return css;
}

/**
 * Der geltende Wert einer VERERBTEN Eigenschaft: der eigene oder der des naechsten Vorfahren.
 * @param {ReturnType<typeof stylesheet>} css @param {any} el @param {string} prop @param {any} env
 * @returns {{ value: string, from: any } | null}
 */
export function inherited(css, el, prop, env) {
  for (let node = el; node && node.tag !== '#root'; node = node.parentElement) {
    const value = css.value(node, prop, { env });
    if (value != null && !['inherit', 'unset'].includes(value)) return { value, from: node };
  }
  return null;
}

/** Die Schriftgroesse in px, `em` und `%` gegen den Vorfahren gerechnet; `null`, wenn sie am Fenster haengt. @param {ReturnType<typeof stylesheet>} css @param {any} el @param {any} env @returns {number | null} */
export function fontSize(css, el, env) {
  const got = inherited(css, el, 'font-size', env);
  if (!got || got.from.tag === 'html') return 16;
  const rel = /^(-?[\d.]+)(em|%)$/.exec(got.value);
  if (rel) {
    const up = fontSize(css, got.from.parentElement, env);
    return up == null ? null : up * (Number(rel[1]) / (rel[2] === '%' ? 100 : 1));
  }
  return /\d(?:v[whib]|vmin|vmax|cq\w+)\b/.test(got.value) ? null : px(got.value);
}

/**
 * Die Fenster der Abzuege: DEVICES aus test/document-guards-harness.js. Abgeschrieben, weil jener Helfer
 * den Browser und die Datenbank mitbringt.
 */
const DEVICES = {
  desktop: { ...at(DESKTOP, { width: 1280 }), viewportHeight: 900 },
  short: { ...at(DESKTOP, { width: 640 }), viewportHeight: 400 },
  tablet: { ...at(PHONE, { width: 820 }), viewportHeight: 1180 },
  mobile: { ...at(PHONE, { width: 375 }), viewportHeight: 812 },
};
const MASTERS = new URL('./fixtures/page-golden/', import.meta.url);
/**
 * Die Abzuege des Seiten-Golden-Masters (test/test-page-golden.js): das Markup jeder Seite mit den Daten
 * des Seeds, samt ihren Dialogen, den Einstellungsblaettern und dem Kalender-Koerper. Nur gelesen; ein
 * eigener CI-Job haelt sie auf dem Stand der App.
 * @param {(state: string) => boolean} [wanted] welche Zustaende (Dateiname ohne Endung)
 * @returns {Promise<{ page: string, state: string, sheet: string, width: number, env: typeof DESKTOP, root: FakeElement }[]>}
 */
export async function masters(wanted = (state) => /^(?:admin|display)/.test(state)) {
  const out = [];
  for (const page of readdirSync(MASTERS).sort()) {
    const { spec } = await import(`./page-golden/${page}.js`);
    const sheet = String(spec.style ?? '').split('/').pop() ?? '';
    for (const file of readdirSync(new URL(`${page}/`, MASTERS)).filter((f) => f.endsWith('.html')).sort()) {
      const state = file.replace('.html', '');
      if (!wanted(state)) continue;
      // Das Fenster steht in der Beschreibung des Zustands, nicht in seinem Namen (`admin-more` ist ein Telefon).
      assert.ok(spec.states[state], `test/page-golden/${page}.js kennt den Abzug ${state} nicht`);
      const env = DEVICES[/** @type {keyof typeof DEVICES} */ (spec.states[state].device ?? 'desktop')];
      const html = readFileSync(new URL(`${page}/${file}`, MASTERS), 'utf8').replace(/^#.*\n/gm, '');
      // Die Abzuege der App selbst (`shell/`) bringen die Shell mit; alle anderen stehen in ihrem leeren Rahmen.
      const framed = /<div class="app-shell"/.test(html) ? html : `<div class="app-shell"><div class="app-content">${html}</div></div>`;
      const doc = parseHtml(`<html><body>${framed}</body></html>`);
      out.push({ page, state, sheet, width: env.viewport, env, root: /** @type {any} */ (doc) });
    }
  }
  return out;
}
