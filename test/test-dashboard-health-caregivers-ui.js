/**
 * Dashboard Health tile, metric tile, Today sheet, tile option and ?person=<id> (#1951).
 *
 * Run: node --loader ./test/test-browser-loader.mjs --test test/test-dashboard-health-caregivers-ui.js
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { markupOf, mountedMarkup } from './lit-markup.js';
import { elementOf, PHONE, sheet } from './css-cascade.js';
import { settle, withHealth } from './health-harness.js';

const store = new Map();
globalThis.sessionStorage = /** @type {Storage} */ ({
  get length() { return store.size; },
  key(i) { return [...store.keys()][i] ?? null; },
  getItem(k) { return store.get(k) ?? null; },
  setItem(k, v) { store.set(k, String(v)); },
  removeItem(k) { store.delete(k); },
  clear() { store.clear(); },
});
const g = /** @type {any} */ (globalThis);

const healthTile = await import('../public/pages/dashboard/tiles/health.ts');
const metricsTile = await import('../public/pages/dashboard/tiles/metrics.ts');
const widgets = await import('../public/pages/dashboard/widgets.ts');
const widgetOptions = await import('../public/pages/dashboard/dialogs/widget-options.ts');
const todaySheet = await import('../public/utils/today-sheet.ts');
const healthPerson = await import('../public/utils/health-person.ts');
const vitals = await import('../public/pages/health/views/vitals.ts');

const MIA = {
  userId: 7,
  displayName: 'Mia',
  openCount: 2,
  nextDose: { name: 'Ibuprofen', time: '09:00' },
};

const LEO = {
  userId: 8,
  displayName: 'Leo',
  openCount: 1,
  nextDose: { name: 'Drops', time: '14:30' },
};

test('Health tile renders cared-for rows under own block with links to /health/meds?person=<id>', () => {
  const html = markupOf(healthTile.renderHealthWidget({
    hasMeds: true,
    dosesTotal: 2,
    dosesTaken: 1,
    dosesSkipped: 0,
    nextDose: { name: 'Vitamin D', time: '20:00' },
    lowStockCount: 0,
    caredFor: [MIA, LEO],
  }, '2x1'));

  assert.match(html, /Vitamin D/);
  assert.match(html, /href="\/health\/meds\?person=7"/);
  assert.match(html, /href="\/health\/meds\?person=8"/);
  assert.match(html, /Mia/);
  assert.match(html, /Ibuprofen/);
  assert.match(html, /Leo/);
  assert.match(html, /Drops/);
});

test('Health tile still renders cared-for rows when caregiver has no own medications', () => {
  const html = markupOf(healthTile.renderHealthWidget({
    hasMeds: false,
    dosesTotal: 0,
    dosesTaken: 0,
    dosesSkipped: 0,
    nextDose: null,
    lowStockCount: 0,
    caredFor: [MIA],
  }, '2x1'));

  assert.doesNotMatch(html, /healthNoMeds/);
  assert.match(html, /href="\/health\/meds\?person=7"/);
  assert.match(html, /Mia/);
  assert.match(html, /Ibuprofen/);
});

test('Health tile "Only mine" option hides cared-for rows', () => {
  const withOwn = markupOf(healthTile.renderHealthWidget({
    hasMeds: true,
    dosesTotal: 2,
    dosesTaken: 1,
    dosesSkipped: 0,
    nextDose: { name: 'Vitamin D', time: '20:00' },
    caredFor: [MIA],
  }, '2x1', { scope: 'mine' }));
  assert.match(withOwn, /Vitamin D/);
  assert.doesNotMatch(withOwn, /person=7/);
  assert.doesNotMatch(withOwn, /Ibuprofen/);

  const withoutOwn = markupOf(healthTile.renderHealthWidget({
    hasMeds: false,
    dosesTotal: 0,
    caredFor: [MIA],
  }, '2x1', { scope: 'mine' }));
  assert.match(withoutOwn, /healthNoMeds/);
  assert.doesNotMatch(withoutOwn, /person=7/);
});

test('Health tile escapes untrusted names safely', () => {
  const html = markupOf(healthTile.renderHealthWidget({
    hasMeds: false,
    dosesTotal: 0,
    caredFor: [{
      userId: 9,
      displayName: '<img src=x onerror=alert(1)>',
      openCount: 1,
      nextDose: { name: '<script>bad()</script>', time: '10:00' },
    }],
  }, '2x1'));
  assert.doesNotMatch(html, /<img/);
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /&lt;img/);
  assert.match(html, /&lt;script&gt;/);
});

test('a long name is cut and never pushes the number of open doses out of the row', () => {
  const caredFor = [{ ...MIA, displayName: 'Maximiliane-Alexandra Schwarzenberger-Hohenfels' }];
  const css = sheet('dashboard.css');
  for (const [block, markup] of /** @type {const} */ ([
    ['health-widget', markupOf(healthTile.renderHealthWidget({ hasMeds: false, caredFor }, '1x1'))],
    ['metric-card', markupOf(metricsTile.renderMetricTiles({ housekeeping: { configured: true, visitsThisMonth: 2, unpaidAmount: 0 }, health: { hasMeds: false, dosesTotal: 0, lowStockCount: 0, caredFor } }, 'EUR'))],
  ])) {
    const value = (/** @type {string} */ part, /** @type {string} */ prop) =>
      css.value(elementOf(markup, `.${block}__care-${part}`), prop, { env: PHONE });
    assert.equal(value('name', 'overflow'), 'hidden', block);
    assert.equal(value('name', 'text-overflow'), 'ellipsis', block);
    assert.equal(value('name', 'max-width'), '55%', block);
    assert.equal(value('count', 'flex-shrink'), '0', block);
  }
});

test('Health metric tile keeps own count separate and links cared-for rows without nested anchors', () => {
  const data = {
    health: {
      hasMeds: true,
      dosesTotal: 3,
      dosesTaken: 1,
      dosesSkipped: 0,
      lowStockCount: 0,
      nextDose: { name: 'Vitamin D', time: '20:00' },
      caredFor: [MIA],
    },
    housekeeping: { configured: true, visitsThisMonth: 2, unpaidAmount: 0 },
  };
  const html = markupOf(metricsTile.renderMetricTiles(data, 'EUR', new Set(), new Set(), '2x1'));
  assert.match(html, /dashboard\.metricDoses/, 'own count rendered');
  assert.match(html, /href="\/health\/meds\?person=7"/);
  assert.match(html, /Mia/);
  assert.match(html, /Ibuprofen/);
  // No nested <a> tags inside another <a> tag.
  const nestedAnchor = /<a\b[^>]*>(?:(?!<\/a>).)*<a\b/s;
  assert.doesNotMatch(html, nestedAnchor, 'metric tile must not nest <a> inside <a>');

  const mineOnly = markupOf(metricsTile.renderMetricTiles(data, 'EUR', new Set(), new Set(), '2x1', { scope: 'mine' }));
  assert.doesNotMatch(mineOnly, /person=7/);
  assert.doesNotMatch(mineOnly, /Mia/);
});

test('Health metric tile renders when caregiver has no own medications and has cared-for open doses', () => {
  const data = {
    health: {
      hasMeds: false,
      dosesTotal: 0,
      dosesTaken: 0,
      dosesSkipped: 0,
      lowStockCount: 0,
      nextDose: null,
      caredFor: [MIA],
    },
    housekeeping: { configured: true, visitsThisMonth: 2, unpaidAmount: 0 },
  };
  const tiles = metricsTile.selectMetricTiles(data, 'EUR', new Set(), new Set());
  assert.ok(tiles.some((tile) => tile.id === 'health'), 'health metric tile is selected for caregiver without own meds');

  const mineOnly = metricsTile.selectMetricTiles(data, 'EUR', new Set(), new Set(), { scope: 'mine' });
  assert.equal(mineOnly.length, 0, 'with Only mine and no own meds, health metric tile drops out (<2 tiles -> [])');
});

test('Health widget declares options and openWidgetOptions offers Only mine like calendar scope', async () => {
  assert.equal(widgets.widgetHasOptions('health'), true);

  /**
   * @param {Record<string, unknown>} current
   * @param {string} chosenScope
   */
  async function runDialog(current, chosenScope) {
    const prevOpen = g.__openModal;
    const prevClose = g.__closeModal;
    let content = '';
    /** @type {((event: { preventDefault: () => void }) => void) | null} */
    let submit = null;
    g.__openModal = (/** @type {any} */ config) => {
      content = mountedMarkup(config);
      config.onSave({
        querySelector(/** @type {string} */ sel) {
          if (sel === '[data-action="cancel"]') return { addEventListener() {} };
          if (sel === '#widget-options-form') return { addEventListener(/** @type {string} */ _e, /** @type {(event: { preventDefault: () => void }) => void} */ fn) { submit = fn; } };
          if (sel === 'input[name="health-scope"]:checked') return { value: chosenScope };
          return null;
        },
        querySelectorAll: () => [],
      });
    };
    g.__closeModal = () => true;
    try {
      const pending = widgetOptions.openWidgetOptions('health', current);
      await Promise.resolve();
      await Promise.resolve();
      assert.equal(typeof submit, 'function');
      /** @type {(event: { preventDefault: () => void }) => void} */ (/** @type {unknown} */ (submit))({ preventDefault() {} });
      return { content, saved: await pending };
    } finally {
      g.__openModal = prevOpen;
      g.__closeModal = prevClose;
    }
  }

  const allRun = await runDialog({}, 'all');
  assert.match(allRun.content, /name="health-scope"/);
  assert.match(allRun.content, /dashboard\.optionHealthMine/);
  assert.deepEqual(allRun.saved, {});

  const mineRun = await runDialog({}, 'mine');
  assert.deepEqual(mineRun.saved, { scope: 'mine' });
});

test('Today sheet doses source adds one row per cared-for person with open doses', () => {
  const source = todaySheet.TODAY_SHEET_SOURCES.find((s) => s.id === 'doses');
  assert.ok(source);

  const data = {
    users: [{ id: 7, display_name: 'Mia', avatar_color: '#FF0066', avatar_data: null }],
    health: {
      hasMeds: true,
      dosesTotal: 1,
      dosesTaken: 1,
      dosesSkipped: 0,
      nextDose: null,
      caredFor: [MIA, LEO],
    },
  };

  // Only the fields the doses source reads.
  const noon = /** @type {any} */ ({ nowTime: '12:00' });
  const mine = /** @type {any} */ ({ nowTime: '12:00', healthScope: 'mine' });

  const rows = source.collect(data, noon);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].route, '/health/meds?person=7');
  assert.equal(rows[0].who?.display_name, 'Mia');
  assert.match(rows[0].sub, /Mia/);
  assert.equal(rows[0].open, true);
  assert.equal(rows[1].route, '/health/meds?person=8');
  assert.equal(rows[1].who?.display_name, 'Leo');
  assert.equal(source.settled?.(data, noon), false, 'open cared-for dose prevents settled state');

  const mineRows = source.collect(data, mine);
  assert.deepEqual(mineRows, []);
  assert.equal(source.settled?.(data, mine), true);
});

test('readHealthPersonParam and loadHealthMembers select valid ?person=<id> and ignore invalid/unauthorized ids', async () => {
  assert.equal(typeof healthPerson.readHealthPersonParam, 'function');
  assert.equal(healthPerson.readHealthPersonParam('?person=7'), 7);
  assert.equal(healthPerson.readHealthPersonParam('?foo=1&person=42'), 42);
  assert.equal(healthPerson.readHealthPersonParam('?person=0'), null);
  assert.equal(healthPerson.readHealthPersonParam('?person=-3'), null);
  assert.equal(healthPerson.readHealthPersonParam('?person=abc'), null);
  assert.equal(healthPerson.readHealthPersonParam('?person=7abc'), null);
  assert.equal(healthPerson.readHealthPersonParam(''), null);

  const prevStub = g.__apiStub;
  g.__apiStub = {
    get: async () => ({ data: [{ id: 1, display_name: 'Parent' }, { id: 7, display_name: 'Mia' }] }),
  };
  try {
    healthPerson.writeHealthPerson(1, 1);
    const validView = { members: [], personId: null, meId: 1 };
    await vitals.loadHealthMembers(validView, { id: 1, display_name: 'Parent' }, { search: '?person=7' });
    assert.equal(validView.personId, 7);

    healthPerson.writeHealthPerson(1, 1);
    const invalidView = { members: [], personId: null, meId: 1 };
    await vitals.loadHealthMembers(invalidView, { id: 1, display_name: 'Parent' }, { search: '?person=999' });
    assert.equal(invalidView.personId, 1, 'unknown/unauthorized id must be ignored');

    healthPerson.writeHealthPerson(1, 1);
    const badFormatView = { members: [], personId: null, meId: 1 };
    await vitals.loadHealthMembers(badFormatView, { id: 1, display_name: 'Parent' }, { search: '?person=7abc' });
    assert.equal(badFormatView.personId, 1);
  } finally {
    g.__apiStub = prevStub;
  }
});

/* The address and the person on screen (#1951): `/health/meds?person=7` never shows person 8. */

const PEOPLE = [{ id: 1, display_name: 'Ada' }, { id: 7, display_name: 'Mia' }, { id: 8, display_name: 'Leo' }];
const medOf = (/** @type {number} */ id) => ({ id: id * 10, user_id: id, name: `Med of ${id}`, active: 1, schedules: [], logs: [] });
/** @param {string} path */
const personAsked = (path) => Number(new URLSearchParams(path.split('?')[1]).get('user_id') ?? 1);
const HEALTH_ANSWERS = {
  '/family/members': { data: PEOPLE },
  '/health/medications': (/** @type {string} */ path) => ({ data: [medOf(personAsked(path))] }),
};

/**
 * The health page at `route`. `go` moves the address like the browser does on back and forward: the
 * page hears it, then the router asks the list and detail part.
 * @param {{ route: string, width?: number, answers?: Record<string, unknown> }} options
 * @param {(page: any) => Promise<void>} fn
 */
async function withPerson({ route, width = 1440, answers = {} }, fn) {
  const { handleMasterDetailPopstate } = await import('../public/utils/master-detail.ts');
  const health = await import('../public/pages/health/index.ts');
  const { meds } = await import('../public/pages/health/views/meds-model.ts');
  Object.assign(meds, { members: [], personId: null });
  // The detail column is not there below the split, as in layout.css.
  const computed = (/** @type {any} */ el) => (el?.classList?.contains?.('split-view__detail') ? { display: width >= 1000 ? 'flex' : 'none' } : {});
  await withHealth({ route, width, computed, answers: { ...HEALTH_ANSWERS, ...answers } }, async (page) => {
    const root = () => /** @type {any} */ (page.container.querySelector('[data-meds-root]'));
    const go = async (/** @type {string} */ url, wait = 40) => {
      history.replaceState({ path: url }, '', url);
      /** @type {any} */ (page.stage.window).dispatchEvent({ type: 'popstate' });
      assert.equal(handleMasterDetailPopstate(), true, 'the page stays');
      await settle(wait);
    };
    await fn({
      ...page, go, health,
      shown: () => ({ person: meds.personId, meds: /Med of \d/.exec(root().textContent)?.[0] }),
    });
  });
}
const showsMeds = (/** @type {number} */ id) => ({ person: id, meds: `Med of ${id}` });

for (const width of [1440, 390]) {
  test(`going back to ?person=7 shows person 7 again (${width}px)`, async () => {
    await withPerson({ route: '/health/meds?person=7', width }, async ({ go, shown }) => {
      assert.deepEqual(shown(), showsMeds(7));
      await go('/health/vitals');
      healthPerson.writeHealthPerson(1, 8);
      await go('/health/meds');
      assert.deepEqual(shown(), showsMeds(8));
      await go('/health/vitals');
      await go('/health/meds?person=7');
      assert.deepEqual(shown(), showsMeds(7));
      assert.equal(healthPerson.readHealthPerson(1), 7, 'the choice for the other areas follows');
    });
  });

  test(`two entries of one area that differ only in the person (${width}px)`, async () => {
    await withPerson({ route: '/health/meds?person=7', width }, async ({ go, shown }) => {
      await go('/health/meds?person=8');
      assert.deepEqual(shown(), showsMeds(8));
      await go('/health/meds?person=1');
      assert.deepEqual(shown(), showsMeds(1));
    });
  });

  test(`a link to ?person=7 while the medications of another person stand (${width}px)`, async () => {
    await withPerson({ route: '/health/meds', width }, async ({ health, shown }) => {
      assert.deepEqual(shown(), showsMeds(1));
      history.pushState({}, '', '/health/meds?person=7');
      assert.equal(await health.update({ path: '/health/meds' }), true);
      await settle(40);
      assert.deepEqual(shown(), showsMeds(7));
    });
  });
}

test('an address without a person keeps the person of the session, and an unknown one changes nothing', async () => {
  await withPerson({ route: '/health/meds?person=7' }, async ({ go, shown }) => {
    await go('/health/meds');
    assert.deepEqual(shown(), showsMeds(7));
    await go('/health/meds?person=999');
    assert.deepEqual(shown(), showsMeds(7));
  });
});

test('a slow answer for the person before never stands under the new one', async () => {
  /** @type {(value: unknown) => void} */
  let late = () => {};
  const slow = new Promise((resolve) => { late = resolve; });
  await withPerson({
    route: '/health/meds?person=7',
    answers: { '/health/medications': (/** @type {string} */ path) => {
      const id = personAsked(path);
      return id === 8 ? slow.then(() => ({ data: [medOf(8)] })) : { data: [medOf(id)] };
    } },
  }, async ({ go, shown }) => {
    await go('/health/meds?person=8');
    await go('/health/meds?person=7');
    assert.deepEqual(shown(), showsMeds(7));
    late(null);
    await settle(40);
    assert.deepEqual(shown(), showsMeds(7));
  });
});

/**
 * The overview at `route`, drawn afresh with no choice stored. `denied` takes the storage away.
 * @param {string} route
 * @param {{ denied?: boolean }} [options]
 */
async function overviewAt(route, { denied = false } = {}) {
  const { overview } = await import('../public/pages/health/views/overview-model.ts');
  Object.assign(overview, { members: [], personId: null });
  /** @type {any} */
  let shown;
  let storage = /** @type {any} */ (null);
  /** @type {Function} */
  let setItem = () => {};
  try {
    await withHealth({ route, answers: {
      ...HEALTH_ANSWERS,
      '/family/members': () => {
        // Asked before the address is taken over, so the choice cannot be written down.
        if (denied && !storage) {
          storage = globalThis.sessionStorage;
          setItem = storage.setItem;
          storage.setItem = () => { throw new Error('storage denied'); };
        }
        return { data: PEOPLE };
      },
    } }, async () => {
      shown = { person: overview.personId, meds: overview.meds.map((/** @type {any} */ m) => m.name) };
    });
  } finally {
    if (storage) storage.setItem = setItem;
  }
  return shown;
}

test('the overview at ?person=7 shows the medications of person 7, not the own ones under that name', async () => {
  assert.deepEqual(await overviewAt('/health?person=7'), { person: 7, meds: ['Med of 7'] });
  assert.deepEqual(await overviewAt('/health?person=999'), { person: 1, meds: ['Med of 1'] });
  assert.deepEqual(await overviewAt('/health'), { person: 1, meds: ['Med of 1'] });
});

test('without session storage the person of the address is still the one shown', async () => {
  assert.deepEqual(await overviewAt('/health?person=7', { denied: true }), { person: 7, meds: ['Med of 7'] });

  const prevStub = g.__apiStub;
  const prevStorage = globalThis.sessionStorage;
  const deny = () => { throw new Error('storage denied'); };
  g.__apiStub = { get: async () => ({ data: PEOPLE }) };
  globalThis.sessionStorage = /** @type {any} */ ({ getItem: deny, setItem: deny, removeItem: deny });
  try {
    const view = /** @type {any} */ ({ members: [], personId: null, meId: 1 });
    await vitals.loadHealthMembers(view, { id: 1 }, { search: '?person=7' });
    assert.equal(view.personId, 7);
    // Back to an entry that names person 8 in an area that stands.
    view.loaded = true;
    const prevLocation = globalThis.location;
    g.location = { search: '?person=8' };
    try {
      vitals.adoptSessionPerson(view);
    } finally {
      g.location = prevLocation;
    }
    assert.equal(view.loaded, false, 'the area loads again for person 8');
  } finally {
    globalThis.sessionStorage = prevStorage;
    g.__apiStub = prevStub;
  }
});

/** The areas whose rows name a person: the request, the state and the list in it. */
const AREAS = [
  { id: 'overview', path: '/health/medications', rows: 'meds', row: { name: 'Med', active: 1, schedules: [], logs: [] } },
  { id: 'activity', path: '/health/activities', rows: 'rows', row: { activity_type: 'run', date: '2026-01-05', duration_minutes: 5 } },
  { id: 'nutrition', path: '/health/nutrition/entries', rows: 'entries', row: {} },
  { id: 'prevention', path: '/health/prevention/records', rows: 'records', row: {} },
  { id: 'cycle', path: '/health/cycle/logs', rows: 'logs', row: { date: '2026-01-05' } },
];

/**
 * One area at `?person=7`, then back or forward to `?person=8`, with `late(path)` held until then.
 * @param {typeof AREAS[number]} area
 * @param {{ late: (path: string) => boolean }} options
 */
async function overtaken({ id, path, rows, row }, { late }) {
  const view = /** @type {any} */ (await import(`../public/pages/health/views/${id}-model.ts`))[id];
  Object.assign(view, { members: [], personId: null });
  const route = id === 'overview' ? '/health' : `/health/${id}`;
  /** @type {(value?: unknown) => void} */
  let release = () => {};
  const held = new Promise((resolve) => { release = resolve; });
  const answer = (/** @type {(path: string) => unknown} */ body) => (/** @type {string} */ asked) =>
    (late(asked) ? held.then(() => body(asked)) : body(asked));
  let first = true;
  /** @type {any[]} */
  const seen = [];
  await withHealth({ route: `${route}?person=7`, answers: {
    '/family/members': () => {
      const slow = first && late('/family/members');
      first = false;
      return slow ? held.then(() => ({ data: PEOPLE })) : { data: PEOPLE };
    },
    [path]: answer((asked) => ({ data: [{ id: personAsked(asked) * 10, user_id: personAsked(asked), ...row }] })),
  } }, async (page) => {
    const url = `${route}?person=8`;
    history.replaceState({ path: url }, '', url);
    /** @type {any} */ (page.stage.window).dispatchEvent({ type: 'popstate' });
    await settle(40);
    const now = () => ({ person: view.personId, rows: view[rows].map((/** @type {any} */ r) => r.user_id) });
    seen.push(now());
    release();
    await settle(40);
    seen.push(now(), healthPerson.readHealthPerson(1));
  });
  return seen;
}

for (const area of AREAS) {
  test(`${area.id}: a slow answer for the person before never stands under the new one (#4145)`, async () => {
    const eight = { person: 8, rows: [8] };
    assert.deepEqual(await overtaken(area, { late: (path) => personAsked(path) === 7 && path !== '/family/members' }), [eight, eight, 8]);
  });

  test(`${area.id}: back and forward while the member list loads follow the address (#4145)`, async () => {
    const eight = { person: 8, rows: [8] };
    assert.deepEqual(await overtaken(area, { late: (path) => path === '/family/members' }), [eight, eight, 8]);
  });
}

for (const { id, path, rows, row } of AREAS) {
  test(`${id}: switching from 7 to 8 and back while both answers are out ends with person 7 (#4145)`, async () => {
    const view = /** @type {any} */ (await import(`../public/pages/health/views/${id}-model.ts`))[id];
    Object.assign(view, { members: [], personId: null });
    let hold = false;
    /** @type {{ person: number, release: () => void }[]} */
    const out = [];
    await withHealth({ route: `${id === 'overview' ? '/health' : `/health/${id}`}?person=7`, answers: {
      '/family/members': { data: PEOPLE },
      [path]: (/** @type {string} */ asked) => {
        const person = personAsked(asked);
        const body = { data: [{ id: person * 10, user_id: person, ...row }] };
        return hold ? new Promise((resolve) => { out.push({ person, release: () => resolve(body) }); }) : body;
      },
    } }, async (page) => {
      const choose = async (/** @type {number} */ person) => {
        const item = /** @type {any} */ (page.doc.querySelector(`#health-person-menu-${id} [data-person-id="${person}"]`));
        assert.ok(item, `the switcher offers person ${person}`);
        item.dispatchEvent({ type: 'click', bubbles: true });
        await settle(40);
      };
      hold = true;
      await choose(8);
      await choose(7);
      assert.deepEqual(out.map((o) => o.person), [8, 7], 'both answers are out');
      // The newer answer first, then the one for person 8.
      for (const { release } of [...out].reverse()) { release(); await settle(40); }
      assert.deepEqual({ person: view.personId, rows: view[rows].map((/** @type {any} */ r) => r.user_id) }, { person: 7, rows: [7] });
      assert.equal(view.loaded, true);
      assert.equal(page.doc.querySelectorAll('.health-person-switcher__trigger').length, 1);
      assert.match(page.doc.querySelector('.health-person-switcher__trigger')?.textContent ?? '', /Mia/);
      assert.equal(view.root.querySelector('[role="status"] .sr-only'), null, 'no loading picture is left');
    });
  });
}

test('a list that arrives late takes neither an old address nor an old choice over the newer one (#4145)', async () => {
  const prevStub = g.__apiStub;
  const prevLocation = globalThis.location;
  /** @type {(value: unknown) => void} */
  let release = () => {};
  g.__apiStub = { get: () => new Promise((resolve) => { release = resolve; }) };
  /** @param {string} search @param {() => void} meanwhile */
  const late = async (search, meanwhile) => {
    healthPerson.writeHealthPerson(1, 1);
    g.location = { search };
    const view = /** @type {any} */ ({ members: [], personId: null, meId: 1 });
    const loading = vitals.loadHealthMembers(view, { id: 1 });
    meanwhile();
    release({ data: PEOPLE });
    await loading;
    return view.personId;
  };
  try {
    assert.equal(await late('?person=7', () => { g.location = { search: '?person=8' }; }), 8);
    assert.equal(await late('?person=7', () => { g.location = { search: '' }; }), 7, 'the link still counts after a step to an address without a person');
    assert.equal(await late('?person=7', () => { g.location = { search: '' }; healthPerson.writeHealthPerson(1, 8); }), 8, 'a choice made meanwhile is newer than the link');
  } finally {
    g.location = prevLocation;
    g.__apiStub = prevStub;
    healthPerson.writeHealthPerson(1, 1);
  }
});

test('choosing a person in the fasting area takes the old one out of the address (#4145)', async () => {
  await withHealth({ route: '/health/fasting?person=7&x=1', capabilities: { health_use_fasting: 'allow' }, answers: {
    '/family/members': { data: PEOPLE },
    '/health/fasting/state': { data: { settings: null, active: null, history: [], canWrite: true } },
  } }, async (page) => {
    const item = /** @type {any} */ (page.doc.querySelector('#health-person-menu-fasting [data-person-id="8"]'));
    assert.ok(item, 'the switcher stands');
    item.dispatchEvent({ type: 'click', bubbles: true });
    await settle(40);
    assert.equal(healthPerson.readHealthPerson(1), 8);
    assert.equal(location.search, '?x=1');
  });
});

test('the height of the figures counts the care rows of the tallest card in each row (#1951)', () => {
  const figures = { pinnedNotes: [{ id: 1, pinned: 1, title: 'Note' }], housekeeping: { configured: true, visitsThisMonth: 2, unpaidAmount: 0 } };
  const spans = (/** @type {Record<string, unknown>} */ health) => {
    const html = markupOf(metricsTile.renderMetricTiles(/** @type {any} */ ({ ...figures, health }), 'EUR'));
    return Number(/data-span-rows="(\d+)"/.exec(html)?.[1]);
  };
  const own = { hasMeds: true, dosesTotal: 2, dosesTaken: 0, lowStockCount: 0 };
  const plain = spans(own);
  assert.equal(plain, 30, 'without care rows as before');
  assert.equal(spans({ ...own, caredFor: [MIA] }), Math.ceil((119 + 8 + 44) / 4));
  assert.equal(spans({ ...own, caredFor: [MIA, LEO] }), Math.ceil((119 + 8 + 2 * 44 + 8) / 4));
});
