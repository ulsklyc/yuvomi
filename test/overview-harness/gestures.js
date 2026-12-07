/**
 * Modul: Test-Infrastruktur - was ein Nutzer an der Uebersicht tut.
 * Zweck: Die Gesten, die mehrere Suiten an der laufenden Uebersicht ausloesen
 *        (ein Tipp in der Anpassen-Leiste, eine Kachel ausblenden, eine Zeile
 *        antippen, eine Sammelzeile aufklappen, den Rundgang durchgehen, ein
 *        Blatt ueber der Seite oeffnen, Kacheln umhaengen), an EINER Stelle
 *        und auf dem Baum aus test/fake-dom.js. Gemessen wird in der Suite.
 *
 * WARUM: Jede Geste hatte ihre eigene Attrappe (Knoepfe ohne Baum, ein
 * eigenes Rundgang-Dokument); eine zweite Suite, die dieselbe Geste braucht,
 * haette sie noch einmal gebaut.
 *
 * GRENZEN: Ein Tipp in der Anpassen-Leiste (`pressControl`) reicht der
 * Flaeche einen Knopf mit genau den Datenattributen und Selektoren, die der
 * Fall nennt - er sucht keinen gezeichneten Knopf. Das Raster der Gesten
 * (`liveGrid`) legt die Kacheln untereinander (je 100 px), mehr Layout gibt
 * es nicht.
 *
 * Ausfuehren: keine eigene Suite - Teil von test/overview-harness/.
 */
import { FakeElement, element } from '../fake-dom.js';
import { installGlobals, settle, stage } from './stage.js';
import { overviewSession } from './session.js';
import { markupOf } from '../lit-markup.js';
// `nothing` von lit-html ist ein globales Symbol; ein statischer Import laedt
// lit-html hier vor test/test-browser-loader.mjs und ohne Dokument (test/lit-document.mjs).
/** @type {import('../../public/pages/dashboard/markup.ts').Markup} */
const nothing = /** @type {any} */ (Symbol.for('lit-nothing'));

/** @typedef {import('./session.js').OverviewPage} OverviewPage */
/** @typedef {import('../../public/pages/dashboard/session/types.ts').SessionUser} SessionUser */

/**
 * Ein Tipp auf ein Bedienelement der Anpassen-Flaeche: der Zuhoerer an der
 * Shell (wireDashboardEditMode) bekommt den Klick, wie im Browser. `dataset`
 * sind die Datenattribute des Knopfs, `matches` die Selektoren, die er
 * erfuellt, `menu` das Popover, in dem er steht (oder null).
 * @param {OverviewPage} page
 * @param {Record<string, string>} dataset
 * @param {{ matches?: string[], menu?: object | null }} [options]
 */
export function pressControl(page, dataset, { matches = [], menu = null } = {}) {
  const btn = element({ dataset });
  btn.matches = (/** @type {string} */ selector) => matches.includes(selector);
  btn.closest = (/** @type {string} */ selector) => /** @type {any} */ (selector === '.popover-menu' ? menu : matches.some((m) => selector.includes(m)) ? btn : null);
  const shell = page.shell;
  shell.contains = (/** @type {unknown} */ el) => el === btn;
  shell.dispatchEvent({ type: 'click', target: btn, bubbles: false });
  return btn;
}

/** Eine Anpassen-Geste, wie ein Tipp auf „Ausblenden" an einer Kachel. @param {OverviewPage} page @param {string} id */
export function hideTile(page, id) {
  pressControl(page, { widgetHide: id }, { matches: ['[data-widget-hide]'] });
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
  /** @type {string[]} */
  const navigated = [];
  /** @type {unknown[]} */
  const sheets = [];
  const s = stage({ yuvomi: { navigate: (/** @type {string} */ to) => navigated.push(to) } });
  const restore = installGlobals({
    __apiStub: { get: async (/** @type {string} */ path) => (event && path === `/calendar/${event.id}` ? { data: event } : { data: [] }) },
    __openDetailView: (/** @type {unknown} */ opts) => { sheets.push(opts); },
  });
  try {
    const root = s.doc.body.appendChild(s.doc.createElement('div'));
    root.insertAdjacentHTML('beforeend', '<button type="button"></button>');
    const row = /** @type {FakeElement} */ (root.firstElementChild);
    row.dataset.route = route;
    wireLinks(/** @type {HTMLElement} */ (/** @type {unknown} */ (root)), null, { editing, user: /** @type {SessionUser} */ ({ id: 1, role: 'admin' }) });
    row.dispatchEvent({ type: 'click' });
    await Promise.all(row.lastDispatch ?? []);
    await settle();
    return { sheets, navigated };
  } finally {
    restore();
    s.restore();
  }
}

/**
 * Ein Aufklapp-Knopf (`selector`, etwa `[data-today-more]`) samt der Region,
 * die er steuert, in einem Blatt, wie `wireLinks` sie findet. `click()` ruft
 * den Handler, den die Verdrahtung angehaengt hat (oder liefert null).
 * @param {string} selector ein Attribut-Selektor `[data-...]`
 * @param {string} regionId
 * @param {Record<string, string>} [dataset]
 */
export function toggleFixture(selector, regionId, dataset = {}) {
  const root = element();
  const button = root.appendChild(element({ dataset }, { tag: 'button' }));
  button.setAttribute(/^\[([\w-]+)\]$/.exec(selector)?.[1] ?? 'data-toggle', '');
  button.setAttribute('aria-expanded', 'false');
  button.setAttribute('aria-controls', regionId);
  const label = button.appendChild(element({}, { tag: 'span' }));
  label.textContent = dataset.moreLabel ?? '';
  const region = root.appendChild(element({ id: regionId, hidden: true }));
  const doc = root.ownerDocument;
  const focusedBefore = doc.focusLog.length;
  return {
    root: /** @type {HTMLElement} */ (/** @type {unknown} */ (root)),
    region,
    button,
    label,
    focused: () => doc.focusLog.slice(focusedBefore).some((/** @type {{ el: unknown }} */ entry) => entry.el === button),
    click: () => button.listeners.get('click')?.[0]?.({ type: 'click', target: button, currentTarget: button, preventDefault() {} }) ?? null,
  };
}

/**
 * Den Rundgang der Uebersicht (pages/dashboard/onboarding.ts) zeigen und
 * `steps`-mal "Weiter" tippen: je Schritt Zeichen, Icon, Text, wohin der
 * Lichtring zeigt und wer den Fokus hat. Seitenleiste, Kapsel und Plus-Knopf
 * stehen an verschiedenen Stellen, damit der Ring verraet, auf welches
 * Element ein Schritt zeigt; vor dem sichtbaren Plus-Knopf steht ein
 * unsichtbarer (der Knopf einer verlassenen Ebene). `keyboard`: die letzte
 * Eingabe war die Tastatur; `touch`: ein Geraet mit Finger.
 * @param {number} width
 * @param {{ fabShown?: boolean, sidebarShown?: boolean, keyboard?: boolean, touch?: boolean, steps?: number }} [opts]
 */
export async function walkTour(width, { fabShown = true, sidebarShown = true, keyboard = false, touch = false, steps = 3 } = {}) {
  const { showOnboarding } = await import('../../public/pages/dashboard/onboarding.ts');
  const s = stage({ width, media: touch ? { pointer: 'coarse', hover: 'none' } : {}, globals: { __lastInputKeyboard: keyboard } });
  try {
    const { doc } = s;
    doc.body.insertAdjacentHTML('beforeend', '<nav class="nav-sidebar"></nav><div class="nav-bottom__items"></div><button class="page-fab" data-off-screen></button><button class="page-fab"></button><main id="main-content"></main>');
    /** @type {Record<string, number>} */
    const at = { '.nav-sidebar': 10, '.nav-bottom__items': 100, '.page-fab': 200 };
    /** @param {FakeElement} el */
    const hidden = (el) => el.hasAttribute('data-off-screen') || (!fabShown && el.matches('.page-fab')) || (!sidebarShown && el.matches('.nav-sidebar'));
    doc.rectOf = (el) => {
      if (hidden(el)) return null;
      const hit = Object.entries(at).find(([selector]) => el.matches(selector));
      return hit ? { left: hit[1], top: 20, width: 40, height: 40 } : null;
    };
    const app = /** @type {FakeElement} */ (doc.getElementById('main-content'));
    showOnboarding(/** @type {HTMLElement} */ (/** @type {unknown} */ (app)));
    await new Promise((resolve) => setTimeout(resolve, 70));
    const overlay = /** @type {FakeElement} */ (app.querySelector('.onboarding-overlay'));
    const spot = /** @type {FakeElement} */ (overlay.querySelector('.onboarding-spotlight'));
    const pointsAt = () => {
      if (!overlay.classList.contains('onboarding-overlay--spot')) return null;
      const x = Number.parseFloat(spot.style.getPropertyValue('--spot-x'));
      return Object.entries(at).find(([, left]) => left - 6 === x)?.[0] ?? `x=${x}`;
    };
    /** Wer den Fokus zuletzt bekam: der Titel, der Hauptknopf oder die Klasse. */
    const focus = () => {
      const entry = doc.focusLog.at(-1);
      const kind = entry?.el.classList.contains('onboarding-title') ? 'title' : entry?.el.classList.contains('btn--primary') ? 'primary' : String(entry?.el.className);
      return { kind, el: entry?.el, options: entry?.options };
    };
    const primary = /** @type {FakeElement} */ (overlay.querySelector('.onboarding-actions .btn--primary'));
    /** @type {Array<{ mark: string | null, icon: string | null, body: string, pointsAt: string | null, focus: ReturnType<typeof focus> }>} */
    const seen = [];
    for (let i = 0; i < steps; i += 1) {
      const mark = overlay.querySelector('.onboarding-mark');
      seen.push({
        mark: mark ? mark.querySelector('svg')?.getAttribute('viewBox') ?? 'leer' : null,
        icon: overlay.querySelector('.onboarding-icon')?.getAttribute('data-lucide') ?? null,
        body: overlay.querySelector('.onboarding-body')?.textContent ?? '',
        pointsAt: pointsAt(),
        focus: focus(),
      });
      overlay.querySelector('.onboarding-actions .btn--primary')?.click();
    }
    return {
      steps: seen, primary, after: focus(),
      spotHidden: spot.getAttribute('aria-hidden'),
      resizeAfter: (s.window.listeners.get('resize') ?? []).length,
    };
  } finally {
    s.restore();
  }
}

/**
 * Die Seite unter einem Blatt, das ein Modul ueber der Uebersicht oeffnet:
 * ein Dokument mit <head> (dort haengen Leihblaetter: `head`), die
 * API-Antworten aus `get` und die Spione fuer Detailblatt und Modal. Mit
 * `sheetLoads: 'next-tick'` laedt ein Blatt einen Takt spaeter - wie im
 * Browser nie im selben Task; sonst erst, wenn der Fall `load` an ihm ausloest.
 * @param {{ get: (path: string) => unknown, sheetLoads?: 'manual' | 'next-tick' }} options
 */
export function awayPage({ get, sheetLoads = 'manual' }) {
  /** @type {unknown[]} */
  const details = [];
  /** @type {unknown[]} */
  const modals = [];
  const s = stage({
    globals: {
      __apiStub: { get: async (/** @type {string} */ path) => get(path) },
      __openDetailView: (/** @type {unknown} */ opts) => { details.push(opts); },
      __openModal: (/** @type {unknown} */ opts) => { modals.push(opts); },
      // tasks.js und notes.js ziehen Custom Elements mit.
      HTMLElement: globalThis.HTMLElement ?? class {},
      customElements: globalThis.customElements ?? { define() {}, get() {} },
    },
  });
  const head = s.doc.head;
  if (sheetLoads === 'next-tick') {
    const append = head.appendChild.bind(head);
    head.appendChild = /** @type {any} */ ((/** @type {FakeElement} */ el) => { const out = append(el); setImmediate(() => el.dispatchEvent({ type: 'load', bubbles: false })); return out; });
  }
  return { get head() { return head.children; }, details, modals, restore: s.restore };
}

/**
 * Ein Raster, in dem die Kacheln wirklich haengen (Markup von
 * renderWidgetWrapper): Lage nach Platz (je 100 px untereinander), eigene
 * Kinder. `log` bekommt 'move <id>', 'rect <id>', 'animate <id>' und 'gone <id>'.
 * @param {FakeElement} parent
 * @param {string[]} wrappers Markup je Kachel
 * @param {string[]} log
 * @returns {any} das Raster (ein FakeElement, dessen Methoden ein Fall ersetzen darf)
 */
export function liveGrid(parent, wrappers, log) {
  const doc = parent.ownerDocument;
  const grid = parent.appendChild(doc.createElement('div'));
  grid.id = 'dashboard-widget-grid';
  grid.className = 'dashboard__grid';
  grid.insertAdjacentHTML('beforeend', wrappers.join(''));
  /** @param {FakeElement} tile */
  const adopt = (tile) => {
    tile.remove = () => { FakeElement.prototype.remove.call(tile); log.push(`gone ${tile.dataset.widgetId}`); };
    return tile;
  };
  grid.children.forEach(adopt);
  /** @param {(node: FakeElement, ref: FakeElement | null) => unknown} put */
  const moving = (put) => (/** @type {FakeElement} */ node, /** @type {FakeElement | null} */ ref) => { put(adopt(node), ref); log.push(`move ${node.dataset.widgetId}`); return node; };
  grid.moveBefore = moving(FakeElement.prototype.moveBefore.bind(grid));
  grid.insertBefore = /** @type {any} */ (moving(FakeElement.prototype.insertBefore.bind(grid)));
  const tileOf = (/** @type {FakeElement} */ el) => (el.parentElement === grid && el.dataset.widgetId ? el : null);
  doc.rectOf = (el) => {
    if (!tileOf(el)) return null;
    log.push(`rect ${el.dataset.widgetId}`);
    return { left: 0, top: grid.children.indexOf(el) * 100, width: 300, height: 90 };
  };
  doc.onAnimate = (el) => { if (tileOf(el)) log.push(`animate ${el.dataset.widgetId}`); };
  return grid;
}

/** Der Stil der Gesten-Kacheln, wie getComputedStyle ihn liest: drei Spalten. @param {unknown} grid */
export const gestureStyle = (grid) => (/** @type {unknown} */ el) => (el === grid
  ? { gridTemplateColumns: '300px 300px 300px', getPropertyValue: () => '' }
  : { display: 'flex', gridColumnStart: 'auto', gridColumnEnd: 'span 1', gridRowStart: 'auto', gridRowEnd: 'span 20', borderRadius: '12px', getPropertyValue: () => '' });

/**
 * Eine Anpassen-Sitzung (grid, customize) ueber einem Raster aus gezeichneten Kacheln.
 * `log` bekommt dazu 'rebuild' und 'fresh <ids>'.
 * @param {import('../../public/pages/dashboard/widgets.ts').WidgetConfig[]} drawn
 * @param {Record<string, any>} fields
 * @param {string[]} log
 */
export async function gestureSession(drawn, fields, log) {
  const { __test } = await import('../../public/pages/dashboard/index.ts');
  const bodies = /** @type {Map<string, import('../../public/pages/dashboard/markup.ts').Markup>} */ (new Map(drawn.map((w) => [w.id, __test.renderWidgetBody(w, __test.dashboardTileRenderers(drawn, {}, null, 'EUR'))])));
  const run = await overviewSession({ steps: ['grid', 'customize'], isCustomizing: true, glanceVisible: true, drawnTiles: drawn, drawnBodies: bodies, ...fields });
  const grid = liveGrid(run.shell, drawn.map((w) => markupOf(__test.renderWidgetWrapper(w, bodies.get(w.id) ?? nothing, { editing: true, phoneCustomize: fields.desktopWidgetConfig != null }))), log);
  run.ses.rebuildDashboard = () => log.push('rebuild');
  run.ses.applyGridHintAfterPaint = () => {};
  const wire = run.ses.wireFreshTiles;
  run.ses.wireFreshTiles = (/** @type {any} */ shell, /** @type {any[]} */ wrappers) => { log.push(`fresh ${wrappers.map((el) => el.dataset.widgetId).join(',')}`); wire(shell, wrappers); };
  return { ...run, grid };
}
