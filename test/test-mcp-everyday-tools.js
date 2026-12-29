/**
 * Tests: the MCP tools for everyday changes (#4173)
 * Focus: everything goes through the real server/index.js, so the loopback meets
 *        the real gates, schemas and handlers. Measured is the row afterwards,
 *        not the answer alone: a series is not changed without a choice, one
 *        occurrence leaves the rest alone, a field left out loses nothing, and
 *        no answer carries a description, a note or an attachment.
 *        Own file because test-mcp.js sits at the oxlint limit (max-lines).
 * Run: npm run test:mcp-everyday-tools
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { startTestServer } from './server-ready.js';

const { baseUrl, server } = await startTestServer({
  name: 'mcp-everyday-tools',
  env: { SESSION_SECRET: 'mcp-everyday-tools-test-secret' },
});
process.env.MCP_INTERNAL_BASE_URL = baseUrl;
const { get } = await import('../server/db.js');
const { hasExplicitZone, shiftDateKey, todayKey, utcToWall } = await import('../server/utils/timezone.js');
const { expandRecurringEvents } = await import('../server/services/calendar-events.js');
const db = get();

const SECRET = 'SECRET-TEXT';

/** @param {string} name @param {string} role */
const seedUser = (name, role) => Number(db.prepare(`
  INSERT INTO users (username, display_name, password_hash, avatar_color, role, family_role)
  VALUES (?, ?, 'hash', '#007AFF', ?, 'parent')
`).run(name, name, role).lastInsertRowid);

/** @param {number} userId @param {string[] | null} [scopes] */
function tokenFor(userId, scopes = null) {
  const token = `yuvomi_test_${crypto.randomBytes(12).toString('hex')}`;
  db.prepare(`
    INSERT INTO api_tokens (name, token_hash, token_prefix, created_by, subject_user_id, scopes)
    VALUES ('mcp', ?, 'yuvomi_test', ?, ?, ?)
  `).run(crypto.createHash('sha256').update(token).digest('hex'), OWNER, userId, scopes ? JSON.stringify(scopes) : null);
  return token;
}

const OWNER = seedUser('owner', 'admin');
const MEMBER = seedUser('member', 'member');
const LOCKED_OUT = seedUser('locked-out', 'member');
for (const module of ['tasks', 'shopping', 'calendar', 'meals']) {
  db.prepare(`
    INSERT INTO access_permissions (subject_type, subject_id, resource_type, resource_key, access)
    VALUES ('user', ?, 'module', ?, 'none')
  `).run(String(LOCKED_OUT), module);
}
const owner = tokenFor(OWNER);
const member = tokenFor(MEMBER);

/** @param {string} token @param {string} method @param {object} [params] @returns {Promise<any>} */
async function rpc(token, method, params = {}) {
  const res = await fetch(`${baseUrl}/mcp`, {
    method: 'POST',
    // An address of its own: the limiter counts per address, and the loopback calls of the tools share the budget of 127.0.0.1.
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, 'X-Forwarded-For': '192.0.2.1' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.error, undefined, JSON.stringify(body.error));
  return body.result;
}

/** The answer of a call that has to work; it must not carry the seeded secret. @param {string} name @param {object} [args] @param {string} [token] @returns {Promise<any>} */
async function call(name, args = {}, token = owner) {
  const result = await rpc(token, 'tools/call', { name, arguments: args });
  const text = result.content[0].text;
  assert.equal(result.isError, false, `${name}: ${text}`);
  assert.ok(!text.includes(SECRET), `${name} gives away a description, a note or an attachment: ${text}`);
  return JSON.parse(text);
}

/** @param {string} name @param {object} args @param {RegExp} message @param {string} [token] */
async function refused(name, args, message, token = owner) {
  const result = await rpc(token, 'tools/call', { name, arguments: args });
  assert.equal(result.isError, true, `${name} ${JSON.stringify(args)} must be refused: ${result.content[0].text}`);
  assert.match(result.content[0].text, message);
}

/** A day from today on, in the zone the tools read. @param {number} days */
const day = (days) => shiftDateKey(todayKey(db), days);

/** @param {Record<string, any>} [fields] */
function seedTask(fields = {}) {
  const row = { title: 'Task', description: SECRET, category: 'misc', priority: 'high', status: 'open', due_date: day(3), due_time: '10:00', visibility: 'all', created_by: OWNER, ...fields };
  const keys = Object.keys(row);
  return Number(db.prepare(`INSERT INTO tasks (${keys.join(', ')}) VALUES (${keys.map((k) => `@${k}`).join(', ')})`).run(row).lastInsertRowid);
}

const DOCUMENT = Number(db.prepare(`
  INSERT INTO family_documents (name, category, visibility, original_name, mime_type, file_size, content_data, created_by)
  VALUES ('Attachment', 'other', 'family', ?, 'application/pdf', 4, 'QUJD', ?)
`).run(`${SECRET}.pdf`, OWNER).lastInsertRowid);

/** An event with a description, an attachment, two people and a reminder. @param {Record<string, any>} [fields] */
function seedEvent(fields = {}) {
  const row = {
    title: 'Event', description: SECRET, location: 'Gym', all_day: 0, visibility: 'all', external_source: 'local', color: '#112233',
    start_datetime: `${day(2)}T10:00`, end_datetime: `${day(2)}T11:00`, created_by: OWNER, assigned_to: OWNER,
    attachment_name: `${SECRET}.pdf`, attachment_mime: 'application/pdf', attachment_size: 4, attachment_document_id: DOCUMENT, ...fields,
  };
  const keys = Object.keys(row);
  const id = Number(db.prepare(`INSERT INTO calendar_events (${keys.join(', ')}) VALUES (${keys.map((k) => `@${k}`).join(', ')})`).run(row).lastInsertRowid);
  for (const user of [OWNER, MEMBER]) db.prepare('INSERT INTO event_assignments (event_id, user_id) VALUES (?, ?)').run(id, user);
  db.prepare("INSERT INTO reminders (entity_type, entity_id, remind_at, created_by) VALUES ('event', ?, ?, ?)").run(id, `${day(2)}T06:00:00`, OWNER);
  return id;
}
/** @param {Record<string, any>} [fields] */
const seedSeries = (fields = {}) => seedEvent({ title: 'Training', recurrence_rule: 'FREQ=DAILY;COUNT=5', ...fields });

/** @param {string} table @param {number} id @returns {any} */
const row = (table, id) => db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id);
/** Every column but the named ones is what it was. @param {any} now @param {any} before @param {string[]} changed */
function assertOnlyChanged(now, before, changed) {
  for (const key of Object.keys(before)) {
    if (key !== 'updated_at' && !changed.includes(key)) assert.equal(now[key], before[key], key);
  }
}
/** Everything a change of an event could lose. */
const allEvents = () => ['calendar_events', 'event_assignments', 'calendar_event_exceptions', 'reminders']
  .map((table) => db.prepare(`SELECT * FROM ${table} ORDER BY 1, 2`).all());
/** @param {number} seriesId @returns {Promise<any[]>} */
const occurrencesOf = async (seriesId) => (await call('list_upcoming_events', { limit: 100 }))
  .filter((/** @type {any} */ e) => (e.series_id ?? e.id) === seriesId);

// ── Reading a series ─────────────────────────────────────────────────────────

test('list_upcoming_events marks every occurrence of a series and nothing else', async () => {
  const single = seedEvent({ title: 'Dentist' });
  const series = seedSeries();
  const allDay = seedSeries({ title: 'Holiday', all_day: 1, start_datetime: day(2), end_datetime: null });

  const [alone] = await occurrencesOf(single);
  assert.deepEqual(Object.keys(alone), ['id', 'title', 'start_datetime', 'end_datetime', 'all_day', 'location']);

  for (const id of [series, allDay]) {
    const occurrences = await occurrencesOf(id);
    assert.equal(occurrences.length, 5);
    assert.ok(occurrences.every((o) => o.is_recurring === true && o.id === id && o.series_id === id));
    assert.equal(new Set(occurrences.map((o) => o.recurrence_id)).size, 5, 'each occurrence has a recurrence_id of its own');
  }
});

test('a moved occurrence keeps the fields it had and carries the marker', async () => {
  const series = seedSeries();
  const [, second] = await occurrencesOf(series);
  await call('update_event', { event_id: series, apply_to: 'occurrence', recurrence_id: second.recurrence_id, title: 'Moved' });
  const moved = (await occurrencesOf(series)).find((o) => o.title === 'Moved');
  assert.deepEqual(Object.keys(moved).sort(), [
    'all_day', 'assignment_owner_id', 'attachment_owner_id', 'end_datetime', 'id', 'is_occurrence_override', 'is_recurring',
    'location', 'recurrence_id', 'reminder_anchor_start', 'reminder_owner_id', 'series_id', 'start_datetime', 'title',
  ]);
  assert.notEqual(moved.id, series);
  assert.equal(moved.recurrence_id, second.recurrence_id);
});

// ── update_event ─────────────────────────────────────────────────────────────

test('an event of a series is not changed without a choice, a moved occurrence neither', async () => {
  const series = seedSeries();
  const [first, second] = await occurrencesOf(series);
  const { id: child } = await call('update_event', { event_id: series, apply_to: 'occurrence', recurrence_id: second.recurrence_id, title: 'Moved' });
  assert.notEqual(child, series);

  const before = allEvents();
  for (const event_id of [series, child]) {
    await refused('update_event', { event_id, title: 'X' }, /belongs to a series, nothing was changed.*"occurrence".*"series"/);
    await refused('update_event', { event_id, title: 'X', apply_to: null }, /belongs to a series/);
    await refused('update_event', { event_id, title: 'X', recurrence_id: first.recurrence_id }, /belongs to a series/);
    await refused('update_event', { event_id, title: 'X', apply_to: 'all' }, /apply_to must be/);
    await refused('update_event', { event_id, title: 'X', apply_to: 'series', recurrence_id: first.recurrence_id }, /only one of the two/);
  }
  await refused('update_event', { event_id: series, title: 'X', apply_to: 'occurrence' }, /recurrence_id is required/);
  await refused('update_event', { event_id: child, title: 'X', apply_to: 'occurrence', recurrence_id: first.recurrence_id }, /is the occurrence .* not/);
  assert.deepEqual(allEvents(), before);
});

test('one occurrence changed: the series and its other occurrences stay', async () => {
  const series = seedSeries();
  const before = row('calendar_events', series);
  const listed = await occurrencesOf(series);
  const third = listed[2];
  const date = third.start_datetime.slice(0, 10);

  const answer = await call('update_event', {
    event_id: series, apply_to: 'occurrence', recurrence_id: third.recurrence_id,
    title: 'Later', start_datetime: `${date}T18:00`, end_datetime: `${date}T19:00`,
  });
  assert.deepEqual(answer, {
    id: answer.id, title: 'Later', start_datetime: `${date}T18:00`, end_datetime: `${date}T19:00`, all_day: 0, location: 'Gym',
    is_recurring: true, series_id: series, recurrence_id: third.recurrence_id,
  });
  assert.deepEqual(row('calendar_events', series), before);
  const after = await occurrencesOf(series);
  assert.deepEqual(after.filter((o) => o.title !== 'Later'), listed.filter((o) => o !== third));

  // The moved occurrence by its own id: the same slot again, with and without naming it.
  await call('update_event', { event_id: answer.id, apply_to: 'occurrence', location: 'Hall' });
  await call('update_event', { event_id: answer.id, apply_to: 'occurrence', recurrence_id: third.recurrence_id, location: null });
  const moved = (await occurrencesOf(series)).filter((o) => o.is_occurrence_override);
  assert.deepEqual(moved.map((o) => [o.id, o.title, o.location, o.start_datetime]), [[answer.id, 'Later', null, `${date}T18:00`]]);
});

test('the whole series changed: one row, every occurrence follows, nothing else is lost', async () => {
  const series = seedSeries();
  const before = row('calendar_events', series);
  const count = db.prepare('SELECT COUNT(*) AS n FROM calendar_events').get().n;
  const answer = await call('update_event', {
    event_id: series, apply_to: 'series', title: 'Swimming', start_datetime: `${day(2)}T12:00`, end_datetime: `${day(3)}T00:30`,
  });
  assert.deepEqual([answer.is_recurring, answer.series_id, answer.title], [true, series, 'Swimming']);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM calendar_events').get().n, count);
  const now = row('calendar_events', series);
  assert.deepEqual([now.title, now.start_datetime, now.end_datetime], ['Swimming', `${day(2)}T12:00`, `${day(3)}T00:30`]);
  assertOnlyChanged(now, before, ['title', 'start_datetime', 'end_datetime', 'series_authored']);
  const occurrences = await occurrencesOf(series);
  assert.equal(occurrences.length, 5);
  assert.ok(occurrences.every((o) => o.title === 'Swimming' && o.start_datetime.endsWith('T12:00')));

  // From a moved occurrence "series" means the series, not that row.
  const { id: child } = await call('update_event', { event_id: series, apply_to: 'occurrence', recurrence_id: occurrences[1].recurrence_id, title: 'Moved' });
  await call('update_event', { event_id: child, apply_to: 'series', location: 'Lake' });
  assert.equal(row('calendar_events', series).location, 'Lake');
});

test('the date of a later occurrence does not become the start of the whole series', async () => {
  const series = seedSeries();
  const fourth = (await occurrencesOf(series))[3].start_datetime.slice(0, 10);
  const before = allEvents();
  await refused('update_event', { event_id: series, apply_to: 'series', start_datetime: `${fourth}T12:00`, end_datetime: `${fourth}T13:00` }, new RegExp(`first occurrence, on ${day(2)}`));
  await refused('update_event', { event_id: series, apply_to: 'series', end_datetime: `${fourth}T13:00` }, new RegExp(`from ${day(2)} to ${day(3)}`));
  assert.deepEqual(allEvents(), before);
});

test('an event of its own: what is left out stays, null clears', async () => {
  const id = seedEvent();
  const before = row('calendar_events', id);
  // The owner's reminder: saving also hands it to the other person, which is the route's rule.
  const related = () => [
    db.prepare('SELECT * FROM event_assignments WHERE event_id = ? ORDER BY user_id').all(id),
    db.prepare("SELECT * FROM reminders WHERE entity_type = 'event' AND entity_id = ? AND created_by = ?").all(id, OWNER),
  ];
  const relatedBefore = related();
  assert.deepEqual(relatedBefore.map((rows) => rows.length), [2, 1]);
  const answer = await call('update_event', { event_id: String(id), title: 'Renamed' });
  assert.deepEqual(answer, { id, title: 'Renamed', start_datetime: before.start_datetime, end_datetime: before.end_datetime, all_day: 0, location: 'Gym' });
  assertOnlyChanged(row('calendar_events', id), before, ['title']);
  assert.deepEqual(related(), relatedBefore);

  await call('update_event', { event_id: id, location: null, description: null, end_datetime: null });
  const cleared = row('calendar_events', id);
  assert.deepEqual([cleared.location, cleared.description, cleared.end_datetime, cleared.title], [null, null, null, 'Renamed']);
  assert.equal(cleared.attachment_document_id, DOCUMENT);
});

test('update_event refuses what cannot be cleared, an empty text and a choice that does not apply', async () => {
  const id = seedEvent();
  const before = allEvents();
  for (const field of ['title', 'start_datetime', 'all_day']) {
    await refused('update_event', { event_id: id, [field]: null }, new RegExp(`${field} cannot be cleared`));
  }
  await refused('update_event', { event_id: id, title: ' ' }, /title must not be empty/);
  await refused('update_event', { event_id: id, location: '' }, /location is empty. Send null/);
  await refused('update_event', { event_id: id, all_day: 'false' }, /all_day must be true or false/);
  await refused('update_event', { event_id: id }, /Nothing to change/);
  await refused('update_event', { event_id: id, title: 'X', apply_to: 'series' }, /not part of a series/);
  await refused('update_event', { event_id: id, title: 'X', apply_to: 'occurrence', recurrence_id: day(2) }, /not part of a series/);
  assert.deepEqual(allEvents(), before);
});

// ── Events stored as an instant ──────────────────────────────────────────────
// A synced event, and an old row of a series, carries `Z`. The routes write what
// is sent as household wall time without a zone, so both ends have to go along.

/** @param {string} zone @param {() => Promise<void>} run */
async function inHousehold(zone, run) {
  const before = db.prepare("SELECT value FROM sync_config WHERE key = 'household_timezone'").get();
  const set = db.prepare("INSERT OR REPLACE INTO sync_config (key, value) VALUES ('household_timezone', ?)");
  set.run(zone);
  try { await run(); } finally {
    if (before) set.run(before.value);
    else db.prepare("DELETE FROM sync_config WHERE key = 'household_timezone'").run();
  }
}
/** What the household's clock shows. @param {string} value @param {string} zone */
function shown(value, zone) {
  const wall = hasExplicitZone(value) ? utcToWall(value, zone) : null;
  return wall ? `${wall.date}T${wall.time.slice(0, 5)}` : value;
}
/** The three things update_event can change: an event alone, a whole series, one occurrence (never the first). */
const TARGETS = ['single', 'series', 'occurrence'];
/** @param {string} target @param {Record<string, any>} fields */
async function seedTarget(target, fields) {
  const id = target === 'single' ? seedEvent(fields) : seedSeries(fields);
  if (target !== 'occurrence') return { id, choice: target === 'series' ? { apply_to: 'series' } : {}, picked: (/** @type {any[]} */ list) => list[0] };
  const { recurrence_id } = (await occurrencesOf(id))[2];
  return { id, choice: { apply_to: 'occurrence', recurrence_id }, picked: (/** @type {any[]} */ list) => list.find((o) => o.recurrence_id === recurrence_id) };
}

for (const target of TARGETS) {
  test(`only the start or only the end of an event stored as an instant: the other one stays (${target})`, () => inHousehold('Europe/Berlin', async () => {
    for (const [field, time] of [['end_datetime', 'T12:00'], ['start_datetime', 'T07:15']]) {
      const { id, choice, picked } = await seedTarget(target, { start_datetime: `${day(2)}T08:00:00Z`, end_datetime: `${day(2)}T09:00:00Z` });
      const before = picked(await occurrencesOf(id));
      const date = shown(before.start_datetime, 'Europe/Berlin').slice(0, 10);
      await call('update_event', { event_id: id, ...choice, [field]: `${date}${time}` });

      const list = await occurrencesOf(id);
      const now = picked(list);
      const expected = { start_datetime: shown(before.start_datetime, 'Europe/Berlin'), end_datetime: shown(before.end_datetime, 'Europe/Berlin'), [field]: `${date}${time}` };
      assert.deepEqual([shown(now.start_datetime, 'Europe/Berlin'), shown(now.end_datetime, 'Europe/Berlin')], [expected.start_datetime, expected.end_datetime], field);
      assert.equal(hasExplicitZone(now.start_datetime), hasExplicitZone(now.end_datetime), 'start and end are stored in the same form');
      if (target !== 'series') continue;
      assert.equal(list.length, 5);
      assert.deepEqual([...new Set(list.map((o) => `${shown(o.start_datetime, 'Europe/Berlin').slice(10)} ${shown(o.end_datetime, 'Europe/Berlin').slice(10)}`))],
        [`${expected.start_datetime.slice(10)} ${expected.end_datetime.slice(10)}`]);
    }
  }));

  test(`an event stored as an instant becomes all-day on the day the household sees (${target})`, () => inHousehold('America/New_York', async () => {
    const { id, choice, picked } = await seedTarget(target, { start_datetime: `${day(4)}T00:30:00Z`, end_datetime: `${day(4)}T01:30:00Z` });
    const date = shown(picked(await occurrencesOf(id)).start_datetime, 'America/New_York').slice(0, 10);
    await call('update_event', { event_id: id, ...choice, all_day: true });
    const now = (await occurrencesOf(id)).find((o) => o.all_day && o.start_datetime.slice(0, 10) === date);
    assert.ok(now, `nothing all-day on ${date}: ${JSON.stringify(await occurrencesOf(id))}`);
    assert.equal(now.end_datetime.slice(0, 10), date);
  }));
}

test('the first day of an all-day series stored as an instant is the day the app shows', () => inHousehold('America/New_York', async () => {
  const series = seedSeries({ all_day: 1, start_datetime: `${day(2)}T00:00:00Z`, end_datetime: null });
  assert.equal((await occurrencesOf(series))[0].start_datetime.slice(0, 10), day(2));
  await refused('update_event', { event_id: series, apply_to: 'series', start_datetime: day(1) }, new RegExp(`first occurrence, on ${day(2)}`));
  await call('update_event', { event_id: series, apply_to: 'series', start_datetime: day(2) });
  assert.equal((await occurrencesOf(series))[0].start_datetime.slice(0, 10), day(2));
}));

test('a series whose rule counts from another day than the household sees keeps its times', () => inHousehold('America/New_York', async () => {
  // Friday 00:30Z is Thursday evening in New York.
  let friday = 3;
  while (new Date(`${day(friday)}T12:00:00Z`).getUTCDay() !== 5) friday++;
  const times = { start_datetime: `${day(friday)}T00:30:00Z`, end_datetime: `${day(friday)}T01:30:00Z` };
  const later = { end_datetime: `${day(friday - 1)}T23:00` };
  const byDay = seedSeries({ ...times, recurrence_rule: 'FREQ=WEEKLY;BYDAY=FR;COUNT=4' });
  const withException = seedSeries(times);
  const third = (await occurrencesOf(withException))[2];
  await call('update_event', { event_id: withException, apply_to: 'occurrence', recurrence_id: third.recurrence_id, title: 'Moved' });

  const before = allEvents();
  for (const event_id of [byDay, withException]) {
    for (const change of [later, { all_day: true }, { start_datetime: `${day(friday - 1)}T18:00` }]) {
      await refused('update_event', { event_id, apply_to: 'series', ...change }, /Nothing was changed.*another day/);
    }
  }
  assert.deepEqual(allEvents(), before);
  await call('update_event', { event_id: byDay, apply_to: 'series', title: 'Renamed' });
  assert.equal(row('calendar_events', byDay).start_datetime, times.start_datetime);

  // With a zone of its own the series is counted in that zone, before and after.
  const zoned = seedSeries({ ...times, external_source: 'google', tzid: 'America/New_York', recurrence_rule: 'FREQ=WEEKLY;BYDAY=TH;COUNT=4' });
  const starts = () => expandRecurringEvents([row('calendar_events', zoned)], day(0), day(60), null, { householdZone: 'America/New_York' })
    .map((/** @type {any} */ o) => shown(o.start_datetime, 'America/New_York'));
  const startsBefore = starts();
  assert.equal(startsBefore.length, 4);
  await call('update_event', { event_id: zoned, apply_to: 'series', ...later });
  assert.deepEqual(starts(), startsBefore);
}));

test('a moved record takes the reminder of the caller along, or says that it stayed where it was', async () => {
  const start = { start_datetime: `${day(2)}T12:00`, end_datetime: `${day(2)}T13:00` };
  /** @param {string} type @param {number} id */
  const own = (type, id) => db.prepare('SELECT remind_at FROM reminders WHERE entity_type = ? AND entity_id = ? AND created_by = ?').all(type, id, OWNER);

  // The route itself moves the reminder (#4184).
  for (const [choice, id] of /** @type {[object, number][]} */ ([
    [{}, seedEvent()],
    [{ apply_to: 'series' }, seedSeries({ external_source: 'google' })],
    [{ apply_to: 'series' }, seedSeries()],
  ])) {
    const before = own('event', id);
    assert.equal(before.length, 1);
    assert.ok(!('reminders_unchanged' in await call('update_event', { event_id: id, ...choice, title: 'X', end_datetime: `${day(2)}T11:30` })));
    assert.ok(!('reminders_unchanged' in await call('update_event', { event_id: id, ...choice, start_datetime: `${day(2)}T10:00` })), 'the same time again');
    assert.ok(!('reminders_unchanged' in await call('update_event', { event_id: id, ...choice, ...start })));
    assert.equal(own('event', id)[0].remind_at, `${day(2)}T08:00:00`);
    db.prepare("DELETE FROM reminders WHERE entity_type = 'event' AND entity_id = ?").run(id);
    assert.ok(!('reminders_unchanged' in await call('update_event', { event_id: id, ...choice, start_datetime: `${day(2)}T09:00` })), 'no reminder');
  }

  // The reminder of a series belongs to its first occurrence, not to the third.
  const series = seedSeries();
  const [first, , third] = await occurrencesOf(series);
  for (const [occurrence, expected] of [[first, true], [third, undefined]]) {
    const date = occurrence.start_datetime.slice(0, 10);
    const answer = await call('update_event', { event_id: series, apply_to: 'occurrence', recurrence_id: occurrence.recurrence_id, start_datetime: `${date}T12:00`, end_datetime: `${date}T13:00` });
    assert.equal(answer.reminders_unchanged, expected);
  }

  // In UTC a day is always 24 hours.
  await inHousehold('UTC', async () => {
    const task = seedTask();
    assert.ok(!('reminders_unchanged' in await call('update_task', { task_id: task, due_date: day(4) })));
    db.prepare("INSERT INTO reminders (entity_type, entity_id, remind_at, created_by) VALUES ('task', ?, ?, ?)").run(task, `${day(4)}T06:00:00`, OWNER);
    const at = () => own('task', task)[0].remind_at;
    assert.ok(!('reminders_unchanged' in await call('update_task', { task_id: task, title: 'X', due_date: day(4) })));
    assert.equal(at(), `${day(4)}T06:00:00`);
    assert.ok(!('reminders_unchanged' in await call('update_task', { task_id: task, due_date: day(5) })));
    assert.equal(at(), `${day(5)}T06:00:00`);
    assert.ok(!('reminders_unchanged' in await call('update_task', { task_id: task, due_time: '18:00' })));
    assert.equal(at(), `${day(5)}T14:00:00`);
    assert.ok(!('reminders_unchanged' in await call('update_task', { task_id: task, due_date: null })));
    assert.deepEqual(own('task', task), []);

    // A stray reminder on a task without a due date has no distance to follow.
    db.prepare("INSERT INTO reminders (entity_type, entity_id, remind_at, created_by) VALUES ('task', ?, ?, ?)").run(task, `${day(4)}T06:00:00`, OWNER);
    assert.equal((await call('update_task', { task_id: task, due_date: day(5) })).reminders_unchanged, true);
    assert.equal(at(), `${day(4)}T06:00:00`);
  });
});

test('an occurrence with a reminder of its own takes it along and says nothing', async () => {
  const series = seedSeries();
  const { recurrence_id, start_datetime } = (await occurrencesOf(series))[2];
  const date = start_datetime.slice(0, 10);
  const { id: child } = await call('update_event', { event_id: series, apply_to: 'occurrence', recurrence_id, title: 'Own' });
  db.prepare("UPDATE calendar_events SET overridden_fields = '[\"title\",\"reminders\"]' WHERE id = ?").run(child);
  db.prepare("INSERT INTO reminders (entity_type, entity_id, remind_at, created_by) VALUES ('event', ?, ?, ?)").run(child, `${date}T06:00:00`, OWNER);
  const answer = await call('update_event', { event_id: child, apply_to: 'occurrence', start_datetime: `${date}T12:00`, end_datetime: `${date}T13:00` });
  assert.ok(!('reminders_unchanged' in answer));
  assert.equal(db.prepare('SELECT remind_at FROM reminders WHERE entity_id = ? AND created_by = ?').get(child, OWNER).remind_at, `${date}T08:00:00`);
});

test('the descriptions name what a model cannot see for itself', async () => {
  const { tools } = await rpc(owner, 'tools/list');
  /** @param {string} name */
  const text = (name) => tools.find((/** @type {any} */ tool) => tool.name === name).description;
  for (const name of ['update_event', 'update_task']) assert.match(text(name), /moves (the|its) reminders.*same distance.*reminders_unchanged/i);
  for (const name of ['list_upcoming_events', 'update_event']) assert.match(text(name), /synced series may refuse.*tell the user.*never/i);
  assert.match(text('update_event'), /subscribed calendar.*no longer/i);
  assert.match(text('complete_task'), /next_due_date null.*not mean/i);
});

// ── Tasks ────────────────────────────────────────────────────────────────────

test('update_task: what is left out stays, null clears', async () => {
  const id = seedTask({ is_recurring: 1, recurrence_rule: 'FREQ=WEEKLY', points: 7, assigned_to: MEMBER, locked: 1, countdown: 1 });
  const subtask = seedTask({ parent_task_id: id, title: 'Step' });
  for (const user of [MEMBER, OWNER]) db.prepare('INSERT INTO task_assignments (task_id, user_id) VALUES (?, ?)').run(id, user);
  db.prepare("INSERT INTO reminders (entity_type, entity_id, remind_at, created_by) VALUES ('task', ?, ?, ?)").run(id, `${day(3)}T06:00:00`, OWNER);
  await call('update_task', { task_id: id, tags: ['Home', 'Garden, yard'] });
  const related = () => [
    db.prepare('SELECT * FROM task_assignments WHERE task_id = ? ORDER BY user_id').all(id),
    db.prepare('SELECT * FROM task_tags WHERE task_id = ? ORDER BY 1, 2').all(id),
    db.prepare("SELECT * FROM reminders WHERE entity_type = 'task' AND entity_id = ?").all(id),
    row('tasks', subtask),
  ];
  const before = row('tasks', id);
  const relatedBefore = related();
  assert.deepEqual(relatedBefore.slice(0, 3).map((rows) => rows.length), [2, 2, 1]);

  assert.deepEqual(await call('update_task', { task_id: id, title: 'Renamed' }), {
    id, title: 'Renamed', status: 'open', priority: 'high', category: 'misc', due_date: day(3), due_time: '10:00', tags: ['Garden, yard', 'Home'],
  });
  assertOnlyChanged(row('tasks', id), before, ['title']);
  assert.deepEqual(related(), relatedBefore);

  const cleared = await call('update_task', { task_id: id, description: null, due_time: null, tags: null, priority: null });
  assert.deepEqual([cleared.due_time, cleared.tags, cleared.priority, cleared.due_date], [null, [], 'none', day(3)]);
  assert.equal(row('tasks', id).description, null);
  assert.equal((await call('update_task', { task_id: seedTask(), due_date: null })).due_date, null);

  for (const field of ['title', 'category']) await refused('update_task', { task_id: id, [field]: null }, new RegExp(`${field} cannot be cleared`));
  await refused('update_task', { task_id: id, due_date: '' }, /due_date is empty. Send null/);
  await refused('update_task', { task_id: id }, /Nothing to change/);
  assert.equal(row('tasks', id).title, 'Renamed');
});

test('complete_task twice is once, also for a repeating task and a routine', async () => {
  for (const extra of [{}, { is_recurring: 1, recurrence_rule: 'FREQ=WEEKLY' }, { is_recurring: 1, recurrence_rule: 'FREQ=DAILY', is_routine: 1, due_date: day(0), due_time: null }]) {
    const title = `Tick ${JSON.stringify(extra)}`;
    const id = seedTask({ title, ...extra });
    const answer = await call('complete_task', { task_id: id });
    assert.deepEqual(Object.keys(answer), ['id', 'status', 'next_due_date']);
    assert.equal(answer.status, 'done');
    // Without updated_at: the second call writes the same values again, and that may be a second later.
    const state = () => [db.prepare('SELECT * FROM tasks WHERE title = ? ORDER BY id').all(title).map((/** @type {any} */ task) => ({ ...task, updated_at: null })), db.prepare('SELECT * FROM task_completions WHERE task_id = ?').all(id)];
    const once = state();
    assert.equal(once[0].length, 'is_recurring' in extra ? 2 : 1);
    await call('complete_task', { task_id: id });
    assert.deepEqual(state(), once, title);
  }
});

// ── Shopping and meals ───────────────────────────────────────────────────────

test('check_shopping_item ticks off, twice is once, false puts it back', async () => {
  const list = Number(db.prepare("INSERT INTO shopping_lists (name, created_by) VALUES ('Weekly', ?)").run(OWNER).lastInsertRowid);
  const category = db.prepare('SELECT name FROM shopping_categories ORDER BY id LIMIT 1').get().name;
  const id = Number(db.prepare("INSERT INTO shopping_items (list_id, name, quantity, category, notes, price_cents) VALUES (?, 'Milk', '2', ?, ?, 199)").run(list, category, SECRET).lastInsertRowid);
  for (const args of [{}, {}, { checked: true }]) {
    assert.deepEqual(await call('check_shopping_item', { item_id: id, ...args }), { id, name: 'Milk', quantity: '2', category, is_checked: 1 });
  }
  await refused('check_shopping_item', { item_id: id, checked: 'false' }, /checked must be true or false/);
  assert.equal(row('shopping_items', id).is_checked, 1);
  assert.equal((await call('check_shopping_item', { item_id: id, checked: false })).is_checked, 0);
  const item = row('shopping_items', id);
  assert.deepEqual([item.notes, item.price_cents], [SECRET, 199]);
});

const MEAL_KEYS = ['id', 'date', 'meal_type', 'title', 'start_time', 'duration_minutes', 'cook_name', 'recipe_id'];

test('plan_meal and list_meals: the week is read, notes and ingredients stay out, a key makes a repeat safe', async () => {
  const args = { date: '2031-03-05', meal_type: 'dinner', title: 'Soup', notes: SECRET, idempotency_key: 'meal-1' };
  const meal = await call('plan_meal', args);
  assert.deepEqual(Object.keys(meal), MEAL_KEYS);
  assert.deepEqual([meal.date, meal.meal_type, meal.title], ['2031-03-05', 'dinner', 'Soup']);
  assert.equal(row('meals', meal.id).notes, SECRET);
  assert.equal((await call('plan_meal', args)).id, meal.id);
  db.prepare("INSERT INTO meal_ingredients (meal_id, name) VALUES (?, ?)").run(meal.id, SECRET);

  const week = await call('list_meals', { week: '2031-03-05' });
  assert.deepEqual(week, { week_start: '2031-03-03', week_end: '2031-03-09', meals: [meal] });
  assert.deepEqual((await call('list_meals', { week: '2031-03-12' })).meals, []);
  assert.deepEqual(Object.keys(await call('list_meals')), ['week_start', 'week_end', 'meals']);

  for (const field of ['date', 'meal_type', 'title']) await refused('plan_meal', { ...args, [field]: '' }, new RegExp(`${field} is required`));
  await refused('plan_meal', { ...args, meal_type: 'brunch', idempotency_key: null }, /./);
  await refused('list_meals', { week: 'next' }, /./);
});

// ── Search ───────────────────────────────────────────────────────────────────

test('search answers with the hits of four modules, picked and without an excerpt', async () => {
  const word = 'Zebrafish';
  const text = `${SECRET} ${word}`;
  const task = seedTask({ title: `${word} task`, description: text });
  const hidden = seedTask({ title: 'Found by its description', description: text });
  const single = seedEvent({ title: `${word} event`, description: text });
  const series = seedSeries({ title: `${word} series`, description: text });
  const list = Number(db.prepare("INSERT INTO shopping_lists (name, created_by) VALUES ('Zoo', ?)").run(OWNER).lastInsertRowid);
  db.prepare('INSERT INTO shopping_items (list_id, name, notes) VALUES (?, ?, ?)').run(list, `${word} food`, text);
  db.prepare('INSERT INTO recipes (title, notes, created_by) VALUES (?, ?, ?)').run(`${word} pie`, text, OWNER);
  db.prepare("INSERT INTO birthdays (name, birth_date, notes, created_by) VALUES (?, '2000-02-03', ?, ?)").run(`${word} Fred`, text, OWNER);
  db.prepare("INSERT INTO notes (title, content, created_by) VALUES (?, ?, ?)").run(`${word} note`, text, OWNER);
  db.prepare("INSERT INTO contacts (name, notes) VALUES (?, ?)").run(`${word} contact`, text);

  // The route has the other hits and the excerpts, so leaving them out is this tool's doing.
  const raw = await (await fetch(`${baseUrl}/api/v1/search?q=${word}`, { headers: { Authorization: `Bearer ${owner}` } })).json();
  assert.equal(raw.notes.length, 1);
  assert.equal(raw.contacts.length, 1);
  assert.ok(JSON.stringify(raw).includes(SECRET));

  const found = await call('search', { query: word });
  assert.deepEqual(Object.keys(found), ['tasks', 'events', 'items', 'recipes', 'birthdays']);
  assert.deepEqual(found.tasks.map((/** @type {any} */ t) => t.id).sort(), [task, hidden].sort());
  assert.deepEqual(Object.keys(found.tasks[0]), ['id', 'title', 'status', 'priority', 'due_date', 'archived_at']);
  const hit = (/** @type {number} */ id) => found.events.find((/** @type {any} */ e) => e.id === id);
  assert.deepEqual(Object.keys(hit(single)), ['id', 'title', 'start_datetime', 'all_day']);
  assert.deepEqual([hit(series).is_recurring, hit(series).series_id], [true, series]);
  assert.deepEqual(Object.keys(found.items[0]), ['id', 'title', 'list_id']);
  assert.deepEqual(Object.keys(found.recipes[0]), ['id', 'title']);
  assert.deepEqual(Object.keys(found.birthdays[0]), ['id', 'title', 'birth_date', 'year_unknown', 'kind']);

  // `search:read` opens the search, not the modules behind it.
  const narrow = await call('search', { query: word }, tokenFor(OWNER, ['search:read', 'shopping:read']));
  assert.deepEqual(Object.entries(narrow).map(([bucket, hits]) => [bucket, hits.length]), [['tasks', 0], ['events', 0], ['items', 1], ['recipes', 0], ['birthdays', 0]]);
  for (const query of [undefined, null, 'a', ' a ', ['ab'], { a: 1 }]) await refused('search', { query }, /at least 2 characters/);
});

test('every search type belongs to a module a connected app can be given', async () => {
  const { SEARCH_BUCKETS } = await import('../server/mcp/everyday-tools.ts');
  const { isAiScopeModule } = await import('../server/scopes.js');
  const { SEARCH_MODULES } = await import('../server/services/search.js');
  assert.deepEqual(Object.entries(SEARCH_BUCKETS).map(([bucket, { module }]) => [bucket, module]),
    [['tasks', 'tasks'], ['events', 'calendar'], ['items', 'shopping'], ['recipes', 'meals'], ['birthdays', 'calendar']]);
  for (const { module } of Object.values(SEARCH_BUCKETS)) {
    assert.ok(isAiScopeModule(module) && [...SEARCH_MODULES].some((searched) => searched === module), module);
  }
});

// ── Ids ──────────────────────────────────────────────────────────────────────

test('a wrong id is refused before any request to the API', async () => {
  const series = seedSeries();
  /** @type {string[]} */
  const seen = [];
  const spy = (/** @type {import('node:http').IncomingMessage} */ req) => { if (req.url !== '/mcp') seen.push(`${req.method} ${req.url}`); };
  server.on('request', spy);
  try {
    for (const id of [undefined, null, '', 0, -1, 1.5, '1.5', '01', '1/status', '../1', '1?x=1', ' 1', true, [1], { id: 1 }, 1e21, '99999999999999999999']) {
      await refused('update_task', { task_id: id, title: 'X' }, /task_id must be a positive integer/);
      await refused('complete_task', { task_id: id }, /task_id must be a positive integer/);
      await refused('check_shopping_item', { item_id: id }, /item_id must be a positive integer/);
      await refused('update_event', { event_id: id, title: 'X' }, /event_id must be a positive integer/);
    }
    for (const recurrence_id of ['', '..', '../../tasks/1', '2026-02-30', '2026-01-01/following', '2026-01-01T10:00', '2026-01-01T25:00:00', 20260101, ['2026-01-01'], {}]) {
      await refused('update_event', { event_id: series, apply_to: 'occurrence', recurrence_id, title: 'X' }, /recurrence_id must be the value/);
    }
    assert.deepEqual(seen, []);
  } finally {
    server.off('request', spy);
  }
  // Well formed, but no occurrence of this series: the route says so.
  await refused('update_event', { event_id: series, apply_to: 'occurrence', recurrence_id: '1999-01-01', title: 'X' }, /does not belong to this series/);
});

// ── Rights ───────────────────────────────────────────────────────────────────

/** @type {[string, string, object][]} tool, the scope it needs, arguments that would work */
const TOOLS = [
  ['update_task', 'tasks:write', { task_id: 1, title: 'X' }],
  ['complete_task', 'tasks:write', { task_id: 1 }],
  ['check_shopping_item', 'shopping:write', { item_id: 1 }],
  ['update_event', 'calendar:write', { event_id: 1, title: 'X' }],
  ['list_meals', 'meals:read', {}],
  ['plan_meal', 'meals:write', { date: '2031-05-05', meal_type: 'lunch', title: 'X' }],
  ['search', 'search:read', { query: 'Zebrafish' }],
];
/** @param {string} token @returns {Promise<string[]>} */
const listed = async (token) => (await rpc(token, 'tools/list')).tools.map((/** @type {any} */ t) => t.name);

test('without the scope a tool is neither listed nor callable, with it it is listed', async () => {
  const every = TOOLS.map(([, scope]) => scope);
  for (const [name, scope, args] of TOOLS) {
    const module = scope.split(':')[0];
    // Reading is not enough for a writing tool; a reading tool loses its module.
    const without = scope.endsWith(':write') ? [`${module}:read`] : every.filter((s) => !s.startsWith(`${module}:`));
    const token = tokenFor(OWNER, without);
    assert.ok(!(await listed(token)).includes(name), name);
    await refused(name, args, /not permitted/, token);
    assert.ok((await listed(tokenFor(OWNER, [scope]))).includes(name), name);
  }
});

test('a member without the module right neither sees nor calls the tool, and finds nothing', async () => {
  const token = tokenFor(LOCKED_OUT);
  const names = await listed(token);
  for (const [name, , args] of TOOLS.filter(([tool]) => tool !== 'search')) {
    assert.ok(!names.includes(name), name);
    await refused(name, args, /not permitted/, token);
  }
  assert.deepEqual(await call('search', { query: 'Zebrafish' }, token), { tasks: [], events: [], items: [], recipes: [], birthdays: [] });
});

test('a member who may not change a record gets the refusal of the route', async () => {
  const locked = seedTask({ locked: 1 });
  const hidden = seedTask({ visibility: 'private' });
  const hiddenSeries = seedSeries({ visibility: 'private' });
  db.prepare('DELETE FROM event_assignments WHERE event_id = ?').run(hiddenSeries);
  const foreign = seedEvent();
  db.prepare('DELETE FROM event_assignments WHERE event_id = ?').run(foreign);
  db.prepare(`
    INSERT INTO access_permissions (subject_type, subject_id, resource_type, resource_key, access)
    VALUES ('user', ?, 'capability', 'calendar_edit_others', 'none')
  `).run(String(MEMBER));
  const before = [allEvents(), row('tasks', locked), row('tasks', hidden)];

  await refused('update_task', { task_id: locked, title: 'X' }, /locked/i, member);
  await refused('update_task', { task_id: hidden, title: 'X' }, /Task not found/, member);
  await refused('complete_task', { task_id: hidden }, /Task not found/, member);
  await refused('update_event', { event_id: foreign, title: 'X' }, /reason: /, member);
  // Nothing says that there is a series behind an event that cannot be seen.
  await refused('update_event', { event_id: hiddenSeries, title: 'X' }, /not found/i, member);
  await refused('update_event', { event_id: hiddenSeries, title: 'X', apply_to: 'series', start_datetime: '2031-01-01' }, /not found/i, member);
  assert.deepEqual([allEvents(), row('tasks', locked), row('tasks', hidden)], before);
});
