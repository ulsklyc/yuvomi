/**
 * Test: own start time and duration of a planned meal (#2676)
 * Purpose: the shared rule (public/shared/meal-time.ts) and every server path
 *          that creates, changes, moves, repeats or replaces a meal.
 * Run: node --test test/test-meals-time.js
 */

process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret';
process.env.DB_PATH = ':memory:';

import test from 'node:test';
import assert from 'node:assert/strict';
import { createContactsMealsApp } from './contacts-meals-app.js';
import { mealTime, compareMealsByTime, setHouseholdMealTimes, MEAL_DEFAULT_TIMES } from '../public/shared/meal-time.ts';

const dbmod = await import('../server/db.js');
const { mealsOverviewSlice } = await import('../server/services/meals-slices.ts');
const { wallMeals } = await import('../server/authorize/rows/household.ts');
const db = dbmod.get();
const U = db.prepare(`INSERT INTO users (username, display_name, password_hash, role) VALUES ('u','U','x','member')`).run().lastInsertRowid;

const app = await createContactsMealsApp({
  mount: ['meals'],
  auth: (req, _res, next) => {
    req.authUserId = U;
    req.authRole = 'member';
    req.session = { userId: U, role: 'member' };
    next();
  },
});
const server = app.listen(0, '127.0.0.1');
const baseUrl = await new Promise((r) => server.on('listening', () => r(`http://127.0.0.1:${server.address().port}`)));
test.after(() => server.close());

/**
 * @param {string} method
 * @param {string} path
 * @param {unknown} [body]
 */
async function call(method, path, body) {
  const res = await fetch(`${baseUrl}/api/v1/meals${path}`, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try { json = await res.json(); } catch { /* 204 */ }
  return { status: res.status, body: json };
}

const create = async (/** @type {Record<string, unknown>} */ fields = {}) => {
  const res = await call('POST', '/', { date: '2026-06-15', meal_type: 'lunch', title: 'Pasta', ...fields });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.data;
};
/** @param {number} id */
const stored = (id) => db.prepare('SELECT start_time, duration_minutes FROM meals WHERE id = ?').get(id);
/** @param {any} row */
const times = (row) => [row.start_time, row.duration_minutes];

test('the rule: without own values the default of the type, with them the own ones', () => {
  assert.deepEqual(mealTime({ meal_type: 'lunch' }), { start: '12:30', startMinute: 750, duration: 30, endMinute: 780, end: '13:00', own: false });
  assert.deepEqual(mealTime({ meal_type: 'lunch', start_time: '14:00', duration_minutes: 45 }), { start: '14:00', startMinute: 840, duration: 45, endMinute: 885, end: '14:45', own: true });
  assert.equal(mealTime({ meal_type: 'breakfast', duration_minutes: 20 }).end, '08:20');
  const late = mealTime({ meal_type: 'dinner', start_time: '23:30', duration_minutes: 60 });
  assert.deepEqual([late.endMinute, late.end], [1470, '00:30'], 'across midnight');
});

test('the rule orders a day by the real time', () => {
  const day = [{ meal_type: 'dinner' }, { meal_type: 'lunch', start_time: '19:00' }, { meal_type: 'snack' }, { meal_type: 'breakfast' }];
  assert.deepEqual([...day].sort(compareMealsByTime).map((m) => m.meal_type), ['breakfast', 'snack', 'dinner', 'lunch']);
});

test('the household times of the slots: a meal without an own start follows them, an own start and an own duration stay', () => {
  try {
    setHouseholdMealTimes({ dinner: '17:30', lunch: 'noon', brunch: '10:00' });
    assert.deepEqual(mealTime({ meal_type: 'dinner' }), { start: '17:30', startMinute: 1050, duration: 30, endMinute: 1080, end: '18:00', own: false });
    assert.equal(mealTime({ meal_type: 'lunch' }).start, '12:30', 'a value that is no time keeps the built-in one');
    assert.equal(mealTime({ meal_type: 'dinner', start_time: '19:00' }).start, '19:00', 'the own start goes first');
    assert.deepEqual([mealTime({ meal_type: 'dinner', duration_minutes: 45 }).start, mealTime({ meal_type: 'dinner', duration_minutes: 45 }).end], ['17:30', '18:15'], 'an own duration on the household start');
    assert.equal(mealTime({ meal_type: 'dinner' }, MEAL_DEFAULT_TIMES).start, '18:30', 'the built-in times on request');
    setHouseholdMealTimes(undefined);
    assert.equal(mealTime({ meal_type: 'dinner' }).start, '17:30', 'no object (field missing, failed request) keeps what was there');
    setHouseholdMealTimes({ dinner: '19:15' });
    assert.equal(mealTime({ meal_type: 'dinner' }).start, '19:15', 'a later change reaches every meal without an own start');
  } finally {
    setHouseholdMealTimes({});
  }
  assert.equal(mealTime({ meal_type: 'dinner' }).start, '18:30');
});

test('POST stores own values; nothing sent stores nothing', async () => {
  assert.deepEqual(times(await create({ start_time: '14:00', duration_minutes: 45 })), ['14:00', 45]);
  assert.deepEqual(times(await create()), [null, null]);
  assert.deepEqual(times(await create({ start_time: '', duration_minutes: null })), [null, null]);
});

test('invalid values are 400 on create, update and apply-plan', async () => {
  const meal = await create();
  for (const bad of [{ start_time: '24:00' }, { start_time: '9:00' }, { start_time: 900 }, { duration_minutes: 0 }, { duration_minutes: 1441 }, { duration_minutes: 1.5 }, { duration_minutes: '45' }]) {
    const label = JSON.stringify(bad);
    assert.equal((await call('POST', '/', { date: '2026-06-15', meal_type: 'lunch', title: 'X', ...bad })).status, 400, `POST ${label}`);
    assert.equal((await call('PUT', `/${meal.id}`, bad)).status, 400, `PUT ${label}`);
    assert.equal((await call('POST', '/apply-plan', { assignments: [{ date: '2026-06-15', meal_type: 'lunch', title: 'X', ...bad }] })).status, 400, `apply-plan ${label}`);
  }
  assert.deepEqual(times(stored(meal.id)), [null, null]);
});

test('PUT without the fields keeps them (old clients, a move to another day or type); null clears', async () => {
  const meal = await create({ start_time: '14:00', duration_minutes: 45 });
  assert.equal((await call('PUT', `/${meal.id}`, { title: 'Reis', notes: null })).status, 200);
  assert.equal((await call('PUT', `/${meal.id}`, { date: '2026-06-16', meal_type: 'dinner' })).status, 200);
  assert.deepEqual(times(stored(meal.id)), ['14:00', 45]);
  await call('PUT', `/${meal.id}`, { start_time: null });
  assert.deepEqual(times(stored(meal.id)), [null, 45]);
  await call('PUT', `/${meal.id}`, { duration_minutes: null });
  assert.deepEqual(times(stored(meal.id)), [null, null]);
});

test('a weekly series hands its time to every meal it creates', async () => {
  const first = await create({ date: '2026-07-06', repeat_weekly: true, start_time: '14:00', duration_minutes: 45 });
  const week = await call('GET', '/?week=2026-07-13');
  const next = week.body.data.find((/** @type {any} */ m) => m.recurrence_template_id === first.recurrence_template_id);
  assert.deepEqual(times(next), ['14:00', 45]);
});

test('an answer names the time of the series next to the one of the meal', async () => {
  const meal = await create({ date: '2026-08-03', repeat_weekly: true, start_time: '19:00', duration_minutes: 60 });
  const single = (await call('PUT', `/${meal.id}`, { start_time: null })).body.data;
  const listed = (await call('GET', '/?week=2026-08-03')).body.data.find((/** @type {any} */ m) => m.id === meal.id);
  for (const row of [single, listed]) {
    assert.deepEqual([...times(row), row.recurrence_start_time, row.recurrence_duration_minutes], [null, 60, '19:00', 60]);
  }
});

test('a series edit without the fields keeps each meal its time; with them all meals and later ones get it', async () => {
  const first = await create({ date: '2026-08-03', repeat_weekly: true });
  const secondWeek = async (/** @type {string} */ day) => (await call('GET', `/?week=${day}`)).body.data
    .find((/** @type {any} */ m) => m.recurrence_template_id === first.recurrence_template_id);
  const second = await secondWeek('2026-08-10');
  await call('PUT', `/${second.id}`, { start_time: '13:15' });
  await call('PUT', `/${first.id}?scope=series`, { title: 'Umbenannt' });
  assert.deepEqual([stored(first.id).start_time, stored(second.id).start_time], [null, '13:15']);

  await call('PUT', `/${first.id}?scope=series`, { start_time: '14:00', duration_minutes: 45 });
  assert.deepEqual(times(stored(second.id)), ['14:00', 45]);
  assert.deepEqual(times(await secondWeek('2026-08-17')), ['14:00', 45]);

  await call('PUT', `/${first.id}?scope=series`, { start_time: null });
  assert.deepEqual(times(stored(second.id)), [null, 45]);
});

test('apply-plan takes a time per assignment; a replaced meal does not hand its time on', async () => {
  await create({ date: '2026-09-07', start_time: '14:00', duration_minutes: 45 });
  const replaced = await call('POST', '/apply-plan', { replace_existing: true, assignments: [{ date: '2026-09-07', meal_type: 'lunch', title: 'Neu' }] });
  assert.deepEqual(times(replaced.body.data[0]), [null, null]);
  const timed = await call('POST', '/apply-plan', { assignments: [{ date: '2026-09-08', meal_type: 'lunch', title: 'Neu', start_time: '14:00', duration_minutes: 45 }] });
  assert.deepEqual(times(timed.body.data[0]), ['14:00', 45]);
});

test('the overview orders the day by the real time, and the wall keeps the time', () => {
  const insert = db.prepare(`INSERT INTO meals (date, meal_type, title, start_time, duration_minutes, created_by) VALUES ('2026-10-01', ?, ?, ?, ?, ?)`);
  insert.run('dinner', 'D', null, null, U);
  insert.run('snack', 'S', null, null, U);
  insert.run('lunch', 'L-late', '14:00', 45, U);
  insert.run('lunch', 'L', null, null, U);
  const { todayMeals } = mealsOverviewSlice(db, /** @type {any} */ ({}), /** @type {any} */ ({ today: '2026-10-01' }));
  assert.deepEqual(todayMeals.map((/** @type {any} */ m) => m.title), ['L', 'L-late', 'S', 'D']);
  const wall = /** @type {any[]} */ (wallMeals(todayMeals, { display: true, household: true }));
  assert.deepEqual(times(wall[1]), ['14:00', 45]);
});

test('the overview orders by the household times of the slots next to an own start time', () => {
  const insert = db.prepare(`INSERT INTO meals (date, meal_type, title, start_time, created_by) VALUES ('2026-10-03', 'dinner', ?, ?, ?)`);
  insert.run('Salat', '18:00', U);
  insert.run('Suppe', null, U);
  const titles = () => mealsOverviewSlice(db, /** @type {any} */ ({}), /** @type {any} */ ({ today: '2026-10-03' })).todayMeals.map((/** @type {any} */ m) => m.title);
  assert.deepEqual(titles(), ['Salat', 'Suppe'], 'the built-in 18:30');
  db.prepare(`INSERT INTO sync_config (key, value) VALUES ('meal_type_times', '{"dinner":"17:30"}')`).run();
  try {
    assert.deepEqual(titles(), ['Suppe', 'Salat'], 'the household time 17:30');
  } finally {
    db.prepare(`DELETE FROM sync_config WHERE key = 'meal_type_times'`).run();
  }
});

test('a day without any own start time keeps the order the answer always had', () => {
  const insert = db.prepare(`INSERT INTO meals (date, meal_type, title, duration_minutes, created_by) VALUES ('2026-10-02', ?, ?, ?, ?)`);
  insert.run('snack', 'S', null, U);
  insert.run('dinner', 'D', 90, U);
  insert.run('breakfast', 'B', null, U);
  const { todayMeals } = mealsOverviewSlice(db, /** @type {any} */ ({}), /** @type {any} */ ({ today: '2026-10-02' }));
  assert.deepEqual(todayMeals.map((/** @type {any} */ m) => m.title), ['B', 'D', 'S']);
});

test('a recipe that goes away (the provider sync removes it) leaves the time of its meals', async () => {
  const recipe = db.prepare(`INSERT INTO recipes (title, created_by) VALUES ('R', ?)`).run(U).lastInsertRowid;
  const meal = await create({ recipe_id: recipe, start_time: '14:00', duration_minutes: 45 });
  db.prepare('DELETE FROM recipes WHERE id = ?').run(recipe);
  assert.deepEqual(times(stored(meal.id)), ['14:00', 45]);
});

test('the database takes no start time that the clock does not have, in a meal or in a series', () => {
  const meal = db.prepare("INSERT INTO meals (date, meal_type, title, start_time, created_by) VALUES ('2026-10-03', 'dinner', 'M', ?, ?)");
  const series = db.prepare("INSERT INTO meal_recurrence_templates (start_date, weekday, meal_type, title, start_time, created_by) VALUES ('2099-10-03', 5, 'dinner', 'T', ?, ?)");
  for (const insert of [meal, series]) {
    for (const time of ['24:00', '29:00']) assert.throws(() => insert.run(time, U), /CHECK constraint failed/, time);
    for (const time of ['23:59', '00:00', null]) assert.equal(insert.run(time, U).changes, 1);
  }
});
