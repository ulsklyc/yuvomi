/**
 * Test: own start time and duration of a planned meal in the planner (#2676)
 * Purpose: what the meal dialog shows, what it sends and what the read view says.
 *          The server side and the shared rule stand in test-meals-time.js, the
 *          overview in test-dashboard-today.js.
 * Run: node --loader ./test/test-browser-loader.mjs --test test/test-meals-time-ui.js
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { withMeals, mealRow, settle } from './meals-harness.js';
import { markupOf } from './lit-markup.js';

const MONDAY = '2026-10-05';
/** @typedef {{ field: (selector: string) => any, type: (key: string) => void }} Dialog */
const plain = mealRow({ id: 1, date: MONDAY, start_time: null, duration_minutes: null });
const own = mealRow({ id: 2, date: MONDAY, start_time: '14:00', duration_minutes: 45 });
const series = mealRow({ ...own, recurrence_template_id: 4, recurrence_start_time: '14:00', recurrence_duration_minutes: 45 });

/** Opens the dialog, runs `act`, saves and returns the body of the meal request. */
async function saved(/** @type {any} */ meal, /** @type {(dialog: Dialog) => void} */ act = () => {}) {
  /** @type {any} */
  let body;
  await withMeals({ meals: meal ? [meal] : [] }, async (page) => {
    const { mealsHooks } = await import('../public/pages/meals/state.ts');
    mealsHooks.openMealModal?.(meal
      ? { mode: 'edit', meal: /** @type {any} */ (meal), date: MONDAY, mealType: 'lunch' }
      : { mode: 'create', date: MONDAY, mealType: 'lunch' });
    const { panel } = page.openDialog();
    const api = /** @type {any} */ (globalThis).__apiStub;
    for (const method of ['post', 'put']) api[method] = async (/** @type {string} */ _path, /** @type {any} */ sent) => { body ??= sent; return { data: { ...plain, id: 9 } }; };
    const field = (/** @type {string} */ id) => /** @type {any} */ (panel.querySelector(id));
    if (!meal) field('#modal-title').value = 'Suppe';
    act({ field, type: (/** @type {string} */ key) => /** @type {any} */ (panel.querySelector(`[data-meal-type="${key}"]`)).click() });
    field('#modal-save').click();
    await settle(20);
  });
  return body;
}

const fields = (/** @type {Dialog} */ { field }) => [field('#modal-start-time').value, field('#modal-duration').value];

test('the dialog shows the default of the type, and saving it untouched stores nothing', async () => {
  /** @type {string[]} */
  let shown = [];
  const body = await saved(null, (dialog) => { shown = fields(dialog); });
  assert.match(shown[0], /12:30/);
  assert.equal(shown[1], '30');
  assert.deepEqual([body.title, body.start_time, body.duration_minutes], ['Suppe', null, null]);
});

test('changing the meal type moves an untouched time along', async () => {
  /** @type {string[]} */
  let shown = [];
  const body = await saved(null, (dialog) => { dialog.type('dinner'); shown = fields(dialog); });
  assert.match(shown[0], /(18|6):30/);
  assert.equal(body.start_time, null);
});

test('changing the meal type never overwrites a time the person set', async () => {
  /** @type {string[]} */
  let shown = [];
  const body = await saved(null, (dialog) => {
    dialog.field('#modal-start-time').value = '14:00';
    dialog.field('#modal-duration').value = '45';
    dialog.type('dinner');
    dialog.type('breakfast');
    shown = fields(dialog);
  });
  assert.deepEqual(shown, ['14:00', '45']);
  assert.deepEqual([body.start_time, body.duration_minutes], ['14:00', 45]);
});

test('an own time is shown, stays over a type change, and clearing it takes it away', async () => {
  /** @type {string[]} */
  let shown = [];
  const kept = await saved(own, (dialog) => { dialog.type('dinner'); shown = fields(dialog); });
  assert.deepEqual(shown, ['14:00', '45']);
  assert.deepEqual([kept.start_time, kept.duration_minutes], ['14:00', 45]);
  const cleared = await saved(own, ({ field }) => { field('#modal-start-time').value = ''; field('#modal-duration').value = ''; });
  assert.deepEqual([cleared.start_time, cleared.duration_minutes], [null, null]);
});

test('an invalid time or duration is not sent', async () => {
  assert.equal(await saved(plain, (/** @type {Dialog} */ { field }) => { field('#modal-start-time').value = '25:00'; }), undefined);
  for (const bad of ['0', '1441', '1.5']) {
    assert.equal(await saved(plain, (/** @type {Dialog} */ { field }) => { field('#modal-duration').value = bad; }), undefined, bad);
  }
});

const wholeSeries = (/** @type {Dialog['field']} */ field) => {
  field('#modal-edit-scope').value = 'series';
  field('#modal-edit-scope').dispatchEvent(new Event('change', { bubbles: true }));
};

test('"whole series" shows and compares the time of the series, not the one of this meal', async () => {
  // This week has its own time, the series has none.
  const week = mealRow({ ...series, recurrence_start_time: null, recurrence_duration_minutes: null });
  /** @type {string[]} */
  let shown = [];
  const untouched = await saved(week, (dialog) => { wholeSeries(dialog.field); shown = fields(dialog); });
  assert.match(shown[0], /12:30/);
  assert.equal(shown[1], '30');
  assert.ok(!('start_time' in untouched) && !('duration_minutes' in untouched), JSON.stringify(untouched));
  const set = await saved(week, (dialog) => { wholeSeries(dialog.field); dialog.field('#modal-start-time').value = '14:00'; });
  assert.equal(set.start_time, '14:00', 'the time of this week, chosen for the series');
  const before = await saved(week, (dialog) => { dialog.field('#modal-start-time').value = '15:00'; wholeSeries(dialog.field); });
  assert.equal(before.start_time, '15:00', 'an entered time survives the change of scope');

  // The series has a time, this week was cleared.
  const cleared = mealRow({ ...plain, recurrence_template_id: 4, recurrence_start_time: '19:00', recurrence_duration_minutes: 60 });
  const reset = await saved(cleared, (dialog) => {
    wholeSeries(dialog.field);
    shown = fields(dialog);
    dialog.field('#modal-start-time').value = '';
  });
  assert.deepEqual(shown, ['19:00', '60']);
  assert.equal(reset.start_time, null);
  assert.ok(!('duration_minutes' in reset));
});

test('a series edit carries the time only when it was changed', async () => {
  const series_ = (/** @type {Dialog} */ { field }) => wholeSeries(field);
  const untouched = await saved(series, series_);
  assert.ok(untouched && !('start_time' in untouched) && !('duration_minutes' in untouched), JSON.stringify(untouched));
  const changed = await saved(series, (dialog) => { series_(dialog); dialog.field('#modal-start-time').value = '15:00'; });
  assert.equal(changed.start_time, '15:00');
  assert.ok(!('duration_minutes' in changed));
});

test('the read view names start and duration of an own time only', async () => {
  await withMeals({}, async () => {
    const { mealRead } = await import('../public/pages/meals/dialogs/meal-read.ts');
    const html = markupOf(mealRead(/** @type {any} */ (own)));
    assert.match(html, /meals\.startTimeLabel/);
    assert.match(html, /14:00|2:00/);
    assert.match(html, /45\s*min/i);
    assert.doesNotMatch(markupOf(mealRead(/** @type {any} */ (plain))), /meals\.startTimeLabel|meals\.durationReadLabel/);
  });
});
