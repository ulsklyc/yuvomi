/**
 * Modul: Bewegung an der gezeichneten Seite
 * Zweck: Die Helfer der Bewegung (utils/content-swap.ts, list-motion.ts,
 *        collapse.ts, tactile.ts, chart-motion.ts) misst test:motion. Hier
 *        steht, dass die Seiten sie benutzen: jede Seite wird gezeichnet und
 *        bedient, und gemessen wird, was sie dabei bewegen laesst - welcher
 *        Traeger, welche Richtung, in welcher Reihenfolge.
 *
 * WIE GEMESSEN WIRD. Der Loader ersetzt die Bewegungshelfer durch Stubs, die
 * jeden Aufruf melden (`__motionStub` und die Nachbarn in
 * test/test-browser-loader.mjs); `recorded()` schreibt sie mit. Der Tausch
 * selbst laeuft im Stub, der Bestand danach ist also echt. Die Diagramme
 * laufen mit dem ECHTEN chart-motion.ts (registerHooks unten): dort zaehlt, welches
 * Element animate() bekommt.
 *
 * Was andere Suiten schon an der Seite messen, steht hier nicht noch einmal:
 * Budget-Reiter und Monat (test:budget-overview, test:budget-ui), Bereiche der
 * Gesundheit (test:health-nav), Rundgang (test:first-steps), Geburtstage
 * (test:birthdays-page), Einkauf (test:shopping-page).
 *
 * Ausfuehren: node --loader ./test/test-browser-loader.mjs --test test/test-motion-pages.js
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { DESKTOP, PHONE, elementOf, sheet } from './css-cascade.js';
import { FormularDaten, set as setField } from './budget-dialog-fixtures.js';
import { FakeElement } from './fake-dom.js';
import { installGlobals, PlainEvent, settle, stage } from './overview-harness/stage.js';

// Vor dem ersten Import einer Seite: die Diagramme bekommen den echten Helfer
// statt des stummen Stubs aus dem Loader.
const CHART_MOTION = new URL('../public/utils/chart-motion.ts', import.meta.url).href;
// Und die Quittung am Haken dauert so lange, wie der Mitschnitt sagt: der Stub des Loaders loest immer sofort auf.
const TACTILE = `data:text/javascript,${encodeURIComponent(`export * from '/utils/tactile.ts';
  export const acknowledgeCheck = (el, opts) => Promise.resolve(globalThis.__acknowledgeCheckStub?.(el, opts));`)}`;
// Die Fehlerquittung am Knopf ist im Loader stumm; hier meldet sie sich.
const FEEDBACK = `data:text/javascript,${encodeURIComponent(`export * from '/components/form-feedback.ts';
  export const btnError = (el) => { globalThis.__btnError?.(el); };`)}`;
// Ob die History wieder der Seite gehoert, sagt der Fall (`__historySettled`); ohne Ansage der echte Helfer.
const HISTORY = `data:text/javascript,${encodeURIComponent(`export * from '/utils/overlay-history.ts';
  import { whenHistorySettled as real } from '/utils/overlay-history.ts';
  export const whenHistorySettled = () => globalThis.__historySettled?.() ?? real();`)}`;
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === '/utils/chart-motion.ts') return { url: CHART_MOTION, shortCircuit: true };
    if (specifier === '/utils/tactile.ts' && context.parentURL !== TACTILE) return { url: TACTILE, shortCircuit: true };
    if (specifier === '/components/form-feedback.ts' && context.parentURL !== FEEDBACK) return { url: FEEDBACK, shortCircuit: true };
    if (specifier === '/utils/overlay-history.ts' && context.parentURL !== HISTORY) return { url: HISTORY, shortCircuit: true };
    return next(specifier, context);
  },
});

const { withBudget, entryRow } = await import('./budget-harness.js');
const { withContacts } = await import('./contacts-harness.js');
const { withDocuments, documentRow } = await import('./documents-harness.js');
const { withHealth } = await import('./health-harness.js');
const { withHousekeeping, taskRow: choreRow } = await import('./housekeeping-harness.js');
const { withInventory } = await import('./inventory-harness.js');
const { withMeals } = await import('./meals-harness.js');
const { withNotes, noteRow } = await import('./notes-harness.js');
const { withOverview } = await import('./overview-harness/index.js');
const { withPantry, batchRow, productRow } = await import('./pantry-harness.js');
const { withRewards } = await import('./rewards-harness.js');
const { withSchedule, shiftTypeRow } = await import('./schedule-harness.js');
const { withTasks, taskRow } = await import('./tasks-harness.js');
const { markupOf } = await import('./lit-markup.js');
const { withWaste, typeRow, sourceRow } = await import('./waste-harness.js');
const { t: translate } = await import(/** @type {string} */ ('/i18n.js'));
const { setPermissions, clearPermissions } = await import('../public/permissions.ts');

/** @typedef {import('./fake-dom.js').FakeElement} FakeEl */
/** @typedef {{ name: string, host: any, opts: any }} Move */

/**
 * Schreibt mit, was die Seite waehrend `fn` bewegen laesst: `moves` jeden Aufruf in seiner Reihenfolge.
 * `onMove` laeuft im selben Moment (der Bestand, wie er dann ist).
 * @template T
 * @param {(moves: Move[]) => T | Promise<T>} fn
 * @param {(move: Move) => unknown} [onMove]
 * @returns {Promise<T>}
 */
async function recorded(fn, onMove = () => undefined) {
  /** @type {Move[]} */
  const moves = [];
  const note = (/** @type {string} */ name, /** @type {any} */ host, /** @type {any} */ opts) => {
    const move = { name, host, opts };
    moves.push(move);
    return onMove(move);
  };
  const restore = installGlobals({
    __motionStub: note,
    __collapseOutStub: (/** @type {any} */ el) => note('collapseOut', el, undefined),
    __expandIn: (/** @type {any} */ el) => { note('expandIn', el, undefined); },
    __acknowledgeCheckStub: (/** @type {any} */ el, /** @type {any} */ opts) => note('acknowledge', el, opts),
  });
  try {
    return await fn(moves);
  } finally {
    restore();
  }
}

/** Das erste Element, das `selector` in `root` trifft (Pflicht). @param {any} root @param {string} selector @returns {any} */
function one(root, selector) {
  const el = root.querySelector(selector);
  assert.ok(el, `Reichweite: ${selector} ist gezeichnet`);
  return el;
}

/**
 * Ein Aufruf als Zeile zum Vergleichen: `swapContent #budget-body +1`, `redrawList #notes-grid data-id`,
 * `collapseRow data-id=5`. Ein Tausch ohne sichtbare Blende (`animate: false`) nennt es.
 * @param {Move} move
 */
function line({ name, host, opts }) {
  const at = host?.id ? `#${host.id}` : host?.classList ? `.${[...host.classList][0] ?? host.tagName}` : 'nichts';
  if (name === 'collapseRow' || name === 'collapseOut' || name === 'expandIn') {
    const key = ['data-id', 'data-swipe-id', 'data-row-key'].find((attr) => host?.getAttribute?.(attr) != null);
    return `${name} ${key ? `${key}=${host.getAttribute(key)}` : at}`;
  }
  if (name === 'redrawList') return `${name} ${at}`;
  if (opts?.animate === false) return `${name} ${at} still`;
  const d = Math.sign(opts?.direction ?? 0);
  return `${name} ${at} ${d > 0 ? '+1' : d}`;
}
/** @param {Move[]} moves @param {(move: Move) => boolean} [keep] */
const lines = (moves, keep = () => true) => moves.filter(keep).map(line);
/** Alles, was eine Flaeche tauscht. @param {Move} move */
const isSwap = (move) => move.name === 'swapContent' || move.name === 'swapRegion';

/**
 * Tippt und nennt die Tausche, die der Tipp ausloest.
 * @param {Move[]} moves @param {() => unknown} act
 */
async function swapsOf(moves, act) {
  moves.length = 0;
  await act();
  return lines(moves, isSwap);
}

// --------------------------------------------------------------------------
// Inhaltswechsel: Reiter, Zeitraeume und Ansichten (R16, R17, R18)
// --------------------------------------------------------------------------

const KIDS = {
  overview: { me: 1, balances: [{ id: 2, display_name: 'Emma', balance: 30, earned: 30, spent: 0 }], catalog: [] },
  ledger: [{ id: 1, user_id: 2, user_name: 'Emma', delta: 5, type: 'manual_award', reason: 'x', created_at: '2026-10-01T08:00:00Z' }],
};

test('Belohnungen: der Reiter blendet in Schrittrichtung, das Skelett steht nur beim ersten Aufbau', async () => {
  /** Steht beim Tausch noch das Skelett? @type {boolean[]} */
  const fromSkeleton = [];
  await recorded(async (moves) => {
    await withRewards(KIDS, async (page) => {
      assert.deepEqual(lines(moves, isSwap), ['swapContent #rewards-content still'], 'der erste Aufbau blendet nicht');
      assert.deepEqual(fromSkeleton, [true], 'er kommt aus dem Skelett');
      /** @type {boolean[]} */
      const skeletons = [];
      const content = one(page.container, '#rewards-content');
      const step = async (/** @type {string} */ sel) => {
        const tab = one(page.container, sel);
        moves.length = 0;
        tab.click();
        skeletons.push(Boolean(content.querySelector('.skeleton')));
        await settle(40);
        return lines(moves, isSwap);
      };
      assert.deepEqual(await step('[data-tab-id="catalog"]'), ['swapContent #rewards-content +1']);
      assert.deepEqual(await step('[data-tab-id="overview"]'), ['swapContent #rewards-content -1']);
      assert.deepEqual(skeletons, [false, false], 'beim Wechsel haelt der alte Reiter, bis der neue da ist');
    });
  }, ({ name, host }) => { if (name === 'swapContent') fromSkeleton.push(Boolean(host.querySelector('.skeleton'))); });
});

test('Haushaltshilfe: Reiter und Berichtsmonat blenden in Schrittrichtung, ein Neuzeichnen nicht', async () => {
  const month = (/** @type {string} */ path) => ({ data: { month: new URL(path, 'http://x').searchParams.get('month') ?? '2026-09', visits: [], totals: { pending: 0, paid: 0 } } });
  await recorded(async (moves) => {
    await withHousekeeping({ tab: 'dashboard', answers: { '/housekeeping/visits': month } }, async (page) => {
      assert.deepEqual(lines(moves, isSwap), ['swapContent #housekeeping-content still'], 'der erste Aufbau blendet nicht');
      assert.deepEqual(await swapsOf(moves, () => page.tap('[data-tab-id="reports"]')), ['swapContent #housekeeping-content +1']);
      assert.deepEqual(await swapsOf(moves, () => page.tap('#housekeeping-report-prev')), ['swapContent #housekeeping-content -1'], 'ein Monat zurueck');
      assert.deepEqual(await swapsOf(moves, () => page.tap('#housekeeping-report-current')), ['swapContent #housekeeping-content +1'], '"Aktuell" liegt davor');
      assert.deepEqual(await swapsOf(moves, () => page.tap('[data-tab-id="dashboard"]')), ['swapContent #housekeeping-content -1']);
    });
  });
});

test('Budget: die Aufloesung der Statistik blendet ohne Richtung, und nur im Reiter der Berichte', async () => {
  await recorded(async (moves) => {
    await withBudget({ tab: 'reports' }, async (page) => {
      const choose = (/** @type {string} */ range) => swapsOf(moves, () => page.tap(`#budget-range-menu [data-stats-range="${range}"]`));
      assert.deepEqual(await choose('year'), ['swapContent #budget-body 0']);
      assert.deepEqual(await swapsOf(moves, () => page.tap('#budget-prev')), ['swapContent #budget-body -1'], 'die Berichte blaettern wie der Monat');
      await page.tap('#budget-tab-budget');
      assert.deepEqual(await choose('month'), [], 'ausserhalb der Berichte wechselt nichts Sichtbares');
    });
  });
});

test('Essensplan: die Woche kommt von der Seite, zu der man blaettert', async () => {
  await recorded(async (moves) => {
    await withMeals({}, async (page) => {
      assert.deepEqual(await swapsOf(moves, () => page.tap('#week-next')), ['swapContent #week-grid +1']);
      assert.deepEqual(await swapsOf(moves, () => page.tap('#week-today')), ['swapContent #week-grid -1'], '"Heute" liegt davor');
      assert.deepEqual(await swapsOf(moves, () => page.tap('#week-prev')), ['swapContent #week-grid -1']);
    });
  });
});

/**
 * Der Schichtplan auf der Woche; `hold(true)` haelt die Eintraege fest, bis `answer()` sie freigibt.
 * @param {(page: any, moves: Move[], h: { hold: (on: boolean) => void, answer: () => void }) => unknown} fn
 */
async function withScheduleWeek(fn) {
  /** @type {Array<() => void>} */
  const waiting = [];
  let held = false;
  const entries = { data: { entries: [{ date_key: '2026-10-14', user_id: 1, shift_type_id: 1, shift_type: shiftTypeRow(), source: 'override' }], warnings: [] } };
  const answers = { '/schedule/entries': () => (held ? new Promise((resolve) => { waiting.push(() => resolve(structuredClone(entries))); }) : structuredClone(entries)) };
  await recorded(async (moves) => {
    await withSchedule({ path: '/schedule/week', types: [shiftTypeRow()], answers }, (page) => fn(page, moves, {
      hold: (on) => { held = on; },
      answer: () => { for (const answer of waiting.splice(0)) answer(); },
    }));
  });
}
/** Der erste Tag der gezeigten Woche und ob ein Skelett steht. @param {any} body */
const drawnWeek = (body) => ({ skeleton: Boolean(body.querySelector('.skeleton')), from: body.querySelector('[data-action="sv-day-head"]')?.getAttribute('data-date') ?? null });
/** Wohin geblendet wurde: nur die Richtung, der Traeger ist der Inhalt der Seite. @param {Move[]} moves */
const directions = (moves) => moves.filter((move) => move.name === 'swapContent').map((move) => move.opts?.direction ?? 0);

test('Schichtplan: Laden zeigt das Skelett, Blaettern haelt den Inhalt bis zur Antwort und kommt gerichtet', async () => {
  await withScheduleWeek(async (page, moves, net) => {
    const { update } = await import('../public/pages/schedule/index.ts');
    const body = one(page.container, '.schedule-body');
    assert.deepEqual(drawnWeek(body), { skeleton: false, from: '2026-10-12' }, 'Vorbedingung: die laufende Woche steht');
    net.hold(true);
    moves.length = 0;
    one(page.container, '[data-action="sv-step"][data-direction="next"]').click();
    await settle(20);
    assert.deepEqual(drawnWeek(body), { skeleton: false, from: '2026-10-12' }, 'die gezeigte Woche bleibt stehen, solange die naechste laedt');
    assert.deepEqual(directions(moves), [], 'und noch blendet nichts');
    net.answer();
    await settle(40);
    assert.deepEqual(directions(moves), [1], 'mit der Antwort kommt sie von rechts');
    assert.equal(moves.find((move) => move.name === 'swapContent')?.host.classList.contains('sv-main'), true, 'geblendet wird der Inhalt');
    assert.deepEqual(drawnWeek(body), { skeleton: false, from: '2026-10-19' });

    // Gegenfall: eine Seite ohne gezeigten Inhalt laedt mit dem geteilten Skelett.
    const switched = update({ path: '/schedule/statistics' });
    await settle(20);
    assert.equal(drawnWeek(body).skeleton, true, 'Laden zeigt das Skelett');
    assert.ok(body.querySelector('.schedule-stat-loading[role="status"] .skeleton'), 'mit der Ansage daneben');
    net.hold(false);
    net.answer();
    await switched;
    await settle(20);
    assert.equal(drawnWeek(body).skeleton, false);
  });
});

test('Schichtplan: der Reiter blendet in Schrittrichtung', async () => {
  await withScheduleWeek(async (page, moves) => {
    const { update } = await import('../public/pages/schedule/index.ts');
    const go = async (/** @type {string} */ id) => { moves.length = 0; await update({ path: `/schedule/${id}` }); await settle(20); return directions(moves); };
    assert.deepEqual(await go('month'), [1], 'von der Woche zum Monat: vorwaerts');
    assert.deepEqual(await go('day'), [-1], 'zum Tag: rueckwaerts');
  });
});

/**
 * Die Kalenderseite, wie der Router sie zeichnet; die Uhr ist die echte, gemessen wird nur die Richtung.
 * @param {{ width?: number, get?: (path: string) => unknown }} options
 * @param {(page: { container: any, doc: any, state: any, tap: (selector: string) => Promise<void> }) => unknown} fn
 */
async function withCalendar({ width = 1280, get = () => ({ data: [] }) }, fn) {
  const { __test: calendar, render } = await import('../public/pages/calendar/index.ts');
  const before = { ...calendar.state };
  const s = stage({ width });
  const leave = new AbortController();
  const restore = installGlobals({
    matchMedia: s.window.matchMedia, Event: PlainEvent,
    __apiStub: { get: async (/** @type {string} */ path) => get(path), put: async () => ({ data: {} }), post: async () => ({ data: {} }), patch: async () => ({ data: {} }), delete: async () => ({ data: {} }) },
  });
  setPermissions({ admin: false, modules: { calendar: 'write' }, widgets: {}, capabilities: {} });
  try {
    s.doc.body.insertAdjacentHTML('beforeend', '<main class="app-content" id="main-content"><div></div></main>');
    const container = /** @type {any} */ (s.doc.querySelector('#main-content > div'));
    await render(container, { user: /** @type {any} */ ({ id: 1, role: 'member' }), signal: leave.signal });
    await settle(40);
    await fn({
      container, doc: s.doc, state: calendar.state,
      async tap(selector) { one(container, selector).click(); await settle(40); },
    });
  } finally {
    leave.abort();
    clearPermissions();
    restore();
    for (const key of Object.keys(calendar.state)) if (!(key in before)) delete /** @type {any} */ (calendar.state)[key];
    Object.assign(calendar.state, before);
    calendar.setContainerForTest(/** @type {any} */ (null));
    s.restore();
  }
}

test('Kalender: Pfeile und "Heute" blaettern gerichtet', async () => {
  await recorded(async (moves) => {
    await withCalendar({}, async (page) => {
      assert.deepEqual(await swapsOf(moves, () => page.tap('#cal-next')), ['swapContent #cal-body +1']);
      assert.deepEqual(await swapsOf(moves, () => page.tap('#cal-today')), ['swapContent #cal-body -1'], '"Heute" liegt davor');
      assert.deepEqual(await swapsOf(moves, () => page.tap('#cal-prev')), ['swapContent #cal-body -1']);
      assert.deepEqual(await swapsOf(moves, () => page.tap('#cal-today')), ['swapContent #cal-body +1'], 'und von hier dahinter');
    });
  });
});

test('Kalender: beim Ansichtswechsel laedt und baut die Seite erst, wenn die Kapsel gleitet', async () => {
  /** @type {string[]} */
  const order = [];
  await recorded(async (moves) => {
    await withCalendar({ get: (path) => { order.push('laden'); void path; return { data: [] }; } }, async (page) => {
      order.length = 0;
      moves.length = 0;
      const frame = globalThis.requestAnimationFrame;
      const restore = installGlobals({ requestAnimationFrame: (/** @type {(t: number) => void} */ cb) => frame((t) => { order.push('bild'); cb(t); }) });
      try {
        one(page.container, '#cal-view-tab-week').click();
        assert.deepEqual(order.filter((what) => what === 'laden'), [], 'im Tipp selbst laedt nichts');
        await new Promise((resolve) => setTimeout(resolve, 90));
        await settle(40);
      } finally { restore(); }
      assert.ok(order.includes('laden'), 'Reichweite: die Woche wird geladen');
      assert.ok(order.includes('bild') && order.indexOf('bild') < order.indexOf('laden'), `erst ein Bild fuer die Kapsel, dann der Aufbau: ${order.join(', ')}`);
      assert.deepEqual(lines(moves, isSwap), ['swapRegion #cal-body +1'], 'die Ansicht wechselt als Region');
    });
  });
});

// --------------------------------------------------------------------------
// Listen: wer die DATEN aendert, bewegt die Zeile (R16, R17)
// --------------------------------------------------------------------------

/**
 * Das Neuzeichnen `move` kennt jede Zeile wieder: Selektor und Schluessel, die die Seite dem Helfer nennt,
 * treffen im Traeger genau `ids`. Ein Selektor ohne Treffer zeichnete still ohne Bewegung.
 * @param {Move | undefined} move @param {string} host @param {string[]} ids @param {string} what
 */
function knowsRows(move, host, ids, what) {
  assert.ok(move, `${what}: die Liste zeichnet ueber redrawList()`);
  assert.equal(line(move), `redrawList ${host}`, what);
  assert.deepEqual([...move.host.querySelectorAll(move.opts.selector)].map((/** @type {any} */ el) => el.getAttribute(move.opts.keyAttr)), ids, `${what}: jede Zeile traegt den Schluessel, an dem sie wiedererkannt wird`);
}
/** Nur die Aufrufe der Listenbewegung. @param {Move} move */
const isRowMove = (move) => ['redrawList', 'collapseRow', 'collapseOut', 'expandIn'].includes(move.name);

test('Haushaltshilfe: die geloeschte Aufgabe klappt aus, dann zeichnet die Liste ohne sie', async () => {
  await recorded(async (moves) => {
    await withHousekeeping({ tab: 'tasks', tasks: [choreRow({ id: 81 }), choreRow({ id: 82, name: 'Boden' })] }, async (page) => {
      knowsRows(moves.filter(isRowMove).at(-1), '#housekeeping-content', ['81', '82'], 'Aufbau');
      const { deleteTask } = await import('../public/pages/housekeeping/task-actions.ts');
      moves.length = 0;
      deleteTask(page.state.tasks[0], /** @type {any} */ (one(page.container, '#housekeeping-content')));
      assert.deepEqual(lines(moves, isRowMove), ['collapseRow data-swipe-id=81'], 'erst klappt sie aus');
      await settle(20);
      assert.deepEqual(lines(moves, isRowMove), ['collapseRow data-swipe-id=81', 'redrawList #housekeeping-content']);
      knowsRows(moves.at(-1), '#housekeeping-content', ['82'], 'danach');
    });
  });
});

test('Belohnungen: die entschiedene Anfrage klappt aus, mit der letzten ihr Abschnitt', async () => {
  const redemptions = [{ id: 9, user_id: 2, user_name: 'Emma', reward_name: 'Eis', cost: 20, user_balance: 30, status: 'pending' }];
  await recorded(async (moves) => {
    await withRewards({ ...KIDS, redemptions }, async (page) => {
      const row = one(page.container, '[data-decide="fulfill"][data-id="9"], [data-decide][data-id="9"]').closest('.rw-pending');
      const asked = page.asked.length;
      moves.length = 0;
      await page.tap('[data-decide][data-id="9"]');
      const [move, ...rest] = moves.filter(isRowMove);
      assert.ok(move?.name === 'collapseRow' && move.host === row, 'genau die entschiedene Zeile');
      assert.equal(rest.length, 0);
      assert.ok(move.opts.group === row.closest('.rw-section') && move.opts.group, 'sie nennt ihren Abschnitt');
      assert.ok(row.matches(move.opts.selector), 'und woran der Helfer die letzte Zeile erkennt');
      assert.ok(page.asked.slice(asked).includes('/rewards/overview'), 'danach laedt der Reiter neu');
      assert.ok(moves.indexOf(move) < moves.findIndex(isSwap), 'erst das Ausklappen, dann die Liste ohne sie');
    });
  });
});

test('Entsorgung: Abholungen, Arten und Quellen zeichnen ueber list-motion und erkennen ihre Zeilen wieder', async () => {
  const origins = [{ kind: 'schedule', schedule_id: 1, original_date: null, moved: false }];
  const occurrences = [
    { key: '1:2026-10-13', type_id: 1, type_name: 'Restmuell', date_key: '2026-10-13', origins },
    { key: '2:2026-10-20', type_id: 2, type_name: 'Papier', date_key: '2026-10-20', origins },
  ];
  await recorded(async (moves) => {
    await withWaste({ types: [typeRow(), typeRow({ id: 2, name: 'Papier', sort_order: 2 })], sources: [sourceRow()], occurrences }, () => {
      const last = (/** @type {string} */ id) => moves.filter((m) => m.name === 'redrawList' && m.host.id === id).at(-1);
      knowsRows(last('waste-types-list'), '#waste-types-list', ['1', '2'], 'Arten');
      knowsRows(last('waste-sources-list'), '#waste-sources-list', ['1'], 'Quellen');
      knowsRows(last('waste-upcoming-list'), '#waste-upcoming-list', ['1:2026-10-13', '2:2026-10-20'], 'Abholungen');
    });
  });
});

test('Vorrat: der geloeschte Artikel klappt aus; die Liste bewegt ihre Zeilen nur auf Ansage', async () => {
  const items = [batchRow(), batchRow({ id: 2, name: 'Mehl', product_id: 2 })];
  const products = [productRow(), productRow({ id: 2, name: 'Mehl' })];
  await recorded(async (moves) => {
    await withPantry({ items, products }, async (page) => {
      const { renderList } = await import('../public/pages/pantry/views/list.ts');
      const { removeItem } = await import('../public/pages/pantry/delete.ts');
      moves.length = 0;
      renderList();
      assert.deepEqual(lines(moves, isRowMove), [], 'Filter und Suche zeichnen ohne Bewegung');
      renderList({ motion: true });
      const keys = [...page.container.querySelectorAll('#pantry-list .swipe-row[data-swipe-id]')].map((r) => String(r.getAttribute('data-swipe-id')));
      assert.ok(keys.length >= 2, 'Reichweite: beide Artikel');
      knowsRows(moves.at(-1), '#pantry-list', keys, 'nach einer Datenaenderung');
      await removeItem(page.state.items.find((/** @type {any} */ i) => i.id === 2));
      const row = page.at('.pantry-row[data-id="2"]').closest('.swipe-row');
      assert.deepEqual(page.collapsed.map((el) => el === row), [true], 'die ganze Zeile samt Trennlinie klappt aus');
      await settle(10);
      assert.equal(row?.style.display, 'none', 'weg ist sie erst danach');
    });
  });
});

test('Aufgaben: der Zaehler der Gruppe wechselt, bevor die abgehakte Zeile ausklappt; die letzte nimmt ihre Gruppe mit (R16, R21)', async () => {
  let tasks = [taskRow({ id: 7 }), taskRow({ id: 8, title: 'Fegen' }), taskRow({ id: 9, title: 'Arzt', category: 'health' })];
  /** @type {Array<[string, string | undefined]>} */
  const left = [];
  await recorded(async () => {
    await withTasks({
      answers: { '/tasks': () => ({ data: structuredClone(tasks.filter((t) => t.status !== 'done')) }) },
      write: (_method, path) => { const id = Number(/\d+/.exec(path)?.[0]); tasks = tasks.map((t) => (t.id === id ? { ...t, status: 'done' } : t)); return { data: {} }; },
    }, async (page) => {
      const count = () => one(page.container, '.swipe-row[data-swipe-id="8"]').closest('.task-group').querySelector('.list-group__count')?.textContent;
      assert.equal(count(), '2', 'Vorbedingung: zwei in der Gruppe');
      for (const id of [7, 9]) {
        one(page.container, `.task-card [data-action="toggle-status"][data-id="${id}"]`).click();
        await new Promise((resolve) => setTimeout(resolve, 480));
        await page.quiet();
      }
      assert.equal(count(), '1');
    });
  }, ({ name, host }) => {
    if (name !== 'collapseOut') return;
    const group = host.closest('.task-group');
    left.push([host.matches('.task-group') ? 'Gruppe' : `Zeile ${host.getAttribute('data-swipe-id')}`, group.querySelector('.list-group__count')?.textContent]);
  });
  assert.deepEqual(left, [['Zeile 7', '1'], ['Gruppe', '1']], 'im Moment des Austritts steht der neue Zaehler schon da; eine leere Gruppe geht mit ihrer Zahl');
});

/** Notizen, Kontakte, Inventar, Dokumente: loeschen und zusehen, was sich bewegt. */
test('Notizen, Kontakte, Inventar und Dokumente zeichnen eine geaenderte Liste mit Bewegung', async (t) => {
  await t.test('Notizen: das Raster gleitet, keine Zeile klappt; ein Filterwechsel bewegt nichts', () => recorded((moves) => withNotes({ notes: [noteRow({ id: 1, title: 'A' }), noteRow({ id: 2, title: 'B' })] }, async () => {
    const { deleteNote } = await import('../public/pages/notes/actions.ts');
    const { renderGrid } = await import('../public/pages/notes/views/grid.ts');
    moves.length = 0;
    renderGrid();
    assert.deepEqual(lines(moves, isRowMove), []);
    await deleteNote(1);
    assert.deepEqual(lines(moves, isRowMove), ['redrawList #notes-grid']);
    knowsRows(moves.filter(isRowMove)[0], '#notes-grid', ['2'], 'Notizen');
  })));

  await t.test('Notizen: die gespeicherte Notiz zieht mit Bewegung ein', () => recorded((moves) => withNotes({ notes: [noteRow({ id: 1, title: 'A' })] }, async (page) => {
    await page.tap('#fab-new-note');
    const { panel } = await page.openDialog();
    one(panel, '#note-content').value = 'neu';
    moves.length = 0;
    one(panel, '#note-modal-save').click();
    await settle(20);
    assert.equal(page.container.querySelectorAll('.note-card').length, 2, 'Reichweite: sie ist gespeichert');
    assert.deepEqual(lines(moves, isRowMove), ['redrawList #notes-grid']);
  })));

  await t.test('Kontakte: die Zeile klappt aus und nennt ihre Gruppe, dann gleitet der Rest', () => recorded((moves) => withContacts({}, async (page) => {
    const { deleteContact } = await import('../public/pages/contacts/delete.ts');
    const ids = [...page.container.querySelectorAll('.contact-item[data-id]')].map((el) => String(el.getAttribute('data-id')));
    assert.ok(ids.length > 1, 'Reichweite');
    const row = one(page.container, `.contact-item[data-id="${ids[0]}"]`);
    const group = row.closest('.contact-group');
    moves.length = 0;
    const restore = installGlobals({ __undoStub: () => {} });
    try {
      await deleteContact(Number(ids[0]));
      await settle(20);
    } finally { restore(); }
    const seen = moves.filter(isRowMove);
    assert.deepEqual(seen.map(line), [`collapseRow data-id=${ids[0]}`, 'redrawList #contacts-rows']);
    assert.ok(group && seen[0].opts.group === group && row.matches(seen[0].opts.selector), 'die letzte Zeile nimmt ihre Gruppe mit');
    knowsRows(seen[1], '#contacts-rows', ids.slice(1), 'Kontakte');
  })));

  await t.test('Inventar: die Zeile klappt aus, dann gleitet der Rest', () => recorded((moves) => withInventory({}, async (page) => {
    const { removeItem } = await import('../public/pages/inventory/views/list.ts');
    const ids = [...page.container.querySelectorAll('#inventory-list .list-row[data-id]')].map((el) => String(el.getAttribute('data-id')));
    assert.ok(ids.length > 1, 'Reichweite');
    moves.length = 0;
    await removeItem(/** @type {any} */ ({ id: Number(ids[0]), name: 'x' }));
    await settle(20);
    const seen = moves.filter(isRowMove);
    assert.deepEqual(seen.map(line), [`collapseRow data-id=${ids[0]}`, 'redrawList #inventory-list']);
    knowsRows(seen[1], '#inventory-list', ids.slice(1), 'Inventar');
  })));

  await t.test('Dokumente: die Zeile der Liste klappt aus, dann gleitet der Rest', () => recorded((moves) => withDocuments({ documents: [documentRow({ id: 1 }), documentRow({ id: 2 })] }, async (page) => {
    moves.length = 0;
    one(page.container, '.document-row[data-id="1"] [data-action="menu"]').click();
    await settle();
    one(page.doc.body, '#documents-context-menu [data-action="delete"]').click();
    await settle(20);
    const seen = moves.filter(isRowMove);
    assert.deepEqual(seen.map(line), ['collapseRow data-id=1', 'redrawList #documents-list']);
    knowsRows(seen[1], '#documents-list', ['2'], 'Dokumente');
    one(page.container, '[data-view="grid"]').click();
    await settle(20);
    assert.deepEqual([...page.container.querySelectorAll('#documents-list .document-card')].map((el) => el.getAttribute('data-id')), ['2'], 'auch die Karte im Raster traegt den Schluessel');
    one(page.container, '[data-view="list"]').click();
    await settle(20);
  })));
});

test('Budget: nach einer geaenderten Buchung bewegt die Liste ihre Zeilen, der erste Aufbau nicht', async () => {
  await recorded(async (moves) => {
    await withBudget({ entries: [entryRow({ id: 1, date: '2026-10-02' }), entryRow({ id: 2, date: '2026-10-05' })] }, async (page) => {
      const { redrawEntries } = await import('../public/pages/budget/views/ledger.ts');
      assert.deepEqual(lines(moves, isRowMove), [], 'der erste Aufbau bewegt keine Zeile');
      redrawEntries();
      const shown = page.container.querySelectorAll('#budget-list .budget-entry');
      assert.equal(shown.length, 2, 'Reichweite');
      knowsRows(moves.filter(isRowMove).at(-1), '#budget-body', shown.map((el) => String(el.getAttribute('data-id'))), 'Buchungen');
    });
  });
});

test('Budget: die neue Buchung zieht mit der Listenbewegung ein, wenn ihr Dialog zu ist', async () => {
  const entries = [entryRow({ id: 1, date: '2026-10-02' })];
  await recorded(async (moves) => {
    await withBudget({
      entries: () => entries,
      write: (_method, path, body) => { if (path !== '/budget') return { data: {} }; const row = entryRow({ .../** @type {any} */ (body), id: 2 }); entries.push(row); return { data: structuredClone(row) }; },
    }, async (page) => {
      one(page.doc, '#fab-new-budget').click();
      await settle(20);
      const panel = await page.dialog();
      setField(panel, 'bm-amount', '12,50');
      setField(panel, 'bm-title', 'Brot');
      setField(panel, 'bm-category', 'food');
      setField(panel, 'bm-subcategory', String([...panel.querySelectorAll('#bm-subcategory option')].map((o) => o.getAttribute('value')).find(Boolean)));
      setField(panel, 'bm-date', '2026-10-05');
      moves.length = 0;
      const restore = installGlobals({ __closeModal: () => { moves.push({ name: 'zu', host: null, opts: undefined }); } });
      try { await page.tap('#bm-save'); await page.quiet(); } finally { restore(); }
      assert.deepEqual(page.fieldErrors, []);
      assert.deepEqual(moves.filter((m) => m.name === 'zu' || isRowMove(m)).map((m) => (m.name === 'zu' ? 'Dialog zu' : line(m))), ['Dialog zu', 'redrawList #budget-body']);
      assert.ok(page.container.querySelector('.budget-entry[data-id="2"]'), 'sie steht da');
    });
  });
});

const ABO = {
  id: 4, name: 'Streaming', amount: 12, monthly_base: 12, currency: 'EUR', billing_cycle: 'monthly', cycle_interval: 1, next_payment_date: '2026-11-01',
  start_date: '2026-01-01', status: 'active', enabled: true, reminder_enabled: true, reminder_days: 3, category_id: 1, payment_method_id: 1,
};

test('Abos: das geloeschte Abo klappt aus, dann gleitet der Rest', async () => {
  const summary = { active_count: 2, base_currency: 'EUR', monthly_total: 40, monthly_budget: 0, remaining_budget: null, by_category: [], by_payment_method: [] };
  const answers = {
    '/budget/subscriptions': () => ({ data: { subscriptions: structuredClone([ABO, { ...ABO, id: 5, name: 'Zeitung' }]), summary, rates: null } }),
    '/budget/subscriptions/meta': { data: { categories: [{ id: 1, name: 'Musik', color: '#123456', usage_count: 1 }], payment_methods: [{ id: 1, name: 'Karte', usage_count: 1 }], billing_cycles: ['monthly'], accounts: [] } },
  };
  await recorded(async (moves) => {
    await withBudget({ tab: 'subscriptions', answers }, async (page) => {
      const { deleteSubscription } = await import('../public/pages/subscriptions/actions.ts');
      moves.length = 0;
      await deleteSubscription(/** @type {any} */ (ABO));
      await page.quiet();
      const seen = moves.filter(isRowMove);
      assert.deepEqual(seen.map(line), ['collapseRow data-swipe-id=4', 'redrawList #subscriptions-content']);
      knowsRows(seen[1], '#subscriptions-content', ['5'], 'Abos');
    });
  });
});

test('Aufteilung: Ausgabe und Serie haben einen Schluessel, geloescht klappen sie aus; Pausieren blendet genau die Serienzeile', async () => {
  const { state, splitState, splitHooks } = await import('../public/pages/split-expenses/state.ts');
  const start = structuredClone(state);
  const expense = { id: 12, title: 'Pizza', amount: '20.00', currency: 'EUR', payer_id: 1, payer_name: 'Alex', split_method: 'equal', expense_date: '2026-10-02', budget_category: null, splits: [], can_edit: true };
  const recurring = { id: 3, title: 'Miete', amount: '900.00', currency: 'EUR', payer_id: 1, payer_name: 'Alex', split_method: 'equal', frequency: 'monthly', interval: 1, next_run_date: '2026-11-01', paused_at: null, missed_count: 0, can_edit: true, splits: [] };
  const g = '/split-expenses/groups/1';
  const answers = {
    '/split-expenses/groups': { data: [{ id: 1, name: 'WG', type: 'household', description: '', member_count: 2, default_currency: 'EUR' }] },
    [`${g}/expenses`]: () => ({ data: [structuredClone(expense)] }), [`${g}/recurring`]: () => ({ data: [structuredClone(recurring)] }),
    [`${g}/balances`]: { data: { balances: [], simplified_debts: [], member_totals: [], budget_category_totals: [] } },
    [`${g}/activity`]: { data: [] }, [`${g}/member-candidates`]: { data: [] },
    [`${g}/members`]: { data: [{ user_id: 1, display_name: 'Ich', role: 'admin' }, { user_id: 2, display_name: 'Alex', role: 'member' }] },
  };
  try {
    await recorded(async (moves) => {
      await withBudget({ tab: 'split-expenses', answers, globals: { FormData: FormularDaten } }, async (page) => {
        moves.length = 0;
        splitHooks.renderAll?.({ motion: true });
        knowsRows(moves.find(isRowMove), '#split-main', ['expense-12', 'recurring-3'], 'Aufteilung');
        setPermissions({ admin: false, modules: { budget: 'read' }, widgets: {}, capabilities: {} });
        splitHooks.renderAll?.();
        assert.equal(one(page.container, '[data-expense-view="12"]').getAttribute('data-row-key'), 'expense-12', 'auch die nur lesbare Zeile');
        setPermissions({ admin: false, modules: { budget: 'write' }, widgets: {}, capabilities: {} });
        splitHooks.renderAll?.();

        moves.length = 0;
        await page.tap('[data-recurring-toggle="3"]');
        const swaps = moves.filter(isSwap);
        assert.deepEqual(swaps.map((m) => m.host?.getAttribute('data-row-key')), ['recurring-3'], 'nur diese Zeile, nicht die Seite');
        assert.ok(swaps[0].host.isConnected, 'die neu gezeichnete Zeile, nicht die alte');

        moves.length = 0;
        const { openExpenseModal } = await import('../public/pages/split-expenses/dialogs/expense.ts');
        const { openRecurringModal } = await import('../public/pages/split-expenses/dialogs/recurring.ts');
        for (const [open, button, key] of /** @type {Array<[() => unknown, string, string]>} */ ([
          [() => openExpenseModal(state.expenses[0]), '#split-delete-expense', 'expense-12'],
          [() => openRecurringModal(state.recurring[0]), '#split-delete-recurring', 'recurring-3'],
        ])) {
          await open();
          await page.dialog();
          moves.length = 0;
          await page.tap(button);
          await page.quiet();
          assert.deepEqual(lines(moves, isRowMove).slice(0, 2), [`collapseRow data-row-key=${key}`, 'redrawList #split-main'], `${key}: erst klappt die Zeile aus, dann gleitet der Rest`);
        }
      });
    });
  } finally {
    for (const key of Object.keys(state)) delete /** @type {any} */ (state)[key];
    Object.assign(state, start);
    splitState._container = null;
  }
});

test('Listen neben einer Detailspalte: ein anderer Eintrag blendet den Inhalt, ein Neuzeichnen desselben nicht (R17)', async () => {
  /** Wie viele Leseansichten beim Tausch schon gezeichnet waren. @type {number[]} */
  const drawnAtSwap = [];
  /** @type {unknown[]} */
  let sheets = [];
  await recorded(async (moves) => {
    await withContacts({ split: true }, async (page) => {
      const ids = [...page.container.querySelectorAll('.contact-item[data-id]')].map((el) => String(el.getAttribute('data-id')));
      const open = (/** @type {string} */ id) => swapsOf(moves, async () => { one(page.container, `.contact-item[data-id="${id}"] [data-md-focus]`).click(); await settle(20); });
      sheets = page.sheets;
      const before = sheets.length;
      const shown = await open(ids[1]);
      assert.equal(shown.length, 1, `eine Blende: ${shown}`);
      const swap = moves.find(isSwap);
      assert.ok(swap && swap.host.matches('[data-md-body]'), 'der Rumpf der Detailspalte');
      assert.equal(swap.opts?.direction ?? 0, 0, 'ohne Richtung: ein transform machte die Spalte zum Bezugsrahmen ihres klebenden Kopfes');
      assert.equal(sheets.length, before + 1, 'Reichweite: der andere Eintrag ist gezeichnet');
      assert.deepEqual(drawnAtSwap.slice(-1), [before + 1], 'erst gezeichnet, dann geblendet');
      assert.deepEqual(await open(ids[1]), [], 'derselbe Eintrag noch einmal blendet nicht');
      const { state } = await import('../public/pages/contacts/state.ts');
      const body = one(page.container, '[data-md-body]');
      body.scrollTop = 50;
      const repainted = sheets.length + 1;
      moves.length = 0;
      state._md?.refresh({ repaint: true });
      await settle(20);
      assert.deepEqual([sheets.length, body.scrollTop], [repainted, 0], 'Reichweite: die Spalte ist neu gezeichnet und steht wieder oben');
      assert.deepEqual(lines(moves, isSwap), [], 'neue Daten hinter derselben Auswahl blenden die Spalte nicht');
    });
  }, (move) => { if (isSwap(move)) drawnAtSwap.push(sheets.length); });
});

// --------------------------------------------------------------------------
// Abhaken: jeder Handler quittiert selbst (R18)
// --------------------------------------------------------------------------

test('jeder Haken quittiert am getippten Kasten, bevor der Server antwortet', async (t) => {
  /** Der Server haengt, bis der Fall ihn loslaesst. */
  const held = () => {
    /** @type {() => void} */
    let release = () => {};
    const promise = new Promise((resolve) => { release = () => resolve({ data: {} }); });
    return { promise, release };
  };

  await t.test('Haushaltshilfe', () => recorded(async (moves) => {
    const server = held();
    await withHousekeeping({ tab: 'tasks', tasks: [choreRow()], write: (_method, path) => (path.endsWith('/complete') ? server.promise : { data: {} }) }, async (page) => {
      const button = one(page.container, '[data-complete-task]');
      moves.length = 0;
      button.click();
      const acks = moves.filter((m) => m.name === 'acknowledge');
      assert.deepEqual(acks.map((m) => [m.host === button, m.opts?.checked]), [[true, true]], 'der getippte Haken selbst, noch im Tipp');
      server.release();
      await settle(20);
    });
  }));

  await t.test('Notizen', () => recorded(async (moves) => {
    await withNotes({ notes: [noteRow({ id: 1, title: 'Liste', content: '- [ ] Milch\n- [ ] Brot' })] }, async (page) => {
      const boxes = [...page.container.querySelectorAll('.note-card [data-check-line], .note-card input[type="checkbox"], .note-card [role="checkbox"]')];
      assert.ok(boxes.length >= 2, `Reichweite: zwei Kaesten (${one(page.container, '.note-card').innerHTML.slice(0, 600)})`);
      moves.length = 0;
      /** @type {any} */ (boxes[1]).click();
      const acks = moves.filter((m) => m.name === 'acknowledge');
      assert.deepEqual(acks.map((m) => [m.host === boxes[1], m.opts?.checked]), [[true, true]], 'genau eine Quittung, am getippten Kasten selbst, noch im Tipp');
      await settle(20);
    });
  }));
});

test('Aufgaben und Haushaltshilfe: die Liste zeichnet erst neu, wenn die Quittung ausgespielt ist', async (t) => {
  /** Die Quittung laeuft, bis der Fall sie beendet; der Server antwortet sofort. */
  const ack = () => {
    /** @type {() => void} */
    let finish = () => {};
    const running = new Promise((resolve) => { finish = () => resolve(undefined); });
    return { finish, onMove: (/** @type {Move} */ move) => (move.name === 'acknowledge' ? running : undefined) };
  };

  for (const action of ['toggle-status', 'toggle-subtask']) {
    await t.test(`Aufgaben: ${action}`, () => {
      const { finish, onMove } = ack();
      return recorded(() => withTasks({ tasks: [taskRow({ id: 7, subtasks: [{ id: 71, title: 'Teller', status: 'open' }], subtask_total: 1, subtask_done: 0 })] }, async (page) => {
        const reads = () => page.asked.filter((p) => p.startsWith('/tasks?')).length;
        const before = reads();
        one(page.container, `.task-card [data-action="${action}"], [data-action="${action}"]`).click();
        await settle(60);
        assert.ok(page.asked.some((p) => p.startsWith('PATCH ')), 'Reichweite: die Anfrage laeuft neben der Quittung');
        assert.equal(reads(), before, 'solange sie spielt, bleibt der getippte Knopf stehen');
        finish();
        await new Promise((resolve) => setTimeout(resolve, 480));
        await page.quiet();
        assert.ok(reads() > before, 'danach laedt die Liste');
      }), onMove);
    });
    await t.test(`Aufgaben: ${action}, der Server antwortet nach der Quittung`, () => {
      /** @type {() => void} */
      let answer = () => {};
      const held = new Promise((resolve) => { answer = () => resolve({ data: {} }); });
      return recorded(() => withTasks({
        tasks: [taskRow({ id: 7, subtasks: [{ id: 71, title: 'Teller', status: 'open' }], subtask_total: 1, subtask_done: 0 })],
        write: () => held,
      }, async (page) => {
        const reads = () => page.asked.filter((p) => p.startsWith('/tasks?')).length;
        const before = reads();
        one(page.container, `[data-action="${action}"]`).click();
        await settle(60);
        assert.ok(page.asked.some((p) => p.startsWith('PATCH ')), 'Reichweite');
        assert.equal(reads(), before, 'ohne Antwort stuende der alte Stand in der Liste');
        answer();
        await new Promise((resolve) => setTimeout(resolve, 480));
        await page.quiet();
        assert.ok(reads() > before, 'danach laedt die Liste');
      }));
    });
  }

  await t.test('Haushaltshilfe', () => {
    const { finish, onMove } = ack();
    return recorded(() => withHousekeeping({ tab: 'tasks', tasks: [choreRow({ id: 83 })] }, async (page) => {
      const button = one(page.container, '[data-complete-task="83"]');
      button.click();
      await settle(40);
      assert.ok(page.asked.includes('POST /housekeeping/decay-tasks/83/complete'), 'Reichweite');
      assert.ok(button.isConnected, 'der getippte Knopf steht noch');
      const reads = () => page.asked.filter((p) => p === '/housekeeping/decay-tasks').length;
      const before = reads();
      finish();
      await settle(40);
      assert.ok(reads() > before, 'danach laedt die Liste');
    }), onMove);
  });
});

test('Aufgabe speichern: der Dialog geht sofort zu, dann zeichnet die Liste; haengt der Beleg nicht, bleibt er offen (R18)', async () => {
  const { taskState } = await import('../public/pages/tasks/state.ts');
  for (const linked of [true, false]) {
    const created = taskRow({ id: 9, title: 'Fenster putzen' });
    await withTasks({
      write: (method, path) => { if (path.endsWith('/documents') && !linked) throw new Error('nicht verknuepft'); return { data: method === 'POST' && path === '/tasks' ? created : {} }; },
    }, async (page) => {
      page.doc.body.insertAdjacentHTML('beforeend', `<div class="modal-overlay"><div class="modal-panel">${markupOf(page.tasks.renderModalContent(/** @type {any} */ ({ task: null, users: [], reminder: null })))}</div></div>`);
      const form = one(page.doc, '#task-form');
      for (const field of form.querySelectorAll('[name]')) {
        const name = String(field.getAttribute('name'));
        form[name] = Object.assign(field, { value: name === 'title' ? 'Fenster putzen' : field.value ?? field.getAttribute('value') ?? '', focus() {} });
      }
      /** @type {string[]} */
      const order = [];
      const before = taskState.taskDocuments;
      taskState.taskDocuments = /** @type {any} */ ({ commit: async () => [5], destroy() {} });
      const quiet = console.error;
      console.error = () => {};
      /** @type {any[]} */
      const refused = [];
      /** @type {(value?: unknown) => void} */
      let historyBack = () => {};
      const settled = new Promise((resolve) => { historyBack = resolve; });
      const restore = installGlobals({ __btnError: (/** @type {any} */ el) => { refused.push(el); }, __historySettled: () => settled, __expandIn: () => { order.push('Zeile'); },
        __closeModal: () => { order.push('Dialog zu'); }, __rruleValues: { is_recurring: 0, recurrence_rule: null, valid_until: true } });
      try {
        await page.tasks.handleFormSubmit(/** @type {any} */ ({ preventDefault() {}, target: form }), { container: /** @type {any} */ (page.container), onChanged: async () => {
          order.push('Liste');
          page.state.tasks = [taskRow(), structuredClone(created)];
          page.tasks.renderTaskList(/** @type {any} */ (page.container));
        } });
        assert.ok(page.asked.includes('PUT /tasks/9/documents'), 'Reichweite: gespeichert und verknuepft');
        assert.deepEqual(order, linked ? ['Dialog zu', 'Liste'] : ['Liste'], linked ? 'ohne Wartezeit zu, vor dem Neuzeichnen' : 'der Dialog bleibt fuer den zweiten Versuch');
        if (linked) {
          await settle(40);
          assert.deepEqual(order, ['Dialog zu', 'Liste'], 'solange der Marker des Dialogs nicht zurueck ist, zieht die Zeile nicht auf');
          historyBack();
          await settle(80);
          assert.deepEqual(order, ['Dialog zu', 'Liste', 'Zeile'], 'dann zieht sie auf');
          assert.deepEqual(refused, []);
        } else {
          const said = one(page.doc, '#task-form-error');
          assert.deepEqual([said.hidden, said.textContent], [false, translate('tasks.documentsLinkFailed')], 'der Dialog sagt, was nicht geklappt hat');
          assert.deepEqual(refused.map((el) => el.getAttribute('type')), ['submit'], 'und der Knopf quittiert den Fehler');
          historyBack();
        }
      } finally {
        restore();
        console.error = quiet;
        taskState.taskDocuments = before;
      }
    });
  }
});

// --------------------------------------------------------------------------
// Uebersicht: die Daten blenden aus dem Skelett ein (R19)
// --------------------------------------------------------------------------

test('Uebersicht: aus dem Skelett blenden die Daten ein, ein Neuaufbau ueber Inhalt nicht, und nie unter dem Seitenwechsel', async () => {
  const user = { id: 1, role: 'admin', display_name: 'Ada' };
  const fades = (/** @type {Move[]} */ moves) => {
    const swaps = moves.filter((m) => m.name === 'swapContent' && m.host.id === 'dashboard-shell');
    assert.ok(swaps.length, 'Reichweite: die Flaeche wird getauscht');
    return swaps.some((m) => m.opts?.animate !== false);
  };
  for (const [what, swapping, want] of /** @type {const} */ ([['die Daten kommen aus dem Skelett', false, true], ['der Seitenwechsel blendet schon', true, false]])) {
    await withOverview({ user, hold: true }, async (page) => {
      assert.ok(page.container.querySelector('.widget-skeleton'), 'Vorbedingung: das Skelett steht');
      page.doc.documentElement.classList.toggle('page-swapping', swapping);
      await recorded(async (moves) => {
        await page.loaded();
        assert.equal(fades(moves), want, what);
        if (swapping) return;
        moves.length = 0;
        await page.click('dashboard-customize-btn');
        assert.equal(fades(moves), false, 'ueber vorhandenem Inhalt bleibt der Neuaufbau still');
      });
    });
  }
});

// --------------------------------------------------------------------------
// Diagramme zeichnen sich einmal ein (R16, R18); hier mit dem echten Helfer
// --------------------------------------------------------------------------

/** Was `drawChartOnce` bewegt hat: Klasse des Elements und die Eigenschaft. @param {any} doc */
const drawn = (doc) => doc.animations.map((/** @type {any} */ a) => {
  const cls = String(a.el.getAttribute('class') ?? a.el.tag).split(' ').filter((c) => /^chart__bar$|lines$|spark$/.test(c))[0] ?? a.el.tag;
  const keys = Array.isArray(a.keyframes) ? a.keyframes.flatMap((/** @type {object} */ f) => Object.keys(f)) : Object.keys(a.keyframes);
  return `${cls} ${[...new Set(keys)].filter((k) => k !== 'offset' && k !== 'easing').join('+')}`;
});

test('Budget: Ausgabenverlauf und Ring zeichnen sich einmal ein, ein neuer Zeitraum nicht noch einmal', async () => {
  const stats = { data: { range: 'month', from: '2026-10-01', to: '2026-10-31', plans: null, totals: { income: 2400, expenses: -1050 },
    series: Array.from({ length: 31 }, (_, i) => ({ period: `2026-10-${String(i + 1).padStart(2, '0')}`, income: i ? 0 : 2400, expenses: i === 4 ? -1050 : 0 })),
    byCategory: [{ category: 'housing', income: 0, expenses: -950 }, { category: 'food', income: 0, expenses: -100 }], comparison: { income: 2000, expenses: -800 } } };
  await withBudget({ tab: 'reports', answers: { '/budget/stats': stats } }, async (page) => {
    const doc = page.container.ownerDocument;
    const first = drawn(doc);
    assert.ok(first.includes('budget-stats__lines clipPath'), 'die Linien, nicht Raster und Achse');
    const group = one(page.container, '.budget-stats__lines');
    assert.ok(group.querySelectorAll('polyline').length >= 2 && !group.querySelector('.chart__grid'), 'alle Kurven in EINER Gruppe, das Raster daneben');
    const arcs = page.container.querySelectorAll('.budget-stats__donut circle');
    assert.ok(arcs.length > 1, 'Reichweite: der Ring');
    assert.deepEqual(first.filter((/** @type {string} */ a) => a.startsWith('circle ')), [...arcs].map(() => 'circle strokeDasharray+strokeDashoffset'), 'jeder Bogen fuellt sich');
    doc.animations.length = 0;
    await page.tap('#budget-prev');
    assert.ok(page.container.querySelector('.budget-stats__lines'), 'Reichweite: der Vormonat zeichnet sein Diagramm');
    assert.deepEqual(drawn(doc), [], 'der Vormonat steht sofort');
  });
});

test('Gesundheit: Kurven, Balken und Mini-Trends zeichnen sich ein; beim zweiten Besuch stehen sie sofort', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-07T10:00:00Z') });
  const { __test: health } = await import('../public/pages/health/index.ts');
  const weights = [65.2, 66, 65.8].map((value_num, i) => ({ id: 21 + i, user_id: 1, type: 'weight', value_num, unit: 'kg', measured_at: `2026-12-0${i + 2}T07:00` }));
  const reports = ['2026-10-03', '2026-08-01'].map((report_date, i) => ({ id: 7 - i, report_date, lab_name: 'Praxis', results: [{ id: i + 1, analyte: 'Ferritin', value_num: 24 + i, unit: 'ng/ml', flag: 'normal', ref_low: 15, ref_high: 150 }] }));
  const runs = [{ id: 31, user_id: 1, type: 'run', performed_at: '2026-12-07T07:00', duration_min: 30 }];
  const starts = ['2026-11-27', '2026-10-30', '2026-10-02', '2026-09-04', '2026-08-07'];
  const cycle = {
    '/health/cycle/periods': { data: starts.map((start_date, i) => ({ id: 50 + i, user_id: 1, start_date, end_date: start_date })) },
    '/health/cycle/logs': { data: starts.map((log_date, i) => ({ id: 70 + i, user_id: 1, log_date, flow: 'medium', basal_temp: 36.4 + i / 10, basal_temp_unit: 'c' })) }, '/health/cycle/settings': { data: { enabled: 1 } },
  };
  const LINES = 'health-chart__lines clipPath';
  /** @type {Array<[string, Record<string, unknown>, string[]]>} */
  const areas = [
    ['/health/vitals', { '/health/vitals': { data: weights } }, ['metric-card__spark clipPath', LINES]],
    ['/health/labs', { '/health/labs': { data: reports } }, [LINES]],
    ['/health/activity', { '/health/activities': { data: runs } }, ['chart__bar transform']],
    ['/health/cycle', cycle, ['chart__bar transform', LINES]],
  ];
  for (const [route, answers, want] of areas) {
    for (const visit of ['erster', 'zweiter']) {
      health.setViewStateForTest('vitals', { range: 'month', anchor: '2026-12-07', selectedType: 'weight', sheetType: null, moreExpanded: false });
      await withHealth({ route, width: 1280, answers }, (page) => {
        assert.ok(page.container.querySelector('svg.health-chart'), `Reichweite: ${route} zeichnet ein Diagramm`);
        assert.equal(page.container.querySelectorAll('.health-chart__lines .chart__grid, .health-chart__lines .chart__axis').length, 0, `${route}: Raster und Achse stehen ausserhalb der bewegten Gruppe`);
        const bar = page.container.querySelector('.chart__bar');
        if (bar) assert.deepEqual(['transform-box', 'transform-origin'].map((prop) => sheet('panel.css').value(bar, prop, { env: DESKTOP })), ['fill-box', '50% 100%'], `${route}: der Balken waechst aus seiner Grundlinie`);
        if (route === '/health/cycle') {
          const charts = [...page.container.querySelectorAll('svg.health-chart')];
          assert.equal(charts.filter((svg) => svg.querySelector('.chart__bar')).length, 2, 'Reichweite: Zykluslaenge und Blutungslast');
          assert.equal(charts.filter((svg) => svg.querySelector('.health-chart__lines')).length, 1, 'Reichweite: die Basaltemperatur');
        }
        const moved = new Set(page.doc.animations.map((/** @type {any} */ a) => a.el));
        const parts = [...page.container.querySelectorAll('svg.health-chart .chart__bar, svg.health-chart .health-chart__lines')];
        if (visit === 'erster') assert.ok(parts.length && parts.every((el) => moved.has(el)), `${route}: jede Kurve und jeder Balken JEDES Diagramms zeichnet sich ein`);
        assert.deepEqual([...new Set(drawn(page.doc))].sort(), visit === 'erster' ? [...want].sort() : [], `${route}, ${visit} Besuch`);
      });
    }
  }
});

test('Gesundheit, Laborwerte: der Verlauf eines anderen Werts zeichnet sich nach dem Tipp ein', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-07T10:00:00Z') });
  const result = (/** @type {number} */ id, /** @type {string} */ analyte, /** @type {number} */ value_num) => ({ id, analyte, value_num, unit: 'U/l', flag: 'normal', ref_low: 1, ref_high: 150 });
  const reports = ['2026-10-03', '2026-08-01'].map((report_date, i) => ({ id: 17 - i, report_date, lab_name: 'Praxis', results: [result(40 + i, 'Kalium', 24 + i), result(50 + i, 'Natrium', 90 + i)] }));
  await withHealth({ route: '/health/labs', width: 1280, answers: { '/health/labs': { data: reports } } }, async (page) => {
    for (const name of ['Natrium', 'Kalium']) {
      page.doc.animations.length = 0;
      one(page.container, `[data-lab-trend="${name}"]`).click();
      await settle();
      // Kalium stand schon beim Aufbau da; Natrium kommt erst mit dem Tipp.
      assert.deepEqual(drawn(page.doc), name === 'Natrium' ? ['health-chart__lines clipPath'] : [], name);
    }
  });
});

// --------------------------------------------------------------------------
// Wischen, Filterflaeche, Rundgang, Kuechenleiste
// --------------------------------------------------------------------------

/**
 * Ein waagerechter Wisch nach links auf `surface`, wie der Browser ihn zustellt; er beginnt auf `target`.
 * @param {any} surface @param {any} [target]
 */
async function swipeLeft(surface, target = surface) {
  const fire = (/** @type {string} */ type, /** @type {number | null} */ x) => surface.dispatchEvent({
    type, target, bubbles: true, cancelable: true, preventDefault() {}, touches: x == null ? [] : [{ clientX: x, clientY: 300 }], changedTouches: [],
  });
  fire('touchstart', 300);
  fire('touchmove', 200);
  fire('touchmove', 60);
  fire('touchend', null);
  await settle(60);
}

test('Budget: ein Wisch blaettert den Zeitraum ohne zweite Blende; Reiter ohne Zeitachse und waagerecht scrollende Leisten behalten den Finger', async () => {
  await recorded(async (moves) => {
    await withBudget({ width: 390, entries: [entryRow({ id: 1, date: '2026-10-02' })] }, async (page) => {
      const body = one(page.container, '#budget-body');
      assert.equal(sheet('budget.css').value(body, 'touch-action', { env: PHONE }), 'pan-y pinch-zoom', 'senkrecht scrollt der Browser, waagerecht gehoert dem Wisch');
      const month = () => page.asked.filter((p) => /^\/budget\?month=/.test(p)).at(-1) ?? '';
      const step = async (/** @type {any} */ target) => {
        const before = month();
        moves.length = 0;
        await swipeLeft(body, target);
        await page.quiet();
        return month() !== before;
      };
      assert.equal(await step(body), true, 'der Wisch holt den naechsten Monat');
      assert.deepEqual(lines(moves, isSwap), [], 'er gleitet selbst herein, swapContent blendet nicht noch einmal');
      body.insertAdjacentHTML('beforeend', '<div class="u-scroll-fade"><b></b></div><input><svg class="budget-stats__points"></svg>');
      assert.equal(await step(one(body, '.u-scroll-fade b')), false, 'eine Leiste, die selbst waagerecht scrollt');
      assert.equal(await step(one(body, 'input')), false, 'ein Eingabefeld');
      assert.equal(await step(one(body, '.budget-stats__points')), false, 'die Ablesung im Diagramm');
      const { state } = await import('../public/pages/budget/state.ts');
      state.loadError = new Error('kein Netz');
      assert.equal(await step(body), false, 'ueber einem Ladefehler gibt es nichts zu blaettern');
      state.loadError = null;
      assert.equal(await step(body), true, 'Gegenprobe: ohne Fehler wischt er wieder');
      await page.tap('#budget-tab-loans');
      assert.equal(await step(body), false, 'Kredite haben keinen Zeitraum');
    });
  });
});

test('das Hereingleiten nach dem Wisch steht einmal, im geteilten Blatt: das Budget laedt calendar.css nicht', () => {
  for (const step of ['next', 'prev']) {
    const panel = elementOf(`<div class="period-swipe-in--${step}"></div>`, 'div');
    assert.equal(sheet('layout.css').value(panel, 'animation', { env: PHONE }), 'period-swipe-in 200ms cubic-bezier(0.16, 1, 0.3, 1)', step);
    assert.equal(sheet('calendar.css').value(panel, 'animation', { env: PHONE }), null, `${step}: keine zweite Fassung im Modul-Blatt`);
  }
});

test('Kalender: ein Wisch blaettert ohne zweite Blende, die Agenda wischt nicht', async () => {
  await recorded(async (moves) => {
    await withCalendar({ width: 390 }, async (page) => {
      const body = one(page.container, '#cal-body');
      const cursor = () => String(page.state.cursor);
      const step = async () => {
        const before = cursor();
        moves.length = 0;
        await swipeLeft(body);
        await settle(40);
        return cursor() !== before;
      };
      await page.tap('#cal-view-tab-month');
      await new Promise((resolve) => setTimeout(resolve, 90));
      assert.equal(page.state.view, 'month', 'Vorbedingung: der Monat steht');
      assert.equal(await step(), true, 'der Wisch holt den naechsten Monat');
      assert.deepEqual(lines(moves, isSwap), [], 'er gleitet selbst herein');
      await page.tap('#cal-view-tab-agenda');
      await new Promise((resolve) => setTimeout(resolve, 90));
      assert.equal(page.state.view, 'agenda');
      assert.equal(await step(), false, 'die Agenda ist eine fortlaufende Liste');
    });
  });
});

test('Kalender: das Filterblatt ist das geteilte Popover, verankert am Filterknopf (D2)', async () => {
  // Ein Browser mit Popover-API; ohne sie nimmt der Baustein den Dialog.
  class PopoverElement { static [Symbol.hasInstance](/** @type {unknown} */ x) { return x instanceof FakeElement; } }
  Object.defineProperty(PopoverElement.prototype, 'popover', { value: null });
  await withCalendar({ width: 1280 }, async (page) => {
    const restore = installGlobals({ HTMLElement: PopoverElement });
    try {
      await page.tap('#cal-filters');
      const open = page.doc.querySelectorAll('[data-popover-open]');
      assert.deepEqual(open.map((/** @type {FakeEl} */ el) => el.classList.contains('filter-popover')), [true], 'genau eine Flaeche, und es ist die geteilte');
      assert.equal(one(page.container, '#cal-filters').getAttribute('aria-expanded'), 'true', 'der Knopf des Kalenders ist ihr Anker');
      open[0].hidePopover();
    } finally { restore(); }
  });
});

test('Erststart: der Schritt haelt die Hoehe des hoechsten, gemessen im Baum; die Karte bleibt beim Wechsel dieselbe', async () => {
  const heights = [120, 180, 150];
  let filled = 0;
  /** @type {boolean[]} */
  const inTree = [];
  const page = await withOverviewTour((el) => {
    if (!el.classList.contains('onboarding-step')) return null;
    inTree.push(el.isConnected);
    const height = heights[filled % heights.length];
    filled += 1;
    return { left: 0, top: 0, width: 300, height };
  });
  try {
    const step = one(page.doc, '.onboarding-step');
    assert.deepEqual(inTree.slice(0, 3), [true, true, true], 'gemessen wird im Baum');
    assert.equal(step.style.minBlockSize, '180px', 'der hoechste der drei Schritte');
    assert.equal(sheet('dashboard.css').value(step, 'display', { env: DESKTOP }), 'flex');
    assert.equal(sheet('dashboard.css').value(one(step, '.onboarding-body'), 'flex', { env: DESKTOP }), '1 0 auto', 'der Text nimmt den Rest, Punkte und Knoepfe stehen');
    const cardEl = one(page.doc, '.onboarding-card');
    page.press('onboarding.next');
    assert.ok(one(page.doc, '.onboarding-card') === cardEl && one(page.doc, '.onboarding-step') === step, 'die Karte steht, nur ihr Inhalt wechselt');
    assert.equal(step.style.minBlockSize, '180px');
  } finally {
    page.restore();
  }
});

/** Die Uebersicht mit offenem Rundgang; `rect` misst seine Teile. @param {(el: any) => any} rect */
async function withOverviewTour(rect) {
  const { renderOverview } = await import('./overview-harness/index.js');
  const page = await renderOverview({ user: { id: 1, role: 'admin', display_name: 'Ada', onboarding_pending: true }, rect, local: [] });
  await page.loaded();
  await page.waitForTour();
  return page;
}

test('jede Kuechen-Seite setzt ihre Leiste vor dem ersten await ein', async () => {
  for (const name of ['meals', 'recipes', 'shopping', 'pantry']) {
    const { render } = await import(`../public/pages/${name}/index.ts`);
    const s = stage({ width: 390 });
    /** @type {string[]} */
    const order = [];
    const leave = new AbortController();
    const restore = installGlobals({
      Event: PlainEvent, matchMedia: s.window.matchMedia,
      __apiStub: { get: () => { order.push('Anfrage'); return new Promise(() => {}); } },
      __renderKitchenTabsBar: () => { order.push('Leiste'); },
    });
    setPermissions({ admin: true, modules: { [name]: 'write' }, widgets: {}, capabilities: {} });
    try {
      s.doc.body.insertAdjacentHTML('beforeend', '<main class="app-content" id="main-content"><div></div></main>');
      void render(s.doc.querySelector('#main-content > div'), { user: { id: 1, role: 'admin' }, signal: leave.signal });
      assert.equal(order[0], 'Leiste', `${name}: im selben Zug wie render(), vor jeder Anfrage`);
    } finally {
      leave.abort();
      clearPermissions();
      restore();
      s.restore();
    }
  }
});
