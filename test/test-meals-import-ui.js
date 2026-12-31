/**
 * Test: the meal plan's "Import from Mealie" (#1411)
 * Purpose: the menu entry shows only with an active Mealie connection and the
 *          right to write; it sends the week on screen, says what came in and
 *          what did not, and never draws over a week chosen meanwhile.
 * Run: node --loader ./test/test-browser-loader.mjs --test test/test-meals-import-ui.js
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { withMeals, settle } from './meals-harness.js';

const ENTRY = '[data-action="import-plan"]';
const STATUS = '/recipe-providers/status';
const mealie = (over = {}) => ({ [STATUS]: { data: [{ id: 1, provider: 'mealie', enabled: true, ...over }] } });
const result = (over = {}) => ({ data: [], skipped: { occupied: 0, unsupported: 0, hidden: 0, weekly: 0, empty: 0 }, unlinked: 0, refreshed: true, ...over });
/** @param {{ toasts: unknown[][] }} page */
const lastToast = (page) => page.toasts.at(-1) ?? [];
/** @param {any} page @param {(path: string, body: any) => any} answer */
function answerPost(page, answer) {
  /** @type {any[]} */
  const sent = [];
  /** @type {any} */ (globalThis).__apiStub.post = async (/** @type {string} */ path, /** @type {any} */ body) => { sent.push([path, body]); return answer(path, body); };
  return sent;
}

test('the entry shows only with an active Mealie connection', async () => {
  await withMeals({ answers: mealie() }, ({ container }) => assert.equal(container.querySelector(ENTRY)?.hidden, false));
  for (const answers of [{}, mealie({ enabled: false }), mealie({ provider: 'tandoor' }), { [STATUS]: () => { throw new Error('403'); } }]) {
    await withMeals({ answers }, ({ container }) => assert.equal(container.querySelector(ENTRY)?.hidden, true));
  }
});

test('without the right to write there is no entry, and nobody asks for the connection', async () => {
  await withMeals({ access: 'read', answers: mealie() }, ({ container, asked }) => {
    assert.equal(container.querySelector(ENTRY), null);
    assert.ok(!asked.includes(STATUS));
  });
});

test('it sends the week on screen, loads it again and names what came in and what did not', async () => {
  await withMeals({ answers: mealie() }, async (page) => {
    const sent = answerPost(page, () => result({ data: [{}, {}], skipped: { occupied: 3, unsupported: 1, hidden: 4, weekly: 5, empty: 0 }, unlinked: 1 }));
    const before = page.asked.length;
    await page.tap(ENTRY);
    assert.deepEqual(sent, [['/meals/import-plan', { from: '2026-10-05', to: '2026-10-11' }]]);
    assert.ok(page.asked.slice(before).includes('/meals?week=2026-10-05'));
    const [text, kind] = lastToast(page);
    assert.equal(kind, 'success');
    for (const key of ['randomizeSuccess', 'importPlanOccupied', 'importPlanUnsupported', 'importPlanHidden', 'importPlanWeekly', 'importPlanUnlinked']) assert.match(String(text), new RegExp(key));
  });
});

test('a week Mealie has nothing for says so', async () => {
  await withMeals({ answers: mealie() }, async (page) => {
    answerPost(page, () => result());
    await page.tap(ENTRY);
    assert.match(String(lastToast(page)[0]), /importPlanNone/);
    assert.equal(lastToast(page)[1], 'info');
  });
});

test('a second tap while it runs does nothing, and a failure frees the entry again', async () => {
  await withMeals({ answers: mealie() }, async (page) => {
    /** @type {(err: Error) => void} */
    let fail = () => {};
    const sent = answerPost(page, () => new Promise((_, reject) => { fail = reject; }));
    const entry = await page.tap(ENTRY);
    await page.tap(ENTRY);
    assert.equal(sent.length, 1);
    fail(new Error('down'));
    await settle(20);
    assert.equal(lastToast(page)[1], 'danger');
    assert.equal(entry.disabled, false);
  });
});

test('a week chosen while it runs stays on screen', async () => {
  await withMeals({ answers: mealie() }, async (page) => {
    /** @type {(value: any) => void} */
    let finish = () => {};
    answerPost(page, () => new Promise((resolve) => { finish = resolve; }));
    await page.tap(ENTRY);
    await page.tap('#week-next');
    const before = page.asked.length;
    finish(result({ data: [{}] }));
    await settle(20);
    assert.equal(page.state.currentWeek, '2026-10-12');
    assert.deepEqual(page.asked.slice(before).filter((p) => p.startsWith('/meals')), []);
  });
});

test('recipes the import mirrored are known to the page, so editing the meal keeps its link', async () => {
  const recipes = [{ id: 42, title: 'New in Mealie', source: 'native', ingredients: [] }];
  /** @type {any[]} */
  let known = [];
  await withMeals({ answers: { ...mealie(), '/recipes': () => ({ data: known }) } }, async (page) => {
    answerPost(page, () => { known = recipes; return result({ data: [{}] }); });
    await page.tap(ENTRY);
    assert.deepEqual(page.state.recipes.map((/** @type {any} */ r) => r.id), [42]);
    assert.ok(page.container.querySelector('#recipe-sidebar [data-recipe-id="42"]'));
  });
});

test('recipes that cannot be read again stay as they were', async () => {
  let fail = false;
  await withMeals({ answers: { ...mealie(), '/recipes': () => { if (fail) throw new Error('down'); return { data: [{ id: 7, title: 'Old', source: 'native', ingredients: [] }] }; } } }, async (page) => {
    answerPost(page, () => { fail = true; return result({ data: [{}] }); });
    await page.tap(ENTRY);
    assert.deepEqual(page.state.recipes.map((/** @type {any} */ r) => r.id), [7]);
  });
});

test('the result carries the mark of the module it was started in', async () => {
  await withMeals({ answers: mealie() }, async (page) => {
    answerPost(page, () => result());
    await page.tap(ENTRY);
    assert.ok('scope' in /** @type {object} */ (lastToast(page)[4] ?? {}));
  });
});
