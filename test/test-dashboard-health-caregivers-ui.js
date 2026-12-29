/**
 * Dashboard Health tile, metric tile, Today sheet, tile option and ?person=<id> (#1951).
 *
 * Run: node --loader ./test/test-browser-loader.mjs --test test/test-dashboard-health-caregivers-ui.js
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { markupOf, mountedMarkup } from './lit-markup.js';
import { elementOf, PHONE, sheet } from './css-cascade.js';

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
