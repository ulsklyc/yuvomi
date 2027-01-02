/**
 * Test: what the meal dialog writes for the reminder (#1702). A POST replaces the
 * row, so saving an unchanged reminder would send a delivered one a second time.
 * Run: npm run test:meal-reminders
 */
import test from 'node:test';
import assert from 'node:assert/strict';

/** @type {unknown[][]} */
const calls = [];
/** What the server has stored once the meal was moved. @type {unknown} */
let onServer = null;
/** @type {any} */ (globalThis).__apiStub = {
  get: async (/** @type {string} */ path) => { calls.push(['get', path]); return { data: onServer }; },
  post: async (/** @type {string} */ path, /** @type {unknown} */ body) => { calls.push(['post', path, body]); return { data: null }; },
  delete: async (/** @type {string} */ path) => { calls.push(['delete', path]); return { data: null }; },
};

const { saveMealReminder } = await import('../public/pages/meals/dialogs/meal-reminder.ts');
const { setDisplayTimeZone } = await import('../public/shared/timezone.ts');

const stored = { id: 1, remind_at: '2026-12-24T08:00:00', note: 'Thaw the beef' };
const form = (over = {}) => ({ enabled: true, remindAt: '2026-12-24T08:00:00', note: 'Thaw the beef', ...over });
/** @param {typeof stored | null} initialReminder @param {any} value */
const save = async (initialReminder, value) => {
  calls.length = 0;
  const has = await saveMealReminder(7, { ...value, stored: initialReminder });
  return { has, calls: calls.map(([method]) => method) };
};

test('an unchanged reminder is not written again', async () => {
  assert.deepEqual(await save(stored, form()), { has: true, calls: [] });
});

test('a changed time or note is written, switching off deletes, nothing stays nothing', async () => {
  assert.deepEqual((await save(stored, form({ remindAt: '2026-12-25T08:00:00' }))).calls, ['post']);
  assert.deepEqual((await save(stored, form({ note: null }))).calls, ['post']);
  assert.deepEqual((await save(null, form())).calls, ['post']);
  assert.deepEqual((await save(stored, form({ enabled: false, remindAt: null }))).calls, ['delete']);
  assert.deepEqual((await save(null, form({ enabled: false, remindAt: null }))).calls, []);
});

// The server moves the reminder with the meal and keeps what was delivered; a
// POST of the same moment would replace that row and send it again.
/** @param {any} value @param {number} days @param {any} server */
const saveMoved = async (value, days, server) => {
  calls.length = 0;
  onServer = server;
  await saveMealReminder(7, /** @type {any} */ (form({ stored, ...value })), days);
  return calls.filter(([method]) => method !== 'get').map(([method, , body]) => [method, /** @type {any} */ (body)?.remind_at]);
};

test('a reminder the server moved along with its meal is not written again', async () => {
  const moved = { ...stored, id: 2, remind_at: '2026-12-21T08:00:00' };
  assert.deepEqual(await saveMoved({ remindAt: '2026-12-21T08:00:00' }, -3, moved), []);
  assert.deepEqual(await saveMoved({ remindAt: '2026-12-22T08:00:00' }, -3, moved), [['post', '2026-12-22T08:00:00']]);
  assert.deepEqual(await saveMoved({ remindAt: '2026-12-21T08:00:00', note: null }, -3, moved), [['post', '2026-12-21T08:00:00']]);
});

// Without a household zone the dialog counts in the zone of the browser, the
// server in its own: here Berlin and UTC, over the change to summer time.
test('a moved reminder is compared with what the server stored, not with a forecast', async () => {
  setDisplayTimeZone('Europe/Berlin');
  try {
    // 09:00 in Berlin on 28 March, and still 09:00 on the 29th.
    const before = { ...stored, remind_at: '2099-03-28T08:00:00' };
    const shown = { stored: before, remindAt: '2099-03-29T07:00:00' };
    assert.deepEqual(await saveMoved(shown, 1, { ...before, id: 2, remind_at: '2099-03-29T08:00:00' }), [['post', '2099-03-29T07:00:00']]);
    assert.deepEqual(await saveMoved(shown, 1, { ...before, id: 2, remind_at: '2099-03-29T07:00:00' }), []);
    // Moved within the past: it may have gone out, and a new row would send it again.
    const old = { ...stored, remind_at: '2021-03-27T08:00:00' };
    const back = { ...old, remind_at: '2021-03-28T08:00:00', pushed_at: '2021-03-27T08:00:05Z' };
    assert.deepEqual(await saveMoved({ stored: old, remindAt: '2021-03-28T07:00:00' }, 1, back), []);
    // Dismissed or removed elsewhere while the dialog was open: it stays that way.
    assert.deepEqual(await saveMoved(shown, 1, null), []);
  } finally {
    setDisplayTimeZone(null);
  }
});

test('a due meal reminder opens the meal, and is silent with the meal plan off', async () => {
  const { TODAY_SHEET_SOURCES } = await import('../public/utils/today-sheet.ts');
  const reminders = /** @type {(typeof TODAY_SHEET_SOURCES)[number]} */ (TODAY_SHEET_SOURCES.find((s) => s.id === 'reminders'));
  // Sunday's sheet for a meal on Monday: the module route would open the week
  // that ends on Sunday, so the row takes the address the reminder brings (#4153).
  const due = { pendingReminders: [{
    id: 3, entity_type: 'meal', entity_id: 16, entity_title: 'Chili',
    target_url: '/meals?open=16&date=2026-10-26',
  }] };
  const ctx = {
    todayKey: '2026-10-25', tomorrowKey: '2026-10-26', nowTime: '09:00', existing: [],
    isAdmin: false, viewer: null, moduleOff: () => false, canSeeWidget: () => true, widgetShown: () => false,
  };
  assert.deepEqual(reminders.collect(due, ctx).map((row) => `${row.title} ${row.route}`), ['Chili /meals?open=16&date=2026-10-26']);
  assert.equal(reminders.collect(due, { ...ctx, moduleOff: (/** @type {string} */ module) => module === 'meals' }).length, 0);
});

// In the night the clocks go back, 02:30 happens twice. The fields show both as
// 02:30 and read back as the later one, so an untouched reminder at the first
// would be stored an hour later (#4153).
test('an untouched reminder in the repeated hour of autumn keeps its moment', async () => {
  const { withMeals, mealRow, settle } = await import('./meals-harness.js');
  /** The browser path: the loader of the suite answers it. @type {string} */
  const I18N = '/i18n.js';
  const { parseTimeInput } = await import(I18N);
  const day = '2026-10-25';
  const meal = mealRow({ id: 16, date: day, meal_type: 'dinner', has_reminder: true });
  /** @type {string[]} */
  const written = [];
  await withMeals({
    meals: [meal], now: '2026-10-20T12:00:00Z',
    answers: { '/reminders': { data: { id: 4, remind_at: '2026-10-25T00:30:00', note: null } } },
  }, async (page) => {
    const { mealsHooks } = await import('../public/pages/meals/state.ts');
    mealsHooks.openMealModal?.({ mode: 'edit', meal, date: day, mealType: 'dinner' });
    const { panel } = page.openDialog();
    await settle(20);
    const time = /** @type {any} */ (panel.querySelector('#meal-reminder-time'));
    assert.equal(parseTimeInput(time.value), '02:30');
    const api = /** @type {any} */ (globalThis).__apiStub;
    api.post = async (/** @type {string} */ _path, /** @type {any} */ body) => { written.push(body?.remind_at); return { data: {} }; };
    /** @type {any} */ (panel.querySelector('#modal-save')).click();
    await settle(20);
  });
  assert.deepEqual(written, [], 'nothing was touched, so nothing is written');
});
