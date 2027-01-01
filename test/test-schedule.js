process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret';
process.env.DB_PATH = ':memory:';

import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { readFileSync } from './read-source.js';
import { register } from 'node:module';
import express from 'express';
import { get } from '../server/db.js';
import scheduleRouter, { isStillReferenced, validateFieldValues, fieldValuesFor } from '../server/routes/schedule.js';
import { cyclePosition, resolveEntries } from '../server/services/schedule.js';
import { parseHtml, select } from './fake-dom.js';
import { litDocument } from './lit-markup.js';
import { scheduleSource, scheduleCss as readScheduleCss } from './schedule-source.js';

// Fuer die Verhaltenstests von overrideGroups()/rangeDifference() unten - laedt
// public/pages/schedule/index.ts als echtes Modul statt nur seinen Quelltext zu lesen.
register('./test-browser-loader.mjs', import.meta.url);

const database = get();
database.prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES ('schedule-alice', 'Alice', 'x', 'member')").run();
database.prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES ('schedule-bob', 'Bob', 'x', 'member')").run();
database.prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES ('schedule-admin', 'Admin', 'x', 'admin')").run();

const ALICE = { id: 1, role: 'member' };
const BOB = { id: 2, role: 'member' };
const ADMIN = { id: 3, role: 'admin' };
const typeId = database.prepare("INSERT INTO schedule_shift_types (name, start_time, end_time, color) VALUES ('Early', '06:00', '14:00', '#6C3AED')").run().lastInsertRowid;
const patternId = database.prepare("INSERT INTO schedule_patterns (user_id, name, anchor_date, cycle_length) VALUES (1, 'Eight day', '2026-09-01', 8)").run().lastInsertRowid;
database.prepare('INSERT INTO schedule_pattern_days (pattern_id, position, shift_type_id) VALUES (?, ?, ?)').run(patternId, 7, typeId);

const patterns = () => database.prepare('SELECT * FROM schedule_patterns WHERE user_id = 1').all();
// Ein Array je Schluessel, nicht eine einzelne Zeile - ein Zyklustag kann
// mehrere Klassen tragen (Stundenplan), resolveEntries() erwartet das jetzt so.
function days() {
  const map = new Map();
  for (const row of database.prepare('SELECT * FROM schedule_pattern_days').all()) {
    const key = `${row.pattern_id}:${row.position}`;
    if (map.has(key)) map.get(key).push(row);
    else map.set(key, [row]);
  }
  return map;
}
function resolve(from, to, overrides = database.prepare('SELECT * FROM schedule_overrides WHERE user_id = 1').all()) {
  return resolveEntries({ from, to, userId: 1, patterns: patterns(), patternDays: days(), overrides });
}

test('cycle position handles dates before the anchor', () => {
  assert.equal(cyclePosition('2026-09-01', 8, '2026-08-31'), 7);
  assert.equal(resolve('2026-08-31', '2026-08-31').entries[0].shift_type_id, typeId);
});

test('a NULL override explicitly makes a scheduled day free and deleting it restores the pattern', () => {
  database.prepare('INSERT INTO schedule_overrides (user_id, date_key, shift_type_id) VALUES (1, ?, NULL)').run('2026-09-01');
  assert.equal(resolve('2026-09-01', '2026-09-01').entries[0].is_free, true);
  database.prepare('DELETE FROM schedule_overrides WHERE user_id = 1 AND date_key = ?').run('2026-09-01');
  assert.equal(resolve('2026-09-01', '2026-09-01').entries[0].source, 'pattern');
});

test('override beats pattern, and a pattern beats nothing', () => {
  const result = resolveEntries({
    from: '2026-10-01', to: '2026-10-01', userId: 1,
    patterns: [{ id: 44, anchor_date: '2026-10-01', cycle_length: 1, valid_from: null, valid_until: null }],
    patternDays: new Map([['44:0', [{ id: 999, shift_type_id: typeId }]]]),
    overrides: [{ id: 55, date_key: '2026-10-01', shift_type_id: null, note: 'Vacation' }],
  });
  assert.equal(result.entries[0].source, 'override');
  assert.equal(result.entries[0].is_free, true);
  const noPattern = resolveEntries({ from: '2026-10-01', to: '2026-10-01', userId: 1, patterns: [], patternDays: new Map(), overrides: [] });
  assert.deepEqual(noPattern.entries, []);
});

// A timetable's whole point: one cycle position, several classes at
// different times. Each row keeps its own stable pattern_day_id (the
// disambiguator reminders/ICS rely on to give each class its own anchor/UID),
// and an empty position still resolves to exactly one free-day entry, never
// zero - the same placeholder a single-class pattern has always produced.
test('a pattern day can carry several classes, each its own entry with its own pattern_day_id', () => {
  const bioType = database.prepare("INSERT INTO schedule_shift_types (name, start_time, end_time, color) VALUES ('Bio', '09:00', '10:00', '#123456')").run().lastInsertRowid;
  const result = resolveEntries({
    from: '2026-11-02', to: '2026-11-02', userId: 1,
    patterns: [{ id: 77, anchor_date: '2026-11-02', cycle_length: 7, valid_from: null, valid_until: null }],
    patternDays: new Map([['77:0', [{ id: 501, shift_type_id: typeId }, { id: 502, shift_type_id: bioType }]]]),
    overrides: [],
  });
  assert.equal(result.entries.length, 2, 'both classes on the day must resolve, not just the last one');
  assert.deepEqual(result.entries.map((e) => e.shift_type_id).sort(), [bioType, typeId].sort());
  assert.deepEqual(result.entries.map((e) => e.pattern_day_id).sort(), [501, 502]);
  assert.ok(result.entries.every((e) => e.source === 'pattern' && e.position === 0));

  const empty = resolveEntries({
    from: '2026-11-02', to: '2026-11-02', userId: 1,
    patterns: [{ id: 77, anchor_date: '2026-11-02', cycle_length: 7, valid_from: null, valid_until: null }],
    patternDays: new Map(),
    overrides: [],
  });
  assert.equal(empty.entries.length, 1, 'zero classes must still resolve to one explicit free day, not zero entries');
  assert.equal(empty.entries[0].is_free, true);
  assert.equal(empty.entries[0].pattern_day_id, null);
});

test('a referenced shift type cannot be deleted', () => {
  assert.throws(() => database.prepare('DELETE FROM schedule_shift_types WHERE id = ?').run(typeId));
});

test('calendar day arithmetic remains stable across DST', () => {
  assert.equal(cyclePosition('2026-03-27', 8, '2026-03-30'), 3);
});

const { defaultEmptyBody } = await import('../server/middleware/empty-body.js');
const { createErrorHandler } = await import('../server/middleware/error-handler.js');
let actor = ALICE;
const app = express();
app.use((req, _res, next) => {
  req.authUserId = actor.id;
  req.authRole = actor.role;
  // cookieSession: a session sent along with an API token - requireAuth then
  // takes authUserId/authRole from the token, req.session stays the session.
  req.session = /** @type {any} */ (actor).cookieSession ?? { userId: actor.id, role: actor.role };
  next();
});
app.use(express.json());
app.use(defaultEmptyBody);
// The real prefixes, in the mount order of server/index.js: validateRequest()
// finds its operation by `req.baseUrl` (#2810).
app.use('/api/v1/schedule', scheduleRouter);
app.use(createErrorHandler({ warn: () => {}, error: () => {} }));
const server = app.listen(0, '127.0.0.1');
const baseUrl = await new Promise((resolveServer) => server.on('listening', () => resolveServer(`http://127.0.0.1:${server.address().port}/api/v1/schedule`)));
test.after(() => server.close());

async function call(/** @type {any} */ method, /** @type {any} */ path, /** @type {any} */ { as = ALICE, body } = {}) {
  actor = as;
  const headers = body === undefined ? {} : { 'Content-Type': 'application/json' };
  const response = await fetch(`${baseUrl}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const contentType = response.headers.get('content-type') || '';
  return { status: response.status, body: contentType.includes('application/json') ? await response.json() : null };
}

test('GET /household-members lists real members only, never staff or split-expense guests', async () => {
  const workerUserId = database.prepare(
    "INSERT INTO users (username, display_name, password_hash, role) VALUES ('schedule-worker', 'Worker', 'x', 'member')"
  ).run().lastInsertRowid;
  database.prepare('INSERT INTO housekeeping_workers (user_id) VALUES (?)').run(workerUserId);

  const guestUserId = database.prepare(
    "INSERT INTO users (username, display_name, password_hash, role) VALUES ('schedule-guest', 'Guest', 'x', 'member')"
  ).run().lastInsertRowid;
  const groupId = database.prepare(
    "INSERT INTO expense_groups (name, default_currency, created_by) VALUES ('Overview test group', 'EUR', ?)"
  ).run(ADMIN.id).lastInsertRowid;
  database.prepare('INSERT INTO split_expense_guest_users (user_id, group_id, created_by) VALUES (?, ?, ?)').run(guestUserId, groupId, ADMIN.id);

  const response = await call('GET', '/household-members', { as: ALICE });
  assert.equal(response.status, 200);
  const ids = response.body.data.map((row) => row.id);
  assert.ok(ids.includes(ALICE.id), 'an ordinary member is offered');
  assert.ok(!ids.includes(workerUserId), 'a housekeeping worker is never offered');
  assert.ok(!ids.includes(guestUserId), 'a split-expense guest is never offered');
});

test('entries are household-readable, include type data, and never materialize calendar events', async () => {
  const nightType = database.prepare("INSERT INTO schedule_shift_types (name, short_code, start_time, end_time, color) VALUES ('Night', 'N', '22:00', '06:00', '#123456')").run().lastInsertRowid;
  const bobPattern = database.prepare("INSERT INTO schedule_patterns (user_id, name, anchor_date, cycle_length) VALUES (2, 'Nights', '2026-10-01', 1)").run().lastInsertRowid;
  database.prepare('INSERT INTO schedule_pattern_days (pattern_id, position, shift_type_id) VALUES (?, 0, ?)').run(bobPattern, nightType);
  const before = database.prepare('SELECT count(*) AS count FROM calendar_events').get().count;
  const response = await call('GET', '/entries?from=2026-10-01&to=2026-10-01', { as: ALICE });
  assert.equal(response.status, 200);
  const entry = response.body.data.entries.find((item) => item.user_id === BOB.id);
  assert.equal(entry.date_key, '2026-10-01', 'overnight shift remains on its start day');
  assert.equal(entry.shift_type.short_code, 'N');
  assert.equal(entry.crosses_midnight, true);
  const fullDayType = database.prepare("INSERT INTO schedule_shift_types (name, short_code, start_time, end_time, color) VALUES ('Full day', '24', '10:00', '10:00', '#654321')").run().lastInsertRowid;
  const fullDayPattern = database.prepare("INSERT INTO schedule_patterns (user_id, name, anchor_date, cycle_length) VALUES (2, 'Full day', '2026-10-02', 1)").run().lastInsertRowid;
  database.prepare('INSERT INTO schedule_pattern_days (pattern_id, position, shift_type_id) VALUES (?, 0, ?)').run(fullDayPattern, fullDayType);
  const fullDay = await call('GET', '/entries?from=2026-10-02&to=2026-10-02&user_id=2', { as: ALICE });
  assert.equal(fullDay.body.data.entries[0].crosses_midnight, true, 'equal start/end is a 24-hour shift');
  assert.equal(database.prepare('SELECT count(*) AS count FROM calendar_events').get().count, before);
});

// Migration 189: GET /entries embeds each resolved entry's field_values (keyed
// by the RIGHT id column for its source - pattern_day_id/override_id/extra_id
// are three different lookups, see scheduleData()) and each shift_type's own
// attached-field list, so the frontend never needs a second round trip to
// know what to show or how to label it.
test('GET /entries embeds field_values (keyed correctly per source) and each shift type\'s attached fields', async () => {
  const type = database.prepare("INSERT INTO schedule_shift_types (name, start_time, end_time, color) VALUES ('Period 3', '09:55', '10:40', '#111111')").run().lastInsertRowid;
  const room = database.prepare("INSERT INTO schedule_custom_fields (name) VALUES ('Room')").run().lastInsertRowid;
  database.prepare('INSERT INTO schedule_shift_type_fields (shift_type_id, custom_field_id, position, show_in_overlay) VALUES (?, ?, 0, 1)').run(type, room);

  const pattern = database.prepare("INSERT INTO schedule_patterns (user_id, name, anchor_date, cycle_length) VALUES (1, 'Fields entries', '2026-11-01', 1)").run().lastInsertRowid;
  const dayId = database.prepare('INSERT INTO schedule_pattern_days (pattern_id, position, shift_type_id) VALUES (?, 0, ?)').run(pattern, type).lastInsertRowid;
  database.prepare("INSERT INTO schedule_custom_field_values (entry_type, entry_id, custom_field_id, value) VALUES ('pattern_day', ?, ?, 'Room 1')").run(dayId, room);

  database.prepare('INSERT INTO schedule_overrides (user_id, date_key, shift_type_id) VALUES (1, ?, ?)').run('2026-11-02', type);
  const overrideId = database.prepare('SELECT id FROM schedule_overrides WHERE user_id = 1 AND date_key = ?').get('2026-11-02').id;
  database.prepare("INSERT INTO schedule_custom_field_values (entry_type, entry_id, custom_field_id, value) VALUES ('override', ?, ?, 'Room 2')").run(overrideId, room);

  database.prepare('INSERT INTO schedule_extra_shifts (user_id, date_key, shift_type_id) VALUES (1, ?, ?)').run('2026-11-01', type);
  const extraId = database.prepare('SELECT id FROM schedule_extra_shifts WHERE user_id = 1 AND date_key = ?').get('2026-11-01').id;
  database.prepare("INSERT INTO schedule_custom_field_values (entry_type, entry_id, custom_field_id, value) VALUES ('extra_shift', ?, ?, 'Room 3')").run(extraId, room);

  const response = await call('GET', '/entries?from=2026-11-01&to=2026-11-02&user_id=1', { as: ALICE });
  assert.equal(response.status, 200);
  const byDate = Object.fromEntries(response.body.data.entries.map((e) => [`${e.date_key}:${e.source}`, e]));

  assert.deepEqual(byDate['2026-11-01:pattern'].field_values, { [room]: 'Room 1' });
  assert.deepEqual(byDate['2026-11-02:override'].field_values, { [room]: 'Room 2' });
  assert.deepEqual(byDate['2026-11-01:extra'].field_values, { [room]: 'Room 3' }, 'the extra keys off extra_id, not pattern_day_id, even on the same date as the pattern entry');
  assert.deepEqual(byDate['2026-11-01:pattern'].shift_type.fields, [{ id: room, name: 'Room', position: 0, show_in_overlay: true }]);
});

// fieldValuesFor() chunks its IN(...) lookup at FIELD_VALUES_CHUNK_SIZE (500,
// see the comment above it in schedule.js) instead of binding every id in one
// statement - SQLite caps bound placeholders per statement (historically 999,
// some builds up to ~32766), and a household with enough overrides/extras
// would eventually hit it, taking down GET /overrides and GET /extras with a
// throwing prepare(). 600 rows (500 + 100) exercises exactly two chunks
// without needing tens of thousands of rows to prove chunking works at all.
test('fieldValuesFor() resolves an entry-id list larger than one chunk without throwing', () => {
  const type = database.prepare("INSERT INTO schedule_shift_types (name, start_time, end_time, color) VALUES ('Chunk type', '08:00', '09:00', '#080808')").run().lastInsertRowid;
  const field = database.prepare("INSERT INTO schedule_custom_fields (name) VALUES ('Chunk field')").run().lastInsertRowid;
  // Attached: a value of a field the shift type does not carry is not read (see fieldValuesFor()).
  database.prepare('INSERT INTO schedule_shift_type_fields (shift_type_id, custom_field_id, position) VALUES (?, ?, 0)').run(type, field);
  const COUNT = 600;
  const insertOverride = database.prepare('INSERT INTO schedule_overrides (user_id, date_key, shift_type_id) VALUES (?, ?, ?)');
  const insertValue = database.prepare("INSERT INTO schedule_custom_field_values (entry_type, entry_id, custom_field_id, value) VALUES ('override', ?, ?, ?)");
  const ids = [];
  for (let i = 0; i < COUNT; i += 1) {
    // Plain UTC day arithmetic, independent of the code under test - 2028 is
    // otherwise unused by ALICE elsewhere in this file.
    const dateKey = new Date(Date.UTC(2028, 0, 1) + i * 86400000).toISOString().slice(0, 10);
    const overrideId = insertOverride.run(ALICE.id, dateKey, type).lastInsertRowid;
    insertValue.run(overrideId, field, `Value ${i}`);
    ids.push(overrideId);
  }

  const values = fieldValuesFor(database, 'override', ids);
  assert.equal(values.size, COUNT, 'every one of the 600 rows must resolve, across both chunks (500 + 100)');
  assert.equal(values.get(ids[0])[field], 'Value 0', 'the first row (first chunk) resolves correctly');
  assert.equal(values.get(ids[499])[field], 'Value 499', 'the 500th row (last of the first chunk) resolves correctly');
  assert.equal(values.get(ids[500])[field], 'Value 500', 'the 501st row (first of the second chunk) resolves correctly');
  assert.equal(values.get(ids[599])[field], 'Value 599', 'the last row (second chunk) resolves correctly');
});

test('members may write only themselves while admins may write any household schedule', async () => {
  const body = { user_id: BOB.id, name: 'Blocked', anchor_date: '2026-11-01', cycle_length: 7, is_active: true };
  const denied = await call('POST', '/patterns', { as: ALICE, body });
  assert.equal(denied.status, 403);
  const allowed = await call('POST', '/patterns', { as: ADMIN, body: { ...body, name: 'Admin pattern', is_active: false } });
  assert.equal(allowed.status, 201);
  assert.equal(allowed.body.data.is_active, 0);
  const self = await call('PUT', '/overrides/2026-11-03', { as: ALICE, body: { user_id: ALICE.id, shift_type_id: null, note: 'Vacation', field_values: {} } });
  assert.equal(self.status, 200);
  const foreign = await call('PUT', '/overrides/2026-11-03', { as: ALICE, body: { user_id: BOB.id, shift_type_id: null, note: null, field_values: {} } });
  assert.equal(foreign.status, 403);
});

test('a member API token sent next to an admin session may not write someone else\'s schedule; the admin session alone may', async () => {
  const body = { user_id: BOB.id, shift_type_id: null, note: 'Token probe', field_values: {} };
  try {
    const withToken = await call('PUT', '/overrides/2031-02-03', { as: { ...ALICE, cookieSession: { userId: ADMIN.id, role: 'admin' } }, body });
    assert.equal(withToken.status, 403, 'the gate judges by the token subject\'s role');
    const adminOnly = await call('PUT', '/overrides/2031-02-03', { as: ADMIN, body });
    assert.equal(adminOnly.status, 200);
  } finally {
    database.prepare('DELETE FROM schedule_overrides WHERE user_id = ? AND date_key = ?').run(BOB.id, '2031-02-03');
  }
});

// A shift type belongs to the household, not to a person: it shows up in every
// member's pattern. Anyone may add one - that takes nothing away from anybody -
// but renaming or deleting one is the owner's call, or an admin's. Without this
// any member could rename the family's early shift, and the delete went through
// on nothing but a valid id.
// `dateKeysInRange()` builds one string per day and `resolveEntries()` walks it
// once per household member, synchronously. `from=1000-01-01&to=9999-12-31` is
// roughly 3.3 million days - any signed-in member, or a token scoped to
// schedule:read, could have stalled the server with a single GET.
test('the entries range is capped, and the cap names itself', async () => {
  const huge = await call('GET', '/entries?from=1000-01-01&to=9999-12-31', { as: ALICE });
  assert.equal(huge.status, 400);
  assert.match(huge.body.error, /731 days/);

  // The boundary itself is inclusive on both ends: 731 keys, not 732.
  const atCap = await call('GET', '/entries?from=2026-01-01&to=2028-01-01', { as: ALICE });
  assert.equal(atCap.status, 200, '731 days must still be allowed');

  const overCap = await call('GET', '/entries?from=2026-01-01&to=2028-01-02', { as: ALICE });
  assert.equal(overCap.status, 400, '732 days must not');
});

// `fill` writes real rows, unlike every other range-taking route in this file
// which only reads - its cap (MAX_FILL_DAYS) is therefore its own constant,
// not a reuse of MAX_RANGE_DAYS, and deliberately much smaller (schedule.js
// justifies both numbers separately).
test('overrides can be filled across a date range, self or admin-on-behalf, capped and validated', async () => {
  const denied = await call('POST', '/overrides/fill', { as: ALICE, body: { user_id: BOB.id, from: '2027-03-01', to: '2027-03-05', shift_type_id: null } });
  assert.equal(denied.status, 403, 'a member cannot fill someone else\'s schedule');

  const inverted = await call('POST', '/overrides/fill', { as: ALICE, body: { user_id: ALICE.id, from: '2027-03-10', to: '2027-03-01', shift_type_id: null } });
  assert.equal(inverted.status, 400);
  assert.match(inverted.body.error, /from must be before to/);

  const overCap = await call('POST', '/overrides/fill', { as: ALICE, body: { user_id: ALICE.id, from: '2027-01-01', to: '2027-05-01', shift_type_id: null } });
  assert.equal(overCap.status, 400);
  assert.match(overCap.body.error, /100 days/);

  const badType = await call('POST', '/overrides/fill', { as: ALICE, body: { user_id: ALICE.id, from: '2027-03-01', to: '2027-03-02', shift_type_id: 999999 } });
  assert.equal(badType.status, 400);
  assert.match(badType.body.error, /shift_type_id does not exist/);

  // A pre-existing override in-range must be overwritten, not duplicated -
  // fill uses the same ON CONFLICT upsert as the single-date PUT.
  await call('PUT', '/overrides/2027-03-02', { as: ALICE, body: { user_id: ALICE.id, shift_type_id: typeId, note: 'stale', field_values: {} } });

  const filled = await call('POST', '/overrides/fill', { as: ALICE, body: { user_id: ALICE.id, from: '2027-03-01', to: '2027-03-05', shift_type_id: null, note: 'Vacation' } });
  assert.equal(filled.status, 200);
  assert.equal(filled.body.data.updated, 5, 'five inclusive days, from and to both count');

  const rows = database.prepare('SELECT date_key, shift_type_id, note FROM schedule_overrides WHERE user_id = ? AND date_key BETWEEN ? AND ? ORDER BY date_key').all(ALICE.id, '2027-03-01', '2027-03-05');
  assert.equal(rows.length, 5);
  assert.ok(rows.every((row) => row.shift_type_id === null && row.note === 'Vacation'), 'every day in range is free, including the one that was previously "stale"');

  const asAdmin = await call('POST', '/overrides/fill', { as: ADMIN, body: { user_id: BOB.id, from: '2027-03-01', to: '2027-03-02', shift_type_id: typeId } });
  assert.equal(asAdmin.status, 200, 'an admin may fill on behalf of another member');
});

// `DELETE /overrides` (collection) is `/overrides/fill`'s counterpart, for a
// grouped range (client: overrideGroups()) that shrinks or disappears. Unlike
// fill it is a single indexed DELETE, not a per-day write loop, so it carries
// MAX_RANGE_DAYS (the read-side cap) rather than the smaller MAX_FILL_DAYS.
test('a date range of overrides can be deleted in one call, self or admin-on-behalf', async () => {
  const denied = await call('DELETE', '/overrides?user_id=' + BOB.id + '&from=2027-04-01&to=2027-04-05', { as: ALICE });
  assert.equal(denied.status, 403, 'a member cannot clear someone else\'s schedule');

  const inverted = await call('DELETE', '/overrides?user_id=' + ALICE.id + '&from=2027-04-10&to=2027-04-01', { as: ALICE });
  assert.equal(inverted.status, 400);
  assert.match(inverted.body.error, /from must be before to/);

  await call('POST', '/overrides/fill', { as: ALICE, body: { user_id: ALICE.id, from: '2027-04-01', to: '2027-04-10', shift_type_id: null, note: 'Vacation' } });

  // Deleting the middle of a ten-day range must leave exactly the two edges -
  // this is what lets an edit shrink a grouped range from either end without
  // touching the days it kept.
  const deleted = await call('DELETE', '/overrides?user_id=' + ALICE.id + '&from=2027-04-04&to=2027-04-07', { as: ALICE });
  assert.equal(deleted.status, 200);
  assert.equal(deleted.body.data.deleted, 4);

  const remaining = database.prepare('SELECT date_key FROM schedule_overrides WHERE user_id = ? AND date_key BETWEEN ? AND ? ORDER BY date_key').all(ALICE.id, '2027-04-01', '2027-04-10').map((r) => r.date_key);
  assert.deepEqual(remaining, ['2027-04-01', '2027-04-02', '2027-04-03', '2027-04-08', '2027-04-09', '2027-04-10']);

  const asAdmin = await call('DELETE', '/overrides?user_id=' + ALICE.id + '&from=2027-04-01&to=2027-04-03', { as: ADMIN });
  assert.equal(asAdmin.status, 200, 'an admin may clear on behalf of another member');
  assert.equal(asAdmin.body.data.deleted, 3);
});

// Migration 189: an override's field_values round-trip through the single-day
// PUT, /overrides/fill applies the same values to every day in the range
// (matching the existing note/reminder_offset_minutes sharing semantics), and
// deleting a value's owning row (single or range) cleans up its values too -
// entry_id is polymorphic (no real FK, see schema comment), so nothing does
// that automatically.
test('an override\'s field_values round-trip, fill shares one set across the range, and deleting an override cleans up its values', async () => {
  const type = (await call('POST', '/shift-types', { as: ALICE, body: { name: 'On call (fields)' } })).body.data.id;
  const client = (await call('POST', '/custom-fields', { as: ALICE, body: { name: 'Client' } })).body.data.id;
  await call('PUT', `/shift-types/${type}/fields`, { as: ALICE, body: { fields: [{ custom_field_id: client, position: 0 }] } });

  const set = await call('PUT', '/overrides/2027-05-01', { as: ALICE, body: { user_id: ALICE.id, shift_type_id: type, note: null, field_values: { [client]: 'Acme Corp' } } });
  assert.equal(set.status, 200);
  assert.deepEqual(set.body.data.field_values, { [client]: 'Acme Corp' });
  const overrideId = set.body.data.id;
  assert.equal(database.prepare("SELECT COUNT(*) AS c FROM schedule_custom_field_values WHERE entry_type='override' AND entry_id=?").get(overrideId).c, 1);

  const listed = await call('GET', '/overrides?user_id=' + ALICE.id + '&from=2027-05-01&to=2027-05-01', { as: ALICE });
  assert.deepEqual(listed.body.data[0].field_values, { [client]: 'Acme Corp' });

  const deleted = await call('DELETE', '/overrides/2027-05-01?user_id=' + ALICE.id, { as: ALICE });
  assert.equal(deleted.status, 204);
  assert.equal(database.prepare("SELECT COUNT(*) AS c FROM schedule_custom_field_values WHERE entry_type='override' AND entry_id=?").get(overrideId).c, 0, 'deleting the override cleans up its values');

  const filled = await call('POST', '/overrides/fill', { as: ALICE, body: { user_id: ALICE.id, from: '2027-05-10', to: '2027-05-12', shift_type_id: type, field_values: { [client]: 'Beta LLC' } } });
  assert.equal(filled.status, 200);
  const filledRows = database.prepare("SELECT id FROM schedule_overrides WHERE user_id=? AND date_key BETWEEN ? AND ?").all(ALICE.id, '2027-05-10', '2027-05-12');
  assert.equal(filledRows.length, 3);
  for (const row of filledRows) {
    assert.equal(database.prepare("SELECT value FROM schedule_custom_field_values WHERE entry_type='override' AND entry_id=? AND custom_field_id=?").get(row.id, client)?.value, 'Beta LLC');
  }

  const rangeDeleted = await call('DELETE', '/overrides?user_id=' + ALICE.id + '&from=2027-05-10&to=2027-05-12', { as: ALICE });
  assert.equal(rangeDeleted.status, 200);
  assert.equal(rangeDeleted.body.data.deleted, 3);
  for (const row of filledRows) {
    assert.equal(database.prepare("SELECT COUNT(*) AS c FROM schedule_custom_field_values WHERE entry_type='override' AND entry_id=?").get(row.id).c, 0, 'a range delete cleans up every affected row\'s values');
  }
});

// validateFieldValues() normalizes a field_values key via id()'s parseInt
// (see the comment above the function in schedule.js) - "1" and "01" name the
// SAME custom_field_id. Rejected up front, before either key reaches
// replaceFieldValues(): previously only the SECOND identical insert failed
// (UNIQUE(entry_type,entry_id,custom_field_id)), as a raw 500 AFTER the first
// had already committed inside the write's own transaction... except the
// override upsert and replaceFieldValues() now share ONE transaction (this
// audit's fix), so proving "no partial state" here also re-proves that fix:
// a pre-existing override's stored value must come back completely
// untouched, not half-overwritten by whichever of the two duplicate keys the
// validator would otherwise have accepted first.
test('validateFieldValues() rejects a field_values key duplicated by normalization ("1" vs "01"), and the override is left completely untouched', async () => {
  const type = (await call('POST', '/shift-types', { as: ALICE, body: { name: 'Dup-key type' } })).body.data.id;
  const field = (await call('POST', '/custom-fields', { as: ALICE, body: { name: 'Dup-key field' } })).body.data.id;
  await call('PUT', `/shift-types/${type}/fields`, { as: ALICE, body: { fields: [{ custom_field_id: field, position: 0 }] } });

  const baseline = await call('PUT', '/overrides/2027-06-20', { as: ALICE, body: { user_id: ALICE.id, shift_type_id: type, note: 'Original', field_values: { [field]: 'Original value' } } });
  assert.equal(baseline.status, 200);
  const overrideId = baseline.body.data.id;

  const paddedKey = '0' + String(field); // parseInt(paddedKey, 10) === field: the same custom_field_id under a second spelling.
  const duplicated = await call('PUT', '/overrides/2027-06-20', {
    as: ALICE,
    body: { user_id: ALICE.id, shift_type_id: type, note: 'Attempted overwrite', field_values: { [field]: 'A', [paddedKey]: 'B' } },
  });
  assert.equal(duplicated.status, 400);
  assert.match(duplicated.body.error, /must not repeat/);

  // No partial state: neither the field value NOR the rest of the row (note)
  // moved - the whole request must have been rejected before the transaction
  // that would have written either.
  const row = database.prepare('SELECT note FROM schedule_overrides WHERE id = ?').get(overrideId);
  assert.equal(row.note, 'Original', 'the note from the rejected request must not have been applied');
  const values = database.prepare("SELECT value FROM schedule_custom_field_values WHERE entry_type='override' AND entry_id=? AND custom_field_id=?").get(overrideId, field);
  assert.equal(values?.value, 'Original value', 'the field value must still be the pre-existing one, not A, not B, not gone');
  assert.equal(database.prepare("SELECT COUNT(*) AS c FROM schedule_custom_field_values WHERE entry_type='override' AND entry_id=?").get(overrideId).c, 1,
    'exactly the one pre-existing value row, no partial extra row from either half of the rejected duplicate');
});

// The direct-call counterpart of the same rule, pinning validateFieldValues()
// itself rather than only its effect through the HTTP layer above.
test('validateFieldValues() rejects normalized-duplicate keys directly', () => {
  const type = database.prepare("INSERT INTO schedule_shift_types (name, start_time, end_time, color) VALUES ('Dup-key direct', '08:00', '09:00', '#101010')").run().lastInsertRowid;
  const field = database.prepare("INSERT INTO schedule_custom_fields (name) VALUES ('Dup-key direct field')").run().lastInsertRowid;
  database.prepare('INSERT INTO schedule_shift_type_fields (shift_type_id, custom_field_id, position, show_in_overlay) VALUES (?, ?, 0, 1)').run(type, field);

  const result = validateFieldValues({ [field]: 'A', ['0' + field]: 'B' }, type);
  assert.deepEqual(result.values, []);
  assert.match(result.error, /must not repeat/);
});

// PUT /overrides/:dateKey's field_values contract: up to v2.93 OMITTING
// field_values kept the stored values while a missing note wiped the stored
// note. Since #2810 the body is the whole override - omitting field_values is
// a 400 that leaves the stored values alone, an EXPLICIT {} clears them.
test('PUT /overrides/:dateKey: omitting field_values is a 400 that keeps stored values, an explicit {} clears them', async () => {
  const type = (await call('POST', '/shift-types', { as: ALICE, body: { name: 'Omit-vs-clear type' } })).body.data.id;
  const field = (await call('POST', '/custom-fields', { as: ALICE, body: { name: 'Omit-vs-clear field' } })).body.data.id;
  await call('PUT', `/shift-types/${type}/fields`, { as: ALICE, body: { fields: [{ custom_field_id: field, position: 0 }] } });

  const set = await call('PUT', '/overrides/2027-06-21', { as: ALICE, body: { user_id: ALICE.id, shift_type_id: type, note: null, field_values: { [field]: 'Kept' } } });
  assert.equal(set.status, 200);
  assert.deepEqual(set.body.data.field_values, { [field]: 'Kept' });
  const overrideId = set.body.data.id;

  const omitted = await call('PUT', '/overrides/2027-06-21', { as: ALICE, body: { user_id: ALICE.id, shift_type_id: type, note: 'Just a note change' } });
  assert.equal(omitted.status, 400, 'field_values omitted from the body is refused (full representation, #2810)');
  assert.equal(omitted.body.reason, 'validation');
  assert.equal(database.prepare('SELECT note FROM schedule_overrides WHERE id = ?').get(overrideId).note, null, 'the refused body changed nothing');
  assert.equal(database.prepare("SELECT COUNT(*) AS c FROM schedule_custom_field_values WHERE entry_type='override' AND entry_id=?").get(overrideId).c, 1);

  const cleared = await call('PUT', '/overrides/2027-06-21', { as: ALICE, body: { user_id: ALICE.id, shift_type_id: type, note: null, field_values: {} } });
  assert.equal(cleared.status, 200);
  assert.deepEqual(cleared.body.data.field_values, {}, 'an explicit empty object must clear the stored values');
  assert.equal(database.prepare("SELECT COUNT(*) AS c FROM schedule_custom_field_values WHERE entry_type='override' AND entry_id=?").get(overrideId).c, 0);
});

// PUT /overrides/:dateKey now calls syncScheduleRemindersForUser() right
// after the write (this audit's fix) - an anchor/reminder for a change inside
// the 7-day reminder window must exist IMMEDIATELY, not only after the next
// periodic pass. The resync is wrapped in its own try/catch (schedule.js) so
// that a throwing resync can never turn an otherwise-successful write into an
// error response - simulated here by making the shared db connection throw
// specifically for the resync's own queries (matched by table name), which
// leaves the override write's own queries (a different table) untouched.
test('PUT /overrides/:dateKey resyncs reminders immediately, and a throwing resync does not fail the write', async () => {
  database.prepare("INSERT INTO sync_config (key, value) VALUES ('household_timezone', 'UTC') ON CONFLICT(key) DO UPDATE SET value = excluded.value").run();
  // The Schedule module ships disabled by default (SPEC.md, "same as
  // Inventory") - syncScheduleRemindersForUser() itself checks this and drops
  // everything if so, even though the plain CRUD routes exercised elsewhere in
  // this file don't gate on it at all (that's a different middleware layer,
  // not mounted in this minimal test app).
  database.prepare("INSERT INTO sync_config (key, value) VALUES ('disabled_modules', '[]') ON CONFLICT(key) DO UPDATE SET value = excluded.value").run();
  database.prepare('UPDATE users SET schedule_reminder_offset_minutes = 30 WHERE id = ?').run(ALICE.id);

  const timedType = database.prepare("INSERT INTO schedule_shift_types (name, start_time, end_time, color) VALUES ('Resync type', '09:00', '17:00', '#0a0a0a')").run().lastInsertRowid;
  // "Tomorrow" (real wall-clock time) is guaranteed inside the 7-day rolling
  // reminder window regardless of when this suite runs.
  const tomorrow = new Date();
  tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
  const dateKey = tomorrow.toISOString().slice(0, 10);

  const put = await call('PUT', `/overrides/${dateKey}`, { as: ALICE, body: { user_id: ALICE.id, shift_type_id: timedType, note: null, field_values: {} } });
  assert.equal(put.status, 200);

  const anchor = database.prepare('SELECT * FROM schedule_reminder_entries WHERE user_id = ? AND date_key = ?').get(ALICE.id, dateKey);
  assert.ok(anchor, 'the write must resync immediately, without waiting for the periodic pass');
  const reminder = database.prepare(`SELECT * FROM reminders WHERE entity_type = 'schedule_entry' AND entity_id = ?`).get(anchor.id);
  assert.ok(reminder, 'a reminder must exist for the just-created anchor');

  // Force the resync itself to throw, and confirm the write still commits and
  // still answers successfully.
  const originalPrepare = database.prepare.bind(database);
  database.prepare = (sql, ...rest) => {
    if (typeof sql === 'string' && sql.includes('schedule_reminder_entries')) throw new Error('injected resync failure');
    return originalPrepare(sql, ...rest);
  };
  let throwing;
  try {
    throwing = await call('PUT', `/overrides/${dateKey}`, { as: ALICE, body: { user_id: ALICE.id, shift_type_id: timedType, note: 'still saved', field_values: {} } });
  } finally {
    database.prepare = originalPrepare;
  }
  assert.equal(throwing.status, 200, 'a throwing resync must not turn an otherwise-successful write into an error response');
  assert.equal(throwing.body.data.note, 'still saved', 'the write itself must be committed despite the resync throwing');
  assert.equal(database.prepare('SELECT note FROM schedule_overrides WHERE user_id = ? AND date_key = ?').get(ALICE.id, dateKey).note, 'still saved');

  database.prepare('UPDATE users SET schedule_reminder_offset_minutes = NULL WHERE id = ?').run(ALICE.id);
  database.prepare('DELETE FROM schedule_overrides WHERE user_id = ? AND date_key = ?').run(ALICE.id, dateKey);
});

test('a shift type may be added by anyone but only changed by its creator or an admin', async () => {
  const created = await call('POST', '/shift-types', { as: ALICE, body: { name: 'Standby', start_time: '18:00', end_time: '20:00' } });
  assert.equal(created.status, 201, 'every member may add a shift type');
  const shiftId = created.body.data.id;
  assert.equal(created.body.data.created_by, ALICE.id, 'the creator is recorded');

  const foreignRename = await call('PUT', `/shift-types/${shiftId}`, { as: BOB, body: { name: 'Renamed by Bob' } });
  assert.equal(foreignRename.status, 403, 'a member does not rename the household shift type');

  const foreignDelete = await call('DELETE', `/shift-types/${shiftId}`, { as: BOB });
  assert.equal(foreignDelete.status, 403, 'nor delete it');

  const ownRename = await call('PUT', `/shift-types/${shiftId}`, { as: ALICE, body: { name: 'Standby late' } });
  assert.equal(ownRename.status, 200);
  assert.equal(ownRename.body.data.name, 'Standby late');

  const adminDelete = await call('DELETE', `/shift-types/${shiftId}`, { as: ADMIN });
  assert.equal(adminDelete.status, 204, 'an admin may clean up any shift type');
});

// A type still referenced by a pattern day is held by the foreign key. The 409
// has to come from THAT and not from any error at all - the branch used to
// catch everything and blame the same cause, so a broken statement would have
// told the caller the type was still in use.
// `color()` in api/formats.ts answers a falsy input with {value: null, error: null},
// so an empty string passes validation and reaches the UPDATE - where the column
// is NOT NULL. The default does not apply to an explicitly bound NULL, so this
// used to surface as an unhandled constraint error and a bare 500. The POST
// handler sidesteps it with a default; PUT had no equivalent.
test('an empty color on PUT keeps the stored one instead of writing NULL', async () => {
  const created = await call('POST', '/shift-types', { as: ALICE, body: { name: 'Late', color: '#123456' } });
  const shiftId = created.body.data.id;

  for (const value of ['', null]) {
    const res = await call('PUT', `/shift-types/${shiftId}`, { as: ALICE, body: { color: value } });
    assert.equal(res.status, 200, `color: ${JSON.stringify(value)} must not blow up`);
    assert.equal(res.body.data.color, '#123456', 'the stored colour survives');
  }

  const bad = await call('PUT', `/shift-types/${shiftId}`, { as: ALICE, body: { color: 'rebeccapurple' } });
  assert.equal(bad.status, 400, 'a malformed colour is still rejected');

  await call('DELETE', `/shift-types/${shiftId}`, { as: ADMIN });
});

test('deleting a shift type that is still in use answers 409, and 404 stays 404', async () => {
  const inUse = await call('DELETE', `/shift-types/${typeId}`, { as: ADMIN });
  assert.equal(inUse.status, 409);
  assert.match(inUse.body.error, /in use/);
  assert.equal(database.prepare('SELECT count(*) AS count FROM schedule_pattern_days WHERE shift_type_id = ?').get(typeId).count, 1,
    'the refusal left the pattern day alone');

  const missing = await call('DELETE', '/shift-types/999999', { as: ADMIN });
  assert.equal(missing.status, 404, 'an unknown id is not "in use"');
});

// Migration 189 (custom fields): a shift type's attached-field set is replaced
// wholesale on every save, same shape as PUT /patterns/:id/days - no natural
// way to tell "unchanged" from "removed" apart in the submitted list either.
test('a shift type\'s attached custom fields can be replaced, reordered, and are ownership-guarded', async () => {
  const type = await call('POST', '/shift-types', { as: ALICE, body: { name: 'Fields host' } });
  const shiftId = type.body.data.id;
  assert.deepEqual(type.body.data.fields, [], 'a freshly created type starts with no fields');

  const room = await call('POST', '/custom-fields', { as: ALICE, body: { name: 'Room' } });
  const instructor = await call('POST', '/custom-fields', { as: ALICE, body: { name: 'Instructor' } });
  const roomId = room.body.data.id;
  const instructorId = instructor.body.data.id;

  const foreign = await call('PUT', `/shift-types/${shiftId}/fields`, { as: BOB, body: { fields: [{ custom_field_id: roomId, position: 0 }] } });
  assert.equal(foreign.status, 403, 'attaching fields is the same ownership rule as editing the shift type itself');

  const attached = await call('PUT', `/shift-types/${shiftId}/fields`, {
    as: ALICE,
    body: { fields: [
      { custom_field_id: roomId, position: 0, show_in_overlay: true },
      { custom_field_id: instructorId, position: 1 },
    ] },
  });
  assert.equal(attached.status, 200);
  assert.equal(attached.body.data.fields.length, 2);
  assert.deepEqual(attached.body.data.fields.map((f) => f.name), ['Room', 'Instructor'], 'order follows position');
  assert.equal(attached.body.data.fields[0].show_in_overlay, true);
  assert.equal(attached.body.data.fields[1].show_in_overlay, false, 'omitted show_in_overlay defaults to false');

  const listed = await call('GET', '/shift-types', { as: ALICE });
  const listedType = listed.body.data.find((t) => t.id === shiftId);
  assert.equal(listedType.fields.length, 2, 'GET /shift-types embeds the same attachment');

  // Re-ordering is the same wholesale replace, not a partial patch - only one
  // field survives here, which is itself the proof that it truly replaces.
  const reordered = await call('PUT', `/shift-types/${shiftId}/fields`, { as: ALICE, body: { fields: [{ custom_field_id: instructorId, position: 0 }] } });
  assert.equal(reordered.status, 200);
  assert.deepEqual(reordered.body.data.fields.map((f) => f.name), ['Instructor']);

  const duplicate = await call('PUT', `/shift-types/${shiftId}/fields`, { as: ALICE, body: { fields: [{ custom_field_id: roomId, position: 0 }, { custom_field_id: roomId, position: 1 }] } });
  assert.equal(duplicate.status, 400);
  assert.match(duplicate.body.error, /not repeat/);

  const unknownField = await call('PUT', `/shift-types/${shiftId}/fields`, { as: ALICE, body: { fields: [{ custom_field_id: 999999, position: 0 }] } });
  assert.equal(unknownField.status, 400);
  assert.match(unknownField.body.error, /does not exist/);

  const notArray = await call('PUT', `/shift-types/${shiftId}/fields`, { as: ALICE, body: { fields: 'nope' } });
  assert.equal(notArray.status, 400);

  await call('DELETE', `/shift-types/${shiftId}`, { as: ALICE });
  await call('DELETE', `/custom-fields/${roomId}`, { as: ALICE });
  await call('DELETE', `/custom-fields/${instructorId}`, { as: ALICE });
});

// The status-code test above stays green either way - it measures the outcome,
// not the reason. This one asks the rule directly, so a catch-all can't pass
// itself off as a foreign-key check.
test('only a foreign-key refusal counts as "still in use"', () => {
  // Measured, not guessed: a refused ON DELETE RESTRICT arrives as
  // SQLITE_CONSTRAINT_TRIGGER even though its message says "FOREIGN KEY
  // constraint failed". A check for _FOREIGNKEY alone would miss every one.
  assert.equal(isStillReferenced({ code: 'SQLITE_CONSTRAINT_TRIGGER' }), true);
  assert.equal(isStillReferenced({ code: 'SQLITE_CONSTRAINT_FOREIGNKEY' }), true);
  assert.equal(isStillReferenced({ code: 'SQLITE_CONSTRAINT' }), true);
  assert.equal(isStillReferenced({ code: 'SQLITE_ERROR' }), false, 'a broken statement is not a reference');
  assert.equal(isStillReferenced(new TypeError('undefined is not a function')), false);
  assert.equal(isStillReferenced(undefined), false);
});

test('schedule routes reject invalid shift times and return data envelopes', async () => {
  const invalid = await call('POST', '/shift-types', { as: ALICE, body: { name: 'Invalid', color: '#abcdef', start_time: '25:61', end_time: '26:00' } });
  assert.equal(invalid.status, 400);
  const listed = await call('GET', '/shift-types', { as: ALICE });
  assert.equal(listed.status, 200);
  assert.ok(Array.isArray(listed.body.data));
});

// The icon vocabulary itself (Lucide's ~1700 names) lives client-side on
// `window.lucide` - unreachable from the server, same reason quick-links'
// icon field only checks the FORM (lowercase/digits/hyphens, a length cap),
// not the name against a real list. Mirrors quick-links.js's own guard.
test('a shift type may carry an optional icon, validated for form only', async () => {
  const created = await call('POST', '/shift-types', { as: ALICE, body: { name: 'Iconic', color: '#123456', icon: 'sunrise' } });
  assert.equal(created.status, 201);
  assert.equal(created.body.data.icon, 'sunrise');
  const shiftId = created.body.data.id;

  const malformed = await call('POST', '/shift-types', { as: ALICE, body: { name: 'Bad icon', color: '#123456', icon: 'Sun Rise!' } });
  assert.equal(malformed.status, 400);
  assert.match(malformed.body.error, /icon must contain only lowercase letters, digits, and hyphens/);

  const noIcon = await call('POST', '/shift-types', { as: ALICE, body: { name: 'No icon', color: '#123456' } });
  assert.equal(noIcon.status, 201, 'icon stays optional');
  assert.equal(noIcon.body.data.icon, null);

  const updated = await call('PUT', `/shift-types/${shiftId}`, { as: ALICE, body: { icon: 'moon' } });
  assert.equal(updated.status, 200);
  assert.equal(updated.body.data.icon, 'moon');

  const untouched = await call('PUT', `/shift-types/${shiftId}`, { as: ALICE, body: { name: 'Iconic v2' } });
  assert.equal(untouched.status, 200);
  assert.equal(untouched.body.data.icon, 'moon', 'omitting icon on update must not clear it');

  await call('DELETE', `/shift-types/${shiftId}`, { as: ALICE });
});


test('overlapping patterns return a warning and the newer valid_from pattern wins', async () => {
  const carol = database.prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES ('schedule-carol', 'Carol', 'x', 'member')").run().lastInsertRowid;
  const newerType = database.prepare("INSERT INTO schedule_shift_types (name, short_code, start_time, end_time, color) VALUES ('Late audit', 'L', '14:00', '22:00', '#123abc')").run().lastInsertRowid;
  const oldPattern = database.prepare("INSERT INTO schedule_patterns (user_id, name, anchor_date, cycle_length, valid_from) VALUES (?, 'Old audit', '2027-01-01', 1, '2027-01-01')").run(carol).lastInsertRowid;
  const newPattern = database.prepare("INSERT INTO schedule_patterns (user_id, name, anchor_date, cycle_length, valid_from) VALUES (?, 'New audit', '2027-01-15', 1, '2027-01-15')").run(carol).lastInsertRowid;
  database.prepare('INSERT INTO schedule_pattern_days (pattern_id, position, shift_type_id) VALUES (?, 0, ?)').run(oldPattern, typeId);
  database.prepare('INSERT INTO schedule_pattern_days (pattern_id, position, shift_type_id) VALUES (?, 0, ?)').run(newPattern, newerType);

  const response = await call('GET', '/entries?from=2027-01-20&to=2027-01-20&user_id=' + carol, { as: ALICE });
  assert.equal(response.status, 200);
  assert.equal(response.body.data.entries[0].shift_type_id, Number(newerType));
  assert.deepEqual(response.body.data.warnings, [{ user_id: Number(carol), date_key: '2027-01-20', pattern_ids: [Number(newPattern), Number(oldPattern)] }]);
});

// Multi-class positions (a timetable) live entirely WITHIN one pattern's one
// day - they must not change what happens BETWEEN two different overlapping
// patterns. The newer pattern still wins outright and the older one's
// classes must not leak into the result just because the winner has several.
test('a multi-class winning pattern still fully replaces an older overlapping one, not merges with it', async () => {
  const dana = database.prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES ('schedule-dana', 'Dana', 'x', 'member')").run().lastInsertRowid;
  const mathType = database.prepare("INSERT INTO schedule_shift_types (name, start_time, end_time, color) VALUES ('Math', '08:00', '09:00', '#111111')").run().lastInsertRowid;
  const bioType = database.prepare("INSERT INTO schedule_shift_types (name, start_time, end_time, color) VALUES ('Bio', '09:00', '10:00', '#222222')").run().lastInsertRowid;
  const oldJob = database.prepare("INSERT INTO schedule_patterns (user_id, name, anchor_date, cycle_length, valid_from) VALUES (?, 'Old job', '2027-02-01', 1, '2027-02-01')").run(dana).lastInsertRowid;
  const timetable = database.prepare("INSERT INTO schedule_patterns (user_id, name, anchor_date, cycle_length, valid_from) VALUES (?, 'Timetable', '2027-02-15', 7, '2027-02-15')").run(dana).lastInsertRowid;
  database.prepare('INSERT INTO schedule_pattern_days (pattern_id, position, shift_type_id) VALUES (?, 0, ?)').run(oldJob, typeId);
  database.prepare('INSERT INTO schedule_pattern_days (pattern_id, position, shift_type_id) VALUES (?, 0, ?)').run(timetable, mathType);
  database.prepare('INSERT INTO schedule_pattern_days (pattern_id, position, shift_type_id) VALUES (?, 0, ?)').run(timetable, bioType);

  const response = await call('GET', '/entries?from=2027-02-22&to=2027-02-22&user_id=' + dana, { as: ALICE });
  assert.equal(response.status, 200);
  assert.equal(response.body.data.entries.length, 2, 'both of the winning pattern\'s classes appear, and nothing from the older pattern');
  assert.deepEqual(response.body.data.entries.map((e) => e.shift_type_id).sort(), [bioType, mathType].sort());
  assert.deepEqual(response.body.data.warnings, [{ user_id: Number(dana), date_key: '2027-02-22', pattern_ids: [Number(timetable), Number(oldJob)] }]);
});

// Both scheduleData()'s pattern query (GET /entries) and the standalone
// "overlapping patterns" ranking above sort `ORDER BY valid_from DESC, id
// DESC` - and SQLite's DESC ordering puts NULL LAST, not first (NULL sorts as
// the smallest value in ASC, so DESC reverses that to the end). A dated,
// open-ended-at-the-top pattern therefore outranks a fully open-ended
// (`valid_from IS NULL`) one that also matches the same day, which is the
// documented "the newest valid_from wins" rule extended to the NULL case.
test('a dated pattern outranks a NULL-valid_from (fully open-ended) overlapping pattern - SQLite sorts NULL last on DESC', async () => {
  const erin = database.prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES ('schedule-erin', 'Erin', 'x', 'member')").run().lastInsertRowid;
  const openType = database.prepare("INSERT INTO schedule_shift_types (name, start_time, end_time, color) VALUES ('Open-ended', '07:00', '15:00', '#333333')").run().lastInsertRowid;
  const datedType = database.prepare("INSERT INTO schedule_shift_types (name, start_time, end_time, color) VALUES ('Dated', '15:00', '23:00', '#444444')").run().lastInsertRowid;
  // Fully open-ended: no valid_from AND no valid_until at all.
  const openPattern = database.prepare("INSERT INTO schedule_patterns (user_id, name, anchor_date, cycle_length, valid_from, valid_until) VALUES (?, 'Open-ended', '2027-09-01', 1, NULL, NULL)").run(erin).lastInsertRowid;
  const datedPattern = database.prepare("INSERT INTO schedule_patterns (user_id, name, anchor_date, cycle_length, valid_from) VALUES (?, 'Dated', '2027-09-10', 1, '2027-09-10')").run(erin).lastInsertRowid;
  database.prepare('INSERT INTO schedule_pattern_days (pattern_id, position, shift_type_id) VALUES (?, 0, ?)').run(openPattern, openType);
  database.prepare('INSERT INTO schedule_pattern_days (pattern_id, position, shift_type_id) VALUES (?, 0, ?)').run(datedPattern, datedType);

  const response = await call('GET', '/entries?from=2027-09-10&to=2027-09-10&user_id=' + erin, { as: ALICE });
  assert.equal(response.status, 200);
  assert.equal(response.body.data.entries[0].shift_type_id, Number(datedType), 'the dated pattern must win over the fully open-ended one');
  assert.deepEqual(response.body.data.warnings, [{ user_id: Number(erin), date_key: '2027-09-10', pattern_ids: [Number(datedPattern), Number(openPattern)] }]);
});

// is_active=0 must contribute NOTHING to /entries - not "lose the ranking", but
// be invisible to it entirely, the same as if the row did not exist. The SQL
// filters `WHERE is_active = 1` before the ranking ever runs.
test('an is_active=0 pattern contributes nothing to /entries, even with no competing pattern for that day', async () => {
  const frank = database.prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES ('schedule-frank', 'Frank', 'x', 'member')").run().lastInsertRowid;
  const inactiveType = database.prepare("INSERT INTO schedule_shift_types (name, start_time, end_time, color) VALUES ('Inactive', '06:00', '14:00', '#555555')").run().lastInsertRowid;
  const inactivePattern = database.prepare("INSERT INTO schedule_patterns (user_id, name, anchor_date, cycle_length, is_active) VALUES (?, 'Inactive', '2027-09-15', 1, 0)").run(frank).lastInsertRowid;
  database.prepare('INSERT INTO schedule_pattern_days (pattern_id, position, shift_type_id) VALUES (?, 0, ?)').run(inactivePattern, inactiveType);

  const response = await call('GET', '/entries?from=2027-09-15&to=2027-09-15&user_id=' + frank, { as: ALICE });
  assert.equal(response.status, 200);
  assert.deepEqual(response.body.data.entries, [], 'a disabled pattern must resolve to nothing, not a free day and not a warning');
  assert.deepEqual(response.body.data.warnings, []);
});

// PUT /patterns/:id: no coverage existed for this route at all before this
// audit - only its /days sub-route was tested. Bounds, refusals, and
// ownership all in one pass, each a distinct branch in the handler.
test('PUT /patterns/:id validates cycle_length bounds, valid_from/until ordering, refuses to shorten past existing days, and is ownership-guarded', async () => {
  const patchPatternId = database.prepare("INSERT INTO schedule_patterns (user_id, name, anchor_date, cycle_length) VALUES (1, 'Patchable', '2027-10-01', 10)").run().lastInsertRowid;
  database.prepare('INSERT INTO schedule_pattern_days (pattern_id, position, shift_type_id) VALUES (?, 7, ?)').run(patchPatternId, typeId);

  // The bounds 1-366 stand in the schema since #2810: the 400 of the check names the field.
  const tooShort = await call('PUT', `/patterns/${patchPatternId}`, { as: ALICE, body: { cycle_length: 0 } });
  assert.equal(tooShort.status, 400);
  assert.deepEqual(tooShort.body.fields, [{ path: 'body/cycle_length', rule: 'minimum' }]);

  const tooLong = await call('PUT', `/patterns/${patchPatternId}`, { as: ALICE, body: { cycle_length: 367 } });
  assert.equal(tooLong.status, 400);
  assert.deepEqual(tooLong.body.fields, [{ path: 'body/cycle_length', rule: 'maximum' }]);

  const invertedDates = await call('PUT', `/patterns/${patchPatternId}`, { as: ALICE, body: { valid_from: '2027-12-01', valid_until: '2027-01-01' } });
  assert.equal(invertedDates.status, 400);
  assert.match(invertedDates.body.error, /valid_from must be before valid_until/);

  // A pattern day sits at position 7 - shrinking below 8 would strand it.
  const shortensPastDays = await call('PUT', `/patterns/${patchPatternId}`, { as: ALICE, body: { cycle_length: 5 } });
  assert.equal(shortensPastDays.status, 400);
  assert.match(shortensPastDays.body.error, /cannot exclude existing pattern days/);
  assert.equal(database.prepare('SELECT cycle_length FROM schedule_patterns WHERE id = ?').get(patchPatternId).cycle_length, 10, 'the refused shrink must not have applied');

  const foreign = await call('PUT', `/patterns/${patchPatternId}`, { as: BOB, body: { name: 'Hijacked' } });
  assert.equal(foreign.status, 403);
  assert.notEqual(database.prepare('SELECT name FROM schedule_patterns WHERE id = ?').get(patchPatternId).name, 'Hijacked', 'a foreign-user 403 must not have written anything');

  const missing = await call('PUT', '/patterns/999999', { as: ADMIN, body: { name: 'Nothing' } });
  assert.equal(missing.status, 404);

  const ok = await call('PUT', `/patterns/${patchPatternId}`, { as: ALICE, body: { cycle_length: 8, name: 'Patched' } });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.data.cycle_length, 8);
  assert.equal(ok.body.data.name, 'Patched');
});

// DELETE /patterns/:id: ownership guard, cascade of the pattern's own days
// (FK CASCADE), AND - the specific leak this audit found - the pattern days'
// schedule_custom_field_values rows, which do NOT ride that FK cascade
// (entry_id is polymorphic, no real foreign key for schema-level CASCADE to
// act on). Counted directly, not just inferred from the days being gone.
test('DELETE /patterns/:id is ownership-guarded and cascades both its days and their custom-field values', async () => {
  const mathType = (await call('POST', '/shift-types', { as: ALICE, body: { name: 'Delete-cascade type' } })).body.data.id;
  const field = (await call('POST', '/custom-fields', { as: ALICE, body: { name: 'Delete-cascade field' } })).body.data.id;
  await call('PUT', `/shift-types/${mathType}/fields`, { as: ALICE, body: { fields: [{ custom_field_id: field, position: 0 }] } });

  const doomedPatternId = database.prepare("INSERT INTO schedule_patterns (user_id, name, anchor_date, cycle_length) VALUES (1, 'Doomed pattern', '2027-10-15', 7)").run().lastInsertRowid;
  const saved = await call('PUT', `/patterns/${doomedPatternId}/days`, {
    as: ALICE,
    body: { days: [{ position: 0, shift_type_id: mathType, field_values: { [field]: 'Room 9' } } ] },
  });
  assert.equal(saved.status, 200);
  const dayId = saved.body.data[0].id;
  assert.equal(database.prepare("SELECT COUNT(*) AS c FROM schedule_custom_field_values WHERE entry_type='pattern_day' AND entry_id=?").get(dayId).c, 1,
    'sanity: the value exists before deletion');

  const foreignDelete = await call('DELETE', `/patterns/${doomedPatternId}`, { as: BOB });
  assert.equal(foreignDelete.status, 403);
  assert.equal(database.prepare('SELECT 1 FROM schedule_patterns WHERE id = ?').get(doomedPatternId) !== undefined, true,
    'a foreign-user 403 must not have deleted the pattern');

  const missing = await call('DELETE', '/patterns/999999', { as: ADMIN });
  assert.equal(missing.status, 404);

  const deleted = await call('DELETE', `/patterns/${doomedPatternId}`, { as: ALICE });
  assert.equal(deleted.status, 204);
  assert.equal(database.prepare('SELECT COUNT(*) AS c FROM schedule_pattern_days WHERE pattern_id = ?').get(doomedPatternId).c, 0, 'the pattern days cascade away with the pattern (FK CASCADE)');
  assert.equal(database.prepare("SELECT COUNT(*) AS c FROM schedule_custom_field_values WHERE entry_type='pattern_day' AND entry_id=?").get(dayId).c, 0,
    'the deleted pattern day\'s custom-field values must not survive - entry_id is polymorphic, no FK cascade covers it automatically');
});

// C.6: foreign-user 403s on the write paths that had never been asserted to
// leave the row untouched (as opposed to merely returning 403).
test('PUT /patterns/:id/days: a foreign user is refused with 403 and writes nothing', async () => {
  const guardedPatternId = database.prepare("INSERT INTO schedule_patterns (user_id, name, anchor_date, cycle_length) VALUES (1, 'Guarded pattern', '2027-10-20', 7)").run().lastInsertRowid;
  const before = database.prepare('SELECT COUNT(*) AS c FROM schedule_pattern_days WHERE pattern_id = ?').get(guardedPatternId).c;

  const foreign = await call('PUT', `/patterns/${guardedPatternId}/days`, { as: BOB, body: { days: [{ position: 0, shift_type_id: typeId }] } });
  assert.equal(foreign.status, 403);
  assert.equal(database.prepare('SELECT COUNT(*) AS c FROM schedule_pattern_days WHERE pattern_id = ?').get(guardedPatternId).c, before,
    'a foreign-user 403 must not have written any pattern day');
});

test('DELETE /overrides/:dateKey: a foreign user is refused with 403 and the override survives', async () => {
  await call('PUT', '/overrides/2027-10-25', { as: ALICE, body: { user_id: ALICE.id, shift_type_id: typeId, note: 'Must survive', field_values: {} } });

  const foreign = await call('DELETE', '/overrides/2027-10-25?user_id=' + ALICE.id, { as: BOB });
  assert.equal(foreign.status, 403);

  const survivor = database.prepare('SELECT note FROM schedule_overrides WHERE user_id = ? AND date_key = ?').get(ALICE.id, '2027-10-25');
  assert.equal(survivor?.note, 'Must survive', 'a foreign-user 403 must not have deleted the override');
});

// C.7: DELETE /overrides (range) shares MAX_RANGE_DAYS with GET /entries
// (documented in the comment above the route), not MAX_FILL_DAYS - the same
// 731-day boundary, both sides.
test('DELETE /overrides (range) is capped at 731 days, inclusive on the accepted side', async () => {
  // 2027-11-01 .. 2029-10-31 is 731 inclusive days (730-day difference) - the
  // same boundary math as "the entries range is capped" above, one calendar
  // day short of the rejected span.
  const atCap = await call('DELETE', '/overrides?user_id=' + ALICE.id + '&from=2027-11-01&to=2029-10-31', { as: ALICE });
  assert.equal(atCap.status, 200, '731 days must still be allowed');

  const overCap = await call('DELETE', '/overrides?user_id=' + ALICE.id + '&from=2027-11-01&to=2029-11-01', { as: ALICE });
  assert.equal(overCap.status, 400, '732 days must not');
  assert.match(overCap.body.error, /731 days/);
});

// First HTTP-level coverage for the bulk days route accepting the SAME
// position more than once - the whole point of this feature. It used to
// reject that with 400 (a `seen` Set guarded against it); replacing every
// day on every save (not diffing) means a second save with fewer rows for a
// position must also correctly shrink it back down, not leave orphans.
test('PUT /patterns/:id/days accepts several classes at the same position, and a later save can shrink it back down', async () => {
  const mathType = database.prepare("INSERT INTO schedule_shift_types (name, start_time, end_time, color) VALUES ('Math class', '08:00', '09:00', '#333333')").run().lastInsertRowid;
  const bioType = database.prepare("INSERT INTO schedule_shift_types (name, start_time, end_time, color) VALUES ('Bio class', '09:00', '10:00', '#444444')").run().lastInsertRowid;
  const timetableId = database.prepare("INSERT INTO schedule_patterns (user_id, name, anchor_date, cycle_length) VALUES (1, 'Monday timetable', '2027-03-01', 7)").run().lastInsertRowid;

  const filled = await call('PUT', `/patterns/${timetableId}/days`, {
    as: ALICE,
    body: { days: [{ position: 0, shift_type_id: mathType }, { position: 0, shift_type_id: bioType }] },
  });
  assert.equal(filled.status, 200);
  assert.equal(filled.body.data.length, 2);
  assert.deepEqual(filled.body.data.map((d) => d.shift_type_id).sort(), [bioType, mathType].sort());

  const shrunk = await call('PUT', `/patterns/${timetableId}/days`, { as: ALICE, body: { days: [{ position: 0, shift_type_id: mathType }] } });
  assert.equal(shrunk.status, 200);
  assert.equal(shrunk.body.data.length, 1, 'a save with fewer rows for the position must remove what is no longer sent, not add to it');
  assert.equal(shrunk.body.data[0].shift_type_id, Number(mathType));
});

// MAX_PATTERN_DAY_ROWS (500): a rejected save must name itself, exactly like
// MAX_RANGE_DAYS/MAX_FILL_DAYS elsewhere in this file, and the boundary is
// inclusive on the accepted side - 500 rows must still go through, only 501
// must not. cycle_length 1 (position 0 only) is deliberate: a timetable's
// multiple-classes-per-position feature (tested above) is exactly what makes
// hitting 500 rows at a single position possible without exhausting the
// separate 1-366 cycle_length range.
test('PUT /patterns/:id/days rejects more than MAX_PATTERN_DAY_ROWS (500) rows, and accepts exactly 500', async () => {
  const bulkPatternId = database.prepare("INSERT INTO schedule_patterns (user_id, name, anchor_date, cycle_length) VALUES (1, 'Bulk pattern', '2027-08-01', 1)").run().lastInsertRowid;

  const overLimit = { days: Array.from({ length: 501 }, () => ({ position: 0, shift_type_id: typeId })) };
  const rejected = await call('PUT', `/patterns/${bulkPatternId}/days`, { as: ALICE, body: overLimit });
  assert.equal(rejected.status, 400);
  // The cap stands in the schema since #2810 (`maxItems`).
  assert.deepEqual(rejected.body.fields, [{ path: 'body/days', rule: 'maxItems' }]);
  assert.equal(database.prepare('SELECT COUNT(*) AS c FROM schedule_pattern_days WHERE pattern_id = ?').get(bulkPatternId).c, 0,
    'a rejected over-limit save must not partially apply');

  const atLimit = { days: Array.from({ length: 500 }, () => ({ position: 0, shift_type_id: typeId })) };
  const accepted = await call('PUT', `/patterns/${bulkPatternId}/days`, { as: ALICE, body: atLimit });
  assert.equal(accepted.status, 200, 'exactly 500 rows must still be allowed');
  assert.equal(accepted.body.data.length, 500);
  assert.equal(database.prepare('SELECT COUNT(*) AS c FROM schedule_pattern_days WHERE pattern_id = ?').get(bulkPatternId).c, 500);
});

// Migration 189 (custom fields): a pattern day's field_values ride inside the
// SAME wholesale-replace request as its position/shift_type_id, and every
// save assigns the day rows fresh ids (see the comment above PUT
// /patterns/:id/days) - the atomicity claim this design rests on is that the
// FIRST save's values are truly gone after the SECOND, not orphaned under the
// old (now-reused-elsewhere) id space.
test('a pattern day carries field_values, validated against its shift type\'s attached fields, and a resave leaves no orphaned values behind', async () => {
  const mathType = (await call('POST', '/shift-types', { as: ALICE, body: { name: 'Math (fields)' } })).body.data.id;
  const room = (await call('POST', '/custom-fields', { as: ALICE, body: { name: 'Room' } })).body.data.id;
  const instructor = (await call('POST', '/custom-fields', { as: ALICE, body: { name: 'Instructor' } })).body.data.id;
  await call('PUT', `/shift-types/${mathType}/fields`, { as: ALICE, body: { fields: [{ custom_field_id: room, position: 0 }, { custom_field_id: instructor, position: 1 }] } });
  const patternId = database.prepare("INSERT INTO schedule_patterns (user_id, name, anchor_date, cycle_length) VALUES (1, 'Fields pattern', '2027-04-01', 7)").run().lastInsertRowid;

  // A field not attached to the day's shift type is rejected.
  const rejected = await call('PUT', `/patterns/${patternId}/days`, { as: ALICE, body: { days: [{ position: 0, shift_type_id: mathType, field_values: { 999999: 'nope' } }] } });
  assert.equal(rejected.status, 400);
  assert.match(rejected.body.error, /not attached/);

  const saved = await call('PUT', `/patterns/${patternId}/days`, {
    as: ALICE,
    body: { days: [{ position: 0, shift_type_id: mathType, field_values: { [room]: 'Room 204', [instructor]: '  Ms. Rivera  ' } } ] },
  });
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.body.data[0].field_values, { [room]: 'Room 204', [instructor]: 'Ms. Rivera' }, 'values are trimmed');
  const firstDayId = saved.body.data[0].id;
  assert.equal(database.prepare("SELECT COUNT(*) AS c FROM schedule_custom_field_values WHERE entry_type='pattern_day' AND entry_id=?").get(firstDayId).c, 2);

  const listed = await call('GET', `/patterns/${patternId}/days`, { as: ALICE });
  assert.deepEqual(listed.body.data[0].field_values, { [room]: 'Room 204', [instructor]: 'Ms. Rivera' });

  // Re-save with different values - every row gets a fresh id (documented
  // behaviour), so the OLD id's values must be gone, not merely superseded.
  const resaved = await call('PUT', `/patterns/${patternId}/days`, {
    as: ALICE,
    body: { days: [{ position: 0, shift_type_id: mathType, field_values: { [room]: 'Room 105' } } ] },
  });
  assert.equal(resaved.status, 200);
  const secondDayId = resaved.body.data[0].id;
  assert.notEqual(secondDayId, firstDayId, 'the wholesale replace assigns a fresh id');
  assert.deepEqual(resaved.body.data[0].field_values, { [room]: 'Room 105' }, 'instructor was dropped by omitting it');
  assert.equal(database.prepare("SELECT COUNT(*) AS c FROM schedule_custom_field_values WHERE entry_type='pattern_day' AND entry_id=?").get(firstDayId).c, 0, 'no orphaned values under the old id');
  assert.equal(database.prepare("SELECT COUNT(*) AS c FROM schedule_custom_field_values WHERE entry_type='pattern_day' AND entry_id=?").get(secondDayId).c, 1);
});

// B9: PUT /api/v1/preferences moved its admin/array-shape check for
// schedule_hidden_templates to the very top of the handler, before any other
// household field is written (server/routes/preferences.js) - it used to sit
// mid-handler, so a non-admin's mixed payload (schedule_hidden_templates plus
// an otherwise-valid field) partially applied the other field before the 403
// arrived. test-preferences-schedule-templates.js already covers the plain
// 403 in isolation, but not this mixed-payload, no-partial-application case,
// and is not in this audit's allowed file list - covered here instead, with
// its own small self-contained app for server/routes/preferences.js (this
// file's own scheduleRouter app is unrelated).
test('PUT /api/v1/preferences: a non-admin payload mixing schedule_hidden_templates with another valid field is rejected 403 with no partial application', async () => {
  let prefsRole = 'admin';
  const { createPreferencesApp, PREFERENCES_PREFIX } = await import('./preferences-app.js');
  const prefsApp = await createPreferencesApp({
    mount: ['preferences'],
    auth: (req, _res, next) => { req.authUserId = ALICE.id; req.authRole = prefsRole; next(); },
  });
  const prefsServer = prefsApp.listen(0, '127.0.0.1');
  const prefsBaseUrl = await new Promise((r) => prefsServer.on('listening', () => r(`http://127.0.0.1:${prefsServer.address().port}${PREFERENCES_PREFIX}`)));
  try {
    // Baseline, set as admin, so the "must not have changed" assertion below
    // has a known-different value to check against.
    prefsRole = 'admin';
    const baseline = await fetch(`${prefsBaseUrl}/`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ currency: 'USD' }) });
    assert.equal(baseline.status, 200);

    prefsRole = 'member';
    const mixed = await fetch(`${prefsBaseUrl}/`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ schedule_hidden_templates: ['school'], currency: 'EUR' }),
    });
    assert.equal(mixed.status, 403);

    const after = await (await fetch(`${prefsBaseUrl}/`)).json();
    assert.equal(after.data.currency, 'USD', 'the other field in the same rejected payload must not have been applied');
    assert.deepEqual(after.data.schedule_hidden_templates, [], 'schedule_hidden_templates itself must not have been applied either');
  } finally {
    prefsServer.close();
  }
});


// Review of #1099: the "replace" branch's own fill-range confirmation has the
// identical hazard as the override-edit one above - the POST that can fail
// runs after the user confirms, and confirmOverModal's default would already
// have closed the parked form by then.
test('saving a multi-day "replace" range parks the form through the confirmation, closing only on success', async () => {
  // Holiday or sick: a range that drops entered field values asks first, over the open sheet; the sheet closes
  // only after the write went through.
  const answers = { '/schedule/overrides': { data: [{ id: 1, user_id: 7, date_key: TODAY, shift_type_id: 1, note: null, field_values: { 5: 'Station 3' } }] } };
  const enter = async (/** @type {any} */ page) => {
    await page.tap('#schedule-fab');
    await page.dialog();
    await page.tap('[data-choice="absence"]');
    await page.dialog();
    await page.tap(`[data-panel="day"][data-date="${TODAY}"]`);
    await page.tap(`[data-panel="day"][data-date="${WEEK[4]}"]`);
    await page.tap('[data-panel="kind"][data-type-id=""]');
    page.closed.length = 0;
    await page.tap('[data-panel="submit"]');
  };
  await withViews({ answers, confirm: false }, async (page) => {
    await enter(page);
    assert.deepEqual(page.asks.map((/** @type {any} */ a) => a.kind), ['over'], 'asked over the sheet, not instead of it');
    assert.equal(page.asks[0].opts.closeOnConfirm, false);
    assert.equal(page.bodies.length, 0, 'no: nothing written');
    assert.equal(page.closed.length, 0, 'and the sheet stays');
  });
  await withViews({ answers, write: () => { throw Object.assign(new Error('boom'), { status: 500 }); } }, async (page) => {
    await enter(page);
    assert.equal(page.bodies.length, 1);
    assert.equal(page.closed.length, 0, 'a failed write leaves the sheet with its choice');
    assert.equal(page.toasts.at(-1)[1], 'danger');
  });
  await withViews({ answers }, async (page) => {
    await enter(page);
    assert.deepEqual(page.bodies.map((/** @type {any[]} */ [method, path]) => `${method} ${path}`), ['PUT /schedule/overrides/bulk']);
    assert.equal(page.closed.length, 1, 'closed after success');
  });
});

/* #1782: die Feld-Auswahl im Schichtart-Dialog hatte keinen Namen - kein Label,
 * kein aria-label, kein aria-labelledby. Ein Screenreader sagte
 * "Kombinationsfeld" und den Namen des ersten Feldes. Gelesen wird das Markup,
 * das die echte shiftTypeFieldsEditor() schreibt, in beiden Zustaenden der
 * Auswahl. */
test('#1782: die Feld-Auswahl im Schichtart-Dialog traegt einen zugaenglichen Namen', async () => {
  const { __test } = await import('../public/pages/schedule/index.ts');
  const state = __test.scheduleState();
  const savedFields = state.customFields;
  state.customFields = [{ id: 11, name: 'Station' }, { id: 12, name: 'Fahrzeug' }];
  try {
    const editors = {
      'mit waehlbarem Feld': __test.shiftTypeFieldsEditor({ id: 5, fields: [{ id: 11, name: 'Station', show_in_overlay: 0 }] }),
      'leer und verborgen': __test.shiftTypeFieldsEditor({ id: 5, fields: state.customFields.map((f) => ({ ...f, show_in_overlay: 0 })) }),
    };
    for (const [label, html] of Object.entries(editors)) {
      const selects = html.match(/<select\b[^>]*data-field-picker[^>]*>/g) ?? [];
      assert.equal(selects.length, 1, `${label}: genau eine Feld-Auswahl`);
      // Der Test-Stub von t() gibt den Schluessel zurueck: der Name kommt aus den Locales.
      assert.match(selects[0], / aria-label="schedule\.fieldPickerLabel"/, `${label}: die Auswahl hat keinen zugaenglichen Namen`);
    }
    // Der Schluessel hat in der Referenzsprache einen Text, der nicht der Schluessel ist.
    const de = JSON.parse(readFileSync(new URL('../public/locales/de.json', import.meta.url), 'utf8'));
    assert.equal(typeof de.schedule.fieldPickerLabel, 'string');
    assert.ok(de.schedule.fieldPickerLabel.trim().length > 0);
  } finally {
    state.customFields = savedFields;
  }
});

/* #1775: ein im Schichtart-Dialog entferntes Feld liess sich im selben Dialog
 * nicht wieder anhaengen - "Entfernen" loeschte nur die Zeile, und waren alle
 * Felder angehaengt, gab es gar keine Auswahl. Gefahren wird die echte
 * typeDialogAction() an einem Formular aus Attrappen, die genau die DOM-Flaeche
 * tragen, die sie anfasst; die Auswahl schreibt ihr Markup mit. */
test('#1775: ein entferntes eigenes Feld kehrt in die Auswahl des Schichtart-Dialogs zurueck', async () => {
  const { __test } = await import('../public/pages/schedule/index.ts');
  const state = __test.scheduleState();
  const savedFields = state.customFields;
  const savedWindow = globalThis.window;
  state.customFields = [{ id: 11, name: 'Station' }, { id: 12, name: 'Fahrzeug' }, { id: 13, name: 'Partner' }];
  globalThis.window = { ...(savedWindow ?? {}), lucide: undefined };
  try {
    // Pure: waehlbar ist, was keine Zeile hat - Ids als Zahl oder Text.
    assert.deepEqual(__test.availableTypeFields(state.customFields, ['11', 13]).map((f) => f.id), [12]);

    // Markup: die Auswahl steht IMMER da, ohne waehlbares Feld verborgen.
    const all = __test.shiftTypeFieldsEditor({ id: 5, fields: state.customFields.map((f) => ({ ...f, show_in_overlay: 0 })) });
    assert.match(all, /<div class="schedule-type-field-add" data-field-add hidden><select class="form-input" data-field-picker="5"[^>]*><\/select>/,
      'alle Felder angehaengt: die Auswahl ist da, leer und verborgen');
    const some = __test.shiftTypeFieldsEditor({ id: 5, fields: [{ id: 11, name: 'Station', show_in_overlay: 0 }] });
    assert.match(some, /<div class="schedule-type-field-add" data-field-add><select[^>]*><option value="12">Fahrzeug<\/option><option value="13">Partner<\/option><\/select>/);

    // Das Formular: drei Zeilen, leere verborgene Auswahl.
    const wrapper = { hidden: true, toggleAttribute(name, on) { if (name === 'hidden') this.hidden = on; } };
    const picker = {
      html: '', value: '',
      replaceChildren() { this.html = ''; },
      insertAdjacentHTML(/** @type {any} */ _pos, /** @type {any} */ html) {
        this.html += html;
        const options = [...html.matchAll(/<option value="(\d+)"( selected)?>/g)];
        this.value = (options.find((m) => m[2]) ?? options[0])?.[1] ?? '';
      },
      closest: (sel) => (sel === '[data-field-add]' ? wrapper : null),
    };
    const /** @type {any[]} */ rows = [];
    const container = {
      inserted: /** @type {any[]} */ ([]),
      get children() { return rows.length ? rows : this.inserted.filter((html) => html.includes('u-meta')); },
      get lastElementChild() { return rows.at(-1) ?? null; },
      querySelector: () => null,
      insertAdjacentHTML(/** @type {any} */ _pos, /** @type {any} */ html) {
        this.inserted.push(html);
        const id = /data-custom-field-id="(\d+)"/.exec(html)?.[1];
        if (id) rows.push(makeRow(id, /data-show-in-overlay checked/.test(html)));
      },
      parentElement: {},
    };
    const form = {
      querySelector: (sel) => (sel === '[data-field-picker]' ? picker : sel === '[data-type-fields-rows]' ? container : null),
      querySelectorAll: (sel) => (sel === '[data-type-field-row]' ? [...rows] : []),
    };
    function makeRow(id, overlay = false) {
      const row = {
        dataset: { customFieldId: String(id) },
        overlay,
        focused: 0,
        remove() { rows.splice(rows.indexOf(row), 1); },
        closest: (sel) => (sel === '[data-type-fields-rows]' ? container : null),
        querySelector: (sel) => (sel === '[data-action="remove-type-field"]' ? { focus: () => { row.focused += 1; } }
          : sel === '[data-show-in-overlay]' ? { checked: row.overlay } : null),
      };
      return row;
    }
    const removeButton = (row) => ({ dataset: { action: 'remove-type-field' },
      closest: (sel) => (sel === '[data-type-field-row]' ? row : sel === 'form' ? form : null) });
    const addButton = { dataset: { action: 'add-type-field' },
      closest: (sel) => (sel === 'form' ? form : sel === '[hidden]' ? (wrapper.hidden ? wrapper : null) : null) };
    for (const id of [11, 12, 13]) rows.push(makeRow(id));

    // "Fahrzeug" steht im Overlay - der Haken muss das Entfernen ueberleben.
    rows[1].overlay = true;

    // Entfernen: das Feld steht wieder zur Wahl, die Auswahl wird sichtbar.
    __test.typeDialogAction(removeButton(rows[1]));
    assert.deepEqual(rows.map((r) => r.dataset.customFieldId), ['11', '13']);
    assert.equal(picker.html, '<option value="12">Fahrzeug</option>', 'das entfernte Feld ist zurueck in der Auswahl');
    assert.equal(wrapper.hidden, false, 'und die Auswahl ist sichtbar - vorher gab es sie gar nicht');

    // Noch eines: die Auswahl folgt der Reihenfolge der Feldliste.
    __test.typeDialogAction(removeButton(rows[0]));
    assert.match(picker.html, /^<option value="11"[^>]*>Station<\/option><option value="12"[^>]*>Fahrzeug<\/option>$/);
    assert.equal(picker.value, '12', 'die getroffene Wahl bleibt stehen');

    // Wieder anhaengen: Zeile da, Feld aus der Auswahl.
    __test.typeDialogAction(addButton);
    assert.deepEqual(rows.map((r) => r.dataset.customFieldId), ['13', '12']);
    assert.equal(rows.at(-1).overlay, true,
      'das wieder angehaengte Feld bringt seinen Overlay-Haken mit (Review): sonst schriebe Speichern ihn weg');
    assert.equal(picker.html, '<option value="11">Station</option>');
    assert.equal(wrapper.hidden, false);

    // Das letzte: die Auswahl ist leer und verborgen, der Fokus geht auf die neue Zeile.
    __test.typeDialogAction(addButton);
    assert.deepEqual(rows.map((r) => r.dataset.customFieldId), ['13', '12', '11']);
    assert.equal(rows.at(-1).overlay, false, 'ein Feld ohne Haken kommt ohne Haken zurueck');
    assert.equal(picker.html, '');
    assert.equal(wrapper.hidden, true);
    assert.equal(rows.at(-1).focused, 1, 'der Knopf, der eben noch den Fokus hatte, ist verborgen');
  } finally {
    state.customFields = savedFields;
    globalThis.window = savedWindow;
  }
});

// R24 S7b: die Tab-Leiste unten zaehlt nicht als sichtbar - der geteilte Weg
// zieht den Nachlauf der Shell (`scroll-padding-block-end`) ab, im Kalender
// wie im Schichtplan. Und ein Block, der um 00:00 beginnt (Fortsetzung von
// gestern), setzt den Morgen nicht.
test('R24 S7b: scrollGridToNow rechnet ohne die verdeckte Tab-Leiste, der Morgen ab dem ersten Block', async () => {
  const { scrollGridToNow } = await import('../public/utils/time-grid.ts');
  const HOUR = 56;
  const prevGcs = globalThis.getComputedStyle;
  const run = ({ hour, covered, blocks = [] }) => {
    globalThis.getComputedStyle = () => ({ scrollPaddingBlockEnd: `${covered}px` });
    const port = { scrollTop: 0, scrollHeight: 24 * HOUR + 80, clientHeight: 10 * HOUR + 80 };
    const body = {
      getBoundingClientRect: () => ({ top: 0, height: 24 * HOUR }),
      querySelectorAll: () => blocks.map((b) => ({ getBoundingClientRect: () => ({ top: b * HOUR }) })),
    };
    scrollGridToNow(port, body, { hour, blocks: '.b' });
    return port.scrollTop / HOUR;
  };
  try {
    assert.equal(run({ hour: 18, covered: 0 }), 8, 'ohne Abzug stuende 18 Uhr hinter der Leiste: 08-19');
    assert.equal(run({ hour: 18, covered: 80 }), 9, 'mit Abzug steht 18 Uhr ganz im Bild: 09-19');
    assert.equal(run({ hour: 10, covered: 80, blocks: [0, 6] }), 6, 'die Fruehschicht 06:00 setzt den Morgen, die Fortsetzung 00:00 nicht');
  } finally {
    globalThis.getComputedStyle = prevGcs;
  }
});

// ---------------------------------------------------------------------------
// Woche (Personen x Tage) und Zeitstrahl (je Tag eine
// 0-24-h-Spur je Person), Werkzeuge im Kopf.
// ---------------------------------------------------------------------------
const HH_TYPES = [
  { id: 1, name: 'Frueh', short_code: 'F', color: '#0891b2', start_time: '06:00', end_time: '14:00', fields: [] },
  { id: 2, name: 'Nacht', short_code: 'N', color: '#2563eb', start_time: '22:00', end_time: '06:00', fields: [] },
  { id: 3, name: 'Dienst', short_code: '24', color: '#d97706', start_time: '08:00', end_time: '08:00', fields: [] },
  { id: 4, name: 'Schule', short_code: 'SCH', color: '#ea580c', start_time: '08:00', end_time: '13:00', fields: [] },
  { id: 5, name: 'Schwimmen', short_code: 'SW', color: '#0ea5e9', start_time: '15:00', end_time: '16:00', fields: [] },
  { id: 6, name: 'Urlaub', short_code: 'U', color: '#16a34a', start_time: null, end_time: null, fields: [] },
];
const hhType = (/** @type {any} */ id) => HH_TYPES.find((type) => type.id === id);
const HH_PEOPLE = [
  { id: 7, display_name: 'Ada Lovelace', avatar_color: '#6c3aed' },
  { id: 8, display_name: 'Bo Lovelace', avatar_color: '#ea580c' },
  { id: 9, display_name: 'Cy Lovelace', avatar_color: '#16a34a' },
];

// Eine feste Woche weit in der Vergangenheit (kein Heute, keine Jetzt-Linie), Eintraege
// je Tag des Wochenanfangs an: Ada Frueh (Plan), Frueh (Ausnahme), Nacht, frei (Ausnahme),
// 24-h-Dienst; Bo Schule + Schwimmen (zwei Eintraege), Urlaub (ganztaegig); Cy nichts.
function householdFixture(/** @type {any} */ days) {
  const entry = (/** @type {any} */ user_id, /** @type {any} */ i, /** @type {any} */ type, source = 'pattern') => ({ user_id, date_key: days[i], source, shift_type: type ? hhType(type) : null, shift_type_id: type });
  return [
    entry(7, 0, 1), entry(7, 1, 1, 'override'), entry(7, 2, 2), entry(7, 3, null, 'override'), entry(7, 4, 3),
    entry(8, 0, 4), entry(8, 0, 5), entry(8, 1, 6),
  ];
}

// Tag | Woche | Monat: the real page (test/schedule-harness.js), fed with entries per range and person.
const PHONE_WIDTH = 390;
const HH_MEMBERS = HH_PEOPLE;
/** GET /schedule/entries as the server filters it: by range and, when asked, by person. */
const entriesAnswer = (/** @type {any[]} */ entries) => (/** @type {string} */ path) => {
  const query = new URLSearchParams(path.split('?')[1] ?? '');
  const [from, to, user] = [query.get('from'), query.get('to'), query.get('user_id')];
  return { data: { entries: entries.filter((x) => (!from || x.date_key >= from) && (!to || x.date_key <= to) && (!user || x.user_id === Number(user))), warnings: [] } };
};
const entry = (/** @type {number} */ user_id, /** @type {string} */ date_key, /** @type {any} */ shift_type, /** @type {any} */ more = {}) =>
  ({ user_id, date_key, source: 'pattern', shift_type: typeof shift_type === 'number' ? hhType(shift_type) : shift_type, field_values: {}, ...more });

/**
 * The page at 'path' with these entries; a phone unless 'width' says else. The person signed in is Ada (7).
 * @param {any} options
 * @param {(page: any) => unknown} fn
 */
async function withViews({ entries = [], answers = {}, people = HH_MEMBERS, ...options }, fn) {
  const { withSchedule } = await import('./schedule-harness.js');
  return withSchedule({
    path: '/schedule/week', width: PHONE_WIDTH, types: HH_TYPES, user: { id: 7, role: 'admin' },
    ...options,
    answers: { '/auth/users': { data: people }, '/schedule/household-members': { data: people }, '/schedule/entries': entriesAnswer(entries), ...answers },
  }, fn);
}

// Wednesday, 2026-10-14, is "today" in the harness; its week starts Monday the 12th.
const WEEK = ['2026-10-12', '2026-10-13', '2026-10-14', '2026-10-15', '2026-10-16', '2026-10-17', '2026-10-18'];
const TODAY = WEEK[2];
const cellOf = (/** @type {any} */ page, /** @type {number} */ userId, /** @type {string} */ dateKey) => page.container.querySelector(`.sv-week [data-action="sv-open"][data-user="${userId}"][data-date="${dateKey}"]`);
const rowOf = (/** @type {any} */ page, /** @type {number} */ userId, /** @type {string} */ dateKey = TODAY) => page.container.querySelector(`.sv-row[data-user="${userId}"][data-date="${dateKey}"]`);
const textOf = (/** @type {any} */ el, /** @type {string} */ selector) => el.querySelector(selector)?.textContent ?? null;
const all = (/** @type {any} */ el, /** @type {string} */ selector) => [...el.querySelectorAll(selector)];
/** A property of the inline style, '' without it. */
const styleOf = (/** @type {any} */ el, /** @type {string} */ prop) =>
  String(el.getAttribute('style') ?? '').split(';').map((part) => part.split(':')).find(([name]) => name.trim() === prop)?.[1]?.trim() ?? '';

test('Personenwahl: Standardauswahl sind alle Haushaltsmitglieder, eine gespeicherte (auch leere) Wahl gewinnt', async () => {
  const { shownIds } = await import('../public/pages/schedule/view-state.ts');
  await withViews({}, () => {
    assert.deepEqual(shownIds('week', null), [7, 8, 9], 'nie gewaehlt: der ganze Haushalt');
    assert.deepEqual(shownIds('day', null), [7, 8, 9]);
    assert.deepEqual(shownIds('week', []), [7, 8, 9], 'eine leere Auswahl zeigt nie eine leere Seite');
    assert.deepEqual(shownIds('week', [9, 7, 99]), [7, 9], 'gespeichert: in Haushaltsreihenfolge, Veraltetes faellt heraus');
    assert.deepEqual(shownIds('month', null), [7], 'Monat ohne Wahl: ich');
    assert.deepEqual(shownIds('month', 'all'), [7, 8, 9]);
  });
  // A selection stored by the household overview (same key, per account) still counts.
  await withViews({ local: [['yuvomi:schedule:overview:people:7', '[8]']] }, (page) => {
    assert.deepEqual(all(page.container, '.sv-week thead .sv-person__name').map((el) => el.textContent), ['Bo Lovelace']);
  });
});

test('overviewFetchRange(): 14 Tage ab dem Wochenanfang, die Eintraege einen Tag frueher fuer die Fortsetzung (#1022)', async () => {
  await withViews({}, (page) => {
    assert.ok(page.asked.includes('/schedule/entries?from=2026-10-11&to=2026-10-18'), 'die Woche und der Tag davor: ohne ihn fehlt die Fortsetzung einer Nacht-/24-h-Schicht am Wochenrand');
  });
  const { rangeOf } = await import('../public/pages/schedule/view-state.ts');
  await withViews({ path: '/schedule/day' }, () => {
    assert.deepEqual(rangeOf('day', '2026-10-17'), { from: '2026-10-11', to: '2026-10-20' }, 'Tag: die folgenden Tage auch ueber die Woche hinaus');
    assert.deepEqual(rangeOf('month', '2026-10-14'), { from: '2026-09-27', to: '2026-11-01' }, 'Monat: das Raster und der Tag davor');
  });
});

test('laneBars(): Nachtschicht und 24-h-Dienst enden an 24:00 und setzen sich am Folgetag fort', async () => {
  const { indexEntries, personDay, clockSpan } = await import('../public/pages/schedule/model.ts');
  const e = (/** @type {any} */ user_id, /** @type {any} */ date_key, /** @type {any} */ type) => entry(user_id, date_key, type);
  const index = indexEntries([e(7, '2026-03-11', 2), e(7, '2026-03-12', 3), e(8, '2026-03-11', 2)]);
  const spans = (/** @type {string} */ date, /** @type {number} */ user) => personDay(index, date, user).rows.map((row) => [.../** @type {[number, number]} */ (clockSpan(row.entry, row.cont)), row.cont]);
  assert.deepEqual(spans('2026-03-11', 7), [[1320, 1440, false]], 'die Nacht endet am Starttag an Mitternacht');
  assert.deepEqual(spans('2026-03-12', 7), [[0, 360, true], [480, 1440, false]], 'Fortsetzung bis 06:00, dann der 24-h-Dienst bis 24:00');
  assert.equal(personDay(index, '2026-03-12', 7).cont[0].date_key, '2026-03-11', 'die Fortsetzung gehoert zum Starttag');
  assert.deepEqual(spans('2026-03-13', 7), [[0, 480, true]], 'und bis 08:00 am Folgetag');
  assert.deepEqual(spans('2026-03-12', 9), [], 'die Fortsetzung einer Person landet nie bei einer anderen');
});

// The week and the timeline carry the line on their own; a list card (the day, the right-hand column) has its own.
const freeNames = (/** @type {any} */ page, line = '.sv-freeline--loose') => all(page.container, `${line} .sv-freeline__one`).map((el) => el.querySelector('.sv-freeline__name').textContent);

test('laneBars(): bis 00:00 ist keine Nacht, ganztaegig ist ein Band, Ueberlappendes rutscht in eine zweite Zeile, frei ist frei', async () => {
  const late = { id: 20, name: 'Spaet', short_code: 'S', color: '#a21caf', start_time: '14:00', end_time: '00:00', fields: [] };
  const overlap = { id: 21, name: 'Kurs', short_code: 'K', color: '#0ea5e9', start_time: '07:00', end_time: '09:00', fields: [] };
  const entries = [
    entry(7, WEEK[0], late), entry(7, WEEK[1], null, { source: 'override' }),
    entry(8, WEEK[0], 6),
    entry(9, WEEK[0], 1), entry(9, WEEK[0], overlap),
  ];
  await withViews({ path: '/schedule/day', now: '2026-10-12T05:00:00', entries }, async (page) => {
    await page.tap('[data-action="sv-mode"][data-mode="timeline"]');
    const columns = all(page.container, '.sv-col');
    assert.equal(columns.length, 3);
    assert.equal(all(columns[1], '.sv-allday').length, 1, 'ganztaegig: eigene Zeile ueber den Stunden');
    assert.equal(all(columns[1], '.sv-block').length, 0);
    const lanes = all(columns[2], '.sv-block').map((el) => [styleOf(el, 'inset-inline-start'), styleOf(el, 'inline-size')]);
    assert.deepEqual(lanes, [['0%', '50%'], ['50%', '50%']], 'Frueh 6-14 und Kurs 7-9 liegen nebeneinander');
    await page.tap(`[data-action="sv-date"][data-date="${WEEK[1]}"]`);
    assert.equal(all(page.container, '.sv-block').length, 0, 'Spaetschicht bis 00:00: keine Fortsetzung');
    assert.equal(freeNames(page).length, 3, 'and everyone is free that day');
  });
  const { indexEntries, personDay } = await import('../public/pages/schedule/model.ts');
  const index = indexEntries(entries);
  assert.equal(personDay(index, WEEK[1], 7).markedFree, true, 'der frei-Marker');
  assert.equal(personDay(index, WEEK[1], 7).rows.length, 0);
});

test('indexEntries(): ein Frei-Marker weicht einer echten Schicht, je Tag chronologisch; freePeopleOn() nutzt die eine Frei-Regel', async () => {
  const { indexEntries, personDay, commonFree } = await import('../public/pages/schedule/model.ts');
  const e = (/** @type {any} */ user_id, /** @type {any} */ type) => entry(user_id, '2026-03-11', type);
  const index = indexEntries([e(7, 5), e(7, null), e(7, 1), e(8, null), e(9, 6)]);
  assert.deepEqual(personDay(index, '2026-03-11', 7).rows.map((row) => row.entry.shift_type.id), [1, 5], 'frei weicht, Frueh 6-14 vor Schwimmen 15-16');
  assert.deepEqual([8, 9, 10].map((id) => personDay(index, '2026-03-11', id).rows.length), [0, 1, 0], 'frei: Frei-Marker und niemand eingetragen; ganztaegig (Urlaub, krank) ist eine Zeile');
  assert.deepEqual(commonFree([8, 9, 10].map((id) => personDay(index, '2026-03-11', id))), { kind: 'allDay' }, 'ganztaegig blockiert keine gemeinsame Zeit');
});

// Bei 768px verlor "Schichtplan" (de) im Statistik-Kopf seinen Titel ("Schic...").
test('Statistik-Kopf bei 768-899px: Zeitraum und Ansicht ruecken enger, damit der Titel ganz bleibt', async () => {
  const { eachRule } = await import('./css-rules.js');
  const rules = [...eachRule(readScheduleCss())].filter((r) => r.at.some((x) => /min-width:\s*768px\)\s*and\s*\(max-width:\s*899px/.test(x)));
  assert.match(rules.find((r) => r.selector.trim() === '.schedule-stat-stepper__label')?.body ?? '', /min-inline-size:\s*5rem/);
  assert.match(rules.find((r) => r.selector.trim() === '.schedule-nav .schedule-stat-mode .segmented__item')?.body ?? '', /padding-inline/);
});

// Schmal war die Fortsetzung nur ein gestrichelter Strich (Hoehe 0, Schrift 0); jetzt bleibt das Kuerzel im Ton lesbar.
test('Woche: die Fortsetzung bleibt schmal als Kuerzel lesbar, nie als blosser Strich', async () => {
  await withViews({ entries: [entry(7, WEEK[0], 2)] }, (page) => {
    assert.equal(textOf(cellOf(page, 7, WEEK[1]), '.sv-cell__cont'), 'schedule.views.freeAfter{"time":"6"}', 'schmal steht als Text, ab wann der Tag frei ist');
    assert.match(cellOf(page, 7, WEEK[1]).getAttribute('aria-label'), /Nacht schedule\.mine\.until/, 'und der Name der Zelle nennt die Schicht');
  });
  const { eachRule } = await import('./css-rules.js');
  const rules = [...eachRule(readScheduleCss())].filter((r) => /\.sv-(cell|month)__cont/.test(r.selector));
  assert.ok(rules.length > 0);
  assert.doesNotMatch(rules.map((r) => r.body).join(';'), /font-size:\s*0|block-size:\s*0|display:\s*none/, 'kein Strich ohne Schrift');
});

// Eine Zusatzschicht darf in Woche und Zeitstrahl nicht aussehen wie ein zweiter regulaerer Eintrag.
test('Woche: eine Zusatzschicht traegt ein "+" und im Namen der Zelle "Extra" - Woche und Zeitstrahl', async () => {
  const entries = [entry(7, TODAY, 1, { source: 'override' }), entry(7, TODAY, 5, { source: 'extra' })];
  await withViews({ entries }, (page) => {
    const cell = cellOf(page, 7, TODAY);
    assert.match(textOf(cell, '.sv-cell__more') ?? '', /^\+ Schwimmen/, 'die Marke steht');
    assert.match(cell.getAttribute('aria-label'), /schedule\.extraBadgeLabel/, 'im Namen der Zelle');
  });
  await withViews({ entries, path: '/schedule/day' }, (page) => {
    assert.match(textOf(rowOf(page, 7), '.sv-row__lines .sv-line__name') ?? '', /Schwimmen/, 'in der Liste eine eigene Zeile');
  });
});

// "+ Eintrag" in der Woche nimmt die angesehene Woche und die Person, wenn genau eine gewaehlt ist.
test('Woche: "+ Eintrag" traegt die einzig gewaehlte Person, den Monat und einen Tag der angesehenen Woche', async () => {
  /** "+" -> "a day": the person and the day the day sheet opens with. */
  const added = async (/** @type {any} */ page) => {
    await page.tap('#schedule-fab');
    await page.dialog();
    await page.tap('[data-choice="day"]');
    const sheet = (await page.dialog()).querySelector('.day-sheet');
    return [Number(sheet.getAttribute('data-user-id')), sheet.getAttribute('data-date')];
  };
  await withViews({}, async (page) => {
    await page.tap('[data-action="sv-step"][data-direction="next"]');
    await page.tap('[data-action="sv-person"][data-id="8"]');
    assert.deepEqual(await added(page), [8, '2026-10-21'], 'genau eine Person gewaehlt, ein Tag der angesehenen Woche');
  });
  await withViews({}, async (page) => {
    assert.deepEqual(await added(page), [7, TODAY], 'mehrere gewaehlt: ich; die Woche mit heute: heute');
  });
});

// Stundenplan, Entscheidung 1: das Fach (der erste "im Kalender zeigen"-Wert) ersetzt die Stundennummer als sichtbaren Namen.
test('overlayLabel(): the first overlay field with a value, in field order; no value, no label', async () => {
  const { overlayLabel } = await import('../public/pages/schedule/shared.ts');
  const type = { fields: [{ id: 2, position: 1, show_in_overlay: 1 }, { id: 1, position: 0, show_in_overlay: 1 }, { id: 3, position: 2, show_in_overlay: 0 }] };
  assert.equal(overlayLabel(type, { 1: 'Mathe', 2: 'R12', 3: 'x' }), 'Mathe', 'by position, not by id');
  assert.equal(overlayLabel(type, { 2: 'R12' }), 'R12', 'the first field WITH a value');
  assert.equal(overlayLabel(type, { 3: 'x' }), '', 'a field that is not shown on the calendar never labels');
  assert.equal(overlayLabel(type, { 1: '  ' }), '', 'blank is no value');
  assert.equal(overlayLabel({ fields: [] }, { 1: 'x' }), '');
  assert.equal(overlayLabel(null, {}), '');
});

test('shiftUnitHtml(): the subject names block, pill, bar and tile (sr, title) and stays out without a value', async () => {
  const { shiftUnitHtml } = await import('../public/pages/schedule/shared.ts');
  const type = { id: 1, name: '1. Stunde', short_code: '1', color: '#0e7490', start_time: '08:00', end_time: '08:45', fields: [{ id: 5, position: 0, show_in_overlay: 1 }] };
  const values = { 5: 'Mathe <b>' };
  assert.match(shiftUnitHtml(type, { variant: 'block', values }), /schedule-shift__code">1<\/span><span class="schedule-shift__label">Mathe &lt;b&gt;<\/span><span class="schedule-shift__time">/, 'block: code, subject (escaped), time');
  assert.match(shiftUnitHtml(type, { variant: 'pill', values }), /schedule-shift__code">1<\/span><span class="schedule-shift__name schedule-shift__name--subject">Mathe &lt;b&gt;</, 'pill: the subject replaces the name, the code stays');
  assert.match(shiftUnitHtml(type, { variant: 'bar', values }), /schedule-shift__name schedule-shift__name--subject">Mathe &lt;b&gt;<\/span><span class="schedule-shift__time">/, 'bar');
  assert.match(shiftUnitHtml(type, { variant: 'tile', values }), /sr-only">1\. Stunde, Mathe &lt;b&gt;</, 'tile: the screen reader hears the subject');
  assert.match(shiftUnitHtml(type, { variant: 'block', values }), /title="1\. Stunde \u00b7 Mathe &lt;b&gt; \u00b7 /, 'the tooltip too');
  assert.equal(shiftUnitHtml(type, { variant: 'block', values: {} }), shiftUnitHtml(type, { variant: 'block' }), 'without a value the unit is unchanged');
  assert.doesNotMatch(shiftUnitHtml(type, { variant: 'block' }), /schedule-shift__label/);
});

// Entscheidung 2: ab drei Eintraegen an einem Tag EIN Block im Raster.
test('Woche: three or more entries of a day collapse into one block with span and count; two stay single', async () => {
  const day = (/** @type {number} */ i, /** @type {any[]} */ ...types) => types.map((type) => entry(7, WEEK[i], type));
  const entries = [...day(0, 4, 5, 1), entry(7, WEEK[1], 4), entry(7, WEEK[1], 5, { source: 'extra' }), ...day(3, 4, 4, 4)];
  await withViews({ entries }, (page) => {
    const block = cellOf(page, 7, WEEK[0]);
    assert.equal(textOf(block, '.sv-cell__word'), 'schedule.views.entries{"count":3}', 'ein Block, die Zahl im Titel');
    assert.match(textOf(block, '.sv-cell__time') ?? '', /^6[\u2013-]16$/, 'earliest start (06:00) to latest end (16:00)');
    assert.equal(all(block, '.sv-cell__more').length, 0);
    assert.match(block.getAttribute('aria-label'), /Frueh[^]*Schule[^]*Schwimmen/, 'the cell name lists the entries');
    assert.equal(textOf(cellOf(page, 7, WEEK[1]), '.sv-cell__word'), 'Schule', 'one shift and an extra stay single');
    assert.match(textOf(cellOf(page, 7, WEEK[1]), '.sv-cell__more') ?? '', /Schwimmen/);
    assert.equal(styleOf(cellOf(page, 7, WEEK[3]), '--shift-color'), '#ea580c', 'one shared colour keeps it');
  });
});

// Das Fach steht im Raster-Block und im Screenreader-Namen; eine Spanne ueber 24 h nennt ihr echtes Ende.
test('Woche: the subject is in the block and in the screen-reader name of the cell', async () => {
  const subject = { id: 90, name: '1. Stunde', short_code: '1', color: '#0e7490', start_time: '08:00', end_time: '08:45', fields: [{ id: 5, position: 0, show_in_overlay: 1 }] };
  const e = (/** @type {number} */ i, /** @type {string} */ value) => entry(7, WEEK[i], subject, { field_values: { 5: value } });
  await withViews({ width: 1280, entries: [e(0, 'Mathe'), e(0, 'Deutsch')] }, (page) => {
    const cell = cellOf(page, 7, WEEK[0]);
    assert.equal(textOf(cell, '.sv-cell__meta'), 'Mathe, Deutsch', 'the block carries the subjects');
    assert.match(cell.getAttribute('aria-label'), /1\. Stunde, Mathe[^]*1\. Stunde, Deutsch/, 'the screen reader hears the subject');
  });
});

test('Woche: a compact day longer than 24 h shows its real end, not "24 h"', async () => {
  const { compactSpanText } = await import('../public/utils/schedule-today.ts');
  const at = (/** @type {any} */ start_time, /** @type {any} */ end_time) => ({ shift_type: { start_time, end_time } });
  assert.match(compactSpanText([at('06:00', '14:00'), at('22:00', '08:00'), at('14:00', '18:00')]), /^6[\u2013-]8 \+1$/, '06-14 plus a 22-08 night: 06:00 to 08:00 the next day, marked +1 so it is not a two-hour morning');
  assert.doesNotMatch(compactSpanText([at('14:00', '18:00'), at('22:00', '08:00'), at('15:00', '16:00')]), /\+1/, 'a night ending before the start reads as a night already (14-8)');
  assert.doesNotMatch(compactSpanText([at('06:00', '14:00'), at('07:00', '10:00'), at('08:00', '12:00')]), /\+1/, 'a same-day span has no marker');
  assert.match(compactSpanText([at('08:00', '16:00'), at('16:00', '08:00'), at('09:00', '10:00')]), /24/, 'exactly 24 h still reads as 24 h');
});


// Der Abschnitt "Eigene Felder" sagt, wo die Werte stehen; Schalter und Dialog-Reihenfolge der Felder.
test('Schichtart-Dialog: the fields section says where values are entered; the toggle label names plan and calendar', async () => {
  const { __test, state } = await import('../public/pages/schedule/index.ts').then((m) => ({ __test: m.__test, state: m.__test.scheduleState() }));
  const html = __test.shiftTypeFieldsEditor({ id: 5, fields: [{ id: 11, name: 'Raum', show_in_overlay: 1 }] });
  assert.match(html, /schedule-type-fields__hint">schedule\.fieldsValueHint</, 'one quiet hint under the heading');
  assert.ok(html.indexOf('schedule-type-fields__hint') < html.indexOf('data-type-fields-rows'), 'the hint comes before the rows');
  const de = JSON.parse(readFileSync(new URL('../public/locales/de.json', import.meta.url), 'utf8')).schedule;
  assert.equal(de.showInOverlay, 'Im Plan und Kalender anzeigen');
  assert.match(de.fieldsValueHint, /Editor des Schichtrhythmus.*„Tag ändern“/);
  // Every control the hint quotes must exist: "Notiz & Felder" was a row of the old day sheet.
  /** @type {string[]} */
  const strings = [];
  const collect = (/** @type {any} */ value) => (typeof value === 'string' ? strings.push(value) : Object.values(value).forEach(collect));
  const { fieldsValueHint, ...rest } = de;
  collect(rest);
  for (const [, quoted] of fieldsValueHint.matchAll(/„([^“]+)“/g)) assert.ok(strings.includes(quoted), `the hint names "${quoted}", which no screen shows`);
  assert.ok(state);
});

// ---------------------------------------------------------------------------
// Der Zustand gegen die Uhr: Titel, Tag, Woche, Startseiten-Kachel.
// ---------------------------------------------------------------------------
const clockOf = (/** @type {any} */ hhmm) => { const [h, m] = hhmm.split(':').map(Number); return h * 60 + m; };

test('entryClockState(): past, now, next and all-day against the clock; a night from yesterday is "now" until its end; a 24-h duty runs to midnight', async () => {
  const { entryClockState } = await import('../public/pages/schedule/shared.ts');
  const e = (/** @type {any} */ type) => ({ shift_type: type });
  const lesson = { start_time: '09:55', end_time: '10:40' };
  assert.equal(entryClockState(e(lesson), { nowMinutes: clockOf('09:54') }), 'next');
  assert.equal(entryClockState(e(lesson), { nowMinutes: clockOf('09:55') }), 'now', 'from the start minute on');
  assert.equal(entryClockState(e(lesson), { nowMinutes: clockOf('10:39') }), 'now');
  assert.equal(entryClockState(e(lesson), { nowMinutes: clockOf('10:40') }), 'past', 'the end minute is over');
  assert.equal(entryClockState(e({ start_time: null, end_time: null }), { nowMinutes: 600 }), 'allday');
  const night = { start_time: '22:00', end_time: '06:00' };
  assert.equal(entryClockState(e(night), { nowMinutes: clockOf('23:30') }), 'now', 'tonight, still before midnight');
  assert.equal(entryClockState(e(night), { nowMinutes: clockOf('12:00') }), 'next');
  assert.equal(entryClockState(e(night), { nowMinutes: clockOf('05:00'), cont: true }), 'now', 'from yesterday and still running');
  assert.equal(entryClockState(e(night), { nowMinutes: clockOf('06:00'), cont: true }), 'past', 'ended this morning');
  assert.equal(entryClockState(e({ start_time: '08:00', end_time: '08:00' }), { nowMinutes: clockOf('23:59') }), 'now', 'a 24-h duty runs to midnight today');
  assert.equal(entryClockState(e({ start_time: '08:00', end_time: '08:00' }), { nowMinutes: clockOf('07:00'), cont: true }), 'now', 'and until its end tomorrow morning');
  assert.equal(entryClockState(e({ start_time: '14:00', end_time: '00:00' }), { nowMinutes: clockOf('23:59') }), 'now', 'a shift to midnight lasts until midnight');
});

test('dayRows() and personNow(): continuation first, then by start; free markers are no rows; the kinds now, next, done, free, allday', async () => {
  const { dayRows, personNow } = await import('../public/pages/schedule/shared.ts');
  const T = (/** @type {any} */ id, /** @type {any} */ start_time, /** @type {any} */ end_time) => ({ id, name: `T${id}`, start_time, end_time, fields: [] });
  const night = { shift_type: T(1, '22:00', '06:00'), date_key: '2026-11-29' };
  const early = { shift_type: T(2, '06:00', '14:00') };
  const late = { shift_type: T(3, '14:00', '22:00') };
  const free = { shift_type: null };
  const rows = dayRows([late, free, early], [night], { nowMinutes: clockOf('05:00') });
  assert.deepEqual(rows.map((/** @type {any} */ r) => [r.entry.shift_type.id, r.cont, r.state]), [[1, true, 'now'], [2, false, 'next'], [3, false, 'next']], 'the night from yesterday comes first and still runs');
  assert.equal(personNow(rows).kind, 'now');
  assert.equal(personNow(rows).next.entry.shift_type.id, 2);
  assert.equal(personNow(dayRows([early, late], [], { nowMinutes: clockOf('05:00') })).kind, 'next');
  assert.equal(personNow(dayRows([early], [], { nowMinutes: clockOf('15:00') })).kind, 'done');
  assert.equal(personNow(dayRows([free], [], { nowMinutes: clockOf('15:00') })).kind, 'free');
  assert.equal(personNow(dayRows([], [], { nowMinutes: clockOf('15:00') })).kind, 'free');
  assert.equal(personNow(dayRows([{ shift_type: T(4, null, null) }], [], { nowMinutes: 600 })).kind, 'allday');
  assert.equal(dayRows([early], [], { nowMinutes: null })[0].state, 'plain', 'another day than today has no clock state');
  assert.deepEqual(dayRows([], [{ shift_type: T(5, '08:00', '10:00') }], { nowMinutes: 0 }), [], 'a short shift from yesterday does not continue');
});

test('rowTitle() and rowMeta(): the subject names a unit on a several-entry day, the type name otherwise; the other field values are the meta', async () => {
  const { rowTitle, rowMeta } = await import('../public/pages/schedule/shared.ts');
  const lesson = { id: 1, name: '3. Stunde', fields: [{ id: 5, position: 0, show_in_overlay: 1 }, { id: 6, position: 1, show_in_overlay: 1 }] };
  const entry = { shift_type: lesson, field_values: { 5: 'Englisch', 6: 'R7' } };
  assert.equal(rowTitle(entry, true), 'Englisch');
  assert.equal(rowMeta(entry, true), 'R7', 'the subject is not repeated in the meta line');
  assert.equal(rowTitle(entry, false), '3. Stunde', 'one entry: the type name');
  assert.equal(rowMeta(entry, false), 'Englisch \u00b7 R7', 'and its fields as meta');
  assert.equal(rowTitle({ shift_type: lesson, field_values: {} }, true), '3. Stunde', 'no value, no subject');
});

test('personNowText(): "now ... until", "from", "done", "free" and the following entry', async () => {
  const { dayRows, personNowText } = await import('../public/pages/schedule/shared.ts');
  const lesson = (/** @type {any} */ id, /** @type {any} */ start_time, /** @type {any} */ end_time, /** @type {any} */ subject) => ({ source: 'pattern', shift_type: { id, name: `${id}. Stunde`, short_code: String(id), start_time, end_time, fields: [{ id: 5, position: 0, show_in_overlay: 1 }, { id: 6, position: 1, show_in_overlay: 1 }] }, field_values: { 5: subject, 6: `R${id}` } });
  const list = [lesson(1, '08:00', '08:45', 'Mathe'), lesson(2, '09:55', '10:40', 'Englisch'), lesson(3, '10:45', '11:30', 'Bio')];
  const now = personNowText(dayRows(list, [], { nowMinutes: clockOf('09:58') }));
  assert.equal(now.kind, 'now');
  assert.equal(now.title, 'Englisch');
  assert.equal(now.meta, 'R2');
  assert.match(now.trail, /schedule\.mine\.until.*10:40/, 'until the end');
  assert.match(now.then, /schedule\.today\.then.*Bio/, 'then the next lesson');
  const before = personNowText(dayRows(list, [], { nowMinutes: clockOf('07:00') }));
  assert.equal(before.kind, 'next');
  assert.match(before.lead, /schedule\.today\.from.*08:00/);
  assert.equal(personNowText(dayRows(list, [], { nowMinutes: clockOf('12:00') })).kind, 'done');
  assert.equal(personNowText([]).kind, 'free');
});

// Der Titel in Listen folgt dem Stundenplan-Tag; Meta nur aus Anzeigefeldern; ein laufender Eintrag schlaegt einen ganztaegigen.
test('isTimetableDay() and the title rule: two rotation entries make a timetable day; a shift with an extra is named by its type, the overlay values follow', async () => {
  const { dayRows, isTimetableDay, rowTitle, rowMeta, rowSpokenName, personNowText } = await import('../public/pages/schedule/shared.ts');
  const fields = [{ id: 5, position: 0, show_in_overlay: 1 }, { id: 6, position: 1, show_in_overlay: 0 }];
  const night = { id: 1, name: 'Nachtdienst', short_code: 'N', start_time: '22:00', end_time: '06:00', fields };
  const training = { id: 2, name: 'Training', short_code: 'T', start_time: '17:00', end_time: '18:00', fields: [] };
  const lesson = (/** @type {any} */ id, /** @type {any} */ start_time, /** @type {any} */ end_time) => ({ id: 10 + id, name: `${id}. Stunde`, short_code: String(id), start_time, end_time, fields });
  const alex = dayRows([{ source: 'pattern', shift_type: night, field_values: { 5: 'ICU', 6: 'x' } }, { source: 'extra', shift_type: training, field_values: {} }], [], { nowMinutes: clockOf('17:30') });
  assert.equal(isTimetableDay(alex), false, 'a shift plus an extra is no timetable day');
  assert.equal(rowTitle(alex[0].entry, false), 'Training');
  assert.equal(rowTitle(alex[1].entry, false), 'Nachtdienst', 'the type name comes first ...');
  assert.equal(rowMeta(alex[1].entry, false), 'ICU', '... and the overlay values after it, not the others');
  const text = personNowText(alex);
  assert.equal(text.title, 'Training');
  assert.match(text.then, /schedule\.today\.then.*Nachtdienst \u00b7 ICU/, 'now Training, then Nachtdienst - ICU');
  const mia = dayRows([1, 2].map((i) => ({ source: 'pattern', shift_type: lesson(i, '08:00', '08:45'), field_values: { 5: i === 1 ? 'Mathe' : 'Englisch' } })), [], { nowMinutes: 0 });
  assert.equal(isTimetableDay(mia), true, 'two rotation entries');
  assert.equal(rowTitle(mia[1].entry, true), 'Englisch', 'the subject names a timetable entry');
  assert.equal(rowSpokenName(mia[1].entry, true), '2. Stunde, Englisch', 'the screen-reader name always carries the type name');
  assert.equal(rowSpokenName(alex[1].entry, false), 'Nachtdienst');
  const mixed = dayRows([{ source: 'pattern', shift_type: lesson(1, '08:00', '08:45'), field_values: { 5: 'Mathe' } }, { source: 'extra', shift_type: training, field_values: {} }], [], { nowMinutes: 0 });
  assert.equal(isTimetableDay(mixed), false, 'one rotation entry and an extra: still no timetable');
});

test('personNow(): a running shift wins over an all-day entry for "Jetzt"', async () => {
  const { dayRows, personNow } = await import('../public/pages/schedule/shared.ts');
  const vacation = { shift_type: { id: 1, name: 'Urlaub', start_time: null, end_time: null, fields: [] } };
  const shift = { shift_type: { id: 2, name: 'Dienst', start_time: '08:00', end_time: '16:00', fields: [] } };
  for (const list of [[vacation, shift], [shift, vacation]]) {
    const now = personNow(dayRows(list, [], { nowMinutes: clockOf('10:00') }));
    assert.equal(now.kind, 'now', 'regardless of the order');
    assert.equal(now.current.entry.shift_type.name, 'Dienst');
  }
  assert.equal(personNow(dayRows([vacation, shift], [], { nowMinutes: clockOf('07:00') })).kind, 'allday', 'before the shift the all-day entry is what runs');
});

// Tag: eine Zeile je Person, Stand gegen die Uhr nur heute.
test('Tag: state and now mark only on today, one row per person, the line list for several entries', async () => {
  const lesson = (/** @type {any} */ id, /** @type {any} */ start_time, /** @type {any} */ end_time) => ({ id, name: `${id}. Stunde`, short_code: String(id), color: '#0e7490', start_time, end_time, fields: [{ id: 5, position: 0, show_in_overlay: 1 }] });
  const day = (/** @type {string} */ date) => [[1, '08:00', '08:45', 'Mathe'], [2, '09:55', '10:40', 'Englisch'], [3, '10:45', '11:30', 'Bio']]
    .map(([id, from, to, subject]) => entry(8, date, lesson(id, from, to), { field_values: { 5: subject } }));
  await withViews({ path: '/schedule/day', now: '2026-10-14T10:00:00', entries: [...day(TODAY), ...day(WEEK[3]), entry(7, TODAY, 1)] }, async (page) => {
    const first = () => page.container.querySelector('.sv-list');
    assert.equal(all(first(), '.sv-row').length, 2, 'one row per person with something');
    assert.deepEqual(freeNames(page, '.sv-list .sv-freeline').slice(0, 1), ['Cy Lovelace'], 'the free one stands in the line');
    assert.match(textOf(rowOf(page, 8), '.sv-row__state') ?? '', /schedule\.views\.running/, 'Bo: a lesson is running');
    assert.equal(textOf(rowOf(page, 8), '.sv-lesson.is-now .sv-lesson__name'), 'Englisch', 'the running lesson is marked');
    assert.equal(all(rowOf(page, 8), '.sv-lesson').length, 3, 'only the several-entry person has a line list');
    assert.equal(all(rowOf(page, 7), '.sv-lesson').length, 0);
    assert.equal(textOf(rowOf(page, 7), '.sv-row__title'), 'Frueh', 'Ada: one entry, the type name');
    assert.ok(rowOf(page, 8).querySelector('.sv-bar__now'), 'the now mark on the time bar');
    assert.equal(rowOf(page, 8).getAttribute('data-action'), 'sv-open', 'a row opens the day');
    await page.tap(`[data-action="sv-date"][data-date="${WEEK[3]}"]`);
    assert.equal(all(page.container, '.sv-bar__now').length, 0, 'no now mark away from today');
    assert.equal(all(first(), '.sv-row__state').length, 0);
    assert.equal(all(page.container, '.sv-lesson.is-now').length, 0);
    assert.equal(all(rowOf(page, 8, WEEK[3]), '.sv-lesson').length, 3, 'the lines without a state');
  });
});

test('Tag: a night from yesterday is "now" this morning; the day stepper steps single days', async () => {
  await withViews({ path: '/schedule/day', now: '2026-10-14T05:00:00', entries: [entry(7, WEEK[1], 2)] }, async (page) => {
    const row = rowOf(page, 7);
    assert.equal(textOf(row, '.sv-row__title'), 'Nacht');
    assert.equal(textOf(row, '.sv-row__time'), 'schedule.mine.until{"time":"06:00"}', 'the night from yesterday runs until 06:00');
    assert.match(textOf(row, '.sv-row__state') ?? '', /schedule\.views\.running/);
    const shown = () => page.container.querySelector('.sv-strip__day.is-selected').getAttribute('data-date');
    await page.tap('[data-action="sv-step"][data-direction="next"]');
    assert.equal(shown(), WEEK[3], 'one day, not a week');
    await page.tap('[data-action="sv-step"][data-direction="prev"]');
    await page.tap('[data-action="sv-step"][data-direction="prev"]');
    assert.equal(shown(), WEEK[1]);
  });
});

test('Tag: no stored choice opens the day at every width, a stored choice wins', async () => {
  const active = (/** @type {any} */ page) => page.container.querySelector('.sv-views .is-active').getAttribute('data-view');
  for (const width of [PHONE_WIDTH, 1280]) {
    await withViews({ path: '/schedule', width }, (page) => assert.equal(active(page), 'day', `${width}px, nothing stored: the day`));
  }
  await withViews({ path: '/schedule', local: [['yuvomi:schedule:view:7', 'week']] }, (page) => assert.equal(active(page), 'week', 'a stored choice wins'));
});

// Das Datum von "+ Eintrag" in der Woche bei Sonntag als Wochenstart, bei zwei Wochen und bei einer Woche ueber zwei Monate.
test('Woche: "+ Eintrag" - Wochenstart Sonntag, zwei sichtbare Wochen, Woche ueber zwei Monate', async () => {
  const worked = ['2026-10-14', '2026-10-28', '2026-11-04'].map((date) => entry(7, date, 1));
  await withViews({ entries: worked, answers: { '/preferences': { data: { week_start: 'sunday' } } } }, async (page) => {
    const days = () => all(page.container, '.sv-week tbody [data-action="sv-day-head"]').map((el) => el.getAttribute('data-date'));
    assert.deepEqual([days()[0], days()[6]], ['2026-10-11', '2026-10-17'], 'Sonntag bis Samstag');
    assert.ok(page.asked.includes('/schedule/entries?from=2026-10-10&to=2026-10-17'));
    for (let i = 0; i < 3; i += 1) await page.tap('[data-action="sv-step"][data-direction="next"]');
    assert.deepEqual([days()[0], days()[6]], ['2026-11-01', '2026-11-07']);
    await page.tap('[data-action="sv-step"][data-direction="prev"]');
    await page.tap('#schedule-fab');
    await page.dialog();
    await page.tap('[data-choice="day"]');
    assert.equal((await page.dialog()).querySelector('.day-sheet').getAttribute('data-date'), '2026-10-28', 'der angesehene Tag der Woche ueber zwei Monate');
  });
});

// "frei" hiess im Raster, in der Leiste und in der Statistik je etwas anderes. EINE Regel (shared.js isOffDay):
// kein Eintrag mit Schichtart UND keine Nacht oder 24-h-Schicht vom Vortag, die hineinreicht.
test('isOffDay(): Nachtfortsetzung, 24-h-Fortsetzung, krank, Urlaub, kein Eintrag, freier Tag', async () => {
  const { isOffDay } = await import('../public/pages/schedule/shared.ts');
  const type = (/** @type {any} */ patch) => ({ shift_type: { id: 1, start_time: '06:00', end_time: '14:00', ...patch } });
  const night = type({ start_time: '22:00', end_time: '06:00' });
  const duty = type({ start_time: '08:00', end_time: '08:00' });
  const lateToMidnight = type({ start_time: '16:00', end_time: '00:00' });
  const sick = type({ start_time: null, end_time: null });
  assert.equal(isOffDay([], []), true, 'kein Eintrag');
  assert.equal(isOffDay([{ shift_type: null }], []), true, 'ein freier Tag');
  assert.equal(isOffDay([], [night]), false, 'die Nacht vom Vortag reicht herein');
  assert.equal(isOffDay([], [duty]), false, 'der 24-h-Dienst vom Vortag reicht herein');
  assert.equal(isOffDay([], [lateToMidnight]), true, 'bis 00:00 ist keine Fortsetzung');
  assert.equal(isOffDay([sick], []), false, 'krank steht mit eigenem Kuerzel im Plan');
  assert.equal(isOffDay([type({ start_time: null, end_time: null, id: 5 })], []), false, 'Urlaub ebenso');
  assert.equal(isOffDay([{ shift_type: null }], [night]), false, 'ein freier Tag nach einer Nacht ist am Morgen noch nicht frei');
  assert.equal(isOffDay([type({})], []), false, 'eine Schicht');
});

test('Woche: eine Zeile je Person, Zellen mit Plan/Ausnahme, gestapelte Eintraege, 24 h und die Zeile "Frei"', async () => {
  await withViews({ width: 1280, entries: householdFixture(WEEK) }, (page) => {
    assert.deepEqual(all(page.container, '.sv-week tbody .sv-person__name').map((el) => el.textContent), ['Ada Lovelace', 'Bo Lovelace'], 'eine Zeile je Person mit Eintraegen');
    assert.deepEqual(freeNames(page), ['Cy Lovelace'], 'wer die ganze Woche frei hat, steht in der Zeile');
    const word = (/** @type {any} */ user, /** @type {any} */ i) => textOf(cellOf(page, user, WEEK[i]), '.sv-cell__word');
    assert.equal(word(7, 0), 'Frueh');
    assert.match(cellOf(page, 7, WEEK[0]).className, /sv-shift--plan/, 'Plan');
    assert.doesNotMatch(cellOf(page, 7, WEEK[1]).className, /sv-shift--plan/, 'Ausnahme');
    assert.equal(word(7, 4), 'Dienst');
    assert.match(textOf(cellOf(page, 7, WEEK[4]), '.sv-cell__time') ?? '', /hoursValue\{"value":"24"\}/, 'ein 24-h-Dienst nennt seine Dauer');
    assert.equal(word(8, 0), 'schedule.views.entries{"count":2}', 'zwei Eintraege sind ein Block');
    assert.equal(word(8, 1), 'Urlaub');
    for (const [user, i] of [[7, 3]]) {
      assert.match(cellOf(page, user, WEEK[i]).className, /sv-cell--free/, `frei: ${user}/${i}`);
      assert.equal(textOf(cellOf(page, user, WEEK[i]), '.sv-cell__free'), 'schedule.views.free');
    }
  });
});

test('Woche: eine oder zwei Wochen, Heute und Wochenende, Feiertage im Tageskopf', async () => {
  const holiday = (more = {}) => ({ '/calendar/holidays': { data: [{ start_date: TODAY, end_date: TODAY, name: 'Feiertag X', color: '#ef4444', ...more }] } });
  await withViews({ width: 1280, entries: [entry(7, TODAY, 1)], answers: holiday() }, (page) => {
    assert.equal(all(page.container, '.sv-week thead .sv-daycell').length, 7, 'eine Woche');
    assert.equal(all(page.container, '.sv-week thead .sv-daycell.is-today').length, 1);
    const chip = page.container.querySelector('.sv-week__bars .sv-holiday');
    assert.equal(chip.getAttribute('title'), 'Feiertag X', 'der Feiertag steht ueber seinem Tag');
    assert.equal(styleOf(chip, '--holi-color'), '#ef4444');
  });
  // Mehrere Regionen (#3917): die eine Region steht vor dem Namen, der Titel nennt sie dahinter.
  await withViews({ entries: [entry(7, TODAY, 1)], answers: holiday({ regions: ['DE-BY'] }) }, (page) => {
    const chip = page.container.querySelector('.sv-holiday');
    assert.equal(chip.getAttribute('title'), 'Feiertag X (DE-BY)');
    assert.equal(chip.textContent, 'DE-BY \u00b7 Feiertag X');
  });
  await withViews({ path: '/schedule/month', answers: holiday() }, (page) => {
    assert.ok(page.container.querySelector(`.sv-month__day.is-today[data-date="${TODAY}"] .sv-month__holiday`), 'Monat: am Tag');
    assert.equal(all(page.container, '.sv-month__day.is-weekend').length, 10, 'Monat: die Wochenenden');
  });
});

test('Woche schmal: Tage untereinander, Personen nebeneinander, Schichten als Kuerzel-Kacheln', async () => {
  await withViews({ entries: householdFixture(WEEK) }, (page) => {
    assert.ok(page.container.querySelector('.sv-week--days'));
    assert.deepEqual(all(page.container, '.sv-week tbody [data-action="sv-day-head"]').map((el) => el.getAttribute('data-date')), WEEK, 'Tage untereinander');
    assert.deepEqual(all(page.container, '.sv-week thead .sv-person__name').map((el) => el.textContent), ['Ada Lovelace', 'Bo Lovelace'], 'Personen nebeneinander');
    assert.deepEqual(freeNames(page), ['Cy Lovelace']);
    // Words, not letters : the name stands, the short code is only the fallback where it does not fit.
    const word = cellOf(page, 7, WEEK[0]).querySelector('.sv-word');
    assert.deepEqual([word.textContent, word.getAttribute('data-short')], ['Frueh', 'F']);
  });
});

test('Personenwahl: nur die gewaehlten Personen haben eine Zeile; Laden zeigt die Zielform ohne Eintraege', async () => {
  await withViews({ width: 1280, entries: householdFixture(WEEK) }, async (page) => {
    await page.tap('[data-action="sv-person"][data-id="8"]');
    assert.deepEqual(all(page.container, '.sv-week tbody .sv-person__name').map((el) => el.textContent), ['Bo Lovelace']);
    await page.tap('[data-action="sv-person"][data-id="8"]');
    assert.equal(all(page.container, '.sv-week tbody tr').length + freeNames(page).length, 3, 'a second tap shows everyone again');
  });
  // While the range loads: the app's loading idiom is a skeleton in the shape of the view (DESIGN.md), and nothing
  // claims anybody is free.
  const { deferred } = await import('./schedule-harness.js');
  const holidays = deferred();
  await withViews({ answers: { '/calendar/holidays': () => holidays.promise }, waitForRender: false }, async (page) => {
    try {
      const { settle } = await import('./schedule-harness.js');
      await settle(20);
      assert.equal(all(page.container, '.sv-cell').length, 0, 'no entries and no "free" while loading');
      assert.ok(page.container.querySelector('.schedule-body [class*="skeleton"]'), 'a skeleton, not a bare "Loading" line');
    } finally {
      holidays.resolve({ data: [] });
      await page.rendered;
    }
  });
});

test('Zeitstrahl: je Tag eine Karte, je Person eine 24-h-Spur, Nacht und 24 h laufen am Folgetag weiter', async () => {
  const entries = [entry(7, WEEK[1], 2), entry(8, WEEK[1], 3)];
  await withViews({ path: '/schedule/day', now: '2026-10-13T12:00:00', entries }, async (page) => {
    await page.tap('[data-action="sv-mode"][data-mode="timeline"]');
    const columns = () => all(page.container, '.sv-col');
    assert.deepEqual(columns().map((el) => textOf(el, '.sv-col__name')), ['Ada Lovelace', 'Bo Lovelace'], 'je Person mit Eintraegen eine Spalte');
    assert.deepEqual(freeNames(page), ['Cy Lovelace']);
    assert.equal(all(columns()[0], '.sv-block').length, 1);
    await page.tap(`[data-action="sv-date"][data-date="${TODAY}"]`);
    // The axis starts at 06 and does not go back to midnight for a night: what ended by then stands above the column.
    const above = columns()[0].querySelector('.sv-col__allday .sv-allday');
    assert.match(above.getAttribute('aria-label'), /schedule\.mine\.until\{"time":"06:00"\}/);
    const block = columns()[1].querySelector('.sv-block');
    assert.equal(styleOf(block, 'inset-block-start'), '0.00%', 'runs on from the top of the axis');
    assert.match(block.getAttribute('aria-label'), /schedule\.mine\.until\{"time":"08:00"\}/);
  });
});

test('Kopf: Zeitraum, Raster | Leisten und die Personenwahl im Center-Slot', async () => {
  await withViews({ path: '/schedule/day' }, (page) => {
    const head = page.container.querySelector('.sv-head');
    for (const sel of ['.sv-head__views .segmented', '.sv-head__period [data-action="sv-step"]', '.sv-head__people [data-action="sv-person"]', '.sv-head__menu']) {
      assert.ok(head.querySelector(sel), `${sel} steht im Kopf`);
    }
    assert.deepEqual(all(head, '[data-action="sv-view"]').map((el) => el.getAttribute('data-view')), ['day', 'week', 'month']);
    assert.deepEqual(all(page.container, '.sv-mode [data-action="sv-mode"]').map((el) => el.getAttribute('data-mode')), ['list', 'timeline'], 'Liste | Zeitstrahl ueber dem Inhalt');
  });
});

test('Ansicht wird gemerkt, das Tagesblatt kommt von Zelle, Block und Balken, jede Aktion ist lesend erlaubt', async () => {
  await withViews({ path: '/schedule/day', access: 'read', entries: [entry(8, TODAY, 1)] }, async (page) => {
    const sheet = async () => (await page.dialog()).querySelector('.day-sheet');
    const index = await import('../public/pages/schedule/index.ts');
    assert.equal(page.container.querySelector('#schedule-fab').hidden, true);
    await page.tap('.sv-row[data-user="8"]');
    assert.equal((await sheet()).getAttribute('data-user-id'), '8', 'from a list row');
    await page.tap('[data-action="sv-mode"][data-mode="timeline"]');
    assert.equal(page.stage.window.localStorage.getItem('yuvomi:schedule:day:mode:7'), 'timeline', 'per account');
    await page.tap('.sv-block[data-user="8"]');
    assert.equal((await sheet()).getAttribute('data-user-id'), '8', 'from a block of the timeline');
    await index.update({ path: '/schedule/week' });
    const { settle } = await import('./schedule-harness.js');
    await settle(20);
    assert.equal(page.stage.window.localStorage.getItem('yuvomi:schedule:view:7'), 'week');
    await page.tap(`.sv-cell[data-user="8"][data-date="${TODAY}"]`);
    const open = await sheet();
    assert.equal(all(open, '[data-panel="change"], [data-panel="extra"], [data-panel="revert"], form').length, 0, 'read-only: nothing to write');
    await page.tap('[data-action="sv-person"][data-id="8"]');
    await page.tap('[data-action="sv-step"][data-direction="next"]');
    await page.tap('[data-action="sv-today"]');
    assert.equal(all(page.container, '.sv-week thead .sv-person__name').length, 1, 'the view actions work read-only');
    assert.equal(page.bodies.length, 0, 'nothing was written');
  });
});

test('Schedule: the layout follows the width of the content, and crossing the threshold draws anew', async () => {
  let fire = () => {};
  const observed = class { constructor(/** @type {any} */ cb) { fire = cb; } observe() {} unobserve() {} disconnect() {} };
  await withViews({ width: 390, entries: [entry(7, TODAY, 1)], globals: { ResizeObserver: observed } }, async (page) => {
    assert.ok(page.container.querySelector('.sv-week--days'));
    const body = page.container.querySelector('.schedule-body');
    body.getBoundingClientRect = () => ({ width: 1280, height: 800, top: 0, left: 0, right: 1280, bottom: 800 });
    fire();
    assert.ok(page.container.querySelector('.sv-week--people'), 'wide: people down, days across');
  });
});

test('Zeitstrahl: Rhythmus gestrichelt, Schicht an Schicht in einer Zeile, Jetzt-Linie auf der Minute, Balken laufen nicht ueber das Ende', async () => {
  const next = { id: 30, name: 'Danach', short_code: 'D', color: '#0ea5e9', start_time: '14:00', end_time: '16:00', fields: [] };
  const entries = [entry(7, TODAY, 1), entry(7, TODAY, next, { source: 'override' }), entry(8, TODAY, 2)];
  await withViews({ path: '/schedule/day', now: '2026-10-14T12:00:00', entries }, async (page) => {
    await page.tap('[data-action="sv-mode"][data-mode="timeline"]');
    const columns = all(page.container, '.sv-col');
    const [early, later] = all(columns[0], '.sv-block');
    assert.match(early.className, /sv-shift--plan/, 'Rhythmus');
    assert.doesNotMatch(later.className, /sv-shift--plan/);
    assert.deepEqual([early, later].map((el) => styleOf(el, 'inline-size')), ['100%', '100%'], 'Schicht an Schicht in einer Spur');
    // Hours 05-24 (an hour before the 06:00 start; the night needs the end of the day): 12:00 is 7 of 19 hours down.
    assert.equal(styleOf(page.container.querySelector('.sv-nowline'), 'inset-block-start'), '36.84%');
    const night = columns[1].querySelector('.sv-block');
    const bottom = parseFloat(styleOf(night, 'inset-block-start')) + parseFloat(styleOf(night, 'block-size'));
    assert.ok(bottom <= 100.01, `der Balken endet an 24:00 (${bottom})`);
  });
});

test('Kopf: Personenwahl kompakt, der Zeitraum nie auf 0px, die klebenden Koepfe um die Port-Polsterung versetzt', async () => {
  const five = [...HH_PEOPLE, { id: 10, display_name: 'Di' }, { id: 11, display_name: 'Ed' }];
  await withViews({ people: five }, (page) => {
    assert.equal(all(page.container, '[data-action="sv-person"]').length, 0);
    const stack = page.container.querySelector('[data-action="sv-people"]');
    assert.match(stack.getAttribute('aria-label'), /^schedule\.views\.people: schedule\.views\.everyone$/, 'one button, it names the choice');
    // Discs never overlap (R19), so the button shows two and counts the rest to stay in one row.
    assert.match(scheduleSource('shell'), /renderAvatarStack\([^\n]*maxVisible: 2 \}\)/);
  });
  await withViews({}, (page) => assert.equal(all(page.container, '[data-action="sv-person"]').length, 3, 'up to four: one avatar each'));
  const { eachRule } = await import('./css-rules.js');
  const rules = [...eachRule(readScheduleCss())];
  const body = (/** @type {string} */ sel) => rules.filter((r) => !r.at.length && r.selector.split(',').some((s) => s.trim() === sel)).map((r) => r.body).join(';');
  assert.match(body('.sv-head__content'), /grid-template-columns:\s*minmax\(0,\s*1fr\) auto auto/);
  assert.doesNotMatch(body('.sv-period__main') + body('.sv-period__title'), /text-overflow|overflow:\s*hidden|contain:/, 'der Zeitraum wird nicht gekuerzt');
});

test('Wochenraster CSS: klebender Kopf und klebende Personenspalte, Breite am Reiter gemessen, nur Tokens', async () => {
  const { eachRule } = await import('./css-rules.js');
  const css = readFileSync(new URL('../public/styles/schedule-views.css', import.meta.url), 'utf8');
  const rules = [...eachRule(css)];
  const own = (/** @type {any} */ sel) => rules.filter((r) => !r.at.length && r.selector.split(',').some((s) => s.trim() === sel)).map((r) => r.body).join(';');
  assert.match(own('.sv-week--days tbody th'), /position:\s*sticky/, 'die Tagesspalte klebt');
  assert.match(own('.sv-week--people tbody th'), /position:\s*sticky/, 'die Personenspalte klebt');
  assert.match(own('.sv-week--days tbody th'), /inset-inline-start:\s*0/);
  assert.match(own('.sv-weekwrap'), /overflow-x:\s*auto/);
  assert.match(own('.sv-head'), /container:\s*sv-head \/ inline-size/, 'der Kopf misst sich selbst');
  const code = css.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(code, /#[0-9a-fA-F]{3,8}\b/, 'keine Farbliteral, nur Tokens');
  assert.doesNotMatch(rules.filter((r) => /sv-(cell|shift|block|row|month__day)/.test(r.selector)).map((r) => r.body).join(';'), /opacity\s*:/, 'Zurueckgenommenes ueber Waschung, nie ueber opacity');
});

test('normalizeOverviewSelection() drops ids no longer eligible, without throwing', async () => {
  const { savedFilter, shownIds } = await import('../public/pages/schedule/view-state.ts');
  await withViews({}, (page) => {
    assert.deepEqual(shownIds('week', [7, 99]), [7], 'a since-removed id is silently dropped');
    assert.deepEqual(shownIds('week', [99]), [7, 8, 9], 'nobody left: everyone');
    for (const stored of ['{"a":1}', 'not json', '[]', 'null']) {
      page.stage.window.localStorage.setItem('yuvomi:schedule:overview:people:7', stored);
      assert.equal(savedFilter(), null, `${stored} is no selection, not an error`);
    }
  });
});


// Extras have no ON CONFLICT like overrides (no unique (user_id, date_key) to
// upsert against), so editing a group can't reuse rangeDifference()/fill-in-place
// - it creates fresh rows for the new range first and only deletes the old ids
// afterwards, so a failed second step leaves a duplicate rather than losing data.
test('editing an extra shift range creates the new rows before it deletes the old ones', () => {
  const schedulePage = /** @type {any} */ (scheduleSource)();
  assert.match(schedulePage, /data-form="extra-edit-range"/);
  assert.doesNotMatch(schedulePage, /function openExtraEditModal\(/, 'the single-row edit modal is fully replaced by the group modal');
  assert.doesNotMatch(schedulePage, /data-action="edit-extra"/, 'no single-row edit action should remain');

  const editBranch = schedulePage.slice(schedulePage.indexOf("form.dataset.form === 'extra-edit-range'"), schedulePage.indexOf('await reloadAfterSave(', schedulePage.indexOf("form.dataset.form === 'extra-edit-range'")));
  assert.match(editBranch, /api\.post\('\/schedule\/extras'/, 'a single-day edit still uses the plain create endpoint');
  assert.match(editBranch, /api\.post\('\/schedule\/extras\/fill'/, 'a multi-day edit still uses the fill endpoint');
  assert.match(editBranch, /data\.ids\.split\(','\)/, 'the old ids are deleted individually, extras have no range-delete endpoint');
  const postIndex = editBranch.indexOf("api.post('/schedule/extras");
  const deleteIndex = editBranch.indexOf('api.delete');
  assert.ok(postIndex < deleteIndex, 'the new rows must be created before the old ones are deleted, so a failed create never loses data');
});

// Vacation/Sick are shift types without a start/end time - the schema already
// allows this (start_time and end_time are nullable as a pair, and a type
// without them renders as "all day"), so an absence reason needed no new
// column or endpoint, only two more preset entries. Verified server-side too,
// by the existing 'schedule routes reject invalid shift times' test elsewhere
// in this file exercising the same POST /shift-types with null times.
// Shared across every quickstart template (work/school/university), not
// duplicated per template - absence-marking is the same need everywhere.
test('quick-start includes Vacation and Sick as timeless presets, not just work shifts', () => {
  const schedulePage = scheduleSource('setup');
  const presetsBlock = schedulePage.slice(schedulePage.indexOf('const SHARED_PRESETS'), schedulePage.indexOf(']);', schedulePage.indexOf('const SHARED_PRESETS')) + 3);
  assert.match(presetsBlock, /key: 'vacation'.*startTime: null.*endTime: null/, 'vacation must carry no times, like a real absence rather than a shift');
  assert.match(presetsBlock, /key: 'sick'.*startTime: null.*endTime: null/, 'sick must carry no times, like a real absence rather than a shift');
});

// Quickstart used to be a single fixed 7-preset button, gated by "does the
// household have any shift type yet" - fine for one template, wrong once a
// second one might reasonably run later (Work for a parent, then School for
// a kid). It must offer all three, key its guard on the shift-type's own
// short_code (skip what's already there) rather than blocking outright, and
// stay reachable after the first type exists, not just from the empty state.
test('quickstart offers three templates and only skips presets already present, not the whole run', () => {
  const schedulePage = /** @type {any} */ (scheduleSource)();
  assert.match(schedulePage, /const PRESET_TEMPLATES = Object\.freeze\(\{/);
  assert.match(schedulePage, /work: Object\.freeze\(\[/);
  assert.match(schedulePage, /school: Object\.freeze\(\[/);
  assert.match(schedulePage, /university: Object\.freeze\(\[/);
  assert.match(schedulePage, /const QUICKSTART_TEMPLATES = \[\['work', 'schedule\.templateWork'\], \['school', 'schedule\.templateSchool'\], \['university', 'schedule\.templateUniversity'\]\];/);
  assert.match(schedulePage, /'data-action': 'quick-start-shifts', 'data-template': key/, 'the empty state builds one quickstart action per still-visible template');
  assert.match(schedulePage, /data-action="quick-start-shifts" data-template="' \+ template \+ '"/, 'the persistent header picker offers the same still-visible templates, not just the empty state');

  const handler = actionBody('quick-start-shifts');
  assert.doesNotMatch(handler, /if \(state\.types\.length\) return;/, 'a second template must not be blocked just because a first one already ran');
  assert.match(handler, /if \(presetAlreadyThere\(preset, existing\)\) continue;/, 're-running (or a second) template must skip what already exists, not error or duplicate');
});

// Which templates are even offered is itself a household-wide preference
// (server/routes/preferences.js#schedule_hidden_templates) - a household that
// only needs Work shouldn't see School/University buttons forever. Both
// entry points (empty state and the persistent header) must respect it, and
// hiding every template must not leave a broken empty wrapper behind.
test('the quickstart template list is filtered by the household schedule_hidden_templates preference', () => {
  const schedulePage = /** @type {any} */ (scheduleSource)();
  assert.match(schedulePage, /function visibleQuickstartTemplates\(\)/);
  assert.match(schedulePage, /const hidden = new Set\(state\.hiddenTemplates \?\? \[\]\);/);
  assert.match(schedulePage, /QUICKSTART_TEMPLATES\.filter\(\(\[key\]\) => !hidden\.has\(key\)\)/);
  assert.match(schedulePage, /visibleQuickstartTemplates\(\)\.filter\(\(\[key\]\) => BUTTON_TEMPLATES\.has\(key\)\)/, 'the buttons start from the filtered list, and only work shifts are made here');
  assert.match(schedulePage, /quickstartButtons\(\)\.map/, 'the empty state must consume the filtered list, not the raw one');
  // App-weite UX-Durchsicht 2026-09-12 (Batch 4): das Header-Picker-Markup
  // wechselte von `.segmented` (Umschalter-Optik fuer einmalige Aktionen, ein
  // Missbrauch des Idioms) auf eine schlichte Knopfreihe - die Bedingung
  // ("kein leerer Wrapper, sobald jede Vorlage ausgeblendet ist") gilt unveraendert.
  assert.match(schedulePage, /state\.types\.length && quickstartButtons\(\)\.length \? '<div class="schedule-quickstart-actions schedule-quickstart-actions--more"/, 'the picker below the list must not render an empty wrapper once every template is hidden');
  assert.match(schedulePage, /hiddenTemplates: Array\.isArray\(householdPrefs\.data\?\.schedule_hidden_templates\)/, 'load() must read the household preference, not just default to showing everything');
});

// Der Symbol-Knopf des Schichtart-Dialogs: der Dialog haengt an document.body,
// ausserhalb von `root` - der Klick-Delegierte der Seite erreicht ihn nicht, also
// verdrahtet der Dialog (type-dialog.js) seinen eigenen Klick und reicht ihn an
// typeDialogAction() weiter. Fehlt das, tut der Knopf beim Klick nichts.
test('the shift-type icon picker is wired by the type dialog itself, for create and edit alike', () => {
  const dialog = scheduleSource('type-dialog');
  assert.match(dialog, /async function pickShiftIcon\(button\)/);
  assert.match(dialog, /data-action="pick-shift-icon"/);
  assert.match(dialog, /modal\.addEventListener\('click', \(event\) => \{[\s\S]*delete-type-in-dialog[\s\S]*typeDialogAction\(button\)/, 'the dialog attaches its own click handler on the panel (the footer stands outside the form) - root\'s delegate cannot reach it');
  assert.match(dialog, /if \(kind === 'pick-shift-icon'\) \{ pickShiftIcon\(button\); return; \}/);
  assert.match(dialog, /import\('\/components\/icon-picker\.ts'\)/, 'reuses the shared icon picker rather than a new dialog');
});

// Overrides (replaces what a pattern says for a day) and extras (adds
// alongside it) share one create modal with a 2-way mode picker (replace /
// add); each mode lives in its own <fieldset> that's `disabled` whenever it
// isn't the active mode, so FormData and native validation both skip the
// inactive fields automatically (a hidden-but-still-required field previously
// blocked Save silently - see the git history for the repro). Rotations have
// their own editor.
test('an extra shift and a rotation have their own forms; the one-time form writes no rotation and no override', () => {
  const forms = scheduleSource('entry-forms');
  const create = forms.slice(forms.indexOf('function openExtraCreate'), forms.indexOf('function wireReminder'));
  assert.match(create, /typeOptions\(null, false\)/, 'an extra always names a real shift, never a free day');
  assert.doesNotMatch(create, /name="mode"/, 'no mode picker: replacing a day is the day sheet');
  const saveFn = forms.slice(forms.indexOf('async function saveCreatedScheduleNow'), forms.indexOf('\n}\n', forms.indexOf('async function saveCreatedScheduleNow')));
  assert.doesNotMatch(saveFn, /\/schedule\/patterns|\/schedule\/overrides/, 'the one-time form writes extras only');
  assert.match(saveFn, /api\.post\('\/schedule\/extras', /);
  assert.match(scheduleSource('rotation-editor'), /api\.post\('\/schedule\/patterns', \{ \.\.\.data, user_id: userId \}\)/, 'the rotation editor still posts a pattern');
});

// Lucide's createIcons() replaces an <i data-lucide> element with an <svg
// class="lucide ..."> IN PLACE, it does not just decorate the existing <i>.
// A cleanup that only ever looks for an <i> therefore finds nothing to
// remove after the first pick, and every subsequent pick just stacks
// another icon into the button instead of replacing the old one.
function makeFakeIconButton() {
  const button = {
    children: /** @type {any[]} */ ([]),
    querySelectorAll(/** @type {any} */ selector) {
      const wantsI = selector.includes('i[data-lucide]');
      const wantsSvg = selector.includes('svg.lucide');
      return button.children.filter((node) => (wantsI && /** @type {any} */ (node).tag === 'i' && 'data-lucide' in /** @type {any} */ (node).attrs)
        || (wantsSvg && /** @type {any} */ (node).tag === 'svg' && (/** @type {any} */ (node).attrs.class || '').split(' ').includes('lucide')))
        .map((node) => ({ remove: () => { button.children = button.children.filter((other) => other !== node); } }));
    },
    insertAdjacentHTML(/** @type {any} */ position, /** @type {any} */ html) {
      const match = html.match(/data-lucide="([^"]+)"/);
      const node = { tag: 'i', attrs: { 'data-lucide': match ? match[1] : '' } };
      if (position === 'afterbegin') button.children.unshift(node);
      else button.children.push(node);
    },
  };
  return button;
}

test('setShiftIconButtonIcon replaces the previous icon even after lucide has converted it to an <svg>, so repeated picks never stack icons', async () => {
  const originalWindow = globalThis.window;
  globalThis.window = /** @type {any} */ ({
    lucide: {
      createIcons(/** @type {any} */ { el }) {
        el.children = el.children.map((/** @type {any} */ node) => ((node.tag === 'i' && 'data-lucide' in node.attrs)
          ? { tag: 'svg', attrs: { class: `lucide lucide-${node.attrs['data-lucide']}` } }
          : node));
      },
    },
  });
  try {
    const { __test } = await import('../public/pages/schedule/index.ts');
    const button = makeFakeIconButton();
    __test.setShiftIconButtonIcon(button, 'shield');
    __test.setShiftIconButtonIcon(button, 'key');
    __test.setShiftIconButtonIcon(button, 'mail');
    __test.setShiftIconButtonIcon(button, 'clock');
    assert.equal(button.children.length, 1, 'only the most recently picked icon should remain, not one per pick');
    assert.equal(/** @type {any} */ (button.children[0]).attrs.class, 'lucide lucide-clock');
  } finally {
    globalThis.window = originalWindow;
  }
});

// Rebuilding .schedule-body on every renderPage() call can destroy whatever
// currently holds focus (e.g. the Statistics tab's own persistent form
// controls, which trigger a render on every change) - losing focus resets it
// to <body>, and the browser scrolls the tab's port back to the top. Since
// R24 S7b every tab scrolls in its OWN port (`.page-scrollport` inside
// .schedule-body), so renderPage() snapshots that port's position before the
// rebuild and writes it onto the new port after it - for the same tab only.
test('renderPage() preserves the tab port scroll position across its own DOM rebuild', async () => {
  await withViews({ path: '/schedule/week' }, async (page) => {
    const port = () => page.container.querySelector('.schedule-body .page-scrollport');
    const before = port();
    before.scrollTop = 120;
    await page.tap('[data-action="sv-person"][data-id="8"]');
    assert.notEqual(port(), before, 'the body was drawn anew');
    assert.equal(port().scrollTop, 120, 'the same view keeps its position');
    const index = await import('../public/pages/schedule/index.ts');
    await index.update({ path: '/schedule/month' });
    assert.equal(port().scrollTop, 0, 'a new view starts at the top');
  });
});

// Overtime must be caught over ANY rolling 7-day stretch, not fixed calendar
// weeks (Mon-Sun) and not averaged across the whole selected range. Fixed
// weeks would cut a contiguous work stretch that straddles a week boundary
// into two halves, neither of which alone crosses the threshold - a single
// genuinely-over 30-day range's total (3000 min) is also nowhere near a
// whole-range average threshold (~10286 min at 40h/week over 30 days), which
// was the original, wrong design (most people don't work all 7 days of a
// week, so spreading the weekly target evenly across every calendar day set
// a target a real week's hours could rarely cross).
test('overtimeInfo() catches a work stretch that straddles a calendar-week boundary, which fixed Mon-Sun weeks would have missed', async () => {
  const { __test } = await import('../public/pages/schedule/index.ts');
  const longShift = { start_time: '08:00', end_time: '18:00' }; // 10h
  // Thu Sep 10 through Mon Sep 14 2026: five consecutive 10h days that split
  // 4/1 across the Sun 13 / Mon 14 calendar-week boundary - fixed weeks would
  // see 40h in one half and 10h in the other, neither over a 40h target.
  const entries = ['2026-09-10', '2026-09-11', '2026-09-12', '2026-09-13', '2026-09-14']
    .map((date_key) => ({ date_key, shift_type: longShift }));
  const result = __test.overtimeInfo(entries, 40);
  assert.equal(result.over, true, 'five consecutive 10h days is 50h in any 7-day window that contains them all, regardless of which calendar week they land in');
  assert.equal(result.excessMinutes, 600, 'only the 10h (600 min) over the 40h/week target counts, not the stretch\'s full 50h');
});

test('overtimeInfo() flags a single real overtime week even when the rest of a 30-day range is quiet, and reports only the worst window\'s excess', async () => {
  const { __test } = await import('../public/pages/schedule/index.ts');
  const longShift = { start_time: '08:00', end_time: '18:00' }; // 10h
  const entries = [
    { date_key: '2026-09-07', shift_type: longShift },
    { date_key: '2026-09-08', shift_type: longShift },
    { date_key: '2026-09-09', shift_type: longShift },
    { date_key: '2026-09-10', shift_type: longShift },
    { date_key: '2026-09-11', shift_type: longShift }, // Mon-Fri, 50h total
    { date_key: '2026-09-20', shift_type: null }, // a free day elsewhere in the range
  ];
  const result = __test.overtimeInfo(entries, 40);
  assert.equal(result.over, true, 'one 50h week must flag, regardless of how quiet the rest of the range was');
  assert.equal(result.excessMinutes, 600, 'only the 10h (600 min) that crossed the 40h/week target counts, not the week\'s full total');
});

test('overtimeInfo() never flags when no 7-day window crossed the target', async () => {
  const { __test } = await import('../public/pages/schedule/index.ts');
  const normalShift = { start_time: '09:00', end_time: '17:00' }; // 8h
  const entries = ['2026-09-07', '2026-09-08', '2026-09-09', '2026-09-10', '2026-09-11']
    .map((date_key) => ({ date_key, shift_type: normalShift })); // Mon-Fri, 40h exactly
  const result = __test.overtimeInfo(entries, 40);
  assert.equal(result.over, false);
  assert.equal(result.excessMinutes, 0);
});

// shiftMinutes() (schedule.js, not itself __test-exported) adds 24h whenever
// end <= start, so 22:00-06:00 is 8h (480 min: 22:00-24:00 is 2h, 00:00-06:00
// is 6h), not a negative/zero wraparound. overtimeInfo() is the only exported
// surface that exercises it - these two cases isolate the exact 480-minute
// contribution of a single overnight shift by bracketing the 40h/week target
// with six vs. five of them (2880 vs. 2400 minutes), so a duration bug
// (undercounting, or a raw negative from a naive end-start) would show up as
// a wrong excess or a wrongly-absent "over", not just a plausible-looking number.
test('overtimeInfo() counts a 22:00-06:00 shift as a full 8 hours (480 min), not zero or a negative wraparound', async () => {
  const { __test } = await import('../public/pages/schedule/index.ts');
  const overnight = { start_time: '22:00', end_time: '06:00' };
  const sixNights = ['2026-09-07', '2026-09-08', '2026-09-09', '2026-09-10', '2026-09-11', '2026-09-12']
    .map((date_key) => ({ date_key, shift_type: overnight }));

  // Six consecutive overnight shifts: 6 * 480 = 2880 min = 48h. 8h (480 min)
  // over a 40h/week target - a figure only reachable if each shift really
  // contributed 480 minutes.
  const overResult = __test.overtimeInfo(sixNights, 40);
  assert.equal(overResult.over, true);
  assert.equal(overResult.excessMinutes, 480, 'six 8h overnight shifts total 48h; only the 8h (480 min) above the 40h/week target counts');

  // Five is exactly the 40h target (5 * 8h = 40h) - not over. A bug that
  // undercounted the after-midnight half (or wrapped to something smaller)
  // would instead show these five as comfortably under, not exactly at the line.
  const atTarget = __test.overtimeInfo(sixNights.slice(0, 5), 40);
  assert.equal(atTarget.over, false);
  assert.equal(atTarget.excessMinutes, 0);
});

test('the weekly-hours target is a per-user preference, fetched and saved through /schedule/preferences', () => {
  const schedulePage = /** @type {any} */ (scheduleSource)();
  assert.match(schedulePage, /api\.get\('\/schedule\/preferences'\)/, 'die Auswertung liest die Wochenstunden weiter');
  // Seit R14 (A2 P2-3) steht das Feld im Modulblatt, nicht mehr im Tab.
  const settingsPage = readFileSync(new URL('../public/settings/pages/personal-schedule.ts', import.meta.url), 'utf8');
  assert.match(settingsPage, /api\.get\('\/schedule\/preferences'\)/);
  assert.match(settingsPage, /save\(\{ weeklyHours: hours \}\)/);
  assert.match(settingsPage, /id="schedule-weekly-hours"/);
});

test('the Statistics tab offers a print action that leaves nav/tabs/filters off the page', async () => {
  const schedulePage = /** @type {any} */ (scheduleSource)();
  assert.match(schedulePage, /data-action="print-statistics"/);
  assert.match(schedulePage, /window\.print\(\)/);
  const scheduleCss = readScheduleCss();
  const { eachRule } = await import('./css-rules.js');
  const printSelectors = [...eachRule(scheduleCss)].filter((r) => r.at.some((a) => /print/.test(a))).map((r) => r.selector).join(',');
  assert.match(printSelectors, /\.sv-head\b/, 'the header with the way back has no purpose on a single printed view');
  assert.match(printSelectors, /\.schedule-stat-filters/, 'the filter card must not print itself');
});

// R23 D14: Zeitbloecke sind die Vorgabe, die kompakten Chips eine bewusste Wahl;
// die Striche im Monat haben eine Legende im Filterblatt.
test('der Kalender oeffnet mit Schichten als Bloecken, nur wer Chips gewaehlt hat, behaelt sie', async () => {
  const { stage, installGlobals, frozenDate } = await import('./overview-harness/stage.js');
  const { scopedLucide } = await import('./schedule-harness.js');
  const calendar = await import('../public/pages/calendar/index.ts');
  const saved = { ...calendar.__test.state };
  for (const [stored, display] of [[null, 'blocks'], ['compact', 'compact'], ['anders', 'blocks']]) {
    const s = stage({ width: 1280, globals: { Date: frozenDate('2026-09-07T12:00:00'), lucide: scopedLucide(), HTMLElement: class {}, Element: class {}, customElements: { define() {}, get() {} } }, yuvomi: { showToast() {} } });
    const restore = installGlobals({ __apiStub: { get: async () => ({ data: [] }) } });
    try {
      if (stored) localStorage.setItem('yuvomi:calendar:schedule-display', stored);
      s.doc.body.insertAdjacentHTML('beforeend', '<main id="main-content"><div></div></main>');
      await calendar.render(/** @type {any} */ (s.doc.querySelector('#main-content > div')), { user: /** @type {any} */ (ADMIN) });
      assert.equal(calendar.__test.state.scheduleDisplay, display, `gespeichert: ${stored}`);
    } finally {
      restore();
      s.restore();
      Object.assign(calendar.__test.state, saved);
    }
  }
});

test('der Kalender zeigt Schichten als Bloecke, eine 24-Stunden-Schicht als Chip am Starttag, und nennt sie in der Legende', async () => {
  const { __test: calendar } = await import('../public/pages/calendar/index.ts');
  const { scheduleLegendHtml } = await import('../public/pages/calendar/overlays.ts');
  const type = (/** @type {number} */ id, /** @type {string} */ name, /** @type {string} */ start_time, /** @type {string} */ end_time) => ({ id, name, short_code: name[0], color: '#0891b2', start_time, end_time });
  const early = type(1, 'Frueh', '06:00', '14:00');
  const whole = type(2, 'Voll', '07:00', '07:00');
  const entry = (/** @type {number} */ user_id, /** @type {string} */ date_key, /** @type {object} */ shift_type) => ({ user_id, date_key, source: 'extra', extra_id: user_id, shift_type });
  const saved = { ...calendar.state };
  const priorWindow = globalThis.window;
  /** @param {string} display */
  const week = (display) => {
    Object.assign(calendar.state, { scheduleDisplay: display });
    let html = '';
    const part = { addEventListener() {}, getBoundingClientRect: () => ({ height: 1440 }), scrollTop: 0 };
    calendar.renderWeekView(/** @type {any} */ ({ replaceChildren() { html = ''; }, insertAdjacentHTML(/** @type {string} */ _at, /** @type {string} */ chunk) { html += chunk; }, querySelector: () => part }));
    return { blocks: [...html.matchAll(/class="schedule-time-block"[^>]*title="([^"·]+) /g)].map((m) => m[1]), chips: [...html.matchAll(/ schedule-entry"[^>]*title="([^"·]+) [\s\S]*?<small class="schedule-entry__start">/g)].map((m) => m[1]) };
  };
  try {
    globalThis.window = /** @type {any} */ ({ matchMedia: () => ({ matches: false }) });
    Object.assign(calendar.state, {
      cursor: '2026-09-07', today: '2026-09-07', weekStart: 1, layerSchedule: true, assignedToMe: false, people: new Set(),
      events: [], tasks: [], holidays: [], users: [{ id: 1, display_name: 'Ada' }, { id: 2, display_name: 'Bo' }],
      scheduleEntries: [entry(1, '2026-09-07', early), entry(2, '2026-09-08', whole)],
    });
    assert.deepEqual(week('blocks'), { blocks: ['Frueh'], chips: ['Voll'] }, 'die 24-Stunden-Schicht einmal, als Chip mit Startzeit');
    assert.deepEqual(week('compact'), { blocks: [], chips: ['Frueh', 'Voll'] }, 'wer Chips gewaehlt hat, sieht Chips');
    const legend = scheduleLegendHtml();
    assert.equal((legend.match(/class="month-day__shift"/g) ?? []).length, 2, 'je Schichtart derselbe Strich wie am Tageskopf');
    calendar.state.people = new Set([1]);
    assert.doesNotMatch(scheduleLegendHtml(), /Voll/, 'nur was die Personenwahl zeigt');
    assert.match(scheduleLegendHtml(), /Frueh/);
  } finally {
    Object.assign(calendar.state, saved);
    globalThis.window = priorWindow;
  }
});

test('R22 D6: der Kalender steht abends auf der laufenden Stunde des Haushalts', async () => {
  const { __test: calendar } = await import('../public/pages/calendar/index.ts');
  const { setDisplayTimeZone } = await import('../public/shared/timezone.ts');
  const { frozenDate } = await import('./overview-harness/stage.js');
  const HOUR = 56;
  const g = /** @type {any} */ (globalThis);
  const saved = { Date: g.Date, gcs: g.getComputedStyle };
  const at = (/** @type {string} */ zone) => {
    setDisplayTimeZone(zone);
    const port = /** @type {any} */ ({ scrollTop: 0, scrollHeight: 24 * HOUR + 60, clientHeight: 800 });
    calendar.scrollToHour(port, /** @type {any} */ ({ getBoundingClientRect: () => ({ top: 0, height: 24 * HOUR }), querySelectorAll: () => [] }));
    return port.scrollTop / HOUR;
  };
  try {
    // 13:00 UTC ist 22:00 in Tokio und 00:00 auf Guadalcanal.
    g.Date = frozenDate('2026-10-28T13:00:00Z');
    g.getComputedStyle = () => ({ scrollPaddingBlockEnd: '0px' });
    assert.deepEqual([at('UTC'), at('Asia/Tokyo'), at('Pacific/Guadalcanal')], [7, 9, 0], '13, 22 und 0 Uhr');
  } finally {
    setDisplayTimeZone(null);
    g.Date = saved.Date;
    g.getComputedStyle = saved.gcs;
  }
});


test('schedule statistics tab uses the computed entries API and includes overnight and 24-hour durations', () => {
  const schedulePage = /** @type {any} */ (scheduleSource)();
  assert.match(schedulePage, /action: 'sv-statistics', icon: 'chart-column', label: t\('schedule\.tabs\.statistics'\)/, 'the menu leads to the statistics page');
  assert.match(schedulePage, /\/schedule\/entries\?from=/);
  assert.match(schedulePage, /if \(end <= start\) end \+= MINUTES_PER_DAY/);
  assert.match(schedulePage, /monthBounds\(cursorMonth\(\)\)/);
  assert.match(schedulePage, /yuvomi-datepicker required name="from" type="date"/);
  const submitHandler = scheduleSource('statistics').slice(scheduleSource('statistics').indexOf('async function submitStatisticsForm'));
  assert.match(submitHandler, /form\.dataset\.form !== 'statistics'/);
  assert.match(submitHandler, /formValue\(form, 'from'/);
  assert.match(submitHandler, /await reloadWith\(/);
  assert.match(schedulePage, /schedule-stat-loading/);
  assert.match(schedulePage, /class="segmented schedule-stat-mode"/);
});


test('Schedule uses the full desktop module shell and responsive library/statistics grids', () => {
  const schedulePage = /** @type {any} */ (scheduleSource)();
  const scheduleCss = readScheduleCss();
  assert.doesNotMatch(schedulePage, /page-measure--narrow schedule-page/);
  // Die Wurzel traegt die Modulklasse; seit dem Kompositionssystem stehen die
  // Layout-Primitives daneben (app-page app-page--full). Geprueft wird die Sache -
  // die Seite ist als schedule-page ausgezeichnet -, nicht die Schreibweise, sonst
  // wird dieser Guard bei jeder korrekten Erweiterung des Wurzelmarkups rot.
  assert.match(schedulePage, /<div class="schedule-page(?:\s[^"]*)?"/);
  assert.match(schedulePage, /schedule-library--shifts/);
  assert.match(scheduleCss, /container: schedule-page \/ inline-size/);
  assert.match(scheduleCss, /@container schedule-page \(max-width: 767px\)/);
  assert.match(scheduleCss, /@container schedule-page \(min-width: 900px\)/);
  assert.match(scheduleCss, /schedule-stat-dates/);
});

// UX audit batch 2 (safety): S-01 delete confirm, S-02 humanized validation
// errors, S-03 unsaved cycle-day edits, S-06 statistics range, S-14 dirty
// false positive.

test('patternDaysExceedingCycleLength() flags exactly the positions a shorter cycle would drop, 1-indexed', async () => {
  const { __test } = await import('../public/pages/schedule/index.ts');
  // Kein Tag ausserhalb der neuen Laenge -> kein Konflikt.
  assert.equal(__test.patternDaysExceedingCycleLength([{ position: 0 }, { position: 3 }], 8), null);
  // Position 7 (achter Zyklustag) faellt aus einer auf 5 verkuerzten Rotation heraus.
  assert.deepEqual(__test.patternDaysExceedingCycleLength([{ position: 0 }, { position: 7 }], 5), { from: 8, to: 8 });
  // Mehrere betroffene Positionen -> von/bis spannt den ganzen betroffenen Bereich auf.
  assert.deepEqual(__test.patternDaysExceedingCycleLength([{ position: 4 }, { position: 5 }, { position: 6 }], 4), { from: 5, to: 7 });
  // Leere/ fehlende Tage duerfen nie werfen.
  assert.equal(__test.patternDaysExceedingCycleLength([], 3), null);
  assert.equal(__test.patternDaysExceedingCycleLength(undefined, 3), null);
});

test('saving a rotation writes only the days inside the typed cycle length, in the order the server accepts', () => {
  const editor = scheduleSource('rotation-editor');
  const start = editor.indexOf('async function saveRotationNow(event) {');
  assert.ok(start !== -1, 'saveRotation() must exist');
  const branch = editor.slice(start, editor.indexOf('\n}\n', start));
  assert.match(branch, /const days = cellsToDays\(ctx\.cells, data\.cycle_length\);/, 'days beyond the length are not collected');
  assert.match(branch, /patternSaveOrder\(existing\.cycle_length, data\.cycle_length\)/);
});

test('scheduleErrorMessage() says the sentence of the case the server names, never the server text (#1909)', async () => {
  const { __test } = await import('../public/pages/schedule/index.ts');
  // Der Test-Loader stubt t() als Identitaet (siehe test-browser-loader.mjs).
  // Die drei Faelle, die die Seite bis #1909 am Wortlaut erkannte, kommen jetzt
  // ueber ihren reason; der Wortlaut allein traegt nichts mehr.
  for (const [reason, key] of [
    ['schedule_shift_type_required', 'schedule.shiftTypeRequiredError'],
    ['schedule_cycle_length_conflict', 'schedule.cycleLengthConflictGeneric'],
    ['schedule_shift_type_in_use', 'schedule.typeInUse'],
    ['schedule_shift_type_not_found', 'schedule.errorShiftTypeGone'],
    ['schedule_selected_shift_type_not_found', 'schedule.errorSelectedShiftTypeGone'],
    ['schedule_extra_shift_not_found', 'schedule.errorEntryGone'],
  ]) {
    assert.equal(__test.scheduleErrorMessage({ status: 400, data: { error: 'Server sentence.', reason } }), key, reason);
  }
  // Ein Text ohne reason - auch einer, den die Seite frueher kannte - und ein
  // unbekannter: der allgemeine Satz, nie der Text des Servers.
  assert.equal(__test.scheduleErrorMessage({ status: 409, data: { error: 'Shift type is in use.' }, message: 'Shift type is in use.' }), 'common.errorGeneric');
  assert.equal(__test.scheduleErrorMessage({ status: 400, data: { error: 'Something else entirely.' }, message: 'Something else entirely.' }), 'common.errorGeneric');
  assert.equal(__test.scheduleErrorMessage({}), 'common.errorGeneric');
});

test('delete-shift now confirms before deleting, naming the type, like the other destructive actions', () => {
  const branch = actionBody('delete-shift');
  assert.match(branch, /confirmModal\(/, 'must gate through the shared confirm dialog like delete-pattern/delete-custom-field');
  assert.match(branch, /danger:\s*true/);
  assert.match(branch, /detail:\s*t\('schedule\.deleteShiftTypeDetail'/);
  assert.match(branch, /if \(!confirmed\) return;/);
  // Das Loeschen darf erst NACH der Rueckfrage stehen (seit #1909 ueber
  // deleteUnlessGone: schon geloescht zaehlt als geloescht).
  const deleting = branch.indexOf('await deleteUnlessGone(`/schedule/shift-types/');
  assert.ok(deleting > -1, 'der Loeschaufruf steht nicht mehr da');
  assert.ok(branch.indexOf('if (!confirmed) return;') < deleting);
});


test('an inverted or incomplete custom statistics range never fetches and never sets the generic error state (S-06)', () => {
  const schedulePage = /** @type {any} */ (scheduleSource)();
  const statisticsView = scheduleSource('statistics');
  const fn = statisticsView.slice(statisticsView.indexOf('async function refreshStatistics'), statisticsView.indexOf('async function reloadWith'));
  assert.match(fn, /if \(!bounds\) \{[\s\S]*?return;\s*\}/, 'an invalid range must return early, not throw');
  assert.doesNotMatch(fn.slice(0, fn.indexOf('const person')), /api\.get/, 'no fetch must happen before the bounds check passes');
  assert.doesNotMatch(fn, /throw new Error/, 'an invalid range is no longer reported as a thrown error (that surfaced as the generic connection-error tile)');

  assert.match(schedulePage, /formField\(t\('schedule\.rangeFrom'\), '<yuvomi-datepicker required name="from"/, 'the custom-range field must use rangeFrom/rangeTo, not the pattern-vocabulary validFrom/validUntil');
  assert.match(schedulePage, /formField\(t\('schedule\.rangeTo'\), '<yuvomi-datepicker required name="to"/);
});

// Review of #1099, finding 5: switching the statistics-range preset reset
// range/entries/bounds but never bumped statisticsRequestId nor `error` -
// an in-flight request from BEFORE the switch still passed its
// `statisticsRequest === statisticsRequestId` check in refreshStatistics()
// and drew the OLD range's numbers under the NEW range choice, and a prior
// error state survived the switch. Fix mirrors the household overview's own
// week-flip race (++overviewRequestId), which the review's "Verified"
// section already confirmed correct - same pattern, same file, so this test
// checks BOTH branches carry it, not just the new one, to catch either
// regressing independently.
test('every statistics change (view, person, period, span, range form) outdates any request in flight (S-06/S-14, #1099 finding 5)', async () => {
  const statisticsView = scheduleSource('statistics');
  const strip = (/** @type {any} */ text) => text.replace(/^\s*\/\/.*$/gm, '').replace(/\/\*\*[\s\S]*?\*\//g, '');
  const reload = strip(statisticsView.slice(statisticsView.indexOf('async function reloadWith('), statisticsView.indexOf('function setStatisticsMode(')));
  assert.match(reload, /bumpStatisticsRequestId\(\)/, 'the generation counter is reserved before the fetch, like overview-week does with ++overviewRequestId');
  assert.match(reload, /error:\s*false/, 'a stale error state from before the change must not survive it');
  assert.match(reload, /entries:\s*\[\]/, 'the old numbers must not stay under the new choice');
  assert.match(reload, /if \(requestId !== statisticsRequestId\) return;/, 'a failure of an outdated request stays silent');
  assert.match(reload, /if \(requestId === statisticsRequestId\) renderSchedulePage\(\);/, 'only the newest request repaints');
  // Every control goes through that ONE path.
  const actions = strip(statisticsView.slice(statisticsView.indexOf('const actions = {'), statisticsView.indexOf('const readSafeActions')));
  for (const name of ['stats-mode', 'stats-person', 'stats-span', 'stats-period']) {
    const branch = actions.slice(actions.indexOf(`'${name}': async`));
    assert.match(branch.slice(0, 400), /await (?:reloadWith|setStatisticsMode)\(/, `${name} reloads through the guarded path`);
  }
  assert.match(strip(statisticsView.slice(statisticsView.indexOf('async function submitStatisticsForm'))), /await reloadWith\(/, 'the range form too');
  // Day, Week and Month: an older answer that arrives late never overwrites a newer range.
  const { deferred, settle } = await import('./schedule-harness.js');
  const late = deferred();
  const answer = (/** @type {any} */ path) => (path.includes('from=2026-10-18') ? late.promise : entriesAnswer([entry(7, '2026-10-28', 5)])(path));
  await withViews({ answers: { '/schedule/entries': answer } }, async (page) => {
    await page.tap('[data-action="sv-step"][data-direction="next"]');
    await page.tap('[data-action="sv-step"][data-direction="next"]');
    late.resolve({ data: { entries: [entry(7, '2026-10-21', 1)], warnings: [] } });
    await settle(20);
    const { ui } = await import('../public/pages/schedule/view-state.ts');
    assert.equal(ui.from, '2026-10-25');
    assert.equal(textOf(cellOf(page, 7, '2026-10-28'), '.sv-cell__word'), 'Schwimmen');
  });
});

test('R17/E1: shift types and plans are rows, edited in the create dialog with ONE save - no accordion, no inline form', async () => {
  const { installMiniDom } = await import('./mini-dom.js');
  installMiniDom();
  const { __test } = await import('../public/pages/schedule/index.ts');
  // setOwnerContext() ersetzt den Zustand: erst danach greifen.
  __test.setOwnerContext({ users: [{ id: 7, display_name: 'Ada' }], me: 7, mayManageOthers: true });
  const st = __test.scheduleState();
  const before = { types: st.types, patterns: st.patterns };
  try {
    st.types = [{ id: 3, name: 'Frueh', short_code: 'F', color: '#0891b2', start_time: '06:00', end_time: '14:00', created_by: 7, fields: [] }];
    st.patterns = [{ id: 9, user_id: 7, name: 'Wechselschicht', anchor_date: '2026-10-05', cycle_length: 7, is_active: 1, days: [{ position: 0, shift_type_id: 3, field_values: {} }] }];
    const typeRow = __test.shiftTypeRow(st.types[0]);
    for (const [name, row] of [['shift type', typeRow]]) {
      assert.match(row, /^<div class="list-row /, `${name}: a list row`);
      assert.doesNotMatch(row, /<details|<summary|<form|<input|<select/, `${name}: the row carries no accordion and no inline form`);
    }
    assert.match(typeRow, /data-action="edit-shift-type" data-id="3"/);
    assert.match(typeRow, /data-action="delete-shift" data-id="3"/);
  } finally {
    Object.assign(st, before);
    __test.setOwnerContext({});
  }

  const schedulePage = /** @type {any} */ (scheduleSource)();
  assert.doesNotMatch(schedulePage, /<details class="card schedule-details"|data-action="save-days"|data-action="save-shift-fields"/, 'no accordion card and no second save button anywhere');
  const typeDialog = scheduleSource('type-dialog');
  const dialogs = {
    // Der Schichtart-Dialog (Anlegen UND Bearbeiten) steht in type-dialog.ts: Fuss und Formular, dann openModal.
    openTypeDialog: typeDialog.slice(typeDialog.indexOf('function typeDialogFooter('), typeDialog.indexOf('/**\n * "Speichern" des Dialogs.')),
    openRotationEditor: (() => {
      const rotationSource = scheduleSource('rotation-editor');
      const start = rotationSource.indexOf('function openRotationEditor(');
      return rotationSource.slice(start, rotationSource.indexOf('\n}\n', start));
    })(),
  };
  for (const [fn, body] of Object.entries(dialogs)) {
    assert.match(body, /class="form-stack schedule-modal-form/, `${fn}: the form class of the create dialog`);
    assert.match(body, /modal-panel__footer modal-panel__footer--plain/, `${fn}: the footer of the create dialog`);
    assert.equal((body.match(/type="submit"/g) || []).length, 1, `${fn}: exactly one save`);
    assert.match(body, /openModal\(\{/);
  }
  // One save writes both halves.
  const saveType = typeDialog.slice(typeDialog.indexOf('async function saveShiftTypeNow('), typeDialog.indexOf('async function deleteTypeInDialog('));
  assert.match(saveType, /api\.put\(`\/schedule\/shift-types\/\$\{id\}`, formData\(form\)\);[\s\S]*api\.put\(`\/schedule\/shift-types\/\$\{id\}\/fields`, \{ fields \}\)/);
  // Half written (review of #1767): when the fields request fails after the
  // type was saved, the page reloads the server state instead of staying stale.
  assert.match(saveType, /typeSaved = true;/);
  assert.match(saveType, /catch \(error\) \{[\s\S]*if \(typeSaved\) \{[\s\S]*await requestReload\(\); renderSchedulePage\(\);/);
  const rotationSource = scheduleSource('rotation-editor');
  const savePattern = rotationSource.slice(rotationSource.indexOf('async function saveRotationNow('), rotationSource.indexOf('\n}\n', rotationSource.indexOf('async function saveRotationNow(')));
  assert.match(savePattern, /for \(const step of patternSaveOrder\(existing\.cycle_length, data\.cycle_length\)\)/);
  assert.match(savePattern, /api\.put\(`\/schedule\/patterns\/\$\{id\}`, data\)/);
  assert.match(savePattern, /api\.put\(`\/schedule\/patterns\/\$\{id\}\/days`, \{ days \}\)/);

  // The server refuses a cycle length that excludes stored days, and days
  // beyond the stored length: shrinking writes the days first, growing the plan first.
  const { patternSaveOrder } = await import('../public/pages/schedule/rotation.ts');
  assert.deepEqual(patternSaveOrder(7, 5), ['days', 'pattern']);
  assert.deepEqual(patternSaveOrder(7, 8), ['pattern', 'days']);
  assert.deepEqual(patternSaveOrder(7, 7), ['pattern', 'days']);

  const css = readScheduleCss();
  assert.doesNotMatch(css, /\.schedule-details/, 'the accordion card has no rules left');
});

// UX audit batch 3 (comprehension): S-04 cycle positions get real dates,
// S-05 overlapping-pattern guard + "wins" badge, S-07 first-visit sequencing,
// S-17 entry detail lookup key.

test('cycleDayNextDate() finds the next occurrence of a cycle position on or after today, wrapping backward before the anchor too (S-04)', async () => {
  const { __test } = await import('../public/pages/schedule/index.ts');
  // Anchor 2026-09-01 (Tue), cycle of 4: position 1 lands on the anchor, then
  // every 4 days after (09-05, 09-09, 09-13, ...). "Today" 09-10 sits between
  // 09-09 and 09-13, so the NEXT occurrence on/after today is 09-13.
  assert.equal(__test.cycleDayNextDate('2026-09-01', 4, 1, '2026-09-10'), '2026-09-13');
  // Today falls exactly on an occurrence -> that day itself, not the next one.
  assert.equal(__test.cycleDayNextDate('2026-09-01', 7, 1, '2026-09-01'), '2026-09-01');
  // Wrap-backward: the anchor is AFTER "today" - position 3 (0-indexed offset
  // 2) still resolves to a date before the anchor by walking the cycle
  // backwards, exactly the behaviour S-04's hint line documents.
  assert.equal(__test.cycleDayNextDate('2026-09-10', 5, 3, '2026-09-01'), '2026-09-02');
  // A second full cycle later must land on the same weekday/date pattern.
  assert.equal(__test.cycleDayNextDate('2026-09-01', 4, 1, '2026-09-14'), '2026-09-17');
});

test('cycleDayHeaderLabel() shows the next occurrence normally, but falls back to the first cycle when that occurrence falls outside the pattern\'s validity window (S-04)', async () => {
  const { __test } = await import('../public/pages/schedule/index.ts');
  // No bounds: the next occurrence, formatted "<position> · <weekday> <date>"
  // via the same calendar.dayShort<Weekday> + formatDayMonth() combination
  // renderOverview() already uses (test-browser-loader.mjs stubs t() as the
  // key itself and formatDayMonth() as String(d)).
  assert.equal(
    __test.cycleDayHeaderLabel('2026-09-01', 4, null, null, 1, '2026-09-10'),
    '1 · calendar.dayShortSunday 2026-09-13',
  );
  // The next occurrence (09-13) falls after a valid_until of 09-05 - the
  // header must fall back to the FIRST cycle (anchor + position - 1 = the
  // anchor itself for position 1), never a date the pattern would not show.
  assert.equal(
    __test.cycleDayHeaderLabel('2026-09-01', 4, null, '2026-09-05', 1, '2026-09-10'),
    '1 · calendar.dayShortTuesday 2026-09-01',
  );
  // Same fallback, this time excluded by a valid_from that starts later than
  // the computed next occurrence.
  assert.equal(
    __test.cycleDayHeaderLabel('2026-09-01', 4, '2026-09-20', null, 1, '2026-09-10'),
    '1 · calendar.dayShortTuesday 2026-09-01',
  );
});

test('windowsOverlap() treats an empty valid_from/valid_until as unbounded on either side (S-05)', async () => {
  const { __test } = await import('../public/pages/schedule/index.ts');
  // Two fully unbounded windows always overlap.
  assert.equal(__test.windowsOverlap(null, null, null, null), true);
  // Disjoint bounded ranges never overlap.
  assert.equal(__test.windowsOverlap('2026-01-01', '2026-01-31', '2026-02-01', '2026-02-28'), false);
  // Overlapping bounded ranges.
  assert.equal(__test.windowsOverlap('2026-01-01', '2026-03-31', '2026-03-01', '2026-06-30'), true);
  // An unbounded end on one side still overlaps a bounded window that starts before it ends.
  assert.equal(__test.windowsOverlap('2026-01-01', null, '2026-06-01', '2026-06-30'), true);
  assert.equal(__test.windowsOverlap(null, '2026-01-31', '2026-02-01', null), false);
});

test('findOverlappingActivePattern() only matches another ACTIVE pattern of the SAME owner with an overlapping window (S-05)', async () => {
  const { __test } = await import('../public/pages/schedule/index.ts');
  const patterns = [
    { id: 1, user_id: 10, is_active: true, valid_from: null, valid_until: null },
    { id: 2, user_id: 10, is_active: false, valid_from: null, valid_until: null },
    { id: 3, user_id: 20, is_active: true, valid_from: null, valid_until: null },
  ];
  // Same owner, active, overlapping -> found.
  assert.equal(__test.findOverlappingActivePattern(patterns, 10, null, null)?.id, 1);
  // Excluding the match itself (the pattern being re-activated) -> nothing left.
  assert.equal(__test.findOverlappingActivePattern(patterns, 10, null, null, 1), undefined);
  // A different owner's active pattern never counts.
  assert.equal(__test.findOverlappingActivePattern(patterns, 30, null, null), undefined);
  // An inactive pattern of the same owner never counts either.
  assert.equal(__test.findOverlappingActivePattern([patterns[1]], 10, null, null), undefined);
  // Non-overlapping windows -> no match even for the same active owner.
  const bounded = [{ id: 4, user_id: 10, is_active: true, valid_from: '2026-01-01', valid_until: '2026-01-31' }];
  assert.equal(__test.findOverlappingActivePattern(bounded, 10, '2026-02-01', '2026-02-28'), undefined);
});

test('resolveWinningPatternId() mirrors the server\'s "valid_from DESC, id DESC" resolution order, and stays null without a real overlap (S-05)', async () => {
  const { __test } = await import('../public/pages/schedule/index.ts');
  // A single active pattern never needs a "wins" badge.
  assert.equal(__test.resolveWinningPatternId([{ id: 1, user_id: 10, is_active: true, valid_from: null, valid_until: null }], 10, '2026-06-01'), null);
  // A bounded valid_from beats an unbounded one (SQLite sorts NULL last in DESC).
  const patterns = [
    { id: 1, user_id: 10, is_active: true, valid_from: null, valid_until: null },
    { id: 2, user_id: 10, is_active: true, valid_from: '2026-01-01', valid_until: null },
  ];
  assert.equal(__test.resolveWinningPatternId(patterns, 10, '2026-06-01'), 2);
  // Same valid_from -> the higher id (the more recently created pattern) wins.
  const tie = [
    { id: 5, user_id: 10, is_active: true, valid_from: '2026-01-01', valid_until: null },
    { id: 9, user_id: 10, is_active: true, valid_from: '2026-01-01', valid_until: null },
  ];
  assert.equal(__test.resolveWinningPatternId(tie, 10, '2026-06-01'), 9);
  // A pattern whose window does not cover the given date is not a candidate at all.
  const outOfRange = [
    { id: 1, user_id: 10, is_active: true, valid_from: null, valid_until: '2026-01-31' },
    { id: 2, user_id: 10, is_active: true, valid_from: '2026-02-01', valid_until: null },
  ];
  assert.equal(__test.resolveWinningPatternId(outOfRange, 10, '2026-01-15'), null);
});

test('a new ACTIVE pattern creation and re-activating one via the Active toggle both guard against silently outranking an existing active pattern (S-05)', () => {
  const editor = scheduleSource('rotation-editor');
  const start = editor.indexOf('async function saveRotationNow(event) {');
  const branch = editor.slice(start, editor.indexOf('\n}\n', start));
  // One handler for create AND edit: a new plan always asks, an existing one only on an off -> on transition.
  assert.match(branch, /data\.is_active && \(!existing \|\| !existing\.is_active\)/, 'the guard fires for a new active plan and an off -> on switch, not on every save');
  assert.match(branch, /findOverlappingActivePattern\(state\.patterns, userId, data\.valid_from, data\.valid_until, existing\?\.id \?\? null\)/);
  // The editor is still open: the question must park it, and a failed write must find the typed fields still there.
  assert.match(branch, /confirmOverModal\([\s\S]*closeOnConfirm:\s*false/);
  assert.doesNotMatch(branch, /\bconfirmModal\(/, 'confirmModal would close the editor and drop what was typed');
  assert.ok(branch.indexOf('if (!confirmed) return;') < branch.indexOf("api.post('/schedule/patterns'"));
  assert.ok(branch.indexOf('if (!confirmed) return;') < branch.indexOf('api.put('));
});

// R17/E1: a write reloads through ONE helper. The comparison view is the start
// tab now, and a shift type or plan created from there has to appear in its
// grid without a tab change - reloadAfterWrite() refetches the week as well.
test('every write reloads through reloadAfterWrite(), which also refreshes the comparison week', async () => {
  const schedulePage = /** @type {any} */ (scheduleSource)();
  assert.equal([...schedulePage.matchAll(/^\s*await load\(\);$/gm)].length, 2, 'load() is awaited in reloadAfterWrite() and in render(), nowhere else');
  // Behind a write it runs through reloadAfterSave() (#2069): a failed reload there is not a failed save.
  assert.ok((schedulePage.match(/await (?:reloadAfterSave\(\(\) => )?(?:reloadAfterWrite|requestReload)\(\)\)?;/g) || []).length >= 6, 'the save, delete and quick-start paths all go through it');
  const write = () => ({ data: { entries: [], previous: { user_id: 7, main: null } } });
  await withViews({ entries: [], write }, async (page) => {
    await page.tap(`.sv-freeline__one[data-user="7"][data-date="${TODAY}"]`);
    await page.dialog();
    const before = page.asked.length;
    await page.tap('[data-panel="change"][data-type-id="1"]');
    const after = page.asked.slice(before);
    const sent = after.findIndex((/** @type {any} */ p) => p.startsWith('PUT '));
    assert.ok(sent >= 0);
    assert.ok(after.slice(sent).includes('/schedule/entries?from=2026-10-11&to=2026-10-18'), 'the shown week is read again');
  });
});

test('R17/E1 + D3: the first visit lands on the comparison view - an empty household on "Shift types" (Critique 2026-10-16)', async () => {
  await withViews({ path: '/schedule', types: [] }, (page) => {
    assert.equal(page.container.querySelector('.sv-views .is-active').getAttribute('data-view'), 'day', '/schedule opens Day, also for an empty household');
    assert.ok(page.container.querySelector('[data-action="go-to-shift-types"]'));
  });
  const { SCHEDULE_ROUTES } = await import('../public/utils/schedule-tabs.ts');
  for (const route of ['/schedule', '/schedule/day', '/schedule/week', '/schedule/month', '/schedule/statistics', '/schedule/setup', '/schedule/overview', '/schedule/shifts', '/schedule/patterns']) {
    assert.ok(SCHEDULE_ROUTES.includes(route), `${route} stays a route`);
  }
});

test('R17/E1: without anything to compare the start tab leads to the first action', async () => {
  await withViews({ path: '/schedule', types: [] }, (page) => {
    assert.equal(all(page.container, '[data-action="go-to-shift-types"]').length, 1, 'empty household: ONE way, to where a shift type is added');
    assert.equal(all(page.container, '.empty-state__cta').length, 1);
    assert.equal(all(page.container, '[data-action="sv-step"], [data-action="sv-person"]').length, 0, 'no people and no stepper above nothing');
  });
  await withViews({ path: '/schedule' }, async (page) => {
    assert.equal(all(page.container, '[data-action="go-to-shift-types"]').length, 0);
    await page.tap('#schedule-fab');
    await page.dialog();
    assert.ok(page.doc.querySelector('[data-choice="rhythm"]'), 'shift types but no plan: "+" adds a plan');
  });
});

// R24, Critique G1-Schichtplan-P2-2: die Zeile „Heute" klebte auf
// Schichtarten, Planung und Auswertung ohne Abstand unter der Reiterlinie und
// lag auf der Uebersicht ueber dem Bild (die Seite rollt zur laufenden Stunde).
// Heute steht im Raster der Uebersicht; die Konfigurations-Reiter sind ruhig.
test('R24 G1-Schichtplan-P2-2: keine Heute-Zeile ueber den Reitern, der Slot traegt nur die Warnung', async () => {
  assert.doesNotMatch(/** @type {any} */ (scheduleSource)(), /schedule-today__|function renderToday\(/, 'keine Heute-Zeile mehr');
  await withViews({ answers: { '/schedule/entries': { data: { entries: [], warnings: [{ date_key: TODAY, user_id: 7 }] } } } }, (page) => {
    const slot = page.container.querySelector('.schedule-today-slot');
    assert.equal(slot.children.length, 1);
    assert.ok(slot.querySelector('.schedule-warnings'), 'der Slot traegt die Ueberschneidungs-Warnung');
  });
  const { eachRule } = await import('./css-rules.js');
  const rules = [...eachRule(readScheduleCss())];
  assert.ok(!rules.some((r) => /\.schedule-today(?![-\w])/.test(r.selector)), 'keine Regel fuer die alte Zeile');
  assert.match(rules.find((r) => r.selector.trim() === '.schedule-today-slot:empty')?.body ?? '', /display:\s*none/, 'ein leerer Slot nimmt keine Rasterzeile');
});

test('an explicit tab deep link (URL path) always wins over the remembered tab, but the bare root still falls back to it (S-10)', async () => {
  const local = [['yuvomi:schedule:view:7', 'month']];
  const active = (/** @type {any} */ page) => page.container.querySelector('.sv-views .is-active').getAttribute('data-view');
  await withViews({ path: '/schedule/week', local }, (page) => assert.equal(active(page), 'week'));
  await withViews({ path: '/schedule', local }, (page) => {
    assert.equal(active(page), 'month');
    assert.equal(page.stage.history.state?.path, '/schedule/month', 'the address is rewritten to a reloadable one');
  });
  const page = scheduleSource('shell');
  assert.match(page, /normaliseUrl\(view\);\s*\n\s*await activateView\(view, \{ visit \}\);/, 'the URL is settled BEFORE the data load - leaving mid-load must not rewrite another page\'s entry');
  assert.match(page, /history\.replaceState\(\{ path: resolved \}, '', resolved\)/);
});

test('switching tabs navigates through the router (URL + history entry) (S-10)', async () => {
  await withViews({}, async (page) => {
    await page.tap('[data-action="sv-view"][data-view="month"]');
    await page.tap('[data-action="sv-view"][data-view="day"]');
    assert.deepEqual(page.navigated, ['/schedule/month', '/schedule/day']);
  });
});

// Review of #1099, nice-to-have: budget.js's equivalent tab-content container
// (#budget-body) carries role="tabpanel" - .schedule-body did not.
test('the Day | Week | Month switch is a named group whose pressed button is the shown view', async () => {
  await withViews({ path: '/schedule/week' }, (page) => {
    const group = page.container.querySelector('.sv-views');
    assert.equal(group.getAttribute('role'), 'group');
    assert.equal(group.getAttribute('aria-label'), 'schedule.views.viewsLabel');
    assert.deepEqual(all(group, 'button').map((b) => b.getAttribute('aria-pressed')), ['false', 'true', 'false']);
  });
});

test('the schedule-tabs helper resolves a path to exactly one known view, and back again (S-10)', async () => {
  const { scheduleViewFromPath, scheduleRouteForView, SCHEDULE_ROUTES } = await import('../public/utils/schedule-tabs.ts');
  assert.strictEqual(scheduleViewFromPath('/schedule'), null, 'the bare root has no specific view - the caller decides the default');
  const views = ['day', 'week', 'month', 'statistics', 'setup', 'plans', 'plan', 'subjects'];
  for (const view of views) assert.strictEqual(scheduleViewFromPath(`/schedule/${view}`), view);
  // The old addresses stay routes and resolve to what took their place.
  const legacy = { overview: 'week', shifts: 'setup', patterns: 'month' };
  for (const [old, view] of Object.entries(legacy)) assert.strictEqual(scheduleViewFromPath(`/schedule/${old}`), view);
  assert.strictEqual(scheduleViewFromPath('/schedule/constructor'), null, 'Object.prototype names are no views');
  assert.strictEqual(scheduleViewFromPath('/schedule/nonsense'), null);
  assert.strictEqual(scheduleViewFromPath('/other'), null);
  assert.strictEqual(scheduleViewFromPath(/** @type {any} */ (null)), null);
  for (const view of views) assert.strictEqual(scheduleViewFromPath(scheduleRouteForView(view)), view);
  assert.deepEqual([...SCHEDULE_ROUTES].sort(), ['/schedule', ...[...views, ...Object.keys(legacy)].map((v) => `/schedule/${v}`)].sort());
});

test('a shift reminder deep-links into Day, not the bare module root (S-10)', () => {
  const notifications = readFileSync(new URL('../server/services/notifications.js', import.meta.url), 'utf8');
  assert.match(notifications, /schedule_entry:\s*\{ titleKey: 'nav\.schedule',\s*url: '\/schedule\/day\?visit=1' \}/);
  assert.match(notifications, /schedule_extra_entry:\s*\{ titleKey: 'nav\.schedule',\s*url: '\/schedule\/day\?visit=1' \}/);
});

test('the empty Planning state points to creating shift types first when the household has none, reusing the existing hint key (S-07)', () => {
  const schedulePage = /** @type {any} */ (scheduleSource)();
  const start = schedulePage.indexOf('function emptyPatternState');
  const body = schedulePage.slice(start, schedulePage.indexOf('\n}\n', start));
  assert.match(body, /state\.types\.length/);
  assert.match(body, /t\('schedule\.noShiftTypesHint'\)/, 'must reuse the existing key, not introduce a new one');
});

test('a read-only Schedule member can still save their own reminder offset and weekly hours (S-12)', async () => {
  // Die Ausnahme steht seit #1290 in einer Tabelle (`READ_LEVEL_WRITES`), die
  // beide Gates und der Client lesen. Geprueft wird das URTEIL: exakt dieser
  // Pfad, Modul bleibt `schedule`, nur Sitzungen. Dass server/index.js es
  // fragt, misst test-schedule-preferences-gate.js am laufenden Gate.
  const { sessionModuleAccessRequirement, tokenAccessRequirement } = await import('../server/scopes.js');
  assert.deepEqual(sessionModuleAccessRequirement('/schedule/preferences', 'PUT'), { moduleKey: 'schedule', access: 'read' });
  assert.deepEqual(sessionModuleAccessRequirement('/schedule/preferencesX', 'PUT'), { moduleKey: 'schedule', access: 'write' });
  assert.deepEqual(sessionModuleAccessRequirement('/schedule/shifts', 'PUT'), { moduleKey: 'schedule', access: 'write' });
  assert.equal(tokenAccessRequirement('/schedule/preferences', 'PUT').access, 'write',
    'ein Token bleibt an schedule:write gebunden');
});

test('the Statistics person chips are self-only for non-admins, "Alle" plus every member for admins (S-13)', () => {
  const view = scheduleSource('statistics');
  const people = view.slice(view.indexOf('function statPeople()'), view.indexOf('const canShowAll'));
  assert.match(people, /canManageOthers \|\| Number\(person\.id\) === Number\(currentUserId\)/, 'a non-admin is offered only themselves');
  assert.match(view, /const canShowAll = \(\) => statPeople\(\)\.length > 1;/, 'no "Alle" without a second person');
  assert.match(view, /if \(people\.length < 2\) return '';/, 'one person: no chip row at all');
  assert.match(view, /statistics\.userId === ALL && canShowAll\(\)/, 'a stored "Alle" falls back to the user when it is not offered');
});

test('the shift-type preset picker groups presets by template, respecting the household template toggles (S-22)', () => {
  const schedulePage = scheduleSource('setup');
  assert.match(schedulePage, /function shiftPresetOptgroups\(\)/);
  const fnBody = schedulePage.slice(schedulePage.indexOf('function shiftPresetOptgroups()'), schedulePage.indexOf('function shiftPresetOptions()'));
  assert.match(fnBody, /quickstartButtons\(\)/, 'the same sets as the quick-start buttons, the household toggle included');
  assert.doesNotMatch(fnBody, /'exam'|templateSchool|templateUniversity/, 'school and university are plans, not presets of a shift type');
  // shiftTypeGroups() wohnt seit dem Umzug in shared.js; das Ende der Funktion ist jetzt der Abschnitt danach (sonst wuerde indexOf -1 den Schnitt leer laufen lassen).
  const optionsEnd = schedulePage.indexOf('// DIE TAGESKARTE');
  assert.ok(optionsEnd > schedulePage.indexOf('function shiftPresetOptions()'), 'the slice must be bounded by the next section');
  const optionsFn = schedulePage.slice(schedulePage.indexOf('function shiftPresetOptions()'), optionsEnd);
  assert.match(optionsFn, /<optgroup label="/, 'the select must actually render optgroups, not a flat list');
});

test('the reminder-offset select accepts a custom value beyond the fixed presets, matching the server\'s 0-1440 range (S-23)', async () => {
  const { REMINDER_OFFSET_PRESETS, reminderOffsetOptions, pickCustomReminderOffset } = await import('../public/utils/schedule-reminder-offset.ts');
  const { parseHtml, elementOf } = await import('./css-cascade.js');
  const g = /** @type {any} */ (globalThis);
  const saved = { prompt: g.__promptModal, document: g.document };
  const options = (/** @type {any} */ select) => [...select.querySelectorAll('option')];
  const drawn = (/** @type {number | null} */ minutes) => /** @type {any} */ (elementOf(parseHtml(`<select>${reminderOffsetOptions(minutes)}</select>`), 'select'));
  const chosen = (/** @type {any} */ select) => options(select).filter((o) => o.hasAttribute('selected')).map((o) => o.getAttribute('value'));
  assert.deepEqual([null, 30, 0, 240].map((minutes) => chosen(drawn(minutes))), [['15'], ['30'], ['0'], ['240']], 'ein gespeicherter Wert ausserhalb der Presets ist eine echte, gewaehlte Option');
  for (const minutes of REMINDER_OFFSET_PRESETS) assert.equal(options(drawn(minutes)).length, REMINDER_OFFSET_PRESETS.length + 1, `${minutes}: ein Preset bekommt keine zweite Option`);
  assert.equal(options(drawn(30)).at(-1).getAttribute('value'), 'custom', 'der Weg zur freien Zahl steht am Ende');
  try {
    /** @param {unknown} answer @param {string} previous */
    const pick = async (answer, previous) => {
      const select = drawn(30);
      g.document = select.ownerDocument;
      select.dataset.previousValue = previous;
      select.value = 'custom';
      g.__promptModal = async () => answer;
      /** @type {number[]} */
      const resolved = [];
      await pickCustomReminderOffset(select, (minutes) => resolved.push(minutes));
      return { value: select.value, resolved, values: options(select).map((o) => o.value) };
    };
    for (const answer of [null, 'x', '-1', '1441']) {
      const got = await pick(answer, '60');
      assert.deepEqual([got.value, got.resolved], ['60', []], `${answer}: zurueck auf den letzten echten Wert, "custom" bleibt nie stehen`);
    }
    for (const answer of ['0', '200', '1440']) {
      const got = await pick(answer, '60');
      assert.deepEqual([got.value, got.resolved], [answer, [Number(answer)]], `${answer} liegt im Bereich des Servers`);
      assert.ok(got.values.includes(answer) && got.values.at(-1) === 'custom', 'als Option vor "custom"');
    }
  } finally {
    g.__promptModal = saved.prompt;
    g.document = saved.document;
  }
});

test('an "overtime tracking" toggle exists separate from the weekly-hours number, and turning it off suppresses the overtime card entirely (S-24)', () => {
  const schedulePage = /** @type {any} */ (scheduleSource)();

  assert.match(schedulePage, /if \(!isOwn\(userId\) \|\| !state\.overtimeEnabled\) return null;/, 'target and overtime share ONE rule that does not compute at all when the toggle is off');
  assert.match(schedulePage, /const weekly = weeklyTargetFor\(userId\);\s*if \(weekly == null\) return '';/, 'the overtime card asks that rule');
});

test('an "overtime tracking" toggle exists separate from the weekly-hours number, and turning it off locks the field at once and saves through /schedule/preferences (S-24)', async () => {
  const { stage, installGlobals } = await import('./overview-harness/stage.js');
  const settingsLeaf = await import('../public/settings/pages/personal-schedule.ts');
  const s = stage({ globals: { HTMLElement: class {}, Element: class {}, customElements: { define() {}, get() {} } }, yuvomi: { showToast() {} } });
  /** @type {Array<[string, unknown]>} */
  const puts = [];
  const restore = installGlobals({
    __apiStub: {
      get: async () => ({ data: { weeklyHours: 33, overtimeEnabled: true, reminderOffsetMinutes: null } }),
      put: async (/** @type {string} */ path, /** @type {unknown} */ body) => { puts.push([path, body]); return { data: body }; },
    },
  });
  try {
    s.doc.body.insertAdjacentHTML('beforeend', '<main id="main-content"><div></div></main>');
    const container = /** @type {any} */ (s.doc.querySelector('#main-content > div'));
    await settingsLeaf.render(container, { user: /** @type {any} */ (ADMIN) });
    const toggle = container.querySelector('#schedule-overtime-toggle');
    const hours = container.querySelector('#schedule-weekly-hours');
    assert.equal(toggle.checked, true);
    assert.equal(hours.disabled, false, 'an zeigt das Feld offen');
    toggle.checked = false;
    toggle.dispatchEvent({ type: 'change' });
    assert.equal(hours.disabled, true, 'das Feld sperrt sofort, nicht erst nach der Antwort');
    await Promise.all(toggle.lastDispatch ?? []);
    assert.deepEqual(puts, [['/schedule/preferences', { overtimeEnabled: false }]], 'der Schalter speichert seinen eigenen Zustand, nicht die Wochenstunden');
  } finally {
    restore();
    s.restore();
  }
});

test('weeklyHours: 0 stays rejected server-side - S-24 was answered with a separate toggle, not a repurposed sentinel (D-C)', async () => {
  // Since #2810 the schema of PUT /schedule/preferences is the only check
  // (validateRequest() refuses before the handler runs); the bounds come from
  // services/schedule-fields.js. test-waste-schedule-answers.js sends 0 and
  // 'false' and pins the 400.
  const { buildOpenApiSpec } = await import('../server/openapi.js');
  const props = buildOpenApiSpec(null, '0.0.0-test').paths['/api/v1/schedule/preferences'].put.requestBody.content['application/json'].schema.properties;
  assert.equal(props.weeklyHours.minimum, 1, 'weeklyHours must still reject 0 - overtimeEnabled is the real answer to "disable overtime", not a reinterpreted 0');
  assert.deepEqual(props.weeklyHours.type, ['integer', 'null']);
  assert.equal(props.overtimeEnabled.type, 'boolean', 'overtimeEnabled must be validated as a real boolean, not loosely coerced');
});

// App-weite UX-Durchsicht 2026-09-12 (Batch 4): "Schedule: hierarchy + actions".

test('the warnings slot lives above `.schedule-body` and no longer depends on the active tab', async () => {
  const answers = { '/schedule/entries': { data: { entries: [], warnings: [{ date_key: TODAY, user_id: 7 }] } } };
  for (const view of ['day', 'week', 'month', 'setup', 'statistics']) {
    await withViews({ path: `/schedule/${view}`, answers }, (page) => {
      const slot = page.container.querySelector('.schedule-today-slot');
      assert.equal(slot.parentElement.querySelector('.schedule-body').previousElementSibling, slot, `${view}: a sibling before .schedule-body`);
      assert.ok(slot.querySelector('.schedule-warnings'), view);
    });
  }
});

test('Shift types quick-start: plain buttons replace the misused `.segmented` control (one-shot actions, not exclusive state)', () => {
  const schedulePage = scheduleSource('setup');
  const shiftsPanel = schedulePage.slice(schedulePage.indexOf('function shiftTypesPanel'));
  assert.doesNotMatch(shiftsPanel, /class="segmented"/, 'the quick-start template triggers must not be styled as a segmented/exclusive-state control');
  assert.match(shiftsPanel, /class="schedule-quickstart-actions schedule-quickstart-actions--more"/, 'a plain button row replaces it');
  // R20: below the list once types exist; the empty state keeps them as its action.
  // R24 (G1-Schichtplan-P3-2): small secondary buttons like the waste templates,
  // behind a label that says what they do - not sparkle ghost links.
  assert.match(shiftsPanel, /class="btn btn--secondary btn--sm" data-action="quick-start-shifts"/, 'each template is a small secondary button');
  assert.match(shiftsPanel, /class="schedule-quickstart-actions__label u-meta" id="schedule-quickstart-label">' \+ esc\(t\('schedule\.quickStartShiftTypes'\)\)/, 'the label explains the row');
  const de = JSON.parse(readFileSync(new URL('../public/locales/de.json', import.meta.url), 'utf8'));
  assert.equal(de.schedule.quickStartShiftTypes, 'Typische Schichtarten anlegen:', 'the label names the action, not "Schnellstart"');
  assert.ok(shiftsPanel.indexOf('shiftTypeListHtml()') < shiftsPanel.indexOf('schedule-quickstart-actions--more'), 'the quick start follows the list, it no longer sits in the header');
  // The household template visibility filter must be respected unchanged.
  assert.match(shiftsPanel, /quickstartButtons\(\)\.map\(\(\[template, key\]\)/);
});

// R24 S7b (Entscheidung S7-F1): die Bauart der Kalender-Woche. Die Seite ist
// gedeckelt, die Werkzeuge stehen im Kopf, das Raster rollt in einem eigenen
// Port; die klebende Inhaltszeile `.schedule-overview__dock` und ihre
// Klebekante aus dem angedockten Kopf entfallen.
test('Schedule views: the tools stand in the header, the page is capped and each view scrolls in its port; the switches stay segments', async () => {
  const { eachRule } = await import('./css-rules.js');
  const rules = [...eachRule(readScheduleCss())];
  assert.ok(!rules.some((r) => /schedule-overview__dock|--schedule-dock-top|schedule-toolbar--held/.test(r.selector + r.body)), 'keine klebende Inhaltszeile, kein gehaltener Kopf');
  const page = rules.find((r) => r.selector.trim() === '.schedule-page' && !r.at.length);
  assert.match(page?.body ?? '', /overflow:\s*hidden/);
  assert.match(/** @type {any} */ (page).body, /block-size:\s*100%/);
  assert.match(rules.find((r) => r.selector.trim() === '.schedule-content.page-scrollport' && !r.at.length)?.body ?? '', /overflow-y:\s*auto/);
  const source = /** @type {any} */ (scheduleSource)();
  assert.match(source, /class="segmented sv-views" role="group"/);
  assert.match(source, /class="segmented sv-mode" role="group"/);
  assert.doesNotMatch(source, /syncOverviewDock|holdHeadForAlign|releaseHeadHold|getElementById\('main-content'\)/);
  assert.match(source, /wirePeriodArrowKeys\(root\.querySelector\('\.sv-head'\)\)/, 'Pfeiltasten am Kopf, der den Neuaufbau ueberlebt');
});

test('Einrichten: every list sits in ONE row carrier, and a section is head + carrier together (no bare carrier in the port grid)', async () => {
  const { __test } = await import('../public/pages/schedule/index.ts');
  const state = __test.scheduleState();
  const saved = { types: state.types, patterns: state.patterns, customFields: state.customFields, users: state.users };
  try {
    state.types = [{ id: 3, name: 'Frueh', short_code: 'F', color: '#0891b2', start_time: '06:00', end_time: '14:00', created_by: 7, fields: [] }];
    state.patterns = [{ id: 9, user_id: 7, name: 'Wechsel', anchor_date: '2026-10-05', cycle_length: 7, is_active: 1, days: [{ position: 0, shift_type_id: 3, field_values: {} }] }];
    state.customFields = [{ id: 11, name: 'Station' }];
    state.users = [{ id: 7, display_name: 'Ada' }];
    const html = __test.VIEWS.setup.render();
    const sections = html.split('<section ').slice(1);
    assert.equal(sections.length, 2, 'Schichtarten, Felder; rotations stand under Plans');
    assert.match(sections[0], /^class="schedule-library schedule-library--shifts" aria-label="schedule\.shiftTypes">/, 'the page head names the list, no second title');
    assert.match(sections[1], /^class="schedule-library schedule-library--custom-fields"><div class="schedule-library__head"><h2 class="u-section-title">/);
    assert.doesNotMatch(html, /data-action="setup-create-rotation"|schedule-pattern-row|Wechsel/);
    assert.equal((sections[1].match(/class="row-carrier"/g) || []).length, 1, 'the fields list is one carrier');
    // Jede Gruppe der Tageskarte bringt Titel UND Traeger in einem Block mit.
    state.types.push({ id: 4, name: 'Urlaub', short_code: 'V', color: '#78808c', start_time: null, end_time: null, created_by: 7, fields: [] });
    const map = __test.shiftTypeListHtml();
    const groups = map.split('<div class="schedule-type-group"').slice(1);
    assert.equal(groups.length, 2);
    for (const group of groups) assert.match(group, /^ data-type-group="[a-zA-Z]+"><h3 class="schedule-type-group__title">[^<]+<\/h3><div class="row-carrier">/);
  } finally {
    Object.assign(state, saved);
  }
  const { eachRule } = await import('./css-rules.js');
  const rules = [...eachRule(readScheduleCss())];
  const group = rules.find((rule) => rule.selector.trim() === '.schedule-type-group' && !rule.at.length);
  assert.match(group?.body ?? '', /display:\s*grid/, 'title and carrier form one block');
  const narrow = rules.filter((rule) => rule.at.some((at) => /@container schedule-page \(max-width: 767px\)/.test(at)));
  assert.ok(narrow.some((rule) => rule.selector.trim() === '.setup-map__axis' && /display:\s*none/.test(rule.body)), 'on a narrow container the axis goes away');
  assert.ok(narrow.some((rule) => rule.selector.trim() === '.setup-map-row__ruler' && /grid-row:\s*2/.test(rule.body)), 'and the ruler goes under the text');
});

// Einrichten: die Tageskarte der Schichtarten, die Rotationen mit Wochenstreifen,
// die Felder mit ihren Schichtarten und der Schichtart-Dialog mit Vorschau.
test('Einrichten: the ruler axis labels come from date-format.js (12-hour mode), never hand-padded', () => {
  const setup = scheduleSource('setup');
  const axis = setup.slice(setup.indexOf('function axisHtml('), setup.indexOf('\n}\n', setup.indexOf('function axisHtml(')));
  assert.match(axis, /hourAxisText\(hour\)/, 'the tick text is the shared hour label');
  assert.doesNotMatch(axis, /padStart/, 'no hand-formatted 24-hour digits');
});

test('Einrichten: the 0-24 h ruler wraps over midnight, fills for a 24-hour duty and is empty without times', async () => {
  const { __test } = await import('../public/pages/schedule/index.ts');
  const pct = (/** @type {any} */ n) => Math.round(n * 1000) / 1000;
  const shape = (/** @type {any} */ type) => __test.rulerSegments(type).map((/** @type {any} */ seg) => ({ left: pct(seg.left), width: pct(seg.width) }));
  assert.deepEqual(shape({ start_time: '06:00', end_time: '14:00' }), [{ left: 25, width: pct(100 / 3) }], 'early shift: one bar');
  assert.deepEqual(shape({ start_time: '22:00', end_time: '06:00' }), [{ left: pct((22 / 24) * 100), width: pct((2 / 24) * 100) }, { left: 0, width: 25 }], 'night shift: 22-24 and 0-6');
  assert.equal(__test.rulerSegments({ start_time: '22:00', end_time: '06:00' }).length, 2, 'a night shift is split in two bars');
  assert.deepEqual(shape({ start_time: '10:00', end_time: '10:00' }), [{ left: 0, width: 100 }], '24-hour duty fills the ruler whatever its start');
  assert.deepEqual(shape({ start_time: '14:00', end_time: '00:00' }), [{ left: pct((14 / 24) * 100), width: pct((10 / 24) * 100) }], 'until midnight is no wrap');
  assert.deepEqual(__test.rulerSegments({ start_time: null, end_time: null }), [], 'all-day types have no clock bar');
});

test('Einrichten: one line of times per shift type (time, duration, owner), the name once', async () => {
  const { __test } = await import('../public/pages/schedule/index.ts');
  const early = __test.shiftTypeMeta({ start_time: '06:00', end_time: '14:00' });
  assert.equal(early.split(' · ').length, 2, 'time and duration');
  assert.match(early, /06:00\S*\u2013\S*14:00/);
  assert.match(__test.shiftTypeMeta({ start_time: '22:00', end_time: '06:00' }), /^\S*22:00\S*\u2013\S*06:00\S* · /, 'the ruler says it runs over midnight, not a mark');
  assert.match(__test.shiftTypeMeta({ start_time: '08:00', end_time: '08:00' }), /^schedule\.setup\.fromTime\{"time":"08:00"\} · /, 'a 24-hour duty says from when');
  assert.equal(__test.shiftTypeMeta({ start_time: null, end_time: null }), 'schedule.allDay', 'all-day: just the word, no duration');
  const row = __test.shiftTypeRow({ id: 3, name: 'Fruehdienst', short_code: 'Frueh', start_time: '06:00', end_time: '14:00', color: '#0891b2' });
  assert.match(row, /<span class="list-row__name">Fruehdienst<\/span>/, 'the code stands in the tile only');
});

test('Einrichten: the types of a former timetable stand closed at the end', async () => {
  const { __test } = await import('../public/pages/schedule/index.ts');
  const state = __test.scheduleState();
  const saved = { types: state.types, patterns: state.patterns, overrides: state.overrides, extras: state.extras };
  const type = (/** @type {number} */ id, /** @type {string} */ name) => ({ id, name, short_code: name, color: '#0891b2', start_time: '08:00', end_time: '08:45', fields: [] });
  const rotation = (/** @type {number} */ id, /** @type {number} */ active, /** @type {number[]} */ ids) => ({ id, user_id: 7, name: 'R', cycle_length: 7, is_active: active, days: ids.map((shift_type_id, position) => ({ position, shift_type_id })) });
  try {
    state.types = [type(1, 'Stunde'), type(2, 'Dienst'), type(3, 'Sport'), type(4, 'Neu')];
    // 1 and 3 only in a switched-off rotation, 2 in both, 4 in none; 3 was entered lately.
    state.patterns = [rotation(1, 0, [1, 2, 3]), rotation(2, 1, [2])];
    state.overrides = [{ user_id: 7, date_key: '2000-01-01', shift_type_id: 1 }, { user_id: 7, date_key: '2999-01-01', shift_type_id: 3 }];
    state.extras = [];
    const html = __test.shiftTypeListHtml();
    const [open, closed] = html.split('<details class="sv-fold"');
    assert.ok(closed, 'there is a closed group');
    assert.doesNotMatch(closed.slice(0, 40), /\bopen\b/);
    assert.match(closed, /schedule\.setup\.retiredTypes<small>Stunde<\/small>/);
    assert.deepEqual([...closed.matchAll(/data-shift-type="(\d+)"/g)].map((m) => m[1]), ['1']);
    assert.deepEqual([...open.matchAll(/data-shift-type="(\d+)"/g)].map((m) => m[1]).sort(), ['2', '3', '4'], 'used by an active rotation, entered lately, or never used: they stay');
  } finally {
    Object.assign(state, saved);
  }
});

test('Einrichten: the type list keeps its groups and order, with a ruler and a tile in every row', async () => {
  const { __test } = await import('../public/pages/schedule/index.ts');
  const types = [
    { id: 1, name: 'Spaet', short_code: 'L', color: '#d946ef', start_time: '14:00', end_time: '22:00', created_by: 1, fields: [] },
    { id: 2, name: 'Urlaub', short_code: 'V', color: '#78808c', start_time: null, end_time: null, created_by: 1, fields: [] },
    { id: 3, name: 'Frueh', short_code: 'E', color: '#0891b2', start_time: '06:00', end_time: '14:00', created_by: 1, fields: [] },
  ];
  const state = __test.scheduleState();
  const saved = state.types;
  try {
    state.types = types;
    __test.setOwnerContext({ users: [{ id: 1, display_name: 'Ada' }], me: 1, mayManageOthers: true });
    assert.deepEqual(__test.shiftTypeGroups(types).map((/** @type {any} */ group) => [group.key, group.types.map((/** @type {any} */ type) => type.id)]), [['timed', [3, 1]], ['allDay', [2]]]);
    const html = __test.shiftTypeListHtml(types);
    assert.ok(html.indexOf('data-type-group="timed"') < html.indexOf('data-type-group="allDay"'), 'with times first');
    assert.ok(html.indexOf('data-shift-type="3"') < html.indexOf('data-shift-type="1"'), 'by start time inside the group');
    assert.equal((html.match(/class="list-row schedule-type-row setup-map-row"/g) || []).length, 3);
    assert.equal((html.match(/class="setup-map-row__lead"><span class="schedule-shift schedule-shift--tile/g) || []).length, 3, 'a tile leads every row');
    assert.equal((html.match(/class="setup-ruler__seg"/g) || []).length, 2, 'the two timed types carry a bar; the all-day one an all-day bar');
    assert.equal((html.match(/class="setup-ruler setup-ruler--allday"/g) || []).length, 1);
    assert.equal((html.match(/class="setup-map__axis"/g) || []).length, 1, 'ONE axis above the list');
    assert.match(html, /data-action="edit-shift-type" data-id="3"/);
    assert.match(html, /data-action="delete-shift" data-id="3"/);
  } finally {
    state.types = saved;
    __test.setOwnerContext({});
  }
});

test('Schichtart-Dialog: the preview listens to typing and picking (input and change on the form)', () => {
  const dialog = scheduleSource('type-dialog');
  assert.match(dialog, /form\.addEventListener\('input', \(event\) => \{ followName\(form, event\.target\); updateTypePreview\(form\); \}\);/);
  assert.match(dialog, /form\.addEventListener\('change', \(\) => updateTypePreview\(form\)\);/);
});

test('Einrichten: a custom field shows which shift types carry it', async () => {
  const { __test } = await import('../public/pages/schedule/index.ts');
  const state = __test.scheduleState();
  const saved = { types: state.types, customFields: state.customFields };
  try {
    state.types = [
      { id: 3, name: 'Frueh', short_code: 'F', color: '#0891b2', start_time: '06:00', end_time: '14:00', fields: [{ id: 11, name: 'Station' }] },
      { id: 4, name: 'Spaet', short_code: 'S', color: '#d946ef', start_time: '14:00', end_time: '22:00', fields: [{ id: 11, name: 'Station' }, { id: 12, name: 'Fahrzeug' }] },
      { id: 5, name: 'Nacht', short_code: 'N', color: '#3b82f6', start_time: '22:00', end_time: '06:00', fields: [] },
    ];
    state.customFields = [{ id: 11, name: 'Station', created_by: 1 }, { id: 12, name: 'Fahrzeug', created_by: 1 }, { id: 13, name: 'Raum', created_by: 1 }];
    assert.deepEqual(__test.typesCarryingField({ id: 11 }).map((/** @type {any} */ type) => type.id), [3, 4]);
    assert.deepEqual(__test.typesCarryingField({ id: 13 }), []);
    const html = __test.customFieldsSection();
    const rows = html.split('<div class="list-row schedule-custom-field-row setup-field-row">').slice(1);
    assert.equal(rows.length, 3);
    assert.match(rows[0], /schedule\.setup\.fieldUsedBy\{&quot;types&quot;:&quot;Frueh[^&]*Spaet&quot;\}/, 'one sentence names the types');
    assert.match(rows[1], /schedule\.setup\.fieldUsedBy\{&quot;types&quot;:&quot;Spaet&quot;\}/);
    assert.doesNotMatch(html, /schedule-shift--tile/, 'no tiles beside the names');
    assert.match(rows[2], /schedule\.setup\.fieldUnattached/, 'a field on no type says so');
  } finally {
    Object.assign(state, saved);
  }
});

test('Schichtart-Dialog: Zeithinweis fuer Nachtschicht, 24-h-Dienst und ganztaegig', async () => {
  const { __test } = await import('../public/pages/schedule/index.ts');
  assert.equal(__test.timeHint({ start_time: '22:00', end_time: '06:00' }).kind, 'overnight');
  assert.equal(__test.timeHint({ start_time: '10:00', end_time: '10:00' }).kind, 'fullDay', 'same start and end = 24-hour duty');
  assert.equal(__test.timeHint({ start_time: null, end_time: null }).kind, 'allDay');
  assert.equal(__test.timeHint({ start_time: '06:00', end_time: '14:00' }), null, 'an ordinary shift needs no hint');
  assert.equal(__test.timeHint({ start_time: '14:00', end_time: '00:00' }), null, 'until midnight is no night shift');
  assert.equal(__test.timeHint({ start_time: '08:00', end_time: null }), null, 'half a pair: the field reports it, not the hint');
});

test('Schichtart-Dialog: the live preview (roster block, calendar bar, today chip) follows what is typed and picked', async () => {
  const { __test } = await import('../public/pages/schedule/index.ts');
  const html = __test.typePreviewHtml({ name: 'Nacht', short_code: 'N', color: '#3b82f6', icon: 'moon', start_time: '22:00', end_time: '06:00' });
  assert.match(html, /class="sv-cell sv-shift schedule-type-preview__cell"/, 'roster cell, as the week draws it');
  assert.match(html, /schedule-shift--bar/, 'calendar bar');
  assert.match(html, /class="schedule-type-preview__today"><i data-lucide="moon"/, 'the today chip carries the icon');
  assert.match(html, /<b>Nacht<\/b>/);
  assert.match(html, /--shift-color:#3b82f6/);
  assert.doesNotMatch(__test.typePreviewHtml({ name: 'x', color: '#3b82f6' }), /<i data-lucide/, 'no icon, no icon in the chip');
  assert.match(__test.typePreviewHtml({ name: '', color: '#3b82f6' }), /<b>schedule\.shiftType<\/b>/, 'an empty name still previews');
  assert.match(__test.typePreviewHtml({ name: '<img onerror=x>', color: '#3b82f6' }), /&lt;img onerror=x&gt;/, 'the name is escaped');

  // Gegen ein Formular aus Attrappen: jede Eingabe zeichnet Vorschau und Hinweis neu.
  const /** @type {Record<string, string>} */ values = { name: 'Frueh', short_code: 'F', color: '#0891b2', icon: '', start_time: '06:00', end_time: '14:00' };
  const elements = { namedItem: (/** @type {any} */ name) => ({ value: values[name] }) };
  const preview = { html: '', replaceChildren() { this.html = ''; }, insertAdjacentHTML(/** @type {any} */ _pos, /** @type {any} */ markup) { this.html += markup; } };
  const hint = { hidden: true, dataset: {}, textContent: '' };
  const form = { elements, querySelector: (/** @type {any} */ sel) => (sel === '[data-type-preview]' ? preview : sel === '[data-time-hint]' ? hint : null) };
  const savedWindow = globalThis.window;
  globalThis.window = /** @type {any} */ ({ ...(savedWindow ?? {}), lucide: undefined });
  try {
    __test.updateTypePreview(form);
    assert.match(preview.html, /<b>Frueh<\/b>/);
    assert.equal(hint.hidden, true, 'no hint for an ordinary shift');
    Object.assign(values, { name: 'Nacht', start_time: '22:00', end_time: '06:00', icon: 'moon', color: '#3b82f6' });
    __test.updateTypePreview(form);
    assert.match(preview.html, /<b>Nacht<\/b>/);
    assert.match(preview.html, /data-lucide="moon"/);
    assert.match(preview.html, /--shift-color:#3b82f6/);
    assert.equal(hint.hidden, false);
    assert.equal(/** @type {any} */ (hint.dataset).hintKind, 'overnight');
    Object.assign(values, { start_time: '10:00', end_time: '10:00' });
    __test.updateTypePreview(form);
    assert.equal(/** @type {any} */ (hint.dataset).hintKind, 'fullDay');
    Object.assign(values, { start_time: '', end_time: '' });
    __test.updateTypePreview(form);
    assert.equal(/** @type {any} */ (hint.dataset).hintKind, 'allDay');
  } finally {
    globalThis.window = savedWindow;
  }
});

test('Schichtart-Dialog: create and edit are one dialog - preset only on create, Delete first in the footer only on edit', async () => {
  const { __test } = await import('../public/pages/schedule/index.ts');
  const state = __test.scheduleState();
  const saved = state.customFields;
  state.customFields = [{ id: 11, name: 'Station' }];
  try {
    const create = __test.typeDialogHtml();
    assert.match(create, /data-form="shift-create"/);
    assert.match(create, /name="shift_preset"/, 'presets are offered when creating');
    assert.doesNotMatch(create, /data-action="delete-type-in-dialog"/);
    assert.match(create, /data-type-preview/, 'the preview is on top');
    assert.ok(create.indexOf('data-type-preview') < create.indexOf('name="name"'));
    assert.match(create, /required name="name"/, 'the name is required');
    assert.match(create, /name="short_code"/);
    assert.match(create, /name="color"/);
    assert.match(create, /data-time-hint/);
    assert.doesNotMatch(create, /data-type-fields-rows/, 'fields attach to an existing type, not to a draft');

    const type = { id: 5, name: 'Nacht', short_code: 'N', color: '#3b82f6', icon: 'moon', start_time: '22:00', end_time: '06:00', fields: [{ id: 11, name: 'Station', show_in_overlay: 1 }] };
    const edit = __test.typeDialogHtml(type);
    assert.match(edit, /data-form="shift-update" data-id="5"/);
    assert.doesNotMatch(edit, /name="shift_preset"/, 'no presets when editing');
    assert.match(edit, /data-type-fields-rows="5"/, 'the fields editor is part of the dialog');
    assert.match(edit, /data-action="move-type-field" data-direction="up"/, 'with reorder');
    assert.ok(edit.indexOf('btn--danger-outline') > -1 && edit.indexOf('btn--danger-outline') < edit.indexOf('modal-panel__footer-group'), 'Delete (outline) stands at the start of the footer');
    assert.match(edit, /data-hint-kind="overnight"/, 'the hint is there from the first frame');
    assert.equal((edit.match(/type="submit"/g) || []).length, 1);
    assert.doesNotMatch(edit, /<details/, 'the fields are a section of the dialog, not a collapsed extra');
  } finally {
    state.customFields = saved;
  }
});

test('Schichtart-Dialog: "Loeschen" asks over the open dialog, writes only after the answer and keeps the dialog on a refusal', async () => {
  const { __test } = await import('../public/pages/schedule/index.ts');
  const saved = { confirm: /** @type {any} */ (globalThis).__confirmOverModal, close: /** @type {any} */ (globalThis).__closeModal, api: /** @type {any} */ (globalThis).__apiStub, context: /** @type {any} */ (globalThis).__modalContextId, window: globalThis.window };
  const { installMiniDom } = await import('./mini-dom.js');
  const deinstalliere = installMiniDom();
  const /** @type {any[]} */ toasts = [];
  globalThis.window = /** @type {any} */ ({ ...(saved.window ?? {}), location: /** @type {any} */ ({ pathname: '/schedule', search: '', hash: '' }), yuvomi: /** @type {any} */ ({ showToast: (/** @type {any} */ text, /** @type {any} */ kind) => toasts.push([text, kind]) }) });
  const inhalt = document.createElement('div');
  __test.setRootForTest({ isConnected: true, querySelector: (/** @type {any} */ selector) => (selector === '.schedule-body' ? inhalt : null), querySelectorAll: () => [], addEventListener() {} });
  __test.setOwnerContext({ users: [{ id: 7, display_name: 'Ada' }], me: 7, mayManageOthers: true });
  try {
    const /** @type {any[]} */ calls = [];
    const /** @type {any[]} */ closed = [];
    /** @type {any} */ (globalThis).__modalContextId = () => 'dialog-1';
    /** @type {any} */ (globalThis).__closeModal = async (/** @type {any} */ opts) => { closed.push(opts); return true; };
    /** @type {any} */ (globalThis).__apiStub = /** @type {any} */ ({ get: async () => ({ data: [] }), delete: async (/** @type {any} */ path) => { calls.push(`DELETE ${path}`); return { data: {} }; }, post: async () => ({ data: {} }), put: async () => ({ data: {} }) });
    // Abbrechen: nichts geschrieben, nichts geschlossen.
    ;/** @type {any} */ (globalThis).__confirmOverModal = async (/** @type {any} */ _title, /** @type {any} */ opts) => { calls.push(`ASK closeOnConfirm=${opts.closeOnConfirm} danger=${opts.danger}`); return false; };
    await __test.deleteTypeInDialog({ id: 5, name: 'Nacht' });
    assert.deepEqual(calls, ['ASK closeOnConfirm=false danger=true'], 'asks over the dialog, keeps its fields on Cancel');
    assert.equal(closed.length, 0);
    // Bestaetigt: erst fragen, dann loeschen, dann genau ein Schliessen mit dem Kontext von vorher.
    calls.length = 0;
    /** @type {any} */ (globalThis).__confirmOverModal = async (/** @type {any} */ _title, /** @type {any} */ opts) => { calls.push('ASK'); assert.equal(opts.closeOnConfirm, false); return true; };
    await __test.deleteTypeInDialog({ id: 5, name: 'Nacht' });
    assert.equal(calls[0], 'ASK');
    assert.ok(calls.some((call) => call === 'DELETE /schedule/shift-types/5'), calls.join(' | '));
    assert.equal(closed.length, 1);
    assert.equal(closed[0].force, true);
    assert.equal(closed[0].context, 'dialog-1');
    assert.equal(toasts.some(([, kind]) => kind === 'danger'), false);
    // Der Server verweigert (Schichtart noch benutzt): Satz, Dialog bleibt.
    closed.length = 0;
    toasts.length = 0;
    /** @type {any} */ (/** @type {any} */ (globalThis).__apiStub).delete = async () => { throw Object.assign(new Error('in use'), { status: 409, data: { reason: 'schedule_shift_type_in_use' } }); };
    await __test.deleteTypeInDialog({ id: 5, name: 'Nacht' });
    assert.equal(closed.length, 0, 'the dialog stays open on a refusal');
    assert.equal(toasts.at(-1)?.[1], 'danger');
  } finally {
    deinstalliere();
    __test.setRootForTest(undefined);
    __test.setOwnerContext({});
    /** @type {any} */ (globalThis).__confirmOverModal = saved.confirm;
    /** @type {any} */ (globalThis).__closeModal = saved.close;
    /** @type {any} */ (globalThis).__apiStub = saved.api;
    /** @type {any} */ (globalThis).__modalContextId = saved.context;
    globalThis.window = saved.window;
  }
});

test('Schedule views on phones: header and frame may shrink below their content, so nothing pushes the page sideways', async () => {
  const { eachRule } = await import('./css-rules.js');
  const rules = [...eachRule(readScheduleCss())].filter((rule) => rule.at.length === 0);
  const bodyOf = (/** @type {any} */ selector) => rules.filter((rule) => rule.selector.split(',').map((s) => s.trim()).includes(selector)).map((rule) => rule.body).join('\n');
  for (const selector of ['.sv-root', '.sv-head__content', '.sv-head__views', '.sv-head__period', '.sv-head__people', '.sv-period', '.sv-period__title']) {
    assert.match(bodyOf(selector), /min-inline-size:\s*0/, selector);
  }
  assert.match(bodyOf('.sv-weekwrap'), /max-inline-size:\s*100%/, 'a wide week scrolls in its own box');
  assert.match(bodyOf('.sv-weekwrap'), /overflow-x:\s*auto/);
});

// ---------------------------------------------------------------------------
// Re-Critique 2026-09-27 (A2 P1/P2, Detektor side-tab), Runde 11 S3.
// ---------------------------------------------------------------------------

// R11 stellte "Meine Einstellungen" HINTER die Zahlen; R14 (Re-Critique
// 2026-09-28, A2 P2-3) nimmt sie ganz aus der Leseansicht ins Modulblatt
// (settings/pages/personal-schedule.js) - zwei Orte fuer Schichtplan-
// Einstellungen waren einer zu viel, und der eine war versteckt.
test('Auswertung oeffnet mit den Zahlen, und "Meine Einstellungen" stehen im Modulblatt statt im Tab', async () => {
  const { __test } = await import('../public/pages/schedule/index.ts');
  // Seit R19 zeigt ein leerer Zeitraum EINEN Leerzustand - die Zahlen brauchen einen Eintrag.
  __test.setStatisticsEntries([{ date_key: '2026-10-01', shift_type: { id: 1, name: 'Frueh', short_code: 'F', color: '#0E7490', start_time: '06:00', end_time: '14:00' } }]);
  const html = __test.renderStatistics();
  const at = (needle) => html.indexOf(needle);
  assert.ok(at('schedule-stat-metrics') > 0, 'Vorbedingung: die Kennzahlen stehen im Markup');
  assert.ok(at('schedule-stat-metrics') < at('schedule-stat-heat'), 'erst die Zahlen, dann der Monat');
  assert.equal(at('schedule-reminder-settings'), -1, 'keine Einstellungen in der Leseansicht');
  assert.doesNotMatch(html, /id="schedule-(?:reminder-toggle|overtime-toggle|weekly-hours)"/);
  // Das Modulblatt selbst messen S-12 und S-24 oben und die Einstellungs-Suiten.
});

test('ein Primaerknopf je Tab: jeder Schichtplan-Leerzustand bietet seine Wege im Sekundaerton an', async () => {
  const { installMiniDom } = await import('./mini-dom.js');
  installMiniDom();
  const { __test } = await import('../public/pages/schedule/index.ts');
  const states = {
    shiftTypes: __test.emptyShiftTypesState(),
    patterns: __test.emptyPatternState(),
    customFields: __test.emptyCustomFieldsState(),
  };
  for (const [name, html] of Object.entries(states)) {
    assert.match(html, /empty-state__cta/, `Vorbedingung: ${name} bietet einen Weg an (der Stub rendert Knoepfe)`);
    assert.doesNotMatch(html, /btn--primary/, `${name}: der Primaerknopf des Tabs ist der FAB, nicht der Leerzustand`);
  }
  // D5 (Critique 2026-10-16): auf „Schichtarten" legt der FAB an - der
  // Leerzustand bietet nur die Vorlagen, klein, keinen zweiten Anlege-Knopf.
  assert.doesNotMatch(states.shiftTypes, /data-action="open-create"/, 'kein zweites „Schichtart hinzufuegen" neben dem FAB');
  assert.match(states.shiftTypes, /btn--sm[^"]*"[^>]*data-action="quick-start-shifts"|data-action="quick-start-shifts"[^>]*btn--sm/, 'die Vorlagen stehen leiser als der FAB');
});

test('eigene Felder erscheinen erst, wenn es eine Schichtart gibt', async () => {
  const { installMiniDom } = await import('./mini-dom.js');
  installMiniDom();
  const { __test } = await import('../public/pages/schedule/index.ts');
  const st = __test.scheduleState();
  const before = st.types;
  try {
    st.types = [];
    assert.equal(__test.customFieldsSection(), '', 'ohne Schichtart kein zweiter Leerzustand mit eigenem Anlege-Knopf');
    st.types = [{ id: 1, name: 'Frueh', color: '#000', fields: [] }];
    assert.match(__test.customFieldsSection(), /schedule-library--custom-fields/);
  } finally {
    st.types = before;
  }
});

test('ein Anlege-Verb im Schichtplan: jedes Anlegen heisst "hinzufuegen"', () => {
  const de = JSON.parse(readFileSync(new URL('../public/locales/de.json', import.meta.url), 'utf8')).schedule;
  const en = JSON.parse(readFileSync(new URL('../public/locales/en.json', import.meta.url), 'utf8')).schedule;
  for (const key of ['createShiftType', 'createCustomField', 'addPattern', 'addEntry']) {
    assert.match(de[key], /hinzufügen$/, `de ${key}: "${de[key]}" - vorher fuenf Verben (erstellen, anlegen, hinzufuegen)`);
    assert.match(en[key], /^Add /, `en ${key}: "${en[key]}"`);
  }
});

// R23 (Critique G1 P2): ein Reiterwechsel klappte den Kopf auf und zu. Der
// Reiterwechsel setzt seinen Stand selbst, der Router nicht noch einmal.
test('Reiterwechsel haelt seinen Stand: die Huelle meldet den eigenen Scroll, ein neuer Reiter beginnt oben', async () => {
  const js = /** @type {any} */ (scheduleSource)();
  const router = readFileSync(new URL('../public/utils/router-navigate.ts', import.meta.url), 'utf8');
  assert.match(js, /return 'own-scroll';/, 'update() meldet den eigenen Stand');
  assert.match(router, /if \(main && !\(handled === 'own-scroll' && pushState\)\) main\.scrollTop = scrollTarget;/, 'der Router laesst ihn stehen, Zurueck stellt weiter her');
  assert.match(js, /const keep = sameView && oldPort \? \{ top: oldPort\.scrollTop, /, 'ein neuer Reiter beginnt oben in seinem Port');
});

// R23 S10 (Rest aus S9): die Planung war mobil kuerzer als Port + Lead-Zone -
// der Browser kappte den Stand, der Kopf klappte beim Wechsel auf; R23 gab dem
// Reiter einen gemessenen Nachlauf (`--schedule-tail`). Seit R24 S7b liegt der
// Kopf ausserhalb jedes Ports: ein kurzer Reiter kappt keinen Stand, der ihn
// betraefe, und der Nachlauf entfaellt mitsamt seiner Messung.
test('R24 S7b: ein kurzer Reiter braucht keinen Nachlauf - der Kopf liegt ausserhalb des Ports', async () => {
  const { eachRule } = await import('./css-rules.js');
  const js = /** @type {any} */ (scheduleSource)();
  const css = readScheduleCss();
  assert.doesNotMatch(js, /--schedule-tail/, 'kein gemessener Nachlauf');
  assert.ok(![...eachRule(css)].some((r) => /--schedule-tail/.test(r.body)), 'keine Regel liest ihn');
  const body = [...eachRule(css)].find((r) => r.selector.trim() === '.schedule-body' && !r.at.length);
  assert.match(body?.body ?? '', /min-block-size:\s*0/, 'der Inhalt nimmt den Rest unter dem Kopf und scrollt darin');
});

test('das Gueltigkeitsfenster eines Musters steht hinter "Weitere Einstellungen", offen sobald gesetzt (W2/A2)', async () => {
  // "Zyklus beginnt am" und "Gueltig ab" standen als zwei Datumsfelder
  // untereinander - woertlich gelesen zweimal dasselbe. Das Fenster ist die
  // seltene Einstellung; gesetzt darf es trotzdem nicht verschwinden.
  // Der Loader stubt advancedSection - eigener Stub, der Inhalt UND Optionen
  // sichtbar macht (und hinterher wieder weg ist).
  const { openRotationEditor } = await import('../public/pages/schedule/rotation-editor.ts');
  const { __test } = await import('../public/pages/schedule/index.ts');
  __test.setOwnerContext({ users: [{ id: 7, display_name: 'Ada' }], me: 7, mayManageOthers: true });
  const vorher = /** @type {any} */ (globalThis).__advancedSection;
  const openModalBefore = /** @type {any} */ (globalThis).__openModal;
  let content = '';
  /** @type {any} */ (globalThis).__openModal = /** @type {any} */ ((/** @type {any} */ options) => { content = options.content; });
  /** @type {any} */ (globalThis).__advancedSection = (/** @type {any} */ inner, /** @type {any} */ options) => `<ADV open=${Boolean(options.open)}>${inner}</ADV>`;
  try {
    openRotationEditor({ userId: 7 });
    const leer = content;
    const advanced = leer.indexOf('<ADV ');
    assert.ok(advanced > 0, 'ohne Aufklapper stehen beide Datumsfelder offen im Formular');
    assert.ok(leer.indexOf('name="anchor_date"') < advanced, 'der Zyklusbeginn bleibt vorn');
    for (const name of ['valid_from', 'valid_until']) {
      assert.ok(leer.indexOf(`name="${name}"`) > advanced, `${name} steht hinter dem Aufklapper`);
    }
    assert.match(leer, /<ADV open=false>/, 'ohne gesetzte Grenze zugeklappt');
    openRotationEditor({ pattern: { id: 5, user_id: 7, name: 'Woche', anchor_date: '2026-10-05', cycle_length: 7, valid_until: '2027-06-30', is_active: 1, days: [] } });
    const gesetzt = content;
    assert.match(gesetzt, /<ADV open=true>/, 'eine gesetzte Grenze bleibt sichtbar');
    assert.match(gesetzt, /name="valid_until"[^>]*value="2027-06-30"/);
  } finally {
    /** @type {any} */ (globalThis).__openModal = openModalBefore;
    if (vorher === undefined) delete /** @type {any} */ (globalThis).__advancedSection; else /** @type {any} */ (globalThis).__advancedSection = vorher;
  }
});

test('jedes Feld der Schichtplan-Dialoge hat einen zugaenglichen Namen (A2 P1-1)', async () => {
  // formField() schrieb ein <label> ohne for und ohne Verschachtelung - im
  // Schichtart- und im Eintrag-Dialog hoerte ein Screenreader nur
  // "Eingabefeld"; die Schalter "Aktiv" und "Erinnerung" standen neben einem
  // Label, das nur die Spur umschloss. Gemessen wird das gebaute Markup:
  // jedes beschriftbare Feld braucht ein <label for>, aria-label oder
  // aria-labelledby auf eine vorhandene id; die Datumsauswahl ihr label-Attribut.
  const { __test } = await import('../public/pages/schedule/index.ts');
  const { openRotationEditor } = await import('../public/pages/schedule/rotation-editor.ts');
  const vorher = /** @type {any} */ (globalThis).__advancedSection;
  const openModalBefore = /** @type {any} */ (globalThis).__openModal;
  /** @type {any} */ (globalThis).__advancedSection = (/** @type {any} */ inner) => inner;
  let editor = '';
  /** @type {any} */ (globalThis).__openModal = /** @type {any} */ ((/** @type {any} */ options) => { editor = options.content; });
  __test.setOwnerContext({ users: [{ id: 7, display_name: 'Ada' }], me: 7, mayManageOthers: true });
  const typesBefore = __test.scheduleState().types;
  __test.scheduleState().types = [{ id: 1, name: 'Frueh', short_code: 'F', color: '#0891b2', start_time: '06:00', end_time: '14:00', fields: [] }];
  try {
    openRotationEditor({ pattern: { id: 5, user_id: 7, name: 'Woche', anchor_date: '2026-10-05', cycle_length: 7, is_active: 1, days: [{ position: 0, shift_type_id: 1, field_values: {} }] } });
    const html = [
      __test.formField('Vorlage', '<select class="form-input" name="shift_preset"><option>x</option></select>'),
      __test.shiftFields({}),
      editor,
      __test.reminderOffsetField(null),
      __test.formField('Raum', '<input class="form-input" data-field-value="3" data-id="9" maxlength="500" value="">'),
      __test.formField('Notiz', '<textarea class="form-input" name="note"></textarea>'),
    ].join('');
    const ids = new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]));
    const labelled = new Set([...html.matchAll(/<label\b[^>]*\sfor="([^"]+)"/g)].map((m) => m[1]));
    const controls = [...html.matchAll(/<(input|select|textarea)\b([^>]*)>/g)].filter((m) => !/\stype="hidden"/.test(m[2]));
    assert.ok(controls.length >= 10, 'die Stichprobe deckt die Dialogfelder ab');
    for (const match of controls) {
      const [tag, , attrs] = match;
      const id = /\sid="([^"]+)"/.exec(attrs)?.[1];
      // Die Schalterzeile (formSwitchRowHtml, R23 D8): das Label umschliesst Text UND Schalter.
      const before = html.slice(0, match.index);
      const open = before.lastIndexOf('<label');
      const wrapping = open >= 0 && before.indexOf('</label>', open) < 0
        && /<span class="toggle-row__label">[^<]+<\/span>/.test(before.slice(open));
      const byFor = id && labelled.has(id);
      const byAria = /\saria-label="[^"]+"/.test(attrs);
      const refs = /\saria-labelledby="([^"]+)"/.exec(attrs)?.[1]?.split(/\s+/) ?? [];
      const byRef = refs.length > 0 && refs.every((ref) => ids.has(ref));
      assert.ok(byFor || byAria || byRef || wrapping, `ohne Namen: ${tag.slice(0, 80)}`);
    }
    for (const [picker] of html.matchAll(/<yuvomi-datepicker\b[^>]*>/g)) {
      assert.match(picker, /\slabel="[^"]+"/, 'die Datumsauswahl benennt ihr inneres Feld selbst');
    }
    assert.equal(ids.size, [...html.matchAll(/\sid="([^"]+)"/g)].length, 'keine id doppelt');
  } finally {
    /** @type {any} */ (globalThis).__openModal = openModalBefore;
    __test.scheduleState().types = typesBefore;
    if (vorher === undefined) delete /** @type {any} */ (globalThis).__advancedSection; else /** @type {any} */ (globalThis).__advancedSection = vorher;
  }
});

// P9 (Re-Critique 2026-09-28, Detektor-Bericht B): die Schicht-Presets waren
// 700-900er Toene, nur gegen Weiss gewaehlt - im Dark lagen 14 von 15 unter
// 3:1 (Nacht, Pruefung, Urlaub, Labor sahen gleich aus). Jetzt ziehen sie aus
// der EINEN, in beiden Themes gemessenen Startpalette (public/utils/color.js).
// Die Regel, nicht die Schreibweise: JEDES Farbliteral der Seite muss in der
// Palette stehen - ein neues Preset mit eigenem Hex faellt hier auf.
test('P9: every shift preset colour comes from the shared user palette, none in the brand voice', async () => {
  const { USER_COLORS, USER_COLOR_DEFAULT } = await import('../public/utils/color.ts');
  const palette = new Set(USER_COLORS.map((hex) => hex.toUpperCase()));
  const schedulePage = /** @type {any} */ (scheduleSource)();
  const literals = [...schedulePage.matchAll(/color:\s*'(#[0-9A-Fa-f]{6})'/g)].map((m) => m[1].toUpperCase());
  assert.ok(literals.length >= 10, 'die Presets tragen weiter ihre Startfarben');
  for (const hex of literals) {
    assert.ok(palette.has(hex), `${hex} steht nicht in USER_COLORS`);
    assert.ok(!['#6C3AED', '#7C3AED'].includes(hex), `${hex} ist die Stimme`);
  }
  const { __test } = await import('../public/pages/schedule/index.ts');
  const fresh = /<input type="hidden" name="color" value="(#[0-9A-Fa-f]{6})">/.exec(__test.shiftFields({}))?.[1];
  assert.equal(fresh?.toUpperCase(), USER_COLOR_DEFAULT.toUpperCase(), 'eine neue Schichtart startet auf der Palettenvorgabe');
});

// Server-Seite derselben Regel: POST ohne Farbe schrieb bisher '#6C3AED' -
// die Marke selbst - in einen NEUEN Datensatz. Bestand bleibt unberuehrt.
test('P9: a shift type created without a colour starts on the palette default, not the brand', async () => {
  const { USER_COLOR_DEFAULT } = await import('../public/utils/color.ts');
  const created = await call('POST', '/shift-types', { as: ALICE, body: { name: 'Ohne Farbe' } });
  assert.equal(created.status, 201);
  assert.equal(created.body.data.color.toUpperCase(), USER_COLOR_DEFAULT.toUpperCase());
  await call('DELETE', `/shift-types/${created.body.data.id}`, { as: ADMIN });
});

// Swatches im Dark mit Kante: ein Farbpunkt von 0,7rem traegt die Glance-
// Information des Moduls; im Dark bekommt er eine Kante aus einem Token, damit
// auch eine BESTANDSFARBE (die keine Migration anfasst) nicht in der Flaeche
// verschwindet. Beide Dark-Wege (System-Dark und erzwungenes Dark).
test('P9: the shift swatch carries an edge in both dark paths', async () => {
  const { eachRule } = await import('./css-rules.js');
  const css = readScheduleCss();
  const rules = [...eachRule(css)].filter((r) => /\.schedule-swatch\b/.test(r.selector) && /box-shadow:\s*inset 0 0 0 1px var\(--/.test(r.body));
  assert.ok(rules.some((r) => /:root\[data-theme="dark"\]/.test(r.selector)), 'erzwungenes Dark');
  assert.ok(rules.some((r) => /prefers-color-scheme: dark/.test(r.at.join(' ')) && /:root:not\(\[data-theme="light"\]\)/.test(r.selector)), 'System-Dark');
});

// P4 (Re-Critique 2026-09-28, A2 P2-6): ohne Schichtart ist der FAB der Weg zur
// fehlenden Vorbedingung - er nennt das Nomen, das fehlt (der Leerzustand je
// Reiter steht in der Reiter-Pruefung unten).
test('P4: without any shift type the FAB asks for the shift type first', async () => {
  await withViews({ path: '/schedule/day', types: [] }, (page) => {
    assert.equal(page.door.scheduleFabIntent('day').view, 'setup', 'der FAB legt dann die fehlende Schichtart an');
  });
  await withViews({ path: '/schedule/day' }, (page) => {
    for (const view of ['day', 'week', 'month']) assert.equal(page.door.scheduleFabIntent(view).view, 'entry', view);
  });
});

// P12 (Re-Critique 2026-09-28, A2 P2-4): die Auswertung doppelte ihre Zahlen -
// Kachel "Schichtanzahl" und Kachel "STUNDEN JE SCHICHTART 0 h Gesamt" oben,
// darunter dieselben Summen als "Gesamt"-Zeile jeder Karte; die zweite Kachel
// hiess "je Schichtart", zeigte aber eine Summe. Jetzt: die Summe steht EINMAL
// (Kachel), die Kachel heisst, was sie zeigt ("Stunden gesamt").
test('P12: statistics show each total once, and the hours tile is named for the sum it shows', async () => {
  const { installMiniDom } = await import('./mini-dom.js');
  installMiniDom();
  const { __test } = await import('../public/pages/schedule/index.ts');
  __test.setStatisticsEntries([{ date_key: '2026-10-01', shift_type: { id: 1, name: 'Frueh', short_code: 'F', color: '#0E7490', start_time: '06:00', end_time: '14:00' } }]);
  const html = __test.renderStatistics();
  assert.match(html, /schedule-stat-metrics/, 'Vorbedingung: die Kennzahlen stehen im Markup');
  assert.doesNotMatch(html, /schedule-stat-total/, 'keine zweite Summenzeile unter den Karten');
  const labels = [...html.matchAll(/class="metric-card__label">([^<]+)</g)].map((m) => m[1]);
  assert.ok(labels.includes('schedule.stats.hours'), `die Stunden-Kachel heisst "Stunden" (${labels.join(', ')})`);
  assert.ok(!labels.includes('schedule.stats.byType'), 'nicht "je Schichtart" ueber einer Summe');
});

// R19 (Critique 2026-10-16, Schichtplan-Auswertung): kein Anwenden-Knopf
// (jede Aenderung rechnet neu), eine Grundlinie fuer nebeneinanderstehende
// Karten, keine Karte in der Karte, und ein leerer Zeitraum ist EIN Zustand.
test('R19: die Auswertung rechnet ohne Anwenden-Knopf, leer ist ein Zustand, Karten fluchten', async () => {
  const { installMiniDom } = await import('./mini-dom.js');
  installMiniDom();
  const { __test } = await import('../public/pages/schedule/index.ts');
  __test.setStatisticsEntries([]);
  const leer = __test.renderStatistics();
  assert.doesNotMatch(leer, /schedule-stat-metrics|schedule-stat-card/, 'leer: keine Null-Kacheln und keine leeren Karten');
  assert.match(leer, /class="empty-state/, 'leer: ein Leerzustand');
  assert.doesNotMatch(leer, /schedule\.applyStatistics|<button class="btn btn--primary">/, 'kein Anwenden-Knopf');
  const src = /** @type {any} */ (scheduleSource)();
  assert.match(src, /function applyStatistics\(\) \{\s*root\?\.querySelector\('form\[data-form="statistics"\]'\)\?\.requestSubmit\?\.\(\);/);
  assert.match(src, /event\.target\.closest\('form\[data-form="statistics"\]'\)\) applyStatistics\(\);/, 'die Tage des freien Zeitraums ebenso');
  const css = readScheduleCss();
  assert.match(css, /\.schedule-stat-card \{\s*align-content: start;/, 'die Zeilen stehen oben, nebeneinander auf einer Linie');
  const list = css.match(/\.schedule-stat-list \{[^}]*\}/)?.[0] ?? '';
  assert.doesNotMatch(list, /background|padding/, 'keine zweite Flaeche in der Karte');
});

/* R16 (Critique 2026-10-05, P1 mobil): BEDIENFLAECHE VOR DEM INHALT. Vergleich
 * 263px (Personenwahl in drei Chipreihen, Ansicht + Stepper + Label auf zwei
 * Zeilen), Auswertung 257px (Formularkarte, je Feld eine Zeile). Beide sind
 * mobil zwei Zeilen: gemessen 110 bzw. 104px, Inhalt ab y=248 bzw. 242. */
test('R16/R22: Uebersicht mobil EINE Werkzeugzeile, Auswertung zwei Zeilen im Kopf', async () => {
  const { eachRule } = await import('./css-rules.js');
  const all_ = [...eachRule(readScheduleCss())].map((r) => ({ ...r, selector: r.selector.trim() }));
  const at = (/** @type {any} */ re) => all_.filter((r) => r.at.some((a) => re.test(a)));
  const phone = at(/max-width:\s*767px/);
  const body = (/** @type {any} */ list, /** @type {any} */ sel) => list.filter((/** @type {any} */ r) => r.selector === sel).map((/** @type {any} */ r) => r.body).join(';');
  // Schedule views: the switch and the menu in one row, period and people in the next.
  assert.match(body(all_.filter((r) => !r.at.length), '.sv-head__content'), /grid-template-areas:\s*"views views menu"\s*"period people people"/);
  await withViews({ path: '/schedule/week' }, (page) => {
    const stepper = page.container.querySelector('.sv-period');
    assert.deepEqual(all(stepper, '[data-action="sv-step"]').map((b) => b.getAttribute('aria-label')), ['calendar.prevWeek', 'calendar.nextWeek'], 'die Pfeile nennen ihr Objekt');
  });
  const empty = all_.find((r) => r.selector === '.sv-head--page .schedule-nav:empty');
  assert.match(empty?.body ?? '', /display:\s*none/, 'ein leerer Slot oeffnet keine Zeile');
  // Auswertung: Stepper und Ansicht stehen im selben Slot, mobil in zwei Zeilen; die Person steht im Kopf.
  assert.match(body(phone, '.schedule-stat-stepper'), /flex:\s*1 1 100%/, 'der Zeitraum nimmt die erste Zeile');
  assert.match(body(phone, '.schedule-nav .schedule-stat-mode'), /flex:\s*1 1 100%/, 'die Ansicht ueber die volle Breite');
});

// Der Hinweis ohne Schichtart nennt die Seite beim Namen, den sie in der Sprache traegt.
test('der Hinweis "zuerst eine Schichtart anlegen" nennt in jeder Sprache den Reiter Einrichten', () => {
  // The Setup tab is gone: the hint has to name the menu entry that leads to the shift types now.
  const dir = new URL('../public/locales/', import.meta.url);
  for (const file of readdirSync(dir).filter((name) => name.endsWith('.json'))) {
    const { schedule } = JSON.parse(readFileSync(new URL(file, dir), 'utf8'));
    assert.ok(schedule.noShiftTypesHint.includes(schedule.shiftTypes), `${file}: "${schedule.noShiftTypesHint}" nennt "${schedule.shiftTypes}"`);
  }
});

// 12-Stunden-Format: "8 AM-1:15 PM" ist laenger als eine Zelle des Wochenrasters (zwei Wochen bei 1440px) und kuerzte auf
// "8 AM-1..."; der Achsentext "12 AM" des Lineals brach am Leerzeichen um. Die Zeit bricht jetzt um, die Achse bleibt eine Zeile.
test('12 Stunden: die Zeit eines Rasterblocks bricht um statt zu kuerzen, die Lineal-Achse bleibt einzeilig', async () => {
  const { eachRule } = await import('./css-rules.js');
  const rules = [...eachRule(readScheduleCss())];
  const time = rules.find((r) => r.selector.trim() === '.sv-cell__time' && /white-space/.test(r.body) && /flex-wrap/.test(r.body));
  assert.match(time?.body ?? '', /white-space:\s*normal/, 'der Block bricht um');
  assert.doesNotMatch(time?.body ?? '', /text-overflow:\s*ellipsis/, 'und kuerzt nicht mit "..."');
  const tick = rules.find((r) => r.selector.trim() === '.setup-map__ticks > span');
  assert.match(tick?.body ?? '', /white-space:\s*nowrap/, '"12 AM" bleibt eine Zeile');
});

// The person is chosen in the head, as on the views: no chip rows above the numbers, at any width.
test('Statistik: die Person steht im Kopf, ohne Chipzeilen', () => {
  const css = readScheduleCss();
  assert.doesNotMatch(css, /schedule-stat-people--(nav|content)|schedule-stat-chip/);
  assert.match(scheduleSource('statistics'), /class="sv-head__page schedule-stat-head">/);
});

/* #1777: "Bis" folgte "Von" nicht, und die Absage des Servers stand englisch
 * im Toast. Drei Dinge, jedes am laufenden Code:
 *   (1) der Server gibt der Absage einen `reason` mit, der Satz bleibt;
 *   (2) "Bis" zieht mit, sobald "Von" es ueberholt - gefahren wird die echte
 *       wireRangeFollow() an Feld-Attrappen, die `change` melden wie der
 *       Datepicker;
 *   (3) die Pruefung des Dialogs: die echte saveCreatedSchedule() mit Von nach
 *       Bis meldet den Fehler AM FELD "Bis" und sendet nichts. */
test('#1777: a reversed range is refused with reason range_reversed, the sentence stays', async () => {
  const fill = await call('POST', '/overrides/fill', { as: ALICE, body: { user_id: ALICE.id, from: '2027-03-10', to: '2027-03-01', shift_type_id: null } });
  assert.deepEqual(fill, { status: 400, body: { error: 'from must be before to.', code: 400, reason: 'range_reversed' } });
  const clear = await call('DELETE', `/overrides?user_id=${ALICE.id}&from=2027-04-10&to=2027-04-01`, { as: ALICE });
  assert.deepEqual(clear, { status: 400, body: { error: 'from must be before to.', code: 400, reason: 'range_reversed' } });
  const list = await call('GET', '/overrides?from=2027-04-10&to=2027-04-01', { as: ALICE });
  assert.equal(list.body.reason, 'range_reversed');
  const entries = await call('GET', '/entries?from=2027-04-10&to=2027-04-01', { as: ALICE });
  assert.deepEqual(entries, { status: 400, body: { error: 'from must be before to.', code: 400, reason: 'range_reversed' } });

  // Mit einem zweiten Fehler im selben Satz bleibt der reason - am Wortlaut hinge er nicht mehr.
  const two = await call('POST', '/overrides/fill', { as: ADMIN, body: { user_id: 99999, from: '2027-03-10', to: '2027-03-01', shift_type_id: null } });
  assert.equal(two.status, 400);
  assert.equal(two.body.error, 'from must be before to. user_id does not exist.');
  assert.equal(two.body.reason, 'range_reversed');

  // Gegenproben: ein fremdes Konto ist eine 403 ohne diesen reason, und eine
  // andere 400 traegt ihn nicht.
  const foreign = await call('POST', '/overrides/fill', { as: ALICE, body: { user_id: BOB.id, from: '2027-03-10', to: '2027-03-01', shift_type_id: null } });
  assert.equal(foreign.status, 403);
  assert.equal('reason' in foreign.body, false);
  const other = await call('GET', '/entries?from=not-a-date&to=2027-04-01', { as: ALICE });
  assert.equal(other.status, 400);
  // Outside the schema since #2810: the reason of the check, never range_reversed.
  assert.equal(other.body.reason, 'validation');

  // Die Oberflaeche liest den reason der ECHTEN Antwort, nicht den Satz.
  const { __test } = await import('../public/pages/schedule/index.ts');
  assert.equal(__test.scheduleErrorMessage({ data: fill.body }), 'schedule.rangeOrderError');
  assert.equal(__test.scheduleErrorMessage({ data: two.body }), 'schedule.rangeOrderError');
});

/** Feld-Attrappe mit genau der Flaeche, die der Datepicker den Dialogen bietet. */
function rangeFieldStub(name, value) {
  const listeners = new Map();
  return {
    name, value,
    addEventListener(type, fn) { listeners.set(type, [...(listeners.get(type) ?? []), fn]); },
    /** Wie `_emit()` im Datepicker: der Wert steht, dann kommt `change`. */
    pick(next) { this.value = next; for (const fn of listeners.get('change') ?? []) fn({ currentTarget: this, target: this }); },
  };
}

function rangeFormStub(fields, extra = {}) {
  return {
    ...extra,
    fields,
    querySelector(selector) {
      const name = /^\[name="([^"]+)"\]$/.exec(selector)?.[1];
      return fields.find((field) => field.name === name) ?? null;
    },
    querySelectorAll() { return []; },
  };
}

test('#1777: "Bis" folgt "Von", sobald "Von" daran vorbeizieht - in beiden Feldpaaren', async () => {
  const { __test } = await import('../public/pages/schedule/index.ts');
  assert.equal(typeof __test.wireRangeFollow, 'function', 'kein Dialog verdrahtet Von und Bis miteinander');
  for (const [fromName, toName] of [['range_from', 'range_to'], ['from', 'to']]) {
    const from = rangeFieldStub(fromName, '2026-10-07');
    const to = rangeFieldStub(toName, '2026-10-07');
    __test.wireRangeFollow(rangeFormStub([from, to]));

    from.pick('2026-10-08');
    assert.equal(to.value, '2026-10-08', `${toName} zieht mit`);

    // Gegenproben: ein frueheres "Von" laesst "Bis" stehen (der Zeitraum wird
    // laenger), und "Bis" selbst zu verschieben bewegt "Von" nie.
    from.pick('2026-10-01');
    assert.equal(to.value, '2026-10-08', 'ein frueheres Von verlaengert den Zeitraum');
    to.pick('2026-10-20');
    assert.equal(from.value, '2026-10-01');
    from.pick('2026-11-02');
    assert.equal(to.value, '2026-11-02', 'ueber die Monatsgrenze');
    // Ein geleertes "Von" raeumt "Bis" nicht ab.
    from.pick('');
    assert.equal(to.value, '2026-11-02');
  }
  // Ein Formular ohne Zeitraum (Schichtart anlegen) wirft nicht.
  assert.doesNotThrow(() => __test.wireRangeFollow(rangeFormStub([rangeFieldStub('name', 'Frueh')])));
});

test('#1777: jeder Dialog mit Von und Bis verdrahtet das Mitziehen', () => {
  // Die Funktion oben misst das Verhalten; hier steht, dass die zwei Dialoge
  // sie auch RUFEN - je einmal, direkt vor dem Verdrahten des Sendens.
  const page = /** @type {any} */ (scheduleSource)();
  const forms = page.split("form?.addEventListener('submit', saveCreatedSchedule);").length - 1;
  const wired = page.split("wireRangeFollow(form);\n      form?.addEventListener('submit', saveCreatedSchedule);").length - 1;
  assert.equal(forms, 2, 'zwei Dialoge senden ueber saveCreatedSchedule()');
  assert.equal(wired, forms);
});

test('#1777: Von nach Bis meldet der Dialog am Feld "Bis" und sendet nichts', async () => {
  const { __test } = await import('../public/pages/schedule/index.ts');
  assert.equal(typeof __test.saveCreatedSchedule, 'function', 'saveCreatedSchedule() ist fuer den Test nicht erreichbar');
  const saved = {
    FormData: globalThis.FormData, api: globalThis.__apiStub, report: globalThis.__reportFieldError,
    confirm: globalThis.__confirmOverModal, close: globalThis.__closeModal, window: globalThis.window,
  };
  const sent = [];
  const reported = [];
  const toasts = [];
  // Was ein echtes FormData aus dem Formular laese: die Felder, die nicht `disabled` sind.
  globalThis.FormData = class {
    constructor(form) { this.form = form; }
    * [Symbol.iterator]() { for (const field of this.form.fields) if (!field.disabled) yield [field.name, field.value]; }
  };
  const record = (method) => async (path, body) => { sent.push([method, path, body]); return { data: {} }; };
  globalThis.__apiStub = { post: record('POST'), put: record('PUT'), delete: record('DELETE'), get: async () => ({ data: [] }) };
  globalThis.__reportFieldError = (field, message) => reported.push([field?.name, message]);
  globalThis.__confirmOverModal = async () => true;
  globalThis.__closeModal = async () => true;
  globalThis.window = { ...(saved.window ?? {}), yuvomi: { showToast: (text, kind) => toasts.push([text, kind]) } };

  const submit = async (kind, fields) => {
    sent.length = 0; reported.length = 0; toasts.length = 0;
    const form = rangeFormStub(fields, { dataset: { form: kind }, elements: { reminder_enabled: { checked: false }, is_active: { checked: true } } });
    await __test.saveCreatedSchedule({ preventDefault() {}, currentTarget: form });
    return { sent: [...sent], reported: [...reported], toasts: [...toasts] };
  };
  const field = (name, value, disabled = false) => ({ ...rangeFieldStub(name, value), disabled });

  try {
    // Der Fall aus dem Ticket: Zusatzschicht, Von 08.10., Bis noch 07.10. - beim Anlegen und beim Bearbeiten.
    for (const [kind, from, to] of [['extra-create', 'range_from', 'range_to'], ['extra-edit-range', 'from', 'to']]) {
      const wrong = await submit(kind, [
        field('user_id', '1'), field('shift_type_id', '1'), field('note', ''), field('ids', '7'),
        field(from, '2026-10-08'), field(to, '2026-10-07'),
      ]);
      assert.deepEqual(wrong.sent, [], `${kind}: nichts geht an den Server`);
      assert.deepEqual(wrong.reported, [[to, 'schedule.rangeOrderError']], 'die Meldung steht am Feld "Bis"');
      assert.deepEqual(wrong.toasts, [], 'und es gibt keinen Toast');
    }

    // GEGENPROBEN - die Pruefung haelt nichts auf, was gehen soll.
    const ok = await submit('extra-create', [
      field('user_id', '1'), field('shift_type_id', '1'), field('note', ''),
      field('range_from', '2026-10-07'), field('range_to', '2026-10-08'),
    ]);
    assert.deepEqual(ok.reported, []);
    assert.equal(ok.sent[0]?.[1], '/schedule/extras/fill');
    assert.deepEqual([ok.sent[0][2].from, ok.sent[0][2].to], ['2026-10-07', '2026-10-08']);

    // Urlaub/Krank waehlt den Zeitraum im Kalender: er kann nicht verkehrt herum stehen.
    const { pickDay } = await import('../public/pages/schedule/absence.ts');
    assert.deepEqual(pickDay({ from: '2026-10-08', to: null }, '2026-10-07'), { from: '2026-10-07', to: '2026-10-08' });
  } finally {
    globalThis.FormData = saved.FormData;
    globalThis.__apiStub = saved.api;
    globalThis.__reportFieldError = saved.report;
    globalThis.__confirmOverModal = saved.confirm;
    globalThis.__closeModal = saved.close;
    globalThis.window = saved.window;
  }
});

/* #1777, Review: die Meldung an "Bis" blieb stehen, wenn der Zeitraum ueber
 * "Von" richtiggestellt wurde. reportFieldError() raeumt nur ab, wenn das Feld
 * SELBST `input` oder `change` meldet - und weder eine Korrektur an "Von" noch
 * der Setter `to.value =` des Mitziehens meldet an "Bis" etwas. Die Attrappe
 * bildet genau das nach: Attribute, Listener, und ein Setter, der schweigt. */
test('#1777: die Meldung an "Bis" faellt, wenn "Von" den Zeitraum richtigstellt', async () => {
  const { __test } = await import('../public/pages/schedule/index.ts');
  const field = (name, value) => {
    const listeners = new Map();
    const attributes = new Map();
    return {
      name, value,
      getAttribute: (key) => attributes.get(key) ?? null,
      setAttribute: (key, val) => attributes.set(key, String(val)),
      addEventListener(type, fn) { listeners.set(type, [...(listeners.get(type) ?? []), fn]); },
      removeEventListener(type, fn) { listeners.set(type, (listeners.get(type) ?? []).filter((item) => item !== fn)); },
      dispatchEvent(event) { for (const fn of [...(listeners.get(event.type) ?? [])]) fn(event); return true; },
      /** Wie `_emit()` im Datepicker: der Wert steht, dann kommt `change`. */
      pick(next) { this.value = next; this.dispatchEvent(new Event('change', { bubbles: true })); },
    };
  };
  // Was das echte reportFieldError() am Feld tut (components/modal.js): markieren,
  // und beim naechsten `input`/`change` DIESES Feldes wieder abraeumen.
  const markInvalid = (input) => {
    input.setAttribute('aria-invalid', 'true');
    const clear = () => {
      input.removeEventListener('input', clear);
      input.removeEventListener('change', clear);
      input.setAttribute('aria-invalid', 'false');
    };
    input.addEventListener('input', clear);
    input.addEventListener('change', clear);
  };
  const dialog = (fromValue, toValue) => {
    const from = field('range_from', fromValue);
    const to = field('range_to', toValue);
    __test.wireRangeFollow(rangeFormStub([from, to]));
    return { from, to };
  };

  // (1) Verkehrt herum gemeldet, dann "Von" ZURUECK vor "Bis": der Zeitraum
  //     stimmt, "Bis" wurde nie angefasst.
  const a = dialog('2026-10-08', '2026-10-07');
  markInvalid(a.to);
  a.from.pick('2026-10-06');
  assert.equal(a.to.value, '2026-10-07', '"Bis" bleibt, wo es war');
  assert.equal(a.to.getAttribute('aria-invalid'), 'false', 'die Meldung an "Bis" steht auf einem gueltigen Feld');

  // (2) Verkehrt herum gemeldet, dann "Von" noch weiter: "Bis" zieht mit, und
  //     der Setter allein raeumt nichts ab.
  const b = dialog('2026-10-08', '2026-10-07');
  markInvalid(b.to);
  b.from.pick('2026-10-09');
  assert.equal(b.to.value, '2026-10-09');
  assert.equal(b.to.getAttribute('aria-invalid'), 'false', 'nach dem Mitziehen steht die Meldung noch');

  // (3) Das Mitziehen meldet `change` an "Bis" - wer darauf hoert, erfaehrt den neuen Wert.
  const c = dialog('2026-10-07', '2026-10-07');
  const heard = [];
  c.to.addEventListener('change', () => heard.push(c.to.value));
  c.from.pick('2026-10-10');
  assert.deepEqual(heard, ['2026-10-10']);

  // GEGENPROBEN: ohne Meldung und ohne Mitziehen bleibt "Bis" still, und eine
  // Meldung faellt NICHT, solange der Zeitraum verkehrt herum bliebe - das kann
  // er nach dem Mitziehen nicht, also zaehlt hier nur die Stille.
  c.from.pick('2026-10-01');
  assert.deepEqual(heard, ['2026-10-10'], 'ein frueheres "Von" ohne Meldung meldet an "Bis" nichts');
});

// R19 (Critique 2026-10-16): unter 429 warf load() durch render() in den
// Fehlerbildschirm des Routers. Jetzt fangt die Seite den Ladefehler selbst und
// zeigt den geteilten Ladefehler mit "Erneut versuchen" (mountLoadError).
test('R19: ein Ladefehler (429) bleibt in der Seite - Ladefehler mit Wiederholen, kein Wurf', async () => {
  const { installMiniDom } = await import('./mini-dom.js');
  const restore = installMiniDom();
  const prevStub = /** @type {any} */ (globalThis).__apiStub;
  let calls = 0;
  /** @type {any} */ (globalThis).__apiStub = {
    get: async () => {
      calls += 1;
      const err = new Error('Too many requests');
      /** @type {any} */ (err).status = 429;
      throw err;
    },
  };
  try {
    const page = await import('../public/pages/schedule/index.ts');
    const container = document.createElement('div');
    await assert.doesNotReject(() => page.render(container, { user: { id: 1, role: 'admin' } }), 'render wirft nicht in den Router');
    assert.ok(calls > 0, 'geladen wurde');
    const html = container.innerHTML ?? container.outerHTML ?? '';
    assert.ok(container.querySelector?.('.schedule-page') || /schedule-page/.test(html), 'die Seite traegt den Fehler selbst');
    // Re-Kritik 2026-10-17: unter 1024px SIND die Reiter der Titel. Der Fehler
    // ersetzte die ganze Seite, auf dem Telefon stand nur "Etwas ist
    // schiefgelaufen". Kopf und Reiter bleiben, der Fehler steht im Inhalt.
    // Die Mini-DOM kennt keine Selektoren (test/mini-dom.js) - gemessen wird
    // das ausgegebene Markup, der Mount-Ort im Quelltext.
    const out = container.outerHTML;
    assert.match(out, /class="page-toolbar sv-head"[\s\S]*class="schedule-body"/,
      'der Kopf mit Titel und Umschalter steht ueber dem Inhalt');
    assert.match(scheduleSource('shell'), /const empty = needsShiftTypes\(view\) \|\| loadFailed;\s*\n\s*return `<div class="sv-head__views">\$\{segmentHtml\(\)\}/, 'der Umschalter Tag | Woche | Monat bleibt');
    const src = /** @type {any} */ (scheduleSource)();
    const catchBlock = src.slice(src.indexOf('loadFailed = true;'), src.indexOf('return;', src.indexOf('loadFailed = true;')));
    assert.match(catchBlock, /mountLoadError\(container\.querySelector\('\.schedule-body'\)/,
      'der Ladefehler steht im Inhalt, nicht anstelle der Seite');
    assert.equal(await page.update({ path: '/schedule/shifts' }), false,
      'nach einem Ladefehler rendert ein Reiterwechsel die Seite neu (laedt erneut), statt leere Daten zu zeigen');
  } finally {
    if (prevStub === undefined) delete /** @type {any} */ (globalThis).__apiStub; else /** @type {any} */ (globalThis).__apiStub = prevStub;
    restore();
  }
});

// R20 (Re-Critique 2026-10-17 a3 P3): "Drucken" stand ueber dem Leerzustand
// und druckte eine leere Seite.
test('R20: die Auswertung bietet Drucken nur an, wenn es Eintraege gibt', async () => {
  const { installMiniDom } = await import('./mini-dom.js');
  installMiniDom();
  const { __test } = await import('../public/pages/schedule/index.ts');
  __test.setStatisticsEntries([]);
  assert.doesNotMatch(__test.renderStatistics(), /data-action="print-statistics"/, 'leer: kein Drucken');
  __test.setStatisticsEntries([{ date: '2026-10-01', shift_type: { id: 1, name: 'Frueh', short_code: 'F', color: '#0E7490', start_time: '06:00', end_time: '14:00' } }]);
  assert.match(__test.renderStatistics(), /data-action="print-statistics"/, 'mit Eintraegen: Drucken');
});

// R20 (Re-Critique 2026-10-17 a3 P2-3): die Kurzcodes der Vorlagen standen in
// jeder Sprache englisch ("S · Krank" neben "L · Spätschicht").
test('R20: jede Sprache hat eigene Kurzcodes, eindeutig in jeder Vorlage', async () => {
  const { __test } = await import('../public/pages/schedule/index.ts');
  const { readdirSync } = await import('node:fs');
  const dir = new URL('../public/locales/', import.meta.url);
  const de = JSON.parse(readFileSync(new URL('de.json', dir), 'utf8')).schedule.presetCodes;
  assert.equal(de.early, 'F', 'Frühschicht heisst F');
  assert.equal(de.sick, 'K', 'Krank heisst K, nicht S');
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.json'))) {
    const codes = JSON.parse(readFileSync(new URL(file, dir), 'utf8')).schedule.presetCodes;
    for (const [name, template] of Object.entries(__test.PRESET_TEMPLATES)) {
      const list = template.map((preset) => __test.NUMERIC_PRESET_CODES[preset.key] ?? codes?.[preset.key]);
      assert.ok(list.every((c) => typeof c === 'string' && c.length > 0 && c.length <= 12), `${file}/${name}: jeder Preset hat einen Code (${list})`);
      assert.equal(new Set(list).size, list.length, `${file}/${name}: Codes eindeutig (${list})`);
    }
  }
  // Ziffern brauchen keine Uebersetzung; ohne Locale bleibt der alte Code.
  const period = __test.PRESET_TEMPLATES.school.find((p) => p.key === 'period1');
  assert.equal(__test.presetShortCode(period), '1');
  const src = /** @type {any} */ (scheduleSource)();
  assert.match(src, /short_code: code,/, 'der Quickstart speichert, was er ermittelt hat');
  // New types get a word, not a letter (schedule views, step 1); numbers stay.
  assert.match(src, /const code = presetShortWord\(preset\);/, 'der Quickstart speichert das Wort');
  assert.match(src, /control\(form, 'short_code'\)!?\.value = presetShortWord\(selected\);/, 'die Einzelvorlage im Formular ebenso');
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.json'))) {
    const words = JSON.parse(readFileSync(new URL(file, dir), 'utf8')).schedule.presetWords;
    for (const [name, template] of Object.entries(__test.PRESET_TEMPLATES)) {
      const list = template.map((preset) => __test.NUMERIC_PRESET_CODES[preset.key] ?? words?.[preset.key]);
      assert.ok(list.every((w) => typeof w === 'string' && w.length > 0 && w.length <= 12), `${file}/${name}: jede Vorlage hat ein Wort (${list})`);
      assert.equal(new Set(list).size, list.length, `${file}/${name}: Woerter eindeutig (${list})`);
    }
  }
});

// R20 (Re-Critique 2026-10-17 a3 P3): die Schichtarten standen lexikalisch -
// Urlaub zwischen Vorlesung und Tagschicht.
test('R20: Schichtarten stehen nach Tageszeit, Ganztaegiges als eigene Gruppe', async () => {
  const { __test } = await import('../public/pages/schedule/index.ts');
  const types = [
    { id: 1, name: 'Urlaub', start_time: null, end_time: null },
    { id: 2, name: 'Spätschicht', start_time: '14:00', end_time: '22:00' },
    { id: 3, name: 'Frühschicht', start_time: '06:00', end_time: '14:00' },
    { id: 4, name: 'Krank', start_time: null, end_time: null },
    { id: 5, name: 'Nachtschicht', start_time: '22:00', end_time: '06:00' },
  ];
  const groups = __test.shiftTypeGroups(types);
  assert.deepEqual(groups.map((g) => g.key), ['timed', 'allDay']);
  assert.deepEqual(groups[0].types.map((x) => x.id), [3, 2, 5], 'nach Beginn');
  assert.deepEqual(groups[1].types.map((x) => x.id), [4, 1], 'ganztaegig nach Name');
  assert.equal(__test.shiftTypeGroups(types.filter((x) => x.start_time)).length, 1);
});

// R20 (Aufraeumen, Ulas 2026-10-17): schedule.css laedt nur auf /schedule, die
// Leseansicht rendert "Meine Einstellungen" seit R14 nicht mehr. Regeln auf
// `.schedule-reminder-settings*` erreichten damit nichts - das Blatt in den
// Einstellungen laedt settings.css.
test('schedule.css traegt keine Regeln fuer das Einstellungsblatt, das sie nie laedt', () => {
  const css = readScheduleCss()
    .replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(css, /\.schedule-reminder-settings/);
  const page = /** @type {any} */ (scheduleSource)();
  assert.doesNotMatch(page, /schedule-reminder-settings/, 'die Leseansicht rendert die Einstellungen wieder - dann gehoeren die Regeln zurueck');
});

// Codex-Review PR #2053, zweite Runde (P2): eine Vorlage, die in einer anderen
// Sprache angelegt wurde ("Frühschicht", Code F), traf weder den Code noch den
// Namen der eigenen Sprache - "Arbeit" legte sie ein zweites Mal an.
test('R20: eine Vorlage aus einer anderen Sprache gilt als vorhanden (Symbol und Farbe)', async () => {
  const { __test } = await import('../public/pages/schedule/index.ts');
  const early = __test.PRESET_TEMPLATES.work.find((p) => p.key === 'early');
  const german = { name: 'Frühschicht', short_code: 'F', icon: 'sunrise', color: early.color.toLowerCase() };
  assert.equal(__test.presetShortCode(early) === 'F', false, 'Reichweite: der Code der Sprache hier ist nicht F');
  assert.equal(__test.presetAlreadyThere(early, [german]), true, 'die deutsche Frühschicht ist die Vorlage');
  // Gegenprobe: eine eigene Art mit anderem Symbol und Code ist keine Vorlage.
  assert.equal(__test.presetAlreadyThere(early, [{ ...german, icon: 'briefcase' }]), false);
  assert.equal(__test.presetAlreadyThere(early, [{ name: 'x', short_code: early.shortCode }]), true, 'der alte englische Code zaehlt weiter');
  // Kein Paar aus Symbol und Farbe gehoert zwei verschiedenen Vorlagen.
  const all = Object.values(__test.PRESET_TEMPLATES).flat();
  const byLook = new Map();
  for (const preset of all) {
    const look = `${preset.icon}|${preset.color.toUpperCase()}`;
    assert.ok(!byLook.has(look) || byLook.get(look) === preset.key, `${preset.key} und ${byLook.get(look)} sehen gleich aus`);
    byLook.set(look, preset.key);
  }
  const handler = actionBody('quick-start-shifts');
  assert.match(handler, /presetAlreadyThere\(preset, existing\)/, 'der Schnellstart fragt genau diese Regel');
});

// -------------------------------------------------------------------------
// #1997: eine spaete Erfolgsantwort schliesst nur ihren EIGENEN Dialog
// -------------------------------------------------------------------------

// Kommt die Antwort erst, nachdem der Nutzer den Dialog geschlossen und einen
// anderen geoeffnet hat, darf das force-Schliessen nur den eigenen treffen. Ob
// der Slot noch denselben Dialog haelt, entscheidet closeModal({ context }) in
// components/modal.js (am echten Modul gemessen in test-modal-dead-time.js);
// hier zaehlt die Verdrahtung: jeder Weg, der nach einer Anfrage schliesst,
// reicht den Kontext von VOR der Anfrage hinein - und von vor einer Rueckfrage
// (confirmOverModal), die den Dialog parkt. Gefahren wird je Weg der echte
// Submit-Handler; Rueckfrage und schreibende Anfrage wechseln den Kontext.
test('#1997: Erfolg nach Dialogwechsel - jeder Speichern-Weg schliesst nur mit dem Kontext von VOR Rueckfrage und Anfrage', async () => {
  const { __test } = await import('../public/pages/schedule/index.ts');
  const saved = {
    FormData: globalThis.FormData, api: globalThis.__apiStub, confirm: globalThis.__confirmOverModal,
    close: globalThis.__closeModal, context: globalThis.__modalContextId, window: globalThis.window,
  };
  globalThis.FormData = class {
    constructor(form) { this.form = form; }
    * [Symbol.iterator]() { for (const field of this.form.fields) yield [field.name, field.value]; }
  };
  const toasts = [];
  globalThis.window = {
    ...(saved.window ?? {}), location: { pathname: '/schedule', search: '', hash: '' },
    yuvomi: { showToast: (text, kind) => toasts.push([text, kind]) },
  };
  // Nach dem Speichern zeichnet die Seite neu - dafuer genuegt das Mini-DOM.
  const { installMiniDom } = await import('./mini-dom.js');
  const deinstalliere = installMiniDom();
  // renderPage() zeichnet in die Wurzel der Seite.
  // Das Mini-DOM kennt keine Selektoren: die Wurzel reicht den Inhaltsbereich
  // selbst heraus, alles andere fehlt. Eine Reiterleiste aus einem frueheren
  // Test der Suite faellt dabei mit weg.
  const inhalt = document.createElement('div');
  __test.setRootForTest({
    isConnected: true, querySelector: (selector) => (selector === '.schedule-body' ? inhalt : null),
    querySelectorAll: () => [], addEventListener() {},
  });
  const field = (name, value) => rangeFieldStub(name, value);
  const form = (/** @type {any} */ kind, /** @type {any} */ fields, /** @type {any} */ extra = {}) => rangeFormStub(fields, {
    dataset: { form: kind, ...(extra.dataset ?? {}) },
    elements: { reminder_enabled: { checked: false }, is_active: { checked: true } },
  });
  // [Name, Handler, Formular, ob eine Rueckfrage kommt]
  const WEGE = [
    ['Schichtart anlegen', __test.saveShiftType,
      () => form('shift-create', [field('name', 'Frueh'), field('start_time', '06:00'), field('end_time', '14:00')]), false],
    ['Zusatzschicht ueber mehrere Tage bearbeiten', __test.saveCreatedSchedule,
      () => form('extra-edit-range', [
        field('user_id', '7'), field('shift_type_id', '1'), field('note', ''), field('ids', '3,4'),
        field('from', '2026-10-01'), field('to', '2026-10-05'),
      ]), false],
    ['Urlaub eintragen, Feldwerte gingen verloren (mit Rueckfrage)', async () => {
      // The panel of Holiday/sick, its button pressed: the context is taken after the question it asks over itself.
      const { absencePanel } = await import('../public/pages/schedule/absence.ts');
      const draft = { userId: 7, typeId: null, month: '2026-10', from: '2026-10-01', to: '2026-10-02', note: '', entries: [] };
      __test.scheduleState().overrides = [{ id: 1, user_id: 7, date_key: '2026-10-01', shift_type_id: 4, field_values: { 5: 'x' } }];
      const context = globalThis.__modalContextId();
      await /** @type {any} */ (absencePanel(draft)).onClick({ dataset: { panel: 'submit' } }, {
        inSheet: true, refresh() {}, close() {}, host: null,
        confirm: (/** @type {any} */ title, /** @type {any} */ options) => globalThis.__confirmOverModal(title, options),
      });
      assert.equal(context, 'eigener-dialog');
    }, () => null, true, 'gibt-das-blatt-zurueck'],
    ['Eigenes Feld speichern', (event) => __test.saveCustomField(event, null),
      () => form('custom-field', [field('name', 'Station')]), false],
    ['Schichtart bearbeiten', __test.saveShiftType,
      () => form('shift-update', [field('name', 'Frueh')], { dataset: { id: '4' } }), false],
    ['Plan bearbeiten und aktiv schalten (mit Rueckfrage)', __test.savePatternEdit,
      () => form('pattern-update', [field('name', 'Woche'), field('cycle_length', '7'), field('valid_from', ''), field('valid_until', '')],
        { dataset: { id: '5' } }), true],
  ];
  try {
    for (const [name, handler, baue, mitRueckfrage, rueckgabe] of WEGE) {
      assert.equal(typeof handler, 'function', `${name}: der Handler ist fuer den Test nicht erreichbar`);
      __test.setOwnerContext({
        users: [{ id: 7, display_name: 'Ada' }], me: 7, mayManageOthers: true,
        patterns: [
          { id: 5, user_id: 7, name: 'Woche', is_active: 0, cycle_length: 7, valid_from: null, valid_until: null },
          { id: 6, user_id: 7, name: 'Alt', is_active: 1, cycle_length: 7, valid_from: null, valid_until: null },
        ],
      });
      toasts.length = 0;
      let kontext = 'eigener-dialog';
      const geschlossen = [];
      const geschrieben = [];
      let gefragt = 0;
      globalThis.__modalContextId = () => kontext;
      globalThis.__closeModal = async (opts) => { geschlossen.push(opts); return true; };
      // The real confirmOverModal parks the sheet and hands it back before it answers.
      globalThis.__confirmOverModal = async () => { gefragt += 1; if (!rueckgabe) kontext = 'die-rueckfrage'; return true; };
      const schreibe = (verb) => async (path) => {
        geschrieben.push(`${verb} ${path}`);
        kontext = 'ein-anderer-dialog';
        return { data: {} };
      };
      globalThis.__apiStub = {
        // A write of the day reads its overrides anew first: the server holds what the page has.
        get: async (/** @type {string} */ path) => ({ data: path.startsWith('/schedule/overrides') ? structuredClone(__test.scheduleState().overrides) : [] }),
        post: schreibe('POST'), put: schreibe('PUT'), delete: schreibe('DELETE'),
      };
      await handler({ preventDefault() {}, currentTarget: baue() });
      assert.equal(gefragt, mitRueckfrage ? 1 : 0, `${name}: die Rueckfrage kam ${gefragt}-mal`);
      assert.ok(geschrieben.length > 0, `${name}: der Weg schreibt`);
      assert.equal(toasts.some(([, kind]) => kind === 'danger'), false, `${name}: der Erfolg ist kein Fehler (${JSON.stringify(toasts)})`);
      assert.equal(geschlossen.length, 1, `${name}: genau ein Schliessen (${JSON.stringify(geschlossen)})`);
      assert.equal(geschlossen[0].force, true, `${name}: force wie bisher`);
      assert.equal(geschlossen[0].context, 'eigener-dialog',
        `${name}: geschlossen wird mit ${JSON.stringify(geschlossen[0].context)} statt mit dem Kontext von vor Rueckfrage und Anfrage - die spaete Antwort traefe den Dialog, der jetzt offen ist`);
    }
  } finally {
    deinstalliere();
    __test.setRootForTest(undefined);
    __test.setOwnerContext({});
    globalThis.FormData = saved.FormData;
    globalThis.__apiStub = saved.api;
    globalThis.__confirmOverModal = saved.confirm;
    globalThis.__closeModal = saved.close;
    globalThis.__modalContextId = saved.context;
    globalThis.window = saved.window;
  }
});

// R21 (Critique a3, clarify): DER ERSTE REITER HEISST UND ZEIGT, WAS ER IST.
// "Vergleich" stand vorn, hiess anders als jeder andere erste Reiter (Budget,
// Gesundheit: "Uebersicht") und war ohne Schichtart leer - ein Erstnutzer
// landete auf "Schichtarten" und sah links daneben einen Reiter ohne Inhalt.
// Er heisst jetzt wie die Uebersicht der anderen Module und erscheint erst,
// wenn es etwas zu ueberblicken gibt. Der Abschnittstitel "Schichtarten"
// unter dem Reiter "Schichtarten" steht nur noch im Baum.
test('R21: kein Reiter wird ausgeblendet, und kein Titel wiederholt den Reiter', () => {
  const src = /** @type {any} */ (scheduleSource)();
  assert.doesNotMatch(src, /Tab\.hidden = /, 'no tab is hidden - the tab row keeps its shape');
  // "Schichtarten" ist ein Abschnitt der Einrichten-Seite und steht sichtbar auf der Buehne.
  assert.doesNotMatch(src, /<h2 class="u-section-title">' \+ esc\(t\('schedule\.shiftTypes'\)\)/, 'the page is called "Shift types": no section title says it again');
  const tablist = readFileSync(new URL('../public/utils/tablist.ts', import.meta.url), 'utf8');
  assert.match(tablist, /const buttons = \(\) => \[\.\.\.container\.querySelectorAll\('\[data-tab-id\]'\)\]\.filter\(\(b\) => !b\.hidden\);/,
    'ein ausgeblendeter Reiter ist kein Ziel der Pfeiltasten');
});

// R22 (Critique a3 Klein, D5): "24 · 24-Stunden-Schicht" und "1 · 1. Stunde" -
// das Kuerzel wiederholte den Namen. EIN Etikett (utils/shift-label.js) fuer
// Schichtplan, Kalender, Uebersicht und Heute-Blatt; das Kuerzel steht nur, wo
// es etwas sagt, was der Name nicht schon sagt.
test('R22 D5: das Kuerzel doppelt den Namen nicht, und kein Ort schreibt das Etikett selbst', async () => {
  const { __test } = await import('../public/pages/schedule/index.ts');
  __test.setOwnerContext({ users: [{ id: 7, display_name: 'Ada' }], me: 7 });
  const st = __test.scheduleState();
  const before = { entries: st.entries };
  try {
    const type = (/** @type {any} */ short_code, /** @type {any} */ name) => ({ id: 9, name, short_code, color: '#d97706', start_time: '10:00', end_time: '10:00', fields: [] });
    st.entries = [
      { user_id: 7, date_key: '2026-10-07', source: 'pattern', shift_type: type('24', '24-Stunden-Schicht') },
      { user_id: 7, date_key: '2026-10-07', source: 'pattern', shift_type: type('1', '1. Stunde') },
      { user_id: 7, date_key: '2026-10-07', source: 'pattern', shift_type: type('F', 'Frühschicht') },
      { user_id: 7, date_key: '2026-10-07', source: 'pattern', shift_type: type('N', 'n') },
    ];
    // Die Schichteinheit (shared.js) traegt das Kuerzel nur, wo es etwas sagt.
    const { shiftUnitHtml } = await import('../public/pages/schedule/shared.ts');
    const [h24, hour1, early, same] = st.entries.map((/** @type {any} */ entry) => shiftUnitHtml(entry.shift_type, { variant: 'pill' }));
    assert.doesNotMatch(h24, /schedule-shift__code/, 'die 24-Stunden-Schicht nennt ihre 24 einmal');
    assert.match(h24, /schedule-shift__name">24-Stunden-Schicht</);
    assert.doesNotMatch(hour1, /schedule-shift__code/, 'die erste Stunde ebenso');
    assert.match(early, /schedule-shift__code">F<[\s\S]*schedule-shift__name">Frühschicht</, 'ein Buchstabe vor einem Wort sagt weiter etwas');
    assert.doesNotMatch(same, /schedule-shift__code/, 'ein Kuerzel gleich dem Namen faellt weg');
  } finally {
    Object.assign(st, before);
    __test.setOwnerContext({});
  }
  // Kalender, Heute-Blatt und Kacheln misst der naechste Fall am gezeichneten Ergebnis.
  assert.doesNotMatch(/** @type {any} */ (scheduleSource)(), /short_code\}? ?(?:\+ ' · ' \+|· \$\{)/, 'Schichtplan: das Etikett kommt aus shiftTypeLabel()');
});

test('R22 D5: Kalender-Detail, Heute-Blatt, Tageszeile, Schichtplan- und Familien-Kachel doppeln das Kuerzel nicht', async () => {
  const { openScheduleEntryDetailModal } = await import('../public/pages/calendar/overlays.ts');
  const { TODAY_SHEET_SOURCES } = await import('../public/utils/today-sheet.ts');
  const { buildTodayTimeline } = await import('../public/pages/dashboard/today/timeline.ts');
  const { renderScheduleWidget } = await import('../public/pages/dashboard/tiles/schedule.ts');
  const { renderFamilyWidget } = await import('../public/pages/dashboard/tiles/family.ts');
  const { markupOf } = await import('./lit-markup.js');
  const g = /** @type {any} */ (globalThis);
  const saved = g.__openModal;
  const shifts = TODAY_SHEET_SOURCES.find((source) => source.id === 'shifts');
  try {
    for (const [short_code, name, label] of [['24', '24-Stunden-Schicht', '24-Stunden-Schicht'], ['1', '1. Stunde', '1. Stunde'], ['F', 'Dienst', 'F · Dienst']]) {
      const shift_type = { id: 4, short_code, name, color: '#0891b2', start_time: '06:00', end_time: '14:00', fields: [] };
      const entry = /** @type {any} */ ({ user_id: 1, date_key: '2026-10-14', source: 'extra', extra_id: 1, shift_type });
      const viewer = /** @type {any} */ ({ id: 1, display_name: 'Ada' });
      let detail = '';
      g.__openModal = (/** @type {{ content: string }} */ opts) => { detail = opts.content; };
      openScheduleEntryDetailModal(entry);
      assert.equal(/u-card-title u-compact">([^<]*)</.exec(detail)?.[1], label, 'Kalender-Detail');
      const [row] = shifts?.collect(/** @type {any} */ ({ myShiftsToday: [entry] }), /** @type {any} */ ({ viewer })) ?? [];
      // The overview names the shift alone: "F \u00b7 Dienst" cut the name off in its narrow row and bar.
      assert.equal(row?.title, name, 'Heute-Blatt');
      const timeline = buildTodayTimeline(/** @type {any} */ ({ myShiftsToday: [entry] }), { now: new Date(2026, 9, 14, 12), includeShifts: true, viewer });
      assert.deepEqual([...new Set([...JSON.stringify(timeline).matchAll(/"title":"([^"]*)"/g)].map((m) => m[1]))], [name], 'Tageszeile, auch ihre Blattzeile');
      const tile = parseHtml(markupOf(renderScheduleWidget({ hasTypes: true, entries: [entry], people: [viewer] }, [viewer], '2x2', { hour: 5, minute: 0 })));
      // Die Kachel nennt Uhrzeit und Namen ("ab 06:00 Dienst"), kein Kuerzel davor.
      const shiftLine = select(tile, '.schedule-widget-row__shift')[0]?.textContent ?? '';
      assert.ok(shiftLine.includes(name), `Schichtplan-Kachel: ${shiftLine}`);
      assert.ok(!shiftLine.includes(`${short_code} · ${short_code}`), 'Schichtplan-Kachel ohne doppeltes Kuerzel');
      const family = parseHtml(markupOf(renderFamilyWidget([viewer], /** @type {any} */ ({ schedule: { entries: [entry] } }))));
      assert.equal(select(family, '.family-member__status')[0]?.textContent.trim(), label, 'Familien-Kachel');
    }
  } finally {
    g.__openModal = saved;
  }
});

test('the calendar titles a school day with its name, a single shift with the general title', async () => {
  const { openScheduleEntryDetailModal } = await import('../public/pages/calendar/overlays.ts');
  const g = /** @type {any} */ (globalThis);
  const saved = g.__openModal;
  const titles = /** @type {string[]} */ ([]);
  g.__openModal = (/** @type {{ title: string }} */ opts) => { titles.push(opts.title); };
  try {
    const entry = { user_id: 1, date_key: '2026-10-14', source: 'extra', extra_id: 1, field_values: {}, shift_type: { id: 4, name: 'Schule', start_time: '08:00', end_time: '13:00', fields: [] } };
    openScheduleEntryDetailModal(/** @type {any} */ (entry));
    openScheduleEntryDetailModal(/** @type {any} */ ({ ...entry, source: 'plan', lessons: [entry] }));
    assert.deepEqual(titles, ['schedule.entryDetailTitle', 'Schule']);
  } finally {
    g.__openModal = saved;
  }
});

// R24, Critique G1-Schichtplan-P3-2: die Schichtartengruppe traegt ihr Label
// als Gruppenlabel, keine zweite Abschnittsstufe.
test('R24 G1-Schichtplan-P3-2: das Gruppenlabel der Schichtarten ist klein', async () => {
  const { eachRule } = await import('./css-rules.js');
  const typo = [...eachRule(readFileSync(new URL('../public/styles/typography.css', import.meta.url), 'utf8'))];
  const group = typo.find((r) => r.selector.split(',').map((x) => x.trim()).includes('.schedule-type-group__title'));
  assert.match(group?.body ?? '', /font-size:\s*var\(--text-xs\)/, '„Mit Uhrzeit" ist ein Gruppenlabel, keine zweite Abschnittsstufe');
  assert.doesNotMatch(/** @type {any} */ (scheduleSource)(), /schedule-type-group__title u-meta/);
});


// R23 S10 (Critique G1 P3, D14): der FAB nennt den Plan, nicht "Eintrag", und
// steht auch auf der Uebersicht; freie Tage sind kein Balken unter den Schichten.
test('FAB nennt den Eintrag (Monat, Woche) und fehlt nur in der Auswertung; freie Tage stehen in der Notiz', async () => {
  for (const view of ['day', 'week', 'month']) {
    await withViews({ path: `/schedule/${view}` }, (page) => {
      const fab = page.container.querySelector('#schedule-fab');
      assert.equal(fab.hidden, false, view);
      assert.equal(fab.getAttribute('aria-label'), 'schedule.addEntry', view);
      assert.doesNotMatch(fab.outerHTML, /schedulePlan|addPlan/);
    });
  }
  await withViews({ path: '/schedule/statistics' }, (page) => assert.equal(page.container.querySelector('#schedule-fab').hidden, true, 'the statistics page has none'));
  assert.match(scheduleSource('shell'), /dockLabel: intent === 'setup' \? t\('newLabel\.scheduleShiftType'\) : t\('newLabel\.scheduleEntry'\)/, 'das angedockte Wort ist "Eintrag"');
  const stats = scheduleSource('statistics');
  assert.match(stats, /fabIntent: \(\) => null,/);
  assert.doesNotMatch(stats, /countItems\.push/, 'kein Balken fuer freie Tage');
  assert.match(stats, /t\('schedule\.freeDaysCount', \{ count: counts\.freeDays \}\)/);
});

// R24 S12 (Dialogregel D4, PENDING primary-disabled): "Extra" ohne einen
// einzigen Schichttyp sperrte den Primaerknopf - grau, ohne zu sagen, was
// fehlt. Jetzt bleibt er bedienbar, und das Absenden macht den Hinweis an der
// Stelle der Typ-Auswahl zur Meldung (role=alert, Fokus) und sendet nichts.
test('R24 S12: Extra ohne Schichttyp meldet sich beim Absenden am Hinweis, statt den Knopf zu sperren', async () => {
  const { __test } = await import('../public/pages/schedule/index.ts');
  const src = /** @type {any} */ (scheduleSource)();
  assert.doesNotMatch(src, /saveButton\.disabled\s*=/, 'kein gesperrter Speichern-Knopf');
  assert.match(src, /if \(reportFieldErrors\(constraintErrors\(form\)\)\) return;\s*if \(reportMissingShiftTypes\(form\)\) return;/,
    'saveCreatedSchedule fragt vor dem Senden');
  const typesBefore = __test.scheduleState().types;
  const /** @type {Record<string, any>} */ attrs = {};
  const classes = new Set();
  let focused = false;
  const hint = {
    classList: { add: (/** @type {any} */ c) => classes.add(c) },
    setAttribute: (/** @type {any} */ k, /** @type {any} */ v) => { attrs[k] = v; },
    focus: () => { focused = true; },
  };
  const form = {
    dataset: { form: 'extra-create' },
    querySelector: (/** @type {any} */ sel) => (sel === '.schedule-no-types-hint' ? hint : null),
  };
  try {
    __test.scheduleState().types = [];
    assert.equal(__test.reportMissingShiftTypes(form), true, 'nichts senden');
    assert.ok(classes.has('form-hint--danger') && /** @type {any} */ (attrs).role === 'alert' && focused, 'der Hinweis wird zur Meldung und nimmt den Fokus');
    assert.equal(__test.reportMissingShiftTypes({ ...form, dataset: { form: 'extra-edit-range' } }), false, 'das Bearbeiten hat seinen Typ schon');
    __test.scheduleState().types = [{ id: 1 }];
    assert.equal(__test.reportMissingShiftTypes(form), false, 'mit Schichttyp gilt die Auswahl');
  } finally {
    __test.scheduleState().types = typesBefore;
  }
});

// The body of one view action: from `'name': async` to the closing of its entry.
function actionBody(/** @type {any} */ name) {
  const src = /** @type {any} */ (scheduleSource)();
  const start = src.indexOf(`'${name}': async`);
  assert.ok(start > -1, `the view action ${name} exists`);
  return src.slice(start, src.indexOf('\n  },\n', start));
}

// Die geteilten Bausteine (pages/schedule/shared.js) - die Schichteinheit,
// der Tageskopf und die Zaehlung. 24-h-Dienste (Beginn = Ende) zaehlen 24 h und
// sind KEINE Nachtschicht.
test('tally(): hours, shifts, nights, weekends and per type - a 24-hour duty counts 24 h and is no night shift', async () => {
  const { tally, isFullDayShift, isNightShift, shiftMinutes } = await import('../public/pages/schedule/shared.ts');
  const early = { id: 1, name: 'Early', start_time: '06:00', end_time: '14:00' };
  const night = { id: 2, name: 'Night', start_time: '22:00', end_time: '06:00' };
  const duty = { id: 3, name: 'Duty', start_time: '08:00', end_time: '08:00' };
  const sick = { id: 4, name: 'Sick', start_time: null, end_time: null };
  assert.equal(shiftMinutes(duty), 1440, 'start = end is the full 1440 minutes');
  assert.ok(isFullDayShift(duty) && !isNightShift(duty), 'a 24-hour duty is not a night shift');
  assert.ok(isNightShift(night) && !isFullDayShift(night));
  // Edges: a late shift ending AT midnight is no night shift; one ending after it is.
  const late = { id: 5, name: 'Late', start_time: '14:00', end_time: '00:00' };
  assert.ok(!isNightShift(late), '14:00-00:00 does not go past midnight');
  assert.ok(isNightShift({ ...late, end_time: '00:30' }), '14:00-00:30 does');
  assert.ok(!isNightShift({ ...duty, start_time: '00:00', end_time: '00:00' }), 'a 00:00-00:00 duty is a 24-hour duty, not a night');
  assert.equal(tally([{ date_key: '2026-10-26', shift_type: late }]).nights, 0);
  assert.ok(!isFullDayShift(sick) && !isNightShift(sick) && !isNightShift(null));
  const empty = tally([]);
  assert.deepEqual({ ...empty, perType: empty.perType.length }, { minutes: 0, hours: 0, shifts: 0, nights: 0, full24: 0, weekends: 0, otherDays: 0, freeDays: 0, perType: 0 });
  // 2026-10-24 is a Saturday, 2026-10-25 a Sunday, 2026-10-26 a Monday.
  const result = tally([
    { date_key: '2026-10-24', shift_type: early },
    { date_key: '2026-10-25', shift_type: duty },
    { date_key: '2026-10-26', shift_type: night },
    { date_key: '2026-10-27', shift_type: night },
    { date_key: '2026-10-28', shift_type: sick },
    { date_key: '2026-10-29', shift_type: null },
  ]);
  assert.equal(result.shifts, 4, 'timed shifts only; the sick day and the free day are no shift');
  assert.equal(result.nights, 2, 'the 24-hour duty is not among them');
  assert.equal(result.full24, 1);
  assert.equal(result.minutes, 8 * 60 + 24 * 60 + 2 * 8 * 60);
  assert.equal(result.hours, 48);
  assert.equal(result.weekends, 2, 'Saturday early + Sunday duty');
  assert.equal(result.otherDays, 1);
  assert.equal(result.freeDays, 1, 'the entry without a shift type is a free day');
  assert.deepEqual(result.perType.map((row) => [row.type.name, row.count, row.hours]), [['Night', 2, 16], ['Duty', 1, 24], ['Early', 1, 8], ['Sick', 1, 0]], 'most frequent first, then by name');
});

test('shiftUnitHtml(): one unit in four variants, escaped, free and plan states, 24 h in dense cells', async () => {
  const { shiftUnitHtml, shiftCode } = await import('../public/pages/schedule/shared.ts');
  const type = { id: 1, name: 'Early <b>', short_code: 'E', color: '#0891B2', start_time: '06:00', end_time: '14:00' };
  const block = shiftUnitHtml(type, { variant: 'block' });
  assert.match(block, /schedule-shift--block/);
  assert.match(block, /--shift-color:#0891B2/);
  assert.match(block, /schedule-shift__time">6\u201314</, 'the dense time, no suffix');
  assert.doesNotMatch(block, /<b>/, 'the name is escaped');
  assert.match(shiftUnitHtml(type, { variant: 'tile' }), /schedule-shift__code">E<\/span><span class="sr-only">Early &lt;b&gt;/, 'a tile shows the code and names the shift for screen readers');
  assert.match(shiftUnitHtml(type, { variant: 'pill' }), /schedule-shift__code">E<\/span><span class="schedule-shift__name">/);
  const bar = shiftUnitHtml(type, { variant: 'bar', plan: true });
  assert.match(bar, /schedule-shift--bar schedule-shift--plan/, 'derived from the rotation: receded variant');
  assert.match(bar, /schedule-shift__time">calendar\.dayRangeLabel\{&quot;from&quot;:&quot;06:00&quot;,&quot;to&quot;:&quot;14:00&quot;\}</, 'the full span through shiftTimeText (the loader stub echoes the key)');
  assert.match(shiftUnitHtml({ ...type, start_time: '08:00', end_time: '08:00' }, { variant: 'block' }), /schedule-shift__time">schedule\.hoursValue\{&quot;value&quot;:&quot;24&quot;\}</, 'a 24-hour duty says 24 h (the loader stub echoes the key)');
  assert.match(shiftUnitHtml({ ...type, start_time: null, end_time: null }, { variant: 'bar' }), /schedule-shift--allday/);
  assert.match(shiftUnitHtml(null, { variant: 'tile' }), /schedule-shift--free/);
  assert.match(shiftUnitHtml(type, { variant: 'bar', free: true }), /schedule-shift--free/, 'free wins over a type');
  assert.match(shiftUnitHtml(type, { variant: 'nonsense' }), /schedule-shift--bar/, 'an unknown variant falls back to the bar');
  assert.equal(shiftCode({ name: 'night' }), 'N');
  assert.doesNotMatch(shiftUnitHtml(type, { variant: 'bar' }), /opacity/);
});

test('dayHeadHtml(): weekday and numeral, today wears the accent circle', async () => {
  const { dayHeadHtml } = await import('../public/pages/schedule/shared.ts');
  const today = dayHeadHtml('2026-10-24', { today: '2026-10-24' });
  assert.match(today, /week-view__day-num week-view__day-num--today">24</);
  assert.match(today, /aria-current="date"/);
  assert.doesNotMatch(dayHeadHtml('2026-10-25', { today: '2026-10-24' }), /--today/);
});

test('the shared shift unit styles follow the calendar event-block recipe, with tokens only', async () => {
  const css = readScheduleCss();
  const block = css.slice(css.indexOf('.schedule-shift {'), css.indexOf('}', css.indexOf('.schedule-shift {')));
  assert.match(block, /border-inline-start:\s*var\(--cal-event-edge\) solid var\(--shift-color\)/);
  assert.match(block, /background:\s*color-mix\(in srgb, var\(--shift-color\) var\(--tint-surface\), var\(--color-surface-work\)\)/);
  assert.match(block, /color:\s*color-mix\(in srgb, var\(--shift-color\) 35%, var\(--color-text-primary\)\)/);
  const plan = css.slice(css.indexOf('.schedule-shift--plan {'), css.indexOf('}', css.indexOf('.schedule-shift--plan {')));
  assert.match(plan, /border-inline-start-style:\s*dashed/);
  const { eachRule } = await import('./css-rules.js');
  const unitRules = [...eachRule(css)].filter((r) => /^\.schedule-shift/.test(r.selector.trim()));
  assert.ok(unitRules.length >= 8, 'the shift unit rules were found');
  assert.ok(!unitRules.some((r) => /opacity/.test(r.body)), 'DESIGN canon: no state via opacity - a receded unit is a variant (--plan), never a fade');
});

test('shiftUnitHtml(): bar and pill drop a short code that only repeats the name (shift-label.js rule); tile and block keep it', async () => {
  const { shiftUnitHtml } = await import('../public/pages/schedule/shared.ts');
  const doubled = { id: 1, name: '24-Stunden-Schicht', short_code: '24', color: '#D97706', start_time: '10:00', end_time: '10:00' };
  assert.doesNotMatch(shiftUnitHtml(doubled, { variant: 'bar' }), /schedule-shift__code/);
  assert.doesNotMatch(shiftUnitHtml(doubled, { variant: 'pill' }), /schedule-shift__code/);
  assert.match(shiftUnitHtml(doubled, { variant: 'tile' }), /schedule-shift__code">24</);
  assert.match(shiftUnitHtml(doubled, { variant: 'block' }), /schedule-shift__code">24</);
  assert.match(shiftUnitHtml({ ...doubled, name: 'Frueh', short_code: 'F' }, { variant: 'bar' }), /schedule-shift__code">F</, 'a code that says something stays');
});

test('the shell holds no tab-specific code: tabs are descriptors, action names never overlap, no tab is hidden or loaded without a shift type', async () => {
  const { __test } = await import('../public/pages/schedule/index.ts');
  const views = Object.values(__test.VIEWS);
  assert.deepEqual(views.map((view) => view.id), ['statistics', 'setup', 'plans', 'plan', 'subjects']);
  const shell = scheduleSource('shell');
  const viewActions = shell.slice(shell.indexOf('const VIEW_ACTIONS'), shell.indexOf('const READ_SAFE_ACTIONS'));
  const shellActions = [...viewActions.matchAll(/^  '([\w-]+)':/gm)].map((m) => m[1]);
  assert.ok(shellActions.includes('sv-open'), 'the shell still owns the actions of Day, Week and Month');
  const seen = new Map();
  for (const view of views) {
    assert.equal(typeof view.render, 'function', `${view.id} renders its panel`);
    assert.equal(typeof view.fabIntent, 'function', `${view.id} says what its FAB creates`);
    for (const name of Object.keys(view.actions)) {
      assert.ok(!seen.has(name), `action "${name}" of ${view.id} is also defined by ${seen.get(name)}`);
      assert.ok(!shellActions.includes(name), `action "${name}" of ${view.id} shadows a shell action`);
      seen.set(name, view.id);
    }
    for (const name of view.readSafeActions) assert.ok(name in view.actions, `${view.id}: read-safe "${name}" has a handler`);
  }
  // Without a shift type every view but Setup and the plan pages (lessons need none) shows the empty state and loads nothing.
  assert.match(shell, /NO_TYPES_NEEDED = new Set\(\['setup', 'plans', 'plan', 'subjects'\]\)/);
  assert.match(shell, /const needsShiftTypes = \(view\) => planningNeedsShiftTypes\(\) && !NO_TYPES_NEEDED\.has\(view\);/);
  assert.match(shell, /if \(needsShiftTypes\(view\) \|\| !page\?\.activate\) \{ paint\(\); return; \}/, 'no data load without a shift type');
  assert.match(shell, /if \(needsShiftTypes\(activeView\)\) \{ renderPage\(\); return; \}/, 'the views neither');
  const renderPage = shell.slice(shell.indexOf('function renderPage()'), shell.indexOf('function watchWidth()'));
  assert.match(renderPage, /needsShiftTypes\(activeView\) \? `<section class="schedule-library schedule-library--empty">\$\{emptyPlanningNeedsTypesState\(\)\}/);
  assert.doesNotMatch(renderPage, /activeView === '(statistics|setup)'/, 'no per-page branch in renderPage');
  const { emptyPlanningNeedsTypesState } = await import('../public/pages/schedule/shared.ts');
  assert.match(emptyPlanningNeedsTypesState(), /data-action="go-to-shift-types"/, 'the empty state leads to Setup');
  assert.equal(__test.scheduleFabIntent('statistics').view, 'setup', 'with no shift type the statistics FAB stays visible and creates one, like the views');
});

// ---- Upstream-Faelle, die auch fuer diese Oberflaeche gelten ----

test('extraGroups() merges consecutive identical days but never same-day duplicates, offset or field-value changes', async () => {
  const __test = await import('../public/pages/schedule/day-sheet.ts');
  const row = (/** @type {any} */ id, /** @type {any} */ dateKey, patch = {}) => ({ id, user_id: 7, date_key: dateKey, shift_type_id: 3, note: 'Bereitschaft', reminder_offset_minutes: 60, field_values: { 1: 'R101' }, ...patch });

  const consecutive = __test.extraGroups([row(1, '2027-03-01'), row(2, '2027-03-02'), row(3, '2027-03-03')]);
  assert.equal(consecutive.length, 1);
  assert.deepEqual({ from: consecutive[0].from, to: consecutive[0].to, ids: consecutive[0].ids }, { from: '2027-03-01', to: '2027-03-03', ids: [1, 2, 3] });

  const sameDayTwice = __test.extraGroups([row(1, '2027-03-01'), row(2, '2027-03-01')]);
  assert.equal(sameDayTwice.length, 2, 'two extras on one day are two rows (split shift), never one range');

  const offsetChange = __test.extraGroups([row(1, '2027-03-01'), row(2, '2027-03-02', { reminder_offset_minutes: 15 })]);
  assert.equal(offsetChange.length, 2, 'a differing per-extra reminder offset splits the series');

  const fieldChange = __test.extraGroups([row(1, '2027-03-01'), row(2, '2027-03-02', { field_values: { 1: 'R202' } })]);
  assert.equal(fieldChange.length, 2, 'differing field_values split the series');

  const gap = __test.extraGroups([row(1, '2027-03-01'), row(2, '2027-03-03')]);
  assert.equal(gap.length, 2, 'a one-day gap splits the series');
});

test('sameFieldValues() compares by key and value, not by object identity or key order', async () => {
  const __test = await import('../public/pages/schedule/day-sheet.ts');
  assert.equal(__test.sameFieldValues(undefined, undefined), true, 'two absent field_values are equal');
  assert.equal(__test.sameFieldValues({}, {}), true);
  assert.equal(__test.sameFieldValues({ 1: 'a', 2: 'b' }, { 2: 'b', 1: 'a' }), true, 'key order does not matter');
  assert.equal(__test.sameFieldValues({ 1: 'a' }, { 1: 'b' }), false, 'same key, different value');
  assert.equal(__test.sameFieldValues({ 1: 'a' }, { 1: 'a', 2: 'b' }), false, 'a superset is not equal');
  assert.equal(__test.sameFieldValues({}, undefined), true, 'an empty object and an absent value are both "nothing set"');
});

test('action(): a handler that finished ends there, a confirmed delete runs the shared tail, a declined one writes nothing', async () => {
  const { __test } = await import('../public/pages/schedule/index.ts');
  const { installMiniDom } = await import('./mini-dom.js');
  const deinstalliere = installMiniDom();
  const g = /** @type {any} */ (globalThis);
  const saved = {
    window: g.window, api: g.__apiStub, confirm: g.__confirmModal, refocus: g.__refocusAfterRender,
  };
  /** @type {Array<[string, string]>} */
  const toasts = [];
  /** @type {string[]} */
  const geschrieben = [];
  let gedruckt = 0;
  let zurueck = 0;
  g.window = {
    ...(saved.window ?? {}), location: { pathname: '/schedule', search: '', hash: '' },
    yuvomi: { showToast: (/** @type {string} */ text, /** @type {string} */ kind) => toasts.push([text, kind]) },
    print: () => { gedruckt += 1; },
  };
  const schreibe = (/** @type {string} */ verb) => async (/** @type {string} */ path) => { geschrieben.push(`${verb} ${path}`); return { data: {} }; };
  g.__apiStub = { get: async () => ({ data: [] }), post: schreibe('POST'), put: schreibe('PUT'), delete: schreibe('DELETE') };
  g.__refocusAfterRender = () => { zurueck += 1; };
  // Gezeichnet wird mit lit-html: der Inhaltsbereich gehoert dessen Dokument.
  const inhalt = litDocument.createElement('div');
  __test.setRootForTest({
    isConnected: true, querySelector: (/** @type {string} */ selector) => (selector === '.schedule-body' ? inhalt : null),
    querySelectorAll: () => [], addEventListener() {},
  });
  const knopf = (/** @type {Record<string, string>} */ dataset) => /** @type {any} */ ({ dataset, closest: () => null });
  const lauf = async (/** @type {Record<string, string>} */ dataset, /** @type {boolean} */ antwort) => {
    __test.setOwnerContext({
      users: [{ id: 7, display_name: 'Ada' }], me: 7, mayManageOthers: true,
      patterns: [{ id: 5, user_id: 7, name: 'Woche', is_active: 1, cycle_length: 7, valid_from: null, valid_until: null }],
    });
    toasts.length = 0; geschrieben.length = 0; zurueck = 0;
    g.__confirmModal = async () => antwort;
    await __test.action(knopf(dataset));
    return { toasts: [...toasts], geschrieben: [...geschrieben], zurueck };
  };
  try {
    const nein = await lauf({ action: 'delete-shift', id: '5' }, false);
    assert.deepEqual(nein, { toasts: [], geschrieben: [], zurueck: 0 }, 'ein abgelehntes Loeschen schreibt nichts, quittiert nichts und holt keinen Fokus');

    const ja = await lauf({ action: 'delete-shift', id: '5' }, true);
    assert.deepEqual(ja.geschrieben, ['DELETE /schedule/shift-types/5'], 'erst nach dem Ja wird geloescht');
    assert.deepEqual(ja.toasts, [['schedule.deleted', 'success']], 'der Abschluss quittiert das Loeschen');
    assert.equal(ja.zurueck, 1, 'nach der Rueckfrage zieht der Abschluss den Fokus nach (#1083)');

    const druck = await lauf({ action: 'print-statistics' }, true);
    assert.equal(gedruckt, 1, 'der Handler druckt');
    assert.deepEqual(druck, { toasts: [], geschrieben: [], zurueck: 0 }, 'ein fertiger Handler laeuft nicht in den Abschluss (kein "Gespeichert.")');

    // Lehnt der Server das Loeschen ab, meldet reportScheduleError() den Fehler: ein
    // Fehler-Toast, keine Quittung (die Aktionen der Seite kennen keinen zweiten Weg).
    g.__apiStub = { ...g.__apiStub, delete: async () => { throw Object.assign(new Error('nope'), { status: 500 }); } };
    const abgelehnt = await lauf({ action: 'delete-shift', id: '5' }, true);
    assert.deepEqual(abgelehnt.toasts.map(([, kind]) => kind), ['danger'], `eine Ablehnung meldet genau einen Fehler (${JSON.stringify(abgelehnt.toasts)})`);
  } finally {
    deinstalliere();
    __test.setRootForTest(undefined);
    __test.setOwnerContext({});
    g.window = saved.window;
    g.__apiStub = saved.api;
    g.__confirmModal = saved.confirm;
    g.__refocusAfterRender = saved.refocus;
  }
});

test('the router registers one exact route per schedule tab (S-10)', async () => {
  // Die Shell mit ihren eigenen Bausteinen statt der Stubs, die der Loader den Seiten gibt.
  await import('./drawn-app.js');
  const { allRoutes } = await import('../public/shell/router/routes.ts');
  const { topLevelSection } = await import('../public/shell/router/branding.ts');
  const { SCHEDULE_ROUTES } = await import('../public/utils/schedule-tabs.ts');
  const own = allRoutes().filter((route) => route.path.startsWith('/schedule'));
  assert.deepEqual(own.map((route) => route.path).sort(), [...SCHEDULE_ROUTES].sort(), 'eine Route je Reiter, keine doppelt');
  for (const route of own) assert.deepEqual(route, { path: route.path, page: '/pages/schedule/index.ts', requiresAuth: true, module: 'schedule', titleKey: 'nav.schedule' });
  // Review of #1099, finding 13: one nav target for all tabs, but not for a
  // hypothetical '/schedules...' that is not one of ours.
  for (const path of SCHEDULE_ROUTES) assert.equal(topLevelSection(path), '/schedule', path);
  for (const path of ['/schedules', '/schedules/x', '/schedule-x']) assert.equal(topLevelSection(path), path);
});

test('the quick-start label names the action', () => {
  const de = JSON.parse(readFileSync(new URL('../public/locales/de.json', import.meta.url), 'utf8'));
  assert.equal(de.schedule.quickStartShiftTypes, 'Typische Schichtarten anlegen:');
});

test('der Router laesst den Stand stehen, den ein Reiterwechsel selbst gesetzt hat; Zurueck stellt den gemerkten her', async () => {
  const { createNavigateHarness } = await import('./router-navigate-harness.js');
  const routes = ['/schedule/overview', '/schedule/patterns'].map((path) => ({ path, requiresAuth: true, module: 'schedule' }));
  /** @param {string | boolean} handled @param {boolean} push */
  const after = async (handled, push) => {
    const main = { scrollTop: 77 };
    const { env, log, navigate } = createNavigateHarness({ user: ALICE, routes: /** @type {any} */ (routes), scrollPositionFor: () => 5 });
    Object.assign(env, { _renderedModule: { update: async () => handled }, _renderedModuleName: 'schedule' });
    env.document.getElementById = /** @type {any} */ ((/** @type {string} */ id) => (id === 'main-content' ? main : null));
    await navigate('/schedule/patterns', push);
    assert.deepEqual(log.rendered, [], 'Vorbedingung: die Seite tauscht selbst, der Router zeichnet nicht neu');
    return main.scrollTop;
  };
  assert.equal(await after('own-scroll', true), 77, 'der eigene Stand bleibt');
  assert.equal(await after(true, true), 5, 'ohne eigenen Stand setzt ihn der Router');
  assert.equal(await after('own-scroll', false), 5, 'Zurueck stellt weiter her');
});

test('a field only the types of switched-off plans carry stands in a closed group at the end', async () => {
  const { __test } = await import('../public/pages/schedule/index.ts');
  const { state } = await import('../public/pages/schedule/shared.ts');
  const saved = { types: state.types, patterns: state.patterns, overrides: state.overrides, extras: state.extras, customFields: state.customFields };
  try {
    Object.assign(state, {
      types: [
        { id: 3, name: '1st period', fields: [{ id: 11, name: 'Subject' }, { id: 12, name: 'Station' }] },
        { id: 4, name: 'Early', fields: [{ id: 12, name: 'Station' }] },
      ],
      patterns: [{ id: 1, user_id: 1, cycle_length: 7, is_active: 0, days: [{ position: 0, shift_type_id: 3 }] }],
      overrides: [], extras: [],
      customFields: [{ id: 11, name: 'Subject', created_by: 1 }, { id: 12, name: 'Station', created_by: 1 }],
    });
    const [current, closed] = __test.customFieldsSection().split('<details');
    assert.match(current, />Station</);
    assert.doesNotMatch(current, />Subject</);
    assert.match(closed, /data-fold="retired-fields"[\s\S]*schedule\.setup\.retiredTypes[\s\S]*>Subject</);
    assert.doesNotMatch(closed, />Station</);
  } finally {
    Object.assign(state, saved);
  }
});
