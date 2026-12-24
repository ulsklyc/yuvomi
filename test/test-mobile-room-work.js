/**
 * Test: Mobil gehoert der Platz dem Inhalt - Aufgaben, Kalender, Notizen (R9)
 *
 * Zweck: Die Re-Critique 2026-09-27 (P1 #3) mass auf 390x844, dass die
 *        Arbeitsmodule ihren Platz an Bedienung statt an Inhalt gaben. Diese
 *        Suite haelt die Umbauten fest, die das zurueckgeben:
 *          - M1 Aufgabenzeile: der Titel spannt mobil ueber beide Spalten, die
 *            Personenwahl verlaesst die Zeile, die Metazeile endet mit Ellipse;
 *          - M2 Kanban: mobil eine Spalte je Seite mit Scroll-Snap, Punkte
 *            zeigen die Spalte und fuehren per Tipp dorthin;
 *          - M5 Kalender: die Ansichtswahl steht mobil im Werkzeugmenue
 *            (`menuitemradio`), Termintitel der Woche brechen nach Blockhoehe um;
 *          - M13 Notizen: die Karte oeffnet selbst, der Titel ist nicht
 *            kleiner als der Text, mobil passt mehr als eine Notiz auf den
 *            Schirm.
 *        CSS wird ueber `eachRule()` gelesen (der Regelscanner kennt den
 *        @media-Kontext), Markup an den echten Renderern gemessen.
 *
 * Ausfuehren: node --loader ./test/test-browser-loader.mjs --test test/test-mobile-room-work.js
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { markupOf } from './lit-markup.js';
import { eachRule } from './css-rules.js';
import { stylesheet, elementOf, token, DESKTOP, PHONE } from './css-cascade.js';
import { readFileSync } from './read-source.js';

globalThis.HTMLElement = globalThis.HTMLElement ?? class {};
globalThis.customElements = globalThis.customElements ?? { define() {}, get() {} };
const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => { store.set(k, String(v)); },
  removeItem: (k) => { store.delete(k); },
  clear: () => store.clear(),
};
globalThis.document = globalThis.document ?? {
  documentElement: { classList: { toggle() {}, add() {}, remove() {}, contains() { return false; } } },
};

const { __test: tasks } = await import('../public/pages/tasks/index.ts');
const { taskState } = await import('../public/pages/tasks/state.ts');

const css = (file) => readFileSync(new URL(`../public/styles/${file}`, import.meta.url), 'utf8');
// Die Aufgabenseite als Kaskade in Ladereihenfolge: die eine Titelregel
// (typography.css) vor dem Seitenblatt - gemessen wird, was am gezeichneten
// Element gilt, am Telefon (390px, unter 640) und am Desktop.
const AUFGABEN = stylesheet('../public/styles/tasks.css', `${css('typography.css')}\n${css('tasks.css')}`);
const gilt = (/** @type {any} */ el, /** @type {string} */ prop, env = PHONE, opts = {}) => AUFGABEN.value(el, prop, { env, ...opts });
const LEUTE = [{ id: 1, display_name: 'Ana', avatar_color: '#336699' }, { id: 2, display_name: 'Ben', avatar_color: '#993366' }];
/** Eine Aufgabenzeile mit allem, was die Metazeile tragen kann (je Aufruf frisch: die Kaskade merkt sich Werte je Element). */
function zeile() {
  const vorher = tasks.state.users;
  tasks.state.users = LEUTE;
  // Der Loader stellt den Stapel stumm (user-multi-select hat eigene Suiten);
  // hier zaehlt nur, wo die Zeile ihn hinstellt.
  /** @type {any} */ (globalThis).__renderAvatarStack = () => '<div class="avatar-stack"></div>';
  try {
    return markupOf(tasks.renderTaskCard({
      id: 3, title: 'Zahnarzt', status: 'open', priority: 'high', visibility: 'all', due_date: '2026-09-01',
      subtasks: [], assigned_users: LEUTE, tags: ['Arzt'], document_count: 1,
    }));
  } finally {
    tasks.state.users = vorher;
    delete /** @type {any} */ (globalThis).__renderAvatarStack;
  }
}
/** Das Brett mit je einer Karte in der ersten Spalte, samt Reitern. */
function brettMitReitern() {
  const cols = tasks.KANBAN_COLS();
  const grouped = /** @type {Record<string, any[]>} */ (Object.fromEntries(cols.map((c) => [c.status, []])));
  grouped.open.push({ id: 1, title: 'Waesche', status: 'open', visibility: 'all', subtasks: [], assigned_users: LEUTE });
  return `<div>${markupOf(tasks.kanbanPager(cols, grouped))}${markupOf(tasks.kanbanBoard(cols, grouped))}</div>`;
}

/** Alle Deklarationen eines Selektors, getrennt nach Kontext. */
function declarations(source, selector, { media = null } = {}) {
  const out = {};
  for (const rule of eachRule(source)) {
    const parts = rule.selector.split(',').map((p) => p.trim().replace(/\s+/g, ' '));
    if (!parts.includes(selector)) continue;
    const inMedia = rule.at.some((a) => a.startsWith('@media'));
    if (media === null ? inMedia : !rule.at.some((a) => a.includes(media))) continue;
    for (const m of rule.body.matchAll(/([\w-]+)\s*:\s*([^;]+)/g)) out[m[1]] = m[2].trim();
  }
  return out;
}

const MOBILE = 'max-width: 639px';

// --------------------------------------------------------------------------
// M1 Aufgabenzeile
// --------------------------------------------------------------------------

test('M1: mobil spannt der Aufgabentitel ueber Text- und Personenspalte', () => {
  assert.equal(gilt(elementOf(zeile(), '.task-card__main'), 'display'), 'grid', 'die Zeile wird mobil ein Raster, damit der Titel ueber den Stapel reicht');
  assert.notEqual(gilt(elementOf(zeile(), '.task-card__main'), 'display', DESKTOP), 'grid', 'nur mobil');
  assert.equal(gilt(elementOf(zeile(), '.task-card__main > .task-card__body'), 'display'), 'contents',
    'Titel und Metazeile werden selbst Rasterzellen');
  assert.equal(gilt(elementOf(zeile(), '.task-card__main .task-card__title'), 'grid-column'), '2 / -1',
    'der Titel reicht bis ans Zeilenende - Ziel >= 280 von 358px (gemessen 282)');
  assert.equal(gilt(elementOf(zeile(), '.task-card__main > .avatar-stack'), 'grid-row'), '2',
    'der Personenstapel steht in der Metazeile, nicht neben dem Titel');
});

// Re-Critique 2026-09-28 (P8 / A3 P2-2): am Desktop stand die Personenwahl
// als zweites Leading-Control neben jedem Statuskreis - "wer hat erledigt"
// ist erst NACH dem Erledigen eine Frage. Die Regel gilt jetzt auf jeder
// Breite; der Weg bleibt Detail-Fuss, Kontextmenue und Long-Press.
test('M1/P8: auf keiner Breite nimmt die Personenwahl der Zeile Platz, bleibt aber Anker ihres Menues', () => {
  for (const [name, env] of /** @type {const} */ ([['Telefon', PHONE], ['Desktop', DESKTOP]])) {
    const doer = elementOf(zeile(), '.task-card__main > .task-doer-btn');
    assert.equal(gilt(doer, 'position', env), 'absolute', `${name}: aus dem Fluss - der Titel bekommt ihre 44px`);
    assert.equal(gilt(doer, 'visibility', env), 'hidden', `${name}: unsichtbar und aus der Tab-Folge; der Tastaturweg ist das Detail`);
    assert.notEqual(gilt(doer, 'display', env), 'none',
      `${name}: nicht display:none - das Menue richtet sich am Ausloeser aus und ginge sonst an der Fensterecke auf`);
  }
});

test('M1: der Statuskreis wird mobil schmaler, trifft aber weiter voll', () => {
  const btn = elementOf(zeile(), '.task-card__main > .task-status-btn');
  const breite = gilt(btn, 'width') ?? '';
  assert.ok(breite.startsWith(`calc(${token('--space-5')} `), `die Box schrumpft auf Ring plus Luft: ${breite}`);
  assert.notEqual(gilt(elementOf(zeile(), '.task-card__main > .task-status-btn'), 'width', DESKTOP), breite, 'nur mobil');
  const start = gilt(btn, 'inset-inline-start', PHONE, { pseudo: 'before' }) ?? '';
  assert.ok(start.includes(token('--target-base')),
    `die Trefflaeche bleibt --target-base und steht zentriert ueber dem Ring: ${start}`);
});

// Integration R9 (Sonde 4 der Dokument-Guards, mobil): der Titel mass 267x20
// und nahm die Spacing-Ausnahme, obwohl ueber ihm 8px Zeilenpolster leer
// stehen. Sein ::before sollte die Flaeche heben, aber `overflow: hidden` (die
// Ellipse) beschneidet es auf die Textzeile - im Raster wie vorher im Fluss.
// Die Flaeche waechst deshalb per Polster und hebt es mit dem Rand wieder auf:
// der Text bleibt, wo er ist, die Box reicht bis an die Zeilenkante.
test('M1: mobil reicht die Trefferflaeche des Titels ins Zeilenpolster, trotz Ellipse', () => {
  // Seit R19 setzt die EINE Titelregel in typography.css die Kappung
  // (hoechstens zwei Zeilen, `overflow: hidden`) - sie steht deshalb in der
  // Kaskade vor dem Seitenblatt. Was kappt, klippt auch ein ::before.
  const title = elementOf(zeile(), '.task-card__main .task-card__title');
  assert.equal(gilt(title, 'overflow'), 'hidden', 'Voraussetzung: die Ellipse beschneidet ein ::before');
  const pad = gilt(title, 'padding-block-start') ?? '';
  assert.equal(pad, AUFGABEN.resolve('var(--list-row-pad, var(--space-3))', title, { env: PHONE }), 'die Box waechst um das Zeilenpolster nach oben');
  assert.equal(gilt(title, 'margin-block-start'), `calc(-1 * ${pad})`, 'und der Rand nimmt es wieder zurueck - der Text bleibt stehen');
  assert.equal(gilt(title, 'padding-block-end'), token('--space-0h'), 'unten bis an die Metazeile, keinen Pixel weiter');
  assert.equal(gilt(title, 'margin-block-end'), '0');
});

test('M1: die Metazeile endet mit Ellipse statt mit einem Schnitt', () => {
  const card = markupOf(tasks.renderTaskCard({
    id: 3, title: 'Zahnarzt', status: 'open', priority: 'high', visibility: 'all',
    due_date: '2026-09-01', subtasks: [], assigned_users: [],
  }));
  assert.match(card, /<span class="due-date__label">/, 'das Faelligkeitslabel hat einen eigenen Traeger');
  for (const env of [PHONE, DESKTOP]) {
    const baum = zeile();
    const label = elementOf(baum, '.due-date__label');
    assert.equal(gilt(label, 'text-overflow', env), 'ellipsis');
    assert.equal(gilt(label, 'white-space', env), 'nowrap');
    const due = elementOf(baum, '.task-card__meta > .due-date:not(.task-card__docs)');
    assert.equal(gilt(due, 'min-width', env), '0', 'ohne min-width 0 schrumpft der Flex-Chip nie und die Zeile klippt');
    const dueShrink = Number(gilt(due, 'flex-shrink', env));
    assert.ok(dueShrink >= 1, `die Faelligkeit muss den Ueberlauf allein aufnehmen koennen (flex-shrink ${dueShrink})`);
    assert.equal(gilt(elementOf(baum, '.task-card__meta > .task-card__docs'), 'flex-shrink', env), '0', 'die Bueroklammer schrumpft nie');
    const tagShrink = Number(gilt(elementOf(baum, '.task-card__meta > .task-tag'), 'flex-shrink', env));
    assert.ok(tagShrink > dueShrink, `das Etikett gibt zuerst nach, dann die Faelligkeit (${tagShrink} > ${dueShrink})`);
  }
});

// --------------------------------------------------------------------------
// M2 Kanban mobil
// --------------------------------------------------------------------------

test('M2: mobil blaettert das Brett spaltenweise mit Scroll-Snap', () => {
  const board = elementOf(brettMitReitern(), '.kanban-board');
  assert.equal(gilt(board, 'grid-auto-flow'), 'column', 'die Spalten stehen nebeneinander, nicht untereinander');
  assert.equal(gilt(board, 'grid-auto-columns'), '100%', 'eine Spalte je Seite');
  assert.equal(gilt(board, 'scroll-snap-type'), 'x mandatory');
  assert.equal(gilt(board, 'overflow-x'), 'auto');
  assert.equal(gilt(elementOf(brettMitReitern(), '.kanban-col'), 'scroll-snap-align'), 'start');
  assert.equal(gilt(elementOf(brettMitReitern(), '.kanban-pager'), 'display', DESKTOP), 'none', 'ab 640px keine Punkte');
  assert.equal(gilt(elementOf(brettMitReitern(), '.kanban-pager'), 'display'), 'flex');
});

test('M2: die Karte ist mobil so flach wie eine Zeile - Avatar und Status in derselben Zeile', () => {
  assert.equal(gilt(elementOf(brettMitReitern(), '.kanban-card'), 'display'), 'grid');
  assert.equal(gilt(elementOf(brettMitReitern(), '.kanban-card__footer'), 'display'), 'contents',
    'die Fusszeile loest sich auf - Avatar und Knopf werden Rasterzellen neben dem Titel');
  assert.equal(gilt(elementOf(brettMitReitern(), '.kanban-card__status-btn'), 'grid-row'), '1 / span 2');
});

test('M2: je Spalte ein Reiter mit sichtbarem Namen und Zahl, der erste ist aktuell', () => {
  const cols = tasks.KANBAN_COLS();
  const grouped = { open: [1, 2, 3], in_progress: [4], done: [], archived: [] };
  const html = markupOf(tasks.kanbanPager(cols, grouped));
  const tabs = [...html.matchAll(/<button[^>]*class="kanban-pager__tab"[^>]*data-kanban-page="([\w_]+)"([^>]*)>\s*<span>([^<]*)<\/span><span class="kanban-pager__count">(\d+)<\/span>/g)];
  assert.deepEqual(tabs.map((m) => m[1]), cols.map((c) => c.status), 'ein Reiter je Spalte, in Brettreihenfolge');
  assert.deepEqual(tabs.map((m) => m[3]), cols.map((c) => c.label), 'jeder Reiter nennt seine Spalte sichtbar');
  assert.deepEqual(tabs.map((m) => m[4]), ['3', '1', '0', '0'], 'und ihre Zahl');
  assert.deepEqual(tabs.map((m) => /aria-current="true"/.test(m[2])), cols.map((_, i) => i === 0), 'genau einer ist aktuell');
  assert.doesNotMatch(html, /kanban-pager__dot/, 'keine Punkte mehr');
});

test('M2: ein Tipp auf einen Reiter blaettert zu dessen Spalte und markiert ihn', () => {
  const cols = tasks.KANBAN_COLS();
  const listeners = {};
  const left = { open: 16, in_progress: 386, done: 756, archived: 1126 };
  const scrolled = [];
  const dots = cols.map((c) => {
    const attrs = {};
    return {
      dataset: { kanbanPage: c.status },
      setAttribute(k, v) { attrs[k] = v; }, removeAttribute(k) { delete attrs[k]; }, attrs,
      closest() { return this; },
    };
  });
  const colEls = Object.fromEntries(cols.map((c) => [c.status, {
    dataset: { status: c.status }, getBoundingClientRect: () => ({ left: left[c.status] }),
  }]));
  const board = {
    scrollWidth: 1468, clientWidth: 358,
    getBoundingClientRect: () => ({ left: 16 }),
    querySelector: (sel) => colEls[/data-status="([\w_]+)"/.exec(sel)?.[1]] ?? null,
    querySelectorAll: () => Object.values(colEls),
    scrollLeft: 0,
    // scrollTo auf die Ziellage, nicht scrollBy (R24): mit snap-stop: always
    // hielt ein weiches scrollBy an der naechsten Spalte an.
    scrollTo: (opts) => scrolled.push(opts),
    addEventListener() {},
  };
  const pager = {
    addEventListener: (type, fn) => { listeners[type] = fn; },
    querySelectorAll: () => dots,
  };
  const container = { querySelector: (sel) => (sel === '.kanban-board' ? board : sel === '.kanban-pager' ? pager : null) };
  const vorher = globalThis.window;
  globalThis.window = { ...(vorher ?? {}), matchMedia: () => ({ matches: true }) };
  try {
    tasks.wireKanbanPager(/** @type {any} */ (container));
    const done = dots[cols.findIndex((c) => c.status === 'done')];
    listeners.click({ target: done });
    assert.deepEqual(scrolled.at(-1), { left: 740, behavior: 'auto' },
      'um genau den Abstand der Spalte zum Traeger - ohne Animation bei reduzierter Bewegung');
    assert.equal(done.attrs['aria-current'], 'true', 'der getippte Punkt ist jetzt der aktuelle');
    assert.equal(dots[0].attrs['aria-current'], undefined, 'und nur er');
  } finally {
    globalThis.window = vorher;
  }
});

/** Ein frisch gezeichnetes Pager-Brett mit Layoutmassen und messbaren Scrolls. */
/** @param {{ scrollWidth?: number, clientWidth?: number }} [options] */
function kanbanPagerDom({ scrollWidth = 1468, clientWidth = 358 } = {}) {
  const cols = tasks.KANBAN_COLS();
  /** @type {Record<string, number>} */
  const columnStart = { open: 0, in_progress: 370, done: 740, archived: 1110 };
  const columnWidth = 358;
  /** @type {Map<string, (event: any) => void>} */
  const boardListeners = new Map();
  /** @type {Map<string, (event: any) => void>} */
  const pagerListeners = new Map();
  /** @type {ScrollToOptions[]} */
  const scrolls = [];
  const board = {
    scrollWidth,
    clientWidth,
    scrollLeft: 0,
    getBoundingClientRect() {
      return { left: 16, right: 16 + this.clientWidth, width: this.clientWidth };
    },
    querySelector(/** @type {string} */ selector) {
      const status = /data-status="([\w_]+)"/.exec(selector)?.[1];
      return colEls.find((col) => col.dataset.status === status) ?? null;
    },
    querySelectorAll() { return colEls; },
    addEventListener(/** @type {string} */ type, /** @type {(event: any) => void} */ listener) { boardListeners.set(type, listener); },
    dispatch(/** @type {string} */ type, /** @type {any} */ event) { boardListeners.get(type)?.(event); },
    scrollTo(/** @type {ScrollToOptions} */ options) {
      scrolls.push(options);
      this.scrollLeft = options.left ?? 0;
    },
  };
  const colEls = cols.map((col) => ({
    dataset: { status: col.status },
    getBoundingClientRect() {
      const left = 16 + (columnStart[col.status] ?? 0) - board.scrollLeft;
      return { left, right: left + columnWidth, width: columnWidth };
    },
  }));
  const selected = cols.some((col) => col.status === taskState.kanbanPage)
    ? taskState.kanbanPage
    : cols[0]?.status;
  const tabs = cols.map((col, index) => {
    /** @type {Record<string, string>} */
    const attrs = {};
    if (col.status === selected) attrs['aria-current'] = 'true';
    return {
      dataset: { kanbanPage: col.status },
      attrs,
      setAttribute(/** @type {string} */ name, /** @type {string} */ value) { attrs[name] = value; },
      removeAttribute(/** @type {string} */ name) { delete attrs[name]; },
      closest() { return this; },
      getBoundingClientRect() {
        const left = 16 + index * 92 - (pager.scrollLeft || 0);
        return { left, right: left + 88, width: 88 };
      },
    };
  });
  const pager = {
    scrollLeft: 0,
    getBoundingClientRect: () => ({ left: 16, right: 374, width: 358 }),
    querySelectorAll: () => tabs,
    addEventListener(/** @type {string} */ type, /** @type {(event: any) => void} */ listener) { pagerListeners.set(type, listener); },
    dispatch(/** @type {string} */ type, /** @type {any} */ event) { pagerListeners.get(type)?.(event); },
    scrollBy(/** @type {ScrollToOptions} */ options) {
      this.scrollLeft += options.left ?? 0;
    },
  };
  const container = {
    querySelector(/** @type {string} */ selector) {
      return selector === '.kanban-board' ? board : selector === '.kanban-pager' ? pager : null;
    },
  };
  return { board, pager, tabs, colEls, container, scrolls };
}

test('M2: nach einer mobilen Neuzeichnung springt das Brett zur gemerkten Spalte zurueck', () => {
  const previousPage = taskState.kanbanPage;
  const previousObserver = taskState.kanbanPagerObserver;
  const previousWindow = globalThis.window;
  taskState.kanbanPage = 'done';
  taskState.kanbanPagerObserver = null;
  globalThis.window = { ...(previousWindow ?? {}) };
  const dom = kanbanPagerDom();
  try {
    tasks.wireKanbanPager(/** @type {any} */ (dom.container));
    assert.deepEqual(dom.scrolls, [{ left: 740, behavior: 'auto' }],
      'die neue mobile Flaeche steht wieder auf der gemerkten Spalte');
    assert.equal(dom.board.scrollLeft, 740, 'das Brett hat diese Lage tatsaechlich eingenommen');
    assert.equal(dom.tabs[2].attrs['aria-current'], 'true', 'der gezeichnete Reiter der gemerkten Spalte bleibt aktuell');
  } finally {
    (/** @type {IntersectionObserver | null} */ (taskState.kanbanPagerObserver))?.disconnect();
    taskState.kanbanPagerObserver = previousObserver;
    taskState.kanbanPage = previousPage;
    globalThis.window = previousWindow;
  }
});

test('M2: ein nicht scrollbares Desktop-Brett bleibt an seiner Lage und seinem Reiter', () => {
  const previousPage = taskState.kanbanPage;
  const previousObserver = taskState.kanbanPagerObserver;
  const previousWindow = globalThis.window;
  taskState.kanbanPage = 'done';
  taskState.kanbanPagerObserver = null;
  globalThis.window = /** @type {any} */ ({ ...(previousWindow ?? {}), onscrollsnapchange: null });
  const dom = kanbanPagerDom({ scrollWidth: 1468, clientWidth: 1468 });
  try {
    tasks.wireKanbanPager(/** @type {any} */ (dom.container));
    dom.board.dispatch('scrollsnapchange', { snapTargetInline: { dataset: { status: 'archived' } } });
    assert.deepEqual(dom.scrolls, [], 'beim Desktop-Neuzeichnen wird keine Spalte nachgezogen');
    assert.equal(dom.board.scrollLeft, 0, 'die breite Flaeche bleibt an ihrer Lage');
    assert.equal(taskState.kanbanPage, 'done', 'ein mobiles Snap-Ereignis aendert den Desktop-Zustand nicht');
    assert.equal(dom.tabs[2].attrs['aria-current'], 'true', 'der aktuelle Reiter bleibt sichtbar ausgewaehlt');
    assert.equal(dom.tabs[3].attrs['aria-current'], undefined, 'der andere Reiter wird nicht markiert');
    assert.equal(taskState.kanbanPagerObserver, null, 'fuer das breite Brett wird kein Wisch-Beobachter angelegt');
  } finally {
    (/** @type {IntersectionObserver | null} */ (taskState.kanbanPagerObserver))?.disconnect();
    taskState.kanbanPagerObserver = previousObserver;
    taskState.kanbanPage = previousPage;
    globalThis.window = previousWindow;
  }
});

test('M2: scrollsnapchange markiert nach dem Wisch die ruhende Spalte', () => {
  const previousPage = taskState.kanbanPage;
  const previousObserver = taskState.kanbanPagerObserver;
  const previousWindow = globalThis.window;
  taskState.kanbanPage = 'open';
  taskState.kanbanPagerObserver = null;
  globalThis.window = /** @type {any} */ ({ ...(previousWindow ?? {}), onscrollsnapchange: null });
  const dom = kanbanPagerDom();
  try {
    tasks.wireKanbanPager(/** @type {any} */ (dom.container));
    dom.board.dispatch('scrollsnapchange', { snapTargetInline: { dataset: { status: 'done' } } });
    assert.equal(taskState.kanbanPage, 'done', 'die ruhende Spalte wird fuer die naechste Neuzeichnung gemerkt');
    assert.equal(dom.tabs[2].attrs['aria-current'], 'true', 'ihr Reiter meldet aria-current');
    assert.equal(dom.tabs[0].attrs['aria-current'], undefined, 'der vorherige Reiter ist nicht mehr aktuell');
  } finally {
    (/** @type {IntersectionObserver | null} */ (taskState.kanbanPagerObserver))?.disconnect();
    taskState.kanbanPagerObserver = previousObserver;
    taskState.kanbanPage = previousPage;
    globalThis.window = previousWindow;
  }
});

test('M2: ohne scrollsnapchange markiert der IntersectionObserver die sichtbare Spalte', () => {
  const previousPage = taskState.kanbanPage;
  const previousObserver = taskState.kanbanPagerObserver;
  const previousWindow = globalThis.window;
  const previousIntersectionObserver = globalThis.IntersectionObserver;
  /** @type {any[]} */
  const instances = [];
  class FakeIntersectionObserver {
    /** @param {IntersectionObserverCallback} callback @param {IntersectionObserverInit} options */
    constructor(callback, options) {
      /** @type {IntersectionObserverCallback} */
      this.callback = callback;
      /** @type {IntersectionObserverInit} */
      this.options = options;
      /** @type {Element[]} */
      this.targets = [];
      /** @type {boolean} */
      this.disconnected = false;
      instances.push(this);
    }
    /** @param {Element} target */
    observe(target) { this.targets.push(target); }
    disconnect() { this.disconnected = true; }
    /** @param {IntersectionObserverEntry[]} entries */
    deliver(entries) { this.callback(entries, /** @type {any} */ (this)); }
  }
  taskState.kanbanPage = 'open';
  taskState.kanbanPagerObserver = null;
  globalThis.window = { ...(previousWindow ?? {}) };
  globalThis.IntersectionObserver = /** @type {any} */ (FakeIntersectionObserver);
  const dom = kanbanPagerDom();
  try {
    tasks.wireKanbanPager(/** @type {any} */ (dom.container));
    const observer = instances[0];
    assert.ok(observer, 'der Rueckfall legt einen Beobachter fuer die mobile Spalte an');
    assert.equal(observer.options.root, dom.board, 'das Brett selbst ist der Beobachtungsbereich');
    assert.equal(observer.options.threshold, 0.6, 'eine Spalte muss mehrheitlich sichtbar sein');
    assert.deepEqual(observer.targets, dom.colEls, 'alle Spalten koennen als sichtbare Zielspalte erkannt werden');
    observer.deliver([
      { target: dom.colEls[0], isIntersecting: false, intersectionRatio: 0 },
      { target: dom.colEls[2], isIntersecting: true, intersectionRatio: 0.8 },
    ]);
    assert.equal(taskState.kanbanPage, 'done', 'die sichtbare Spalte wird fuer die naechste Neuzeichnung gemerkt');
    assert.equal(dom.tabs[2].attrs['aria-current'], 'true', 'ihr Reiter meldet aria-current');
    assert.equal(dom.tabs[0].attrs['aria-current'], undefined, 'der vorherige Reiter ist nicht mehr aktuell');
  } finally {
    (/** @type {IntersectionObserver | null} */ (taskState.kanbanPagerObserver))?.disconnect();
    taskState.kanbanPagerObserver = previousObserver;
    taskState.kanbanPage = previousPage;
    globalThis.window = previousWindow;
    globalThis.IntersectionObserver = previousIntersectionObserver;
  }
});

// --------------------------------------------------------------------------
// M5 Kalender mobil
// --------------------------------------------------------------------------

const { __test: calendar } = await import('../public/pages/calendar/index.ts');
const calendarCss = css('calendar.css');

test('M5: der Kopf traegt ein Ansichtsmenue mit genau einer gewaehlten Ansicht', () => {
  const vorher = calendar.state.view;
  calendar.state.view = 'week';
  try {
    const html = calendar.toolbarHtml();
    assert.match(html, /id="cal-views-menu"[^>]*popovertarget="cal-views-menu-panel"[^>]*aria-haspopup="menu"/,
      'der Ausloeser oeffnet das Menue und kuendigt es an');
    const items = [...html.matchAll(/role="menuitemradio" aria-checked="(true|false)"[\s\S]*?data-cal-view="(\w+)"\s+aria-keyshortcuts="(\w)"/g)];
    assert.deepEqual(items.map((m) => m[2]), ['month', 'week', 'people', 'day', 'agenda'], 'alle fuenf Ansichten, Reihenfolge des Segments');
    assert.deepEqual(items.filter((m) => m[1] === 'true').map((m) => m[2]), ['week'], 'genau die aktuelle ist gewaehlt');
    assert.deepEqual(items.map((m) => m[3]), ['m', 'w', 'p', 'd', 'a'], 'die Eintraege sagen ihre Kuerzel an wie die Tabs');
    assert.match(html, /role="tablist"/, 'das Segment bleibt fuer breite Schirme im Markup');
  } finally {
    calendar.state.view = vorher;
  }
});

// D1 (Critique 2026-10-16): der Ausloeser ist ein Pop-up-Knopf mit dem Wort der
// Ansicht (`.cal-toolbar__view-menu`) und steht mit dem Zeitraum in Zeile 2;
// Lupe und Filter folgen dem Titel in Zeile 1 (DOM-Reihenfolge, der Zeitraum
// rueckt per `order` dahinter).
test('M5: mobil ersetzt das Menue das Segment, und der Kopf hat zwei Zeilen', () => {
  assert.equal(declarations(calendarCss, '.cal-toolbar__view-menu').display, 'none', 'am Desktop waehlt das Segment');
  assert.equal(declarations(calendarCss, '.cal-toolbar__view-menu', { media: MOBILE }).display, 'inline-flex');
  assert.equal(declarations(calendarCss, '.cal-toolbar__views', { media: MOBILE }).display, 'none');
  const bar = declarations(calendarCss, '.page-toolbar--period-title.cal-toolbar > .cal-toolbar__bar', { media: MOBILE });
  assert.equal(bar.display, 'contents', 'die Bar-Zeile loest sich auf - ihre Werkzeuge ruecken in die Titelzeile');
  const center = declarations(calendarCss, '.page-toolbar.cal-toolbar.page-toolbar--wrap > .page-toolbar__center', { media: MOBILE });
  assert.equal(center['flex-basis'], '100%', 'der Zeitraum behaelt die zweite Zeile fuer sich (Label nicht angeschnitten)');
  assert.equal(center.order, '2', 'Werkzeuge vor dem Zeitraum: sie stehen in Zeile 1');
  const stepper = declarations(calendarCss, '.cal-toolbar__stepper', { media: MOBILE });
  assert.equal(stepper.flex, '1 1 0', 'der Stepper nimmt den Rest der Zeile neben dem Pop-up-Knopf');
});

test('M5: Termintitel der Woche brechen nach Blockhoehe um statt nowrap', () => {
  const title = declarations(calendarCss, '.week-event__title');
  assert.notEqual(title['white-space'], 'nowrap', 'nowrap schnitt jeden Titel nach einem Wort ab');
  const span = declarations(calendarCss, '.week-event__title > span:last-child');
  assert.match(span['-webkit-line-clamp'] ?? '', /var\(--ev-title-lines, 1\)/, 'ohne Hoehe bleibt es eine Zeile');
  const stufen = [];
  for (const rule of eachRule(calendarCss)) {
    const at = rule.at.find((a) => a.startsWith('@container ev-block'));
    if (!at || rule.selector.trim() !== '.week-event__title') continue;
    const lines = /--ev-title-lines:\s*(\d)/.exec(rule.body);
    if (lines) stufen.push(Number(lines[1]));
  }
  assert.deepEqual(stufen, [2, 3, 4], 'zwei bis vier Zeilen, gestaffelt nach der Hoehe des Blocks');
});

// --------------------------------------------------------------------------
// M13 Notizen mobil
// --------------------------------------------------------------------------

const { __test: notes } = await import('../public/pages/notes/index.ts');
const notesCss = css('notes.css');

test('M13: die Karte oeffnet selbst - der Oeffnen-Knopf ist kein Kreis in der Fusszeile mehr', () => {
  const html = markupOf(notes.renderNoteCard({ id: 5, title: 'Einkauf', content: 'Milch', color: '#ffcc00', pinned: 0 }));
  const open = /<button type="button" class="note-card__open" data-action="open" data-id="5"\s+aria-label="([^"]+)"><\/button>/.exec(html);
  assert.ok(open, 'ein leerer Knopf ohne Icon - er traegt nur Namen und Flaeche');
  assert.ok(open[1].length > 0, 'sein Name nennt die Notiz fuer Tastatur und Vorlesehilfe');
  const footer = html.slice(html.indexOf('note-card__footer'));
  assert.doesNotMatch(footer, /note-card__open/, 'in der Fusszeile stehen nur noch Urheber und Loeschen');
  assert.ok(html.indexOf('note-card__open') < html.indexOf('note-card__pin'),
    'er kommt vor der Nadel: in der Tab-Folge zuerst die Karte, dann ihre Aktionen');

  const btn = declarations(notesCss, '.note-card__open');
  assert.equal(btn.position, 'absolute');
  assert.equal(btn.inset, '0', 'er liegt ueber der ganzen Karte');
  assert.equal(declarations(notesCss, '.note-card__pin')['z-index'], '1', 'die Nadel liegt darueber');
  const oben = declarations(notesCss, '.note-card__content .note-md-box');
  assert.equal(oben['z-index'], '1', 'Checklisten-Haken bleiben antippbar, ohne die Notiz zu oeffnen (#704)');
});

test('M13: der Titel ist nicht kleiner als der Text, auf keiner Breite', () => {
  const size = (value) => ({ '--type-card-title': 17, '--type-body': 17, '--type-secondary': 15 })[/var\((--[\w-]+)\)/.exec(value ?? '')?.[1]];
  const titel = size(declarations(notesCss, '.note-card .note-card__title')['font-size']);
  assert.ok(titel, 'der Kartentitel setzt eine Rolle');
  assert.ok(titel >= size(declarations(notesCss, '.note-card__content')['font-size']), 'Desktop: Titel >= Text');
  assert.ok(titel >= size(declarations(notesCss, '.note-card__content', { media: MOBILE })['font-size'] ?? declarations(notesCss, '.note-card__content')['font-size']),
    'mobil: Titel >= Text');
});

test('M13: mobil ist die Karte kompakt - drei Zeilen Vorschau, Fusszeile ohne Kreisflaeche', () => {
  const content = declarations(notesCss, '.note-card__content', { media: MOBILE });
  assert.equal(content['-webkit-line-clamp'], '3', 'Vorschau drei Zeilen statt zwoelf');
  // Seit D6 (Critique 2026-10-16) steht Loeschen im Mehr-Knopf der Karte.
  const more = declarations(notesCss, '.note-card__more', { media: MOBILE });
  assert.match(more['margin-block'] ?? '', /var\(--target-base\)/,
    'der Mehr-Knopf haengt seine volle Trefflaeche in die Polsterung statt die Zeile zu strecken');
});

// Critique R22-F (F2.3): mobil standen bei 390x844 drei Notizen ganz im ersten
// Bild (Karte 158px: Titel plus drei Zeilen Vorschau), die vierte lief unter
// die Tab-Leiste. Eine Karte zeigt mobil drei TEXTzeilen: mit Titel zwei
// Zeilen Vorschau, ohne Titel drei - 133px, vier Notizen ganz im Bild.
test('R22-F F2.3: mobil drei Textzeilen je Karte - mit Titel zwei Zeilen Vorschau', () => {
  const titled = declarations(notesCss, '.note-card__title + .note-card__content', { media: MOBILE });
  assert.equal(titled['-webkit-line-clamp'], '2', 'mit Titel: zwei Zeilen Vorschau');
  assert.equal(titled['line-clamp'], '2');
  assert.equal(declarations(notesCss, '.note-card__content', { media: MOBILE })['-webkit-line-clamp'], '3', 'ohne Titel bleibt es bei drei');
  assert.equal(declarations(notesCss, '.note-card__title + .note-card__content')['-webkit-line-clamp'], undefined, 'nur mobil');
  // Die Regel greift nur, wenn der Inhalt dem Titel unmittelbar folgt.
  const html = markupOf(notes.renderNoteCard({ id: 6, title: 'Einkauf', content: 'Milch', color: '#ffcc00', pinned: 0 }));
  assert.match(html, /<\/h2>\s*<div class="note-card__content">/, 'zwischen Titel und Vorschau steht nichts');
});

// Re-Critique 2026-09-28 (P8 / A3 P3-2): mobil brach der Detail-Fuss einer
// Aufgabe auf zwei Reihen (Loeschen/Erledigen/Person, dann Starten/
// Archivieren - gemessen 133px, "Aufgabe archivieren" allein 188px breit).
// Starten und Archivieren gehen mobil in EIN Mehr-Menue; ihre Knoepfe bleiben
// im DOM (Sperrlogik der Statusknoepfe, Handler), das Menue loest sie aus.
test('P8: der Detail-Fuss einer Aufgabe ist eine Reihe - Starten und Archivieren im Mehr-Menue', () => {
  const dv = css('detail-view.css');
  const all = [...eachRule(dv)];
  // Re-Kritik 2026-10-17: bis dahin galt das Menue nur mobil ("am Desktop
  // passen alle Aktionen"). Mit Erledigen als Primaerknopf passten sie dort
  // nicht mehr (Spalte 756 > 670px bei 1440, Blatt bei 834px zwei Reihen) -
  // das Menue gilt jetzt in jeder Breite (test:master-detail).
  const hide = all.find((r) => r.selector.includes('.detail-view__footer:has(> .task-detail__more) > .task-detail__overflow'));
  assert.ok(hide && /display:\s*none/.test(hide.body), 'Starten und Archivieren treten in das Menue');
  const show = all.find((r) => r.selector.trim() === '.detail-view__footer > .task-detail__more');
  assert.match(show?.body ?? '', /display:\s*inline-flex/);
  const src = readFileSync(new URL('../public/components/task-detail.ts', import.meta.url), 'utf8');
  assert.match(src, /id: MORE_BUTTON_ID/, 'der Mehr-Knopf ist eine Aktion des Fusses');
  assert.match(src, /classList\.add\('task-detail__overflow'\)/, 'Starten und Archivieren werden als ueberlaufend markiert');
  assert.match(src, /\.click\(\)/, 'ein Menueeintrag loest den echten Knopf aus - ein Handler, eine Sperrlogik');
});
