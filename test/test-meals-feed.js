/**
 * Test: the meal plan as a read-only calendar feed (#1759)
 * Purpose: `/feed/meals/:token.ics` is generated from the plan on every fetch,
 *          and `/api/v1/meals/feed` issues, rotates and revokes the personal
 *          token. Measured over the REAL server (test/server-ready.js): the
 *          meals are planned through `/api/v1/meals`, the feed is read the way
 *          a calendar app reads it. The module permission, the display and the
 *          split guest of this feed are held by test:denied-module-feeds, the
 *          deactivated account by test:user-deactivation.
 * Run: npm run test:meals-feed
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { join } from 'node:path';

import { startTestServer } from './server-ready.js';
import { tempDir } from './tmp-dir.js';

const { baseUrl: BASE } = await startTestServer({
  name: 'meals-feed',
  // TRUST_PROXY=1: the feed limiter counts per address, each request gets its own.
  env: { SESSION_SECRET: 'test-meals-feed-secret-32-chars-min!', TRUST_PROXY: '1' },
});
const dbmod = await import('../server/db.js');
const db = dbmod.get();
const { MIGRATIONS } = dbmod;
const migrate = /** @type {any} */ (dbmod.migrate);
const Database = /** @type {any} */ (db.constructor);
const { buildMealsFeed } = await import('../server/services/meals-ics.js');
const { mealWeekday } = await import('../server/services/meal-recurrence.js');
const { todayKey, shiftDateKey } = await import('../server/utils/timezone.js');

// --------------------------------------------------------------------------
// Tools
// --------------------------------------------------------------------------

/** @param {string} key @param {string} value */
function setConfig(key, value) {
  db.prepare(`
    INSERT INTO sync_config (key, value) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `).run(key, value);
}
// "Today" of the household is the UTC date, so the offsets below are exact.
setConfig('household_timezone', 'UTC');
setConfig('language', 'en');

/** @param {number} offsetDays */
function dateKey(offsetDays) {
  return shiftDateKey(todayKey(db), offsetDays);
}
const compact = (/** @type {string} */ key) => key.replaceAll('-', '');

const userId = Number(db.prepare(`
  INSERT INTO users (username, display_name, password_hash, role) VALUES ('mealfeed', 'Anna', 'x', 'member') RETURNING id
`).get().id);
const API_TOKEN = 'yuvomi_meals_feed_member_token_0001';
db.prepare("INSERT INTO api_tokens (name, token_hash, token_prefix, created_by) VALUES ('t', ?, 'yuvomi_mf', ?)")
  .run(crypto.createHash('sha256').update(API_TOKEN).digest('hex'), userId);

let requests = 0;
function address() {
  requests += 1;
  return `10.${Math.floor(requests / 250)}.${requests % 250}.7`;
}

/** @param {string} method @param {string} path @param {object} [body] */
async function api(method, path, body) {
  const res = await fetch(`${BASE}/api/v1${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${API_TOKEN}`,
      'X-Forwarded-For': address(),
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, data: text ? JSON.parse(text).data : null };
}

/** @param {string} url */
async function get(url) {
  const res = await fetch(url, { headers: { 'X-Forwarded-For': address() } });
  return {
    status: res.status,
    type: res.headers.get('content-type'),
    cache: res.headers.get('cache-control'),
    body: await res.text(),
  };
}

/**
 * The events of a calendar, unfolded, each as `{ PROPERTY: raw value }`.
 * @param {string} ics
 */
function events(ics) {
  const lines = ics.replace(/\r\n /g, '').split('\r\n');
  /** @type {Record<string, string>[]} */
  const out = [];
  /** @type {Record<string, string> | null} */
  let current = null;
  for (const line of lines) {
    if (line === 'BEGIN:VEVENT') current = {};
    else if (line === 'END:VEVENT') { out.push(/** @type {Record<string, string>} */ (current)); current = null; } else if (current) {
      const colon = line.indexOf(':');
      current[line.slice(0, colon)] = line.slice(colon + 1);
    }
  }
  return out;
}

/** RFC 5545 TEXT, the other way round. */
const unescapeText = (/** @type {string} */ value) => value.replace(/\\(.)/g, (/** @type {string} */ _m, /** @type {string} */ c) => (c === 'n' ? '\n' : c));

let feedUrl = '';
async function feed() {
  const res = await get(feedUrl);
  assert.equal(res.status, 200, res.body);
  return res.body;
}
const summaries = async () => events(await feed()).map((e) => unescapeText(e.SUMMARY));
/** @param {string} title */
async function eventNamed(title) {
  const event = events(await feed()).find((e) => unescapeText(e.SUMMARY).endsWith(title));
  assert.ok(event, `no entry for ${title}`);
  return event;
}

/** @param {Record<string, unknown>} meal */
async function plan(meal) {
  const res = await api('POST', '/meals', { meal_type: 'dinner', ...meal });
  assert.equal(res.status, 201, `could not plan ${meal.title}`);
  return res.data;
}

/**
 * @param {{ title: string, notes?: string | null, preparation?: string | null, recipeUrl?: string | null,
 *   ingredients?: Array<Array<string | null>> }} recipe
 */
function insertRecipe({ title, notes = null, preparation = null, recipeUrl = null, ingredients = [] }) {
  const id = Number(db.prepare(`
    INSERT INTO recipes (title, notes, preparation, recipe_url, created_by) VALUES (?, ?, ?, ?, ?) RETURNING id
  `).get(title, notes, preparation, recipeUrl, userId).id);
  for (const [quantity, name] of ingredients) {
    db.prepare('INSERT INTO recipe_ingredients (recipe_id, name, quantity) VALUES (?, ?, ?)').run(id, name, quantity);
  }
  return id;
}

function clearPlan() {
  db.exec('DELETE FROM meals; DELETE FROM meal_recurrence_templates;');
}

// --------------------------------------------------------------------------
// The subscription
// --------------------------------------------------------------------------

test('the feed is off until the member enables it', async () => {
  const res = await api('GET', '/meals/feed');
  assert.equal(res.status, 200);
  assert.equal(res.data, null);
});

test('enabling gives an address of its own; a new link and switching off end the old one', async () => {
  const first = await api('POST', '/meals/feed/regenerate');
  assert.equal(first.status, 200);
  assert.match(first.data.url, /\/feed\/meals\/[A-Za-z0-9_-]{43}\.ics$/);
  assert.equal((await api('GET', '/meals/feed')).data.url, first.data.url);
  assert.equal((await get(first.data.url)).status, 200);

  const second = await api('POST', '/meals/feed/regenerate');
  assert.notEqual(second.data.url, first.data.url);
  assert.equal((await get(first.data.url)).status, 404, 'the replaced link still answers');

  assert.equal((await api('DELETE', '/meals/feed')).status, 200);
  assert.equal((await get(second.data.url)).status, 404, 'the revoked link still answers');

  feedUrl = (await api('POST', '/meals/feed/regenerate')).data.url;
  const wrong = await get(feedUrl.replace(/[^/]+\.ics$/, `${'x'.repeat(43)}.ics`));
  assert.equal(wrong.status, 404);
  assert.ok(!wrong.body.includes('BEGIN:VCALENDAR'), wrong.body);
  assert.equal((await get(feedUrl.replace('/feed/meals/', '/feed/waste/'))).status, 404, 'the token opens another feed');
});

test('an empty plan is a valid, empty calendar that no cache keeps', async () => {
  clearPlan();
  const res = await get(feedUrl);
  assert.equal(res.status, 200);
  assert.equal(res.type, 'text/calendar; charset=utf-8');
  assert.equal(res.cache, 'private, no-store');
  assert.ok(res.body.startsWith('BEGIN:VCALENDAR\r\nVERSION:2.0\r\n'), res.body);
  assert.ok(res.body.includes('\r\nX-WR-CALNAME:Meals\r\n'), res.body);
  assert.ok(res.body.endsWith('END:VCALENDAR\r\n'), res.body);
  assert.deepEqual(events(res.body), []);
});

// --------------------------------------------------------------------------
// The entries follow the plan
// --------------------------------------------------------------------------

test('a meal is one all-day entry on the day of the plan, in every time zone', async () => {
  clearPlan();
  const day = dateKey(3);
  const nextDay = dateKey(4);
  await plan({ date: day, title: 'Lasagne' });
  for (const zone of ['UTC', 'Pacific/Kiritimati', 'Pacific/Pago_Pago']) {
    setConfig('household_timezone', zone);
    const [event, ...rest] = events(await feed());
    assert.equal(rest.length, 0);
    assert.equal(event.SUMMARY, 'Dinner: Lasagne');
    assert.equal(event['DTSTART;VALUE=DATE'], compact(day), zone);
    assert.equal(event['DTEND;VALUE=DATE'], compact(nextDay), 'DTEND is exclusive');
    assert.match(event.DTSTAMP, /^\d{8}T\d{6}Z$/);
    assert.equal(event.DESCRIPTION, undefined, 'nothing to describe, no empty DESCRIPTION');
  }
  setConfig('household_timezone', 'UTC');
});

test('an edited or moved meal keeps its UID, a deleted one is gone', async () => {
  clearPlan();
  const meal = await plan({ date: dateKey(2), title: 'Soup' });
  const [before] = events(await feed());

  assert.equal((await api('PUT', `/meals/${meal.id}`, { title: 'Stew', date: dateKey(5), meal_type: 'lunch' })).status, 200);
  const [after, ...rest] = events(await feed());
  assert.equal(rest.length, 0, 'the edit duplicated the entry');
  assert.equal(after.UID, before.UID);
  assert.equal(after.SUMMARY, 'Lunch: Stew');
  assert.equal(after['DTSTART;VALUE=DATE'], compact(dateKey(5)));

  assert.equal((await api('DELETE', `/meals/${meal.id}`)).status, 204);
  assert.deepEqual(events(await feed()), []);
});

test('several meals of one type on one day are several entries, each with its own UID', async () => {
  clearPlan();
  await plan({ date: dateKey(1), title: 'Pizza' });
  await plan({ date: dateKey(1), title: 'Salad' });
  const list = events(await feed());
  assert.deepEqual(list.map((e) => e.SUMMARY), ['Dinner: Pizza', 'Dinner: Salad']);
  assert.equal(new Set(list.map((e) => e.UID)).size, 2);
});

test('the window is 30 days back and 365 days ahead', async () => {
  clearPlan();
  for (const offset of [-31, -30, 365, 366]) await plan({ date: dateKey(offset), title: `day ${offset}` });
  assert.deepEqual(await summaries(), ['Dinner: day -30', 'Dinner: day 365']);
});

// --------------------------------------------------------------------------
// Weekly series: the plan shows them before a row exists
// --------------------------------------------------------------------------

test('a weekly meal fills the coming weeks without anybody opening them, and writes nothing', async () => {
  clearPlan();
  const start = dateKey(1);
  await plan({ date: start, title: 'Fish', notes: 'Friday habit', repeat_weekly: true,
    repeat_until: dateKey(15), cook_user_id: userId, ingredients: [{ name: 'Cod', quantity: '1 kg' }] });
  const rows = () => /** @type {any} */ (db.prepare('SELECT COUNT(*) AS n FROM meals').get()).n;
  assert.equal(rows(), 1, 'precondition: only the first week has a row');

  const before = events(await feed());
  assert.deepEqual(before.map((e) => e['DTSTART;VALUE=DATE']), [start, dateKey(8), dateKey(15)].map(compact));
  assert.equal(unescapeText(before[1].DESCRIPTION), 'Cook: Anna\n\nFriday habit\n\nIngredients:\n1 kg · Cod');
  assert.equal(rows(), 1, 'fetching the feed wrote meals');

  // Opening the week turns the occurrence into a row - the same entry.
  assert.equal((await api('GET', `/meals?week=${dateKey(8)}`)).status, 200);
  assert.equal(rows(), 2);
  assert.deepEqual(events(await feed()).map((e) => e.UID), before.map((e) => e.UID));
});

test('a skipped occurrence of a weekly meal is not in the feed', async () => {
  clearPlan();
  const meal = await plan({ date: dateKey(1), title: 'Curry', repeat_weekly: true, repeat_until: dateKey(15) });
  await api('GET', `/meals?week=${dateKey(8)}`);
  const second = /** @type {any} */ (db.prepare('SELECT id FROM meals WHERE id != ?').get(meal.id));
  assert.equal((await api('DELETE', `/meals/${second.id}`)).status, 204);
  assert.deepEqual(events(await feed()).map((e) => e['DTSTART;VALUE=DATE']), [dateKey(1), dateKey(15)].map(compact));
});

// #4101: an entry of a series is known by the day the series planned, not by the day it is on.

/** The entries as `title-day -> UID`; two entries never share a UID. */
async function uidByDay() {
  const list = events(await feed());
  assert.equal(new Set(list.map((e) => e.UID)).size, list.length, 'two entries share a UID');
  return Object.fromEntries(list.map((e) => [e['DTSTART;VALUE=DATE'], e.UID]));
}
/** The stored meal of a day. @param {number} offset */
const mealOn = (offset) => /** @type {any} */ (db.prepare('SELECT id FROM meals WHERE date = ?').get(dateKey(offset)))?.id;
/** @param {number} from @param {number} to */
const move = async (from, to) => (await api('PUT', `/meals/${mealOn(from)}`, { date: dateKey(to) })).status;
/** A weekly meal on days 1, 8 and 15, all three stored; answers its UIDs. @param {string} title */
async function threeWeeks(title) {
  clearPlan();
  const meal = await plan({ date: dateKey(1), title, repeat_weekly: true, repeat_until: dateKey(15) });
  for (const offset of [8, 15]) await api('GET', `/meals?week=${dateKey(offset)}`);
  const uids = await uidByDay();
  const [first, second, third] = [1, 8, 15].map((offset) => uids[compact(dateKey(offset))]);
  assert.ok(first && second && third, 'precondition: three weeks in the feed');
  return { meal, first, second, third };
}
/** @param {Record<number, string>} byOffset */
const onDays = (byOffset) => Object.fromEntries(Object.entries(byOffset).map(([offset, uid]) => [compact(dateKey(Number(offset))), uid]));

test('#4101: a moved week of a series keeps its UID, also when it moves on and back', async () => {
  const { first, second, third } = await threeWeeks('Tacos');
  assert.equal(await move(8, 10), 200);
  assert.deepEqual(await uidByDay(), onDays({ 1: first, 10: second, 15: third }));
  assert.equal(await move(10, 11), 200);
  // Opening the week does not plan the day again that the meal left.
  await api('GET', `/meals?week=${dateKey(8)}`);
  assert.deepEqual(await uidByDay(), onDays({ 1: first, 11: second, 15: third }));
  assert.equal(await move(11, 8), 200);
  assert.deepEqual(await uidByDay(), onDays({ 1: first, 8: second, 15: third }));
});

test('#4101: two weeks change places, each with its own UID', async () => {
  const { first, second, third } = await threeWeeks('Swap');
  assert.equal(await move(1, 8), 409, 'the day is taken');
  assert.deepEqual(await uidByDay(), onDays({ 1: first, 8: second, 15: third }), 'a refused move changes nothing');
  assert.equal(await move(1, 3), 200);
  assert.equal(await move(8, 1), 200);
  assert.equal(await move(3, 8), 200);
  assert.deepEqual(await uidByDay(), onDays({ 1: second, 8: first, 15: third }));
});

test('#4101: a change of the whole series keeps every UID, the moved week included', async () => {
  const { meal, first, second, third } = await threeWeeks('Gulasch');
  assert.equal(await move(8, 10), 200);
  assert.equal((await api('PUT', `/meals/${meal.id}?scope=series`, { title: 'Goulash', meal_type: 'lunch' })).status, 200);
  assert.deepEqual([...new Set(await summaries())], ['Lunch: Goulash']);
  assert.deepEqual(await uidByDay(), onDays({ 1: first, 10: second, 15: third }));
});

test('#4101: a week moved before the end of a shortened series is not planned twice when it runs on', async () => {
  const { meal, first, second, third } = await threeWeeks('Ramen');
  assert.equal(await move(15, 5), 200);
  const until = async (/** @type {number} */ offset) => assert.equal(
    (await api('PUT', `/meals/${meal.id}?scope=series`, { repeat_until: dateKey(offset) })).status, 200);
  await until(8);
  assert.deepEqual(await uidByDay(), onDays({ 1: first, 5: third, 8: second }));
  await until(15);
  assert.deepEqual(await uidByDay(), onDays({ 1: first, 5: third, 8: second }));
  await api('GET', `/meals?week=${dateKey(15)}`);
  assert.deepEqual(await uidByDay(), onDays({ 1: first, 5: third, 8: second }), 'opening the week planned it again');
  // Deleted, the meal does not come back on the day the series had for it.
  assert.equal((await api('DELETE', `/meals/${mealOn(5)}`)).status, 204);
  assert.deepEqual(await uidByDay(), onDays({ 1: first, 8: second }));
});

test('#4101: after two weeks changed places, a series cut and run on again leaves no week empty', async () => {
  for (const cut of ['repeat_until', 'scope=future']) {
    const { meal, first, second } = await threeWeeks('Pho');
    for (const [from, to] of [[8, 10], [15, 8], [10, 15]]) assert.equal(await move(from, to), 200);
    if (cut === 'scope=future') assert.equal((await api('DELETE', `/meals/${mealOn(15)}?scope=future`)).status, 204);
    else assert.equal((await api('PUT', `/meals/${meal.id}?scope=series`, { repeat_until: dateKey(8) })).status, 200);
    // The meal on day 8 stood for the week that is gone; now it stands for its own.
    assert.deepEqual(await uidByDay(), onDays({ 1: first, 8: second }), cut);
    assert.equal((await api('PUT', `/meals/${meal.id}?scope=series`, { repeat_until: dateKey(22) })).status, 200);
    assert.deepEqual(Object.keys(await uidByDay()).sort(), [1, 8, 15, 22].map((offset) => compact(dateKey(offset))), cut);
  }
});

test('#4101: a week moved behind the end stays when the series is saved with the same end', async () => {
  const { meal, first, second, third } = await threeWeeks('Dal');
  assert.equal(await move(15, 17), 200);
  for (const body of [{ title: 'Dal Tadka' }, { title: 'Dal', repeat_until: dateKey(15) }]) {
    assert.equal((await api('PUT', `/meals/${meal.id}?scope=series`, body)).status, 200);
    assert.deepEqual(await uidByDay(), onDays({ 1: first, 8: second, 17: third }), JSON.stringify(body));
  }
});

test('#4101: a later end of the series keeps a week moved behind it', async () => {
  const { meal, first, second, third } = await threeWeeks('Bibimbap');
  assert.equal(await move(15, 25), 200);
  assert.equal((await api('PUT', `/meals/${meal.id}?scope=series`, { repeat_until: dateKey(22) })).status, 200);
  const uids = await uidByDay();
  assert.deepEqual(Object.keys(uids).sort(), [1, 8, 22, 25].map((offset) => compact(dateKey(offset))));
  assert.deepEqual([1, 8, 25].map((offset) => uids[compact(dateKey(offset))]), [first, second, third]);
});

test('#4101: deleting from a week moved behind the end on does not make the series longer', async () => {
  const { first, second } = await threeWeeks('Kimchi');
  assert.equal(await move(15, 25), 200);
  assert.equal((await api('DELETE', `/meals/${mealOn(25)}?scope=future`)).status, 204);
  assert.deepEqual(await uidByDay(), onDays({ 1: first, 8: second }));
  assert.equal(db.prepare('SELECT end_date FROM meal_recurrence_templates').pluck().get(), dateKey(15));
  // Nor does the deleted meal come back on the day the series had for it.
  for (const offset of [15, 22]) await api('GET', `/meals?week=${dateKey(offset)}`);
  assert.deepEqual(await uidByDay(), onDays({ 1: first, 8: second }), 'opening the weeks');
});

test('#4101: deleting from a moved week on keeps an earlier one that is behind the end too', async () => {
  const { first, second } = await threeWeeks('Udon');
  assert.equal(await move(8, 17), 200);
  assert.equal(await move(15, 25), 200);
  assert.equal((await api('DELETE', `/meals/${mealOn(25)}?scope=future`)).status, 204);
  assert.deepEqual(await uidByDay(), onDays({ 1: first, 17: second }));
});

test('#4101: a week that stood on another week\'s day and moves on does not take that week along', async () => {
  const { meal, first, second, third } = await threeWeeks('Laksa');
  assert.equal(await move(8, 22), 200);
  assert.equal((await api('PUT', `/meals/${meal.id}?scope=series`, { repeat_until: dateKey(22) })).status, 200);
  assert.equal(await move(22, 23), 200);
  const uids = await uidByDay();
  assert.deepEqual(Object.keys(uids).sort(), [1, 15, 22, 23].map((offset) => compact(dateKey(offset))));
  assert.deepEqual([uids[compact(dateKey(1))], uids[compact(dateKey(15))], uids[compact(dateKey(23))]], [first, third, second]);
});

test('#4101: a week moved to before the start of the series is not planned twice either', async () => {
  const { meal, first, second, third } = await threeWeeks('Bao');
  assert.equal(await move(15, -6), 200); // the weekday of the series, a week before it began
  for (const offset of [8, 15]) {
    assert.equal((await api('PUT', `/meals/${meal.id}?scope=series`, { repeat_until: dateKey(offset) })).status, 200);
    assert.deepEqual(await uidByDay(), onDays({ '-6': third, 1: first, 8: second }), `end on day ${offset}`);
  }
});

test('#4101: an earlier end takes a week moved behind it for good', async () => {
  const { meal, first } = await threeWeeks('Mochi');
  assert.equal(await move(8, 10), 200);
  for (const offset of [8, 9]) {
    assert.equal((await api('PUT', `/meals/${meal.id}?scope=series`, { repeat_until: dateKey(offset) })).status, 200);
    assert.deepEqual(await uidByDay(), onDays({ 1: first }), `end on day ${offset}`);
  }
});

test('#4101: a restored backup gives the same entries', async () => {
  const { first, second, third } = await threeWeeks('Backup');
  assert.equal(await move(8, 10), 200);
  const file = join(tempDir('yuvomi-mealsfeed-'), 'copy.sqlite');
  db.prepare('VACUUM INTO ?').run(file);
  const copy = new Database(file);
  try {
    migrate(copy, MIGRATIONS);
    const uids = Object.fromEntries(events(buildMealsFeed(copy)).map((e) => [e['DTSTART;VALUE=DATE'], e.UID]));
    assert.deepEqual(uids, onDays({ 1: first, 10: second, 15: third }));
  } finally { copy.close(); }
});

test('#4101 migration 328: a backup from before gives every stored week the day it is on, moved ones too', () => {
  const version = MIGRATIONS.find((/** @type {any} */ m) => m.description.includes('#4101'))?.version ?? 0;
  assert.equal(version, 328);
  const old = new Database(':memory:');
  try {
    migrate(old, MIGRATIONS.filter((/** @type {any} */ m) => m.version < version));
    old.prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES ('a', 'A', 'x', 'member')").run();
    const [d1, d8, d10, d15] = [1, 8, 10, 15].map(dateKey);
    const template = old.prepare(`INSERT INTO meal_recurrence_templates (start_date, end_date, weekday, meal_type, title, created_by)
      VALUES (?, ?, ?, 'dinner', 'Alt', 1)`).run(d1, d15, mealWeekday(d1)).lastInsertRowid;
    const add = old.prepare("INSERT INTO meals (date, meal_type, title, recurrence_template_id, created_by, updated_at) VALUES (?, 'dinner', ?, ?, 1, '2020-01-01T00:00:00Z')");
    add.run(d1, 'Alt', template);
    add.run(d10, 'Alt', template); // the week of d8, moved
    add.run(d8, 'Single', null);
    old.prepare('INSERT INTO meal_recurrence_exceptions (template_id, date) VALUES (?, ?)').run(template, d8);
    migrate(old, MIGRATIONS);
    assert.deepEqual(old.prepare('SELECT date, recurrence_date FROM meals ORDER BY date').raw().all(), [[d1, d1], [d8, null], [d10, d10]]);
    assert.deepEqual(events(buildMealsFeed(old)).map((e) => e['DTSTART;VALUE=DATE']), [d1, d8, d10, d15].map(compact));
    // The database itself refuses a second meal for the same day of a series.
    assert.throws(() => old.prepare(`INSERT INTO meals (date, meal_type, title, recurrence_template_id, recurrence_date, created_by)
      VALUES (?, 'dinner', 'Twice', ?, ?, 1)`).run(dateKey(12), template, d1), /UNIQUE/);
  } finally { old.close(); }
});

// --------------------------------------------------------------------------
// What an entry says
// --------------------------------------------------------------------------

test('the description carries cook, notes, recipe ingredients, preparation and link', async () => {
  clearPlan();
  const recipeId = insertRecipe({
    title: 'Ragu', notes: 'From grandma', preparation: 'Chop.\nSimmer.', recipeUrl: 'https://example.org/ragu',
    ingredients: [['500 g', 'Beef'], [null, 'Salt']],
  });
  await plan({ date: dateKey(2), title: 'Ragu night', notes: 'Eat early', recipe_id: recipeId, cook_user_id: userId });
  const event = await eventNamed('Ragu night');
  assert.equal(unescapeText(event.DESCRIPTION), [
    'Cook: Anna',
    'Eat early',
    'From grandma',
    'Ingredients:\n500 g · Beef\nSalt',
    'Preparation:\nChop.\nSimmer.',
    'https://example.org/ragu',
  ].join('\n\n'));
});

test('the meal\'s own ingredients and link win over the recipe\'s, and equal notes stand once', async () => {
  clearPlan();
  const recipeId = insertRecipe({
    title: 'Stock', notes: 'Same words', recipeUrl: 'https://example.org/recipe', ingredients: [['2', 'Onions']],
  });
  await plan({ date: dateKey(2), title: 'Stock', notes: 'Same words', recipe_id: recipeId,
    recipe_url: 'https://example.org/meal', ingredients: [{ name: 'Leek', quantity: '1' }] });
  const event = await eventNamed('Stock');
  assert.equal(unescapeText(event.DESCRIPTION), 'Same words\n\nIngredients:\n1 · Leek\n\nhttps://example.org/meal');
});

test('a recipe without a description adds no empty sections', async () => {
  clearPlan();
  await plan({ date: dateKey(2), title: 'Bare', recipe_id: insertRecipe({ title: 'Bare' }) });
  assert.equal((await eventNamed('Bare')).DESCRIPTION, undefined);
});

test('special characters are escaped and long non-Latin lines fold by bytes', async () => {
  clearPlan();
  const title = `Pasta, "al forno"; 5\\6 ${'Ужин с семьёй 晩ご飯 '.repeat(6)}`.trim();
  await plan({ date: dateKey(2), title, notes: 'one, two;\r\nthree\rBEGIN:VEVENT' });
  const ics = await feed();
  for (const line of ics.split('\r\n')) {
    assert.ok(Buffer.byteLength(line, 'utf8') <= 75, `line over 75 octets: ${line}`);
  }
  assert.ok(!/\r(?!\n)|(?<!\r)\n/.test(ics), 'a bare CR or LF in the feed');
  assert.ok(ics.replace(/\r\n /g, '').includes('SUMMARY:Dinner: Pasta\\, "al forno"\\; 5\\\\6 '), ics);
  const [event, ...rest] = events(ics);
  assert.equal(rest.length, 0, 'a line break in the notes opened a second entry');
  assert.equal(unescapeText(event.SUMMARY), `Dinner: ${title}`);
  assert.equal(unescapeText(event.DESCRIPTION), 'one, two;\nthree\nBEGIN:VEVENT');
});

test('the words follow the household language and its own names for the meals', async () => {
  clearPlan();
  await plan({ date: dateKey(2), title: 'Eintopf', cook_user_id: userId, meal_type: 'lunch' });
  await plan({ date: dateKey(3), title: 'Brot', meal_type: 'dinner' });
  setConfig('language', 'de');
  setConfig('meal_type_names', JSON.stringify({ dinner: 'Znacht, spät' }));
  try {
    const ics = await feed();
    assert.ok(ics.includes('X-WR-CALNAME:Mahlzeiten'), ics);
    const list = events(ics);
    assert.deepEqual(list.map((e) => unescapeText(e.SUMMARY)), ['Mittagessen: Eintopf', 'Znacht, spät: Brot']);
    assert.equal(unescapeText(list[0].DESCRIPTION), 'Kocht: Anna');
  } finally {
    setConfig('language', 'en');
    setConfig('meal_type_names', '');
  }
});

test('a meal type the household hides from the plan stays out of the feed', async () => {
  clearPlan();
  await plan({ date: dateKey(2), title: 'Chips', meal_type: 'snack' });
  await plan({ date: dateKey(2), title: 'Roast' });
  setConfig('visible_meal_types', 'breakfast,lunch,dinner');
  try {
    assert.deepEqual(await summaries(), ['Dinner: Roast']);
  } finally {
    setConfig('visible_meal_types', 'breakfast,lunch,dinner,snack');
  }
});

test('switching the module off for the household leaves its own feed, and blends nothing elsewhere', async () => {
  // docs/DECISIONS.md entry 11: a module's own ICS feed stays open.
  clearPlan();
  await plan({ date: dateKey(2), title: 'Roast' });
  const calendarToken = 'c'.repeat(43);
  db.prepare('UPDATE users SET calendar_feed_token = ? WHERE id = ?').run(calendarToken, userId);
  setConfig('disabled_modules', JSON.stringify(['meals']));
  try {
    assert.deepEqual(await summaries(), ['Dinner: Roast']);
    const calendar = await get(`${BASE}/feed/calendar/${calendarToken}.ics`);
    assert.equal(calendar.status, 200);
    assert.ok(!calendar.body.includes('Roast'), 'a meal in the calendar feed');
  } finally {
    setConfig('disabled_modules', '[]');
  }
});

test('#4101: the groups of a synced recipe stand above their ingredients', async () => {
  clearPlan();
  const recipe = db.prepare("INSERT INTO recipes (title, created_by) VALUES ('Tart', ?)").run(userId).lastInsertRowid;
  const add = db.prepare("INSERT INTO recipe_ingredients (recipe_id, name, quantity, category, group_title) VALUES (?, ?, ?, 'Sonstiges', ?)");
  // Like a provider writes them: the title is on the first ingredient of its group.
  for (const row of [['Salt', null, null], ['Flour', '200 g', 'Dough'], ['Butter', '100 g', null], ['Milk', '1 l', ' Cream ']]) add.run(recipe, ...row);
  await plan({ date: dateKey(2), title: 'Tart', recipe_id: recipe });
  const [event] = events(await feed());
  assert.equal(unescapeText(event.DESCRIPTION), 'Ingredients:\nSalt\n\nDough:\n200 g · Flour\n100 g · Butter\n\nCream:\n1 l · Milk');
});

// --------------------------------------------------------------------------
// #4101: a meal with a start time of its own is an entry at that time
// --------------------------------------------------------------------------

/** @param {Record<string, string>} event */
const span = (event) => [event.DTSTART, event.DTEND];

/** The days around both clock changes of Berlin and New York lie outside the window of the feed: `now` is handed in. */
async function feedAt(/** @type {string} */ zone, /** @type {string} */ now, /** @type {Record<string, unknown>[]} */ meals) {
  const { buildMealsFeed } = await import('../server/services/meals-ics.js');
  clearPlan();
  setConfig('household_timezone', zone);
  for (const meal of meals) await plan(meal);
  try {
    return events(buildMealsFeed(db, new Date(now)));
  } finally {
    setConfig('household_timezone', 'UTC');
  }
}

test('#4101: only a start time of its own makes an entry with a time; without a duration it takes 30 minutes', async () => {
  const day = dateKey(3);
  const list = await feedAt('Asia/Tokyo', new Date().toISOString(), [
    { date: day, title: 'Early', start_time: '18:30', duration_minutes: 45 },
    { date: day, title: 'Short', start_time: '19:00' },
    { date: day, title: 'Long', duration_minutes: 90 },
    { date: day, title: 'Plain' },
  ]);
  assert.deepEqual(list.map((e) => e.SUMMARY), ['Dinner: Early', 'Dinner: Short', 'Dinner: Long', 'Dinner: Plain']);
  assert.deepEqual(span(list[0]), [`${compact(day)}T093000Z`, `${compact(day)}T101500Z`], '18:30 in Tokyo');
  assert.deepEqual(span(list[1]), [`${compact(day)}T100000Z`, `${compact(day)}T103000Z`]);
  for (const event of list.slice(2)) {
    assert.equal(event['DTSTART;VALUE=DATE'], compact(day), `${event.SUMMARY}: a default time is not a planned one`);
    assert.equal(event.DTSTART, undefined);
  }
});

test('#4101: a meal across midnight ends on the next day', async () => {
  const day = dateKey(3);
  const [event] = await feedAt('UTC', new Date().toISOString(), [{ date: day, title: 'Late', start_time: '23:30', duration_minutes: 90 }]);
  assert.deepEqual(span(event), [`${compact(day)}T233000Z`, `${compact(dateKey(4))}T010000Z`]);
});

test('#4101: on both days the clock changes the time is right and the duration is kept', async () => {
  const meals = (/** @type {string} */ day) => [
    { date: day, title: 'Night', meal_type: 'breakfast', start_time: '01:30', duration_minutes: 60 },
    { date: day, title: 'Hour', meal_type: 'lunch', start_time: '02:30', duration_minutes: 45 },
    { date: day, title: 'Evening', meal_type: 'dinner', start_time: '18:30' },
  ];
  // Berlin, 28.03.2027: 02:00 becomes 03:00. 02:30 does not exist and moves to 03:30.
  assert.deepEqual((await feedAt('Europe/Berlin', '2027-03-20T12:00:00Z', meals('2027-03-28'))).map(span), [
    ['20270328T003000Z', '20270328T013000Z'],
    ['20270328T013000Z', '20270328T021500Z'],
    ['20270328T163000Z', '20270328T170000Z'],
  ]);
  // Berlin, 31.10.2027: 03:00 becomes 02:00. 02:30 comes twice, the first one counts.
  assert.deepEqual((await feedAt('Europe/Berlin', '2027-10-20T12:00:00Z', meals('2027-10-31'))).map(span), [
    ['20271030T233000Z', '20271031T003000Z'],
    ['20271031T003000Z', '20271031T011500Z'],
    ['20271031T173000Z', '20271031T180000Z'],
  ]);
});

test('#4101: a weekly meal keeps its time before and after its row exists', async () => {
  clearPlan();
  await plan({ date: dateKey(1), title: 'Fish', start_time: '12:15', repeat_weekly: true, repeat_until: dateKey(8) });
  const before = events(await feed()).map((e) => [e.UID, ...span(e)]);
  assert.deepEqual(before.map((e) => e[1]), [1, 8].map((n) => `${compact(dateKey(n))}T121500Z`));
  await api('GET', `/meals?week=${dateKey(8)}`);
  assert.deepEqual(events(await feed()).map((e) => [e.UID, ...span(e)]), before);
});
