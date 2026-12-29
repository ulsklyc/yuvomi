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

import { startTestServer } from './server-ready.js';

const { baseUrl: BASE } = await startTestServer({
  name: 'meals-feed',
  // TRUST_PROXY=1: the feed limiter counts per address, each request gets its own.
  env: { SESSION_SECRET: 'test-meals-feed-secret-32-chars-min!', TRUST_PROXY: '1' },
});
const db = (await import('../server/db.js')).get();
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
