process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret';
process.env.DB_PATH = ':memory:';

import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import express from 'express';
import { get } from '../server/db.js';
import scheduleRouter, { isStillReferenced, validateFieldValues, fieldValuesFor } from '../server/routes/schedule.js';
import { cyclePosition, resolveEntries } from '../server/services/schedule.js';
import { parseHtml, select } from './fake-dom.js';
import { litDocument, nodesMarkup } from './lit-markup.js';
import { readFileSync } from './read-source.js';
// Fuer die Verhaltenstests von overrideGroups()/rangeDifference() unten - laedt
// public/pages/schedule.js als echtes Modul statt nur seinen Quelltext zu lesen.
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
  req.session = /** @type {{ cookieSession?: { userId: number; role: string } }} */ (actor).cookieSession ?? { userId: actor.id, role: actor.role };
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

async function call(method, path, { as = ALICE, body } = /** @type {{ as?: typeof ALICE, body?: unknown }} */ ({})) {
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

/* #1782: die Feld-Auswahl im Schichtart-Dialog hatte keinen Namen - kein Label,
 * kein aria-label, kein aria-labelledby. Ein Screenreader sagte
 * "Kombinationsfeld" und den Namen des ersten Feldes. Gelesen wird das Markup,
 * das die echte shiftTypeFieldsEditor() schreibt, in beiden Zustaenden der
 * Auswahl. */
test('#1782: die Feld-Auswahl im Schichtart-Dialog traegt einen zugaenglichen Namen', async () => {
  const { scheduleDoor: __test } = await import('./schedule-door.js');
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
 * editorAction() an einem Formular aus Attrappen, die genau die DOM-Flaeche
 * tragen, die sie anfasst; die Auswahl schreibt ihr Markup mit. */
test('#1775: ein entferntes eigenes Feld kehrt in die Auswahl des Schichtart-Dialogs zurueck', async () => {
  const { scheduleDoor: __test } = await import('./schedule-door.js');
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
    // Die Seite zeichnet mit lit-html (draw): die Attrappen gehoeren dessen
    // Dokument und lesen, was ein Fragment an ihnen ablegt.
    const picker = {
      html: '', value: '', ownerDocument: litDocument,
      replaceChildren(/** @type {unknown[]} */ ...nodes) {
        this.html = nodesMarkup(nodes);
        const options = [...this.html.matchAll(/<option value="(\d+)"( selected(?:="")?)?>/g)];
        this.value = (options.find((m) => m[2]) ?? options[0])?.[1] ?? '';
      },
      closest: (sel) => (sel === '[data-field-add]' ? wrapper : null),
    };
    const rows = [];
    const container = {
      inserted: /** @type {string[]} */ ([]),
      get children() { return rows.length ? rows : this.inserted.filter((html) => html.includes('u-meta')); },
      get lastElementChild() { return rows.at(-1) ?? null; },
      querySelector: () => null,
      ownerDocument: litDocument,
      append(/** @type {unknown[]} */ ...nodes) {
        const html = nodesMarkup(nodes);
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
    __test.editorAction(removeButton(rows[1]));
    assert.deepEqual(rows.map((r) => r.dataset.customFieldId), ['11', '13']);
    assert.equal(picker.html, '<option value="12">Fahrzeug</option>', 'das entfernte Feld ist zurueck in der Auswahl');
    assert.equal(wrapper.hidden, false, 'und die Auswahl ist sichtbar - vorher gab es sie gar nicht');

    // Noch eines: die Auswahl folgt der Reihenfolge der Feldliste.
    __test.editorAction(removeButton(rows[0]));
    assert.match(picker.html, /^<option value="11"[^>]*>Station<\/option><option value="12"[^>]*>Fahrzeug<\/option>$/);
    assert.equal(picker.value, '12', 'die getroffene Wahl bleibt stehen');

    // Wieder anhaengen: Zeile da, Feld aus der Auswahl.
    __test.editorAction(addButton);
    assert.deepEqual(rows.map((r) => r.dataset.customFieldId), ['13', '12']);
    assert.equal(rows.at(-1).overlay, true,
      'das wieder angehaengte Feld bringt seinen Overlay-Haken mit (Review): sonst schriebe Speichern ihn weg');
    assert.equal(picker.html, '<option value="11">Station</option>');
    assert.equal(wrapper.hidden, false);

    // Das letzte: die Auswahl ist leer und verborgen, der Fokus geht auf die neue Zeile.
    __test.editorAction(addButton);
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

// Real behaviour instead of a name-in-source check (PR #930 review): a text
// guard stays green if overrideGroups() is renamed or gutted to return [].
// Both functions now take their input as a parameter (overrideGroups(overrides),
// already pure for rangeDifference), so a test can hand them real days and
// check the actual grouping/diff instead of asserting on the identifier.
test('overrideGroups() merges consecutive same-series days and splits on a gap or a change', async () => {
  const { scheduleDoor: __test } = await import('./schedule-door.js');
  const row = (id, date_key, overrides = {}) => ({ id, user_id: 1, date_key, shift_type_id: typeId, note: null, ...overrides });

  // Drei aufeinanderfolgende Tage derselben Person/Schicht -> eine Gruppe.
  const consecutive = __test.overrideGroups([row(1, '2027-03-01'), row(2, '2027-03-02'), row(3, '2027-03-03')]);
  assert.equal(consecutive.length, 1, 'three consecutive days of the same type must merge into one group');
  assert.deepEqual([consecutive[0].from, consecutive[0].to], ['2027-03-01', '2027-03-03']);
  assert.deepEqual(consecutive[0].ids, [1, 2, 3]);

  // Eine Luecke (04. fehlt) -> zwei Gruppen, nicht eine ueberspannende.
  const withGap = __test.overrideGroups([row(1, '2027-03-01'), row(2, '2027-03-02'), row(3, '2027-03-05')]);
  assert.equal(withGap.length, 2, 'a gap in the dates must split into two groups');
  assert.deepEqual([withGap[0].from, withGap[0].to], ['2027-03-01', '2027-03-02']);
  assert.deepEqual([withGap[1].from, withGap[1].to], ['2027-03-05', '2027-03-05']);

  // Ein Wechsel der Schichtart mitten in der Reihe splittet ebenso, obwohl die
  // Tage selbst luckenlos sind.
  const otherTypeId = typeId + 1;
  const typeChange = __test.overrideGroups([row(1, '2027-03-01'), row(2, '2027-03-02', { shift_type_id: otherTypeId })]);
  assert.equal(typeChange.length, 2, 'a different shift_type_id must not merge with its neighbour');

  // Migration 189: field_values carry the same "must match to merge" rule as
  // note already did - two consecutive days with different values are not
  // one range, even though shift type and note happen to be identical.
  const differentFieldValues = __test.overrideGroups([
    row(1, '2027-03-01', { field_values: { 7: 'Room 204' } }),
    row(2, '2027-03-02', { field_values: { 7: 'Room 99' } }),
  ]);
  assert.equal(differentFieldValues.length, 2, 'different field_values must not merge with its neighbour');

  const sameFieldValues = __test.overrideGroups([
    row(1, '2027-03-01', { field_values: { 7: 'Room 204' } }),
    row(2, '2027-03-02', { field_values: { 7: 'Room 204' } }),
  ]);
  assert.equal(sameFieldValues.length, 1, 'identical field_values must still merge');
  assert.deepEqual(sameFieldValues[0].field_values, { 7: 'Room 204' });
});

test('sameFieldValues() compares by key and value, not by object identity or key order', async () => {
  const { scheduleDoor: __test } = await import('./schedule-door.js');
  assert.equal(__test.sameFieldValues(undefined, undefined), true, 'two absent field_values are equal');
  assert.equal(__test.sameFieldValues({}, {}), true);
  assert.equal(__test.sameFieldValues({ 1: 'a', 2: 'b' }, { 2: 'b', 1: 'a' }), true, 'key order does not matter');
  assert.equal(__test.sameFieldValues({ 1: 'a' }, { 1: 'b' }), false, 'same key, different value');
  assert.equal(__test.sameFieldValues({ 1: 'a' }, { 1: 'a', 2: 'b' }), false, 'a superset is not equal');
  assert.equal(__test.sameFieldValues({}, undefined), true, 'an empty object and an absent value are both "nothing set"');
});

// Migration 189: overlayMeta() feeds the Today card's meta line - note plus
// every show_in_overlay field that actually has a value, a field attached but
// not flagged stays out even with a value, and a flagged field with no value
// stays out too (nothing to show).
test('overlayMeta() joins the note with show_in_overlay fields that have a value, and only those', async () => {
  const { scheduleDoor: __test } = await import('./schedule-door.js');
  const shift_type = { fields: [
    { id: 1, name: 'Room', show_in_overlay: true },
    { id: 2, name: 'Instructor', show_in_overlay: false },
    { id: 3, name: 'Notes', show_in_overlay: true },
  ] };
  assert.equal(__test.overlayMeta({ note: null, shift_type, field_values: { 1: 'Room 204', 2: 'Ms. Rivera' } }), 'Room: Room 204', 'the non-overlay field is excluded even with a value');
  assert.equal(__test.overlayMeta({ note: 'Bring textbook', shift_type, field_values: { 1: 'Room 204' } }), 'Bring textbook · Room: Room 204', 'note comes first');
  assert.equal(__test.overlayMeta({ note: null, shift_type, field_values: { 3: '' } }), '', 'an overlay field with no value contributes nothing');
  assert.equal(__test.overlayMeta({ note: null, shift_type: null, field_values: {} }), '', 'a free day (no shift type) has no fields to show');
});

// Overview tab: lane order tracks SELECTION order, never activity - the whole
// point of the side-by-side view is that "person 2's column" stays put day
// to day, so a person with more entries must not be promoted ahead of one
// selected before them.
test('buildOverviewLanes() keeps lane order fixed by selection, and always renders an empty lane', async () => {
  const { scheduleDoor: __test } = await import('./schedule-door.js');
  const entries = [
    { user_id: 2, date_key: '2026-09-07', shift_type_id: 10 },
    { user_id: 2, date_key: '2026-09-07', shift_type_id: 11 },
    { user_id: 2, date_key: '2026-09-07', shift_type_id: 12 },
  ];
  const result = __test.buildOverviewLanes(['2026-09-07'], [1, 2], entries);
  assert.equal(result.length, 1);
  assert.equal(result[0].lanes.length, 2, 'a lane exists for every selected person, even one with nothing');
  assert.equal(result[0].lanes[0].userId, 1, 'the first-selected person stays in lane 0');
  assert.deepEqual(result[0].lanes[0].entries, [], 'lane 0 is empty, not skipped');
  assert.equal(result[0].lanes[1].userId, 2);
  assert.equal(result[0].lanes[1].entries.length, 3, 'lane 1 carries all three of person 2\'s entries');
});

test('buildOverviewLanes() only matches entries on the same day and person', async () => {
  const { scheduleDoor: __test } = await import('./schedule-door.js');
  const entries = [
    { user_id: 1, date_key: '2026-09-07', shift_type_id: 10 },
    { user_id: 1, date_key: '2026-09-08', shift_type_id: 11 },
    { user_id: 2, date_key: '2026-09-07', shift_type_id: 12 },
  ];
  const result = __test.buildOverviewLanes(['2026-09-07', '2026-09-08'], [1], entries);
  assert.equal(result[0].lanes[0].entries.length, 1);
  assert.equal(result[0].lanes[0].entries[0].shift_type_id, 10);
  assert.equal(result[1].lanes[0].entries.length, 1);
  assert.equal(result[1].lanes[0].entries[0].shift_type_id, 11);
});

// Fix 2026-09-04: a night shift (22:00-06:00) only ever showed its
// before-midnight half - the after-midnight half vanished entirely once the
// start day was over. buildOverviewLanes() now injects a continuation entry
// onto the following day so the whole shift stays visible.
test('buildOverviewLanes() carries an overnight shift onto the next day as a continuation entry', async () => {
  const { scheduleDoor: __test } = await import('./schedule-door.js');
  const night = { user_id: 3, date_key: '2026-09-11', shift_type_id: 9, shift_type: { start_time: '22:00', end_time: '06:00' } };
  const result = __test.buildOverviewLanes(['2026-09-11', '2026-09-12'], [3], [night]);
  assert.equal(result[0].lanes[0].entries.length, 1, 'the real entry stays on its own start day');
  assert.equal(result[0].lanes[0].entries[0].__continuation, undefined);
  assert.equal(result[1].lanes[0].entries.length, 1, 'a continuation entry appears on the following day');
  assert.equal(result[1].lanes[0].entries[0].__continuation, true);
  assert.equal(result[1].lanes[0].entries[0].shift_type_id, 9, 'the continuation carries the same shift data');
});

test('buildOverviewLanes() does not carry a continuation past the visible days, and does not double it for a same-day-ending shift', async () => {
  const { scheduleDoor: __test } = await import('./schedule-door.js');
  const night = { user_id: 3, date_key: '2026-09-11', shift_type_id: 9, shift_type: { start_time: '22:00', end_time: '06:00' } };
  const dayShift = { user_id: 1, date_key: '2026-09-11', shift_type_id: 7, shift_type: { start_time: '06:00', end_time: '14:00' } };
  const result = __test.buildOverviewLanes(['2026-09-11'], [1, 3], [night, dayShift]);
  assert.equal(result[0].lanes[0].entries.length, 1, 'a plain day shift never gets a continuation');
  assert.equal(result[0].lanes[1].entries.length, 1, 'the overnight shift itself is unaffected when its next day is not even shown');
});

test('a continuation entry sorts to the very top of its lane, ahead of the day\'s own early entries', async () => {
  const { scheduleDoor: __test } = await import('./schedule-door.js');
  const night = { user_id: 3, date_key: '2026-09-11', shift_type_id: 9, shift_type: { start_time: '22:00', end_time: '06:00' }, label: 'night' };
  const earlyNextDay = { user_id: 3, date_key: '2026-09-12', shift_type_id: 1, shift_type: { start_time: '01:00', end_time: '02:00' }, label: 'oddly-early' };
  const result = __test.buildOverviewLanes(['2026-09-11', '2026-09-12'], [3], [night, earlyNextDay]);
  const labels = result[1].lanes[0].entries.map((e) => e.label);
  assert.deepEqual(labels, ['night', 'oddly-early'], 'the continuation (00:00) sorts before a 01:00 entry on the same day');
});

test('a "free day" marker on the day a continuation lands is dropped, not shown alongside it', async () => {
  const { scheduleDoor: __test } = await import('./schedule-door.js');
  const night = { user_id: 3, date_key: '2026-09-12', shift_type_id: 9, shift_type: { start_time: '22:00', end_time: '06:00' } };
  const freeMarker = { user_id: 3, date_key: '2026-09-13', shift_type: null, is_free: true };
  const result = __test.buildOverviewLanes(['2026-09-12', '2026-09-13'], [3], [night, freeMarker]);
  const sundayEntries = result[1].lanes[0].entries;
  assert.equal(sundayEntries.length, 1, 'only the continuation remains - the misleading "free" marker is dropped');
  assert.equal(sundayEntries[0].__continuation, true);
});

// Jede Spur wird chronologisch nach Beginn sortiert, unabhaengig von der
// Reihenfolge, in der GET /entries die Bloecke eines Tages liefert - sonst
// koennte "5. Stunde" vor "1. Stunde" in der Liste stehen.
test('buildOverviewLanes() sorts each lane chronologically by start time, regardless of input order', async () => {
  const { scheduleDoor: __test } = await import('./schedule-door.js');
  const entries = [
    { user_id: 1, date_key: '2026-09-07', shift_type: { start_time: '11:40', end_time: '12:25' }, label: 'late' },
    { user_id: 1, date_key: '2026-09-07', shift_type: { start_time: '08:00', end_time: '08:45' }, label: 'early' },
    { user_id: 1, date_key: '2026-09-07', shift_type: null, label: 'free-marker' },
  ];
  const result = __test.buildOverviewLanes(['2026-09-07'], [1], entries);
  const labels = result[0].lanes[0].entries.map((entry) => entry.label);
  assert.deepEqual(labels, ['free-marker', 'early', 'late'], 'untimed first, then ascending by start time');
});

// Review-Fund 2026-09-06 (#1022, dritte Runde): die alten vier Zeilen am
// Anfang von refreshOverview() waren nicht unabhaengig testbar - ein
// Regression, der `entriesFrom` versehentlich wieder auf `from` setzt, haette
// keinen Test zum Scheitern gebracht. overviewFetchRange() ist jetzt eine
// reine Funktion mit genau diesem Vertrag.
test('overviewFetchRange() fetches Schedule entries from one day before the visible week, holidays only from the visible week itself', async () => {
  const { scheduleDoor: __test } = await import('./schedule-door.js');
  assert.deepEqual(
    __test.overviewFetchRange('2026-09-10', 'monday'),
    { entriesFrom: '2026-09-06', from: '2026-09-07', to: '2026-09-13' },
    'entriesFrom must stay the day before from - reverting it to equal from silently drops an overnight continuation at the week boundary (#1022)',
  );
});

test('R22 D6: die Uebersicht baut Kopf, Achse und Jetzt-Linie aus dem geteilten Zeitraster', async () => {
  const { scheduleDoor: __test } = await import('./schedule-door.js');
  const { todayKey } = await import('../public/shared/date.ts');
  __test.setOwnerContext({ users: [{ id: 7, display_name: 'Ada Lovelace' }, { id: 8, display_name: 'Bo Lovelace' }], people: [{ id: 7, display_name: 'Ada Lovelace' }, { id: 8, display_name: 'Bo Lovelace' }], patterns: [{ id: 1 }], me: 7 });
  const st = __test.scheduleState();
  const before = { types: st.types };
  const priorSurname = globalThis.__sharedSurname;
  globalThis.__sharedSurname = (await import('../public/components/user-multi-select.ts')).sharedSurname;
  try {
    st.types = [{ id: 1, name: 'Frueh', short_code: 'F', color: '#0891b2', start_time: '06:00', end_time: '14:00', fields: [] }];
    __test.setOverviewForTest({ selectedIds: [7, 8], weekCursor: todayKey(), viewMode: 'week', entries: [], holidays: [], loading: false, error: false });
    const html = __test.renderOverview();
    assert.equal((html.match(/class="week-view__day-header/g) || []).length, 7, 'sieben Tageskoepfe in der Form des Kalenders');
    assert.equal((html.match(/week-view__day-num--today/g) || []).length, 1, 'der heutige Tag im Heute-Kreis');
    assert.equal((html.match(/class="week-view__time-slot"/g) || []).length, 24, 'die volle Stundenachse');
    assert.equal((html.match(/class="week-view__now-line"/g) || []).length, 1, 'eine Jetzt-Linie in der Spalte von heute');
    assert.match(html, /data-action="overview-open-day"/, 'der Tageskopf fuehrt in den Tag, wie im Kalender');
    assert.match(html, /style="--schedule-days:7;--schedule-lanes:2"/, 'Kopf und Raster teilen ein Spaltenmass');
    assert.match(html, /schedule-overview__lane-name">Ada<span class="sr-only"> Lovelace<\/span>/, 'der geteilte Nachname steht nicht in jeder Spur');
    // R24 S7b: die Werkzeuge stehen im Kopf (renderOverviewNav), nicht im Inhalt.
    assert.doesNotMatch(html, /schedule-overview__dock|schedule-overview__stepper|data-action="overview-people"/, 'der Inhalt traegt keine Werkzeugzeile mehr');
    assert.match(html, /<div class="schedule-overview__scroll page-scrollport" data-scroll-port="schedule-overview" id="schedule-week-scroll">/, 'das Raster rollt in seinem eigenen Port, wie #week-scroll');
    let nav = '';
    const slot = { ownerDocument: litDocument, replaceChildren(/** @type {unknown[]} */ ...n) { nav = nodesMarkup(n); }, querySelector: () => null };
    __test.setRootForTest({ querySelector: (sel) => (sel === '.schedule-nav' ? slot : null) });
    const priorWindow = globalThis.window;
    globalThis.window ??= {};
    try { __test.renderOverviewNav(); } finally { __test.setRootForTest(null); globalThis.window = priorWindow; }
    assert.equal((nav.match(/class="schedule-overview__stepper[ "]/g) || []).length, 1, 'EIN Zeitraum im Kopf');
    assert.equal((nav.match(/data-action="overview-view-mode"/g) || []).length, 2, 'Woche/Tag im Kopf');
    assert.match(nav, /data-action="overview-people"[^>]*aria-label="schedule\.overviewPeopleCount/, 'die Personenwahl ist ein Knopf, ihre Zahl im Namen');
    assert.doesNotMatch(nav, /user-ms|data-ms-input/, 'keine Chipreihe mehr ueber der Woche');
  } finally {
    globalThis.__sharedSurname = priorSurname;
    Object.assign(st, before);
    __test.setOwnerContext({});
  }
  // Dass die Seite ihren Kopf aus dem Zeitraster zeichnet, misst test-schedule-page.js; dass er
  // aussieht wie im Kalender, test-schedule-cascade.js.
});

test('R22 D6: das Raster steht beim Oeffnen auf der laufenden Stunde, der Morgen beginnt mit der ersten Schicht', async () => {
  const { alignedHourScroll } = await import('../public/utils/time-grid.ts');
  const h = 56;
  assert.equal(alignedHourScroll({ hour: 15, hourHeight: h, max: 24 * h, visible: 13 * h }), 7 * h, 'Kalender-Regel: morgens ab 07:00');
  assert.equal(alignedHourScroll({ hour: 15, hourHeight: h, max: 24 * h, visible: 13 * h, morning: 6 }), 6 * h, 'eine Fruehschicht um 06:00 steht ganz da');
  assert.equal(alignedHourScroll({ hour: 15, hourHeight: h, max: 24 * h, visible: 13 * h, morning: 9 }), 7 * h, 'nie spaeter als 07:00');
  assert.equal(alignedHourScroll({ hour: 22, hourHeight: h, max: 24 * h, visible: 10 * h, morning: 6 }), 13 * h, 'abends steht die laufende Stunde unten im Bild');
  // Die Seite misst test-schedule-page.js an der gezeichneten Uebersicht, den
  // Morgen des Kalenders test-calendar.js an seinem scrollToHour().
});

// Abends haengt der Stand an der laufenden Stunde, und die ist die des Haushalts, nicht die des Geraets.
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

test('normalizeOverviewSelection() drops ids no longer eligible, without throwing', async () => {
  const { scheduleDoor: __test } = await import('./schedule-door.js');
  assert.deepEqual(__test.normalizeOverviewSelection([1, 2, 3], [1, 3]), [1, 3], 'a since-demoted/removed id is silently dropped');
  assert.deepEqual(__test.normalizeOverviewSelection([], [1, 2]), []);
  assert.deepEqual(__test.normalizeOverviewSelection(null, [1, 2]), [], 'a non-array input is treated as no selection, not an error');
  assert.deepEqual(__test.normalizeOverviewSelection(undefined, [1, 2]), []);
});

test('rangeDifference() finds exactly what fell outside a shrunk range, and nothing when it only grew', async () => {
  const { scheduleDoor: __test } = await import('./schedule-door.js');

  // Verkuerzt an BEIDEN Enden: zwei Reststuecke.
  assert.deepEqual(
    __test.rangeDifference('2027-04-01', '2027-04-10', '2027-04-03', '2027-04-07'),
    [{ from: '2027-04-01', to: '2027-04-02' }, { from: '2027-04-08', to: '2027-04-10' }],
  );

  // Verkuerzt nur am Ende: ein Reststueck.
  assert.deepEqual(
    __test.rangeDifference('2027-04-01', '2027-04-10', '2027-04-01', '2027-04-07'),
    [{ from: '2027-04-08', to: '2027-04-10' }],
  );

  // Nur erweitert, nicht verkuerzt: keine Reststuecke - eine Erweiterung darf
  // nichts loeschen, das ist der Unterschied zwischen "editieren" und "fuellen".
  assert.deepEqual(__test.rangeDifference('2027-04-03', '2027-04-07', '2027-04-01', '2027-04-10'), []);
});

// extraGroups() was only ever pinned by source-text greps; now that it takes
// its rows as a parameter (default state.extras, same move overrideGroups()
// already made for the same reason), its merge rules get behavioral coverage:
// consecutive same-everything days become one range, a same-day duplicate is
// never merged (a genuine split shift), and a differing per-extra reminder
// offset or field_values splits the series even when type and note match.
test('extraGroups() merges consecutive identical days but never same-day duplicates, offset or field-value changes', async () => {
  const { scheduleDoor: __test } = await import('./schedule-door.js');
  const row = (id, dateKey, patch = {}) => ({ id, user_id: 7, date_key: dateKey, shift_type_id: 3, note: 'Bereitschaft', reminder_offset_minutes: 60, field_values: { 1: 'R101' }, ...patch });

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

// Lucide's createIcons() replaces an <i data-lucide> element with an <svg
// class="lucide ..."> IN PLACE, it does not just decorate the existing <i>.
// A cleanup that only ever looks for an <i> therefore finds nothing to
// remove after the first pick, and every subsequent pick just stacks
// another icon into the button instead of replacing the old one.
function makeFakeIconButton() {
  const button = {
    children: /** @type {{ tag: string; attrs: Record<string, string> }[]} */ ([]),
    querySelectorAll(selector) {
      const wantsI = selector.includes('i[data-lucide]');
      const wantsSvg = selector.includes('svg.lucide');
      return button.children.filter((node) => (wantsI && node.tag === 'i' && 'data-lucide' in node.attrs)
        || (wantsSvg && node.tag === 'svg' && (node.attrs.class || '').split(' ').includes('lucide')))
        .map((node) => ({ remove: () => { button.children = button.children.filter((other) => other !== node); } }));
    },
    // draw(button, ..., 'afterbegin') legt ein Fragment aus dem Dokument von lit-html vorn ab.
    ownerDocument: litDocument,
    prepend(/** @type {unknown[]} */ ...nodes) {
      const match = nodesMarkup(nodes).match(/data-lucide="([^"]+)"/);
      button.children.unshift({ tag: 'i', attrs: { 'data-lucide': match ? match[1] : '' } });
    },
  };
  return button;
}

test('setShiftIconButtonIcon replaces the previous icon even after lucide has converted it to an <svg>, so repeated picks never stack icons', async () => {
  const originalWindow = globalThis.window;
  globalThis.window = {
    lucide: {
      createIcons(/** @type {{ el: { children: { tag: string; attrs: Record<string, string> }[] } }} */ { el }) {
        el.children = el.children.map((node) => ((node.tag === 'i' && 'data-lucide' in node.attrs)
          ? { tag: 'svg', attrs: { class: `lucide lucide-${node.attrs['data-lucide']}` } }
          : node));
      },
    },
  };
  try {
    const { scheduleDoor: __test } = await import('./schedule-door.js');
    const button = makeFakeIconButton();
    // Zwischen zwei Wahlen hat Lucide das Symbol schon zu einem <svg> gemacht.
    for (const icon of ['shield', 'key', 'mail', 'clock']) {
      __test.setShiftIconButtonIcon(button, icon);
      globalThis.window.lucide.createIcons({ el: button });
    }
    assert.equal(button.children.length, 1, 'only the most recently picked icon should remain, not one per pick');
    assert.equal(button.children[0].attrs.class, 'lucide lucide-clock');
  } finally {
    globalThis.window = originalWindow;
  }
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
  const { scheduleDoor: __test } = await import('./schedule-door.js');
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
  const { scheduleDoor: __test } = await import('./schedule-door.js');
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
  const { scheduleDoor: __test } = await import('./schedule-door.js');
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
  const { scheduleDoor: __test } = await import('./schedule-door.js');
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

// Dass die Ueberstunden-Karte der Auswertung mit dem Schalter verschwindet, misst
// test-schedule-page.js an der gezeichneten Seite (echte Anfragen, echtes Markup). Hier:
// das Einstellungsblatt selbst, das die Werte holt und speichert (settings/pages/personal-schedule.ts).
test('the weekly-hours target is a per-user preference, fetched and saved through /schedule/preferences', async () => {
  const { stage, installGlobals } = await import('./overview-harness/stage.js');
  const settingsLeaf = await import('../public/settings/pages/personal-schedule.ts');
  const s = stage({ globals: { HTMLElement: class {}, Element: class {}, customElements: { define() {}, get() {} } }, yuvomi: { showToast() {} } });
  /** @type {string[]} */
  const gets = [];
  /** @type {Array<[string, unknown]>} */
  const puts = [];
  const restore = installGlobals({
    __apiStub: {
      get: async (/** @type {string} */ path) => { gets.push(path); return { data: { weeklyHours: 25, overtimeEnabled: true, reminderOffsetMinutes: null } }; },
      put: async (/** @type {string} */ path, /** @type {unknown} */ body) => { puts.push([path, body]); return { data: body }; },
    },
  });
  try {
    s.doc.body.insertAdjacentHTML('beforeend', '<main id="main-content"><div></div></main>');
    const container = /** @type {any} */ (s.doc.querySelector('#main-content > div'));
    await settingsLeaf.render(container, { user: /** @type {any} */ (ADMIN) });
    assert.deepEqual(gets, ['/schedule/preferences'], 'die eigenen Wochenstunden kommen von dort, nicht von einem anderen Pfad');
    const hours = container.querySelector('#schedule-weekly-hours');
    assert.equal(hours.value, '25', 'der geholte Wert steht im Feld, nicht die Vorgabe 40');
    hours.value = '30';
    hours.dispatchEvent({ type: 'change' });
    await Promise.all(hours.lastDispatch ?? []);
    assert.deepEqual(puts, [['/schedule/preferences', { weeklyHours: 30 }]], 'eine Aenderung des Feldes speichert genau dorthin');
  } finally {
    restore();
    s.restore();
  }
});

// Ob die Karte verschwindet, misst test-schedule-page.js an der Seite; hier: der Schalter des
// Blatts selbst sperrt das Feld sofort (S-25-Muster) und speichert seinen eigenen Zustand.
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

// R23 D14: Zeitbloecke sind die Vorgabe, die kompakten Chips eine bewusste Wahl.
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

// Die Striche im Monat haben eine Legende (im Filterblatt beim Anzeigeschalter: Seiten-Golden-Master
// calendar/admin-filters). Eine 24-Stunden-Schicht hat keinen Platz auf der Achse: sie steht als Chip
// an ihrem Starttag.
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

// UX audit batch 2 (safety): S-01 delete confirm, S-02 humanized validation
// errors, S-03 unsaved cycle-day edits, S-06 statistics range, S-14 dirty
// false positive.

test('patternDaysExceedingCycleLength() flags exactly the positions a shorter cycle would drop, 1-indexed', async () => {
  const { scheduleDoor: __test } = await import('./schedule-door.js');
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

test('scheduleErrorMessage() says the sentence of the case the server names, never the server text (#1909)', async () => {
  const { scheduleDoor: __test } = await import('./schedule-door.js');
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

// UX audit batch 3 (comprehension): S-04 cycle positions get real dates,
// S-05 overlapping-pattern guard + "wins" badge, S-07 first-visit sequencing,
// S-17 entry detail lookup key.

test('cycleDayNextDate() finds the next occurrence of a cycle position on or after today, wrapping backward before the anchor too (S-04)', async () => {
  const { scheduleDoor: __test } = await import('./schedule-door.js');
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
  const { scheduleDoor: __test } = await import('./schedule-door.js');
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
  const { scheduleDoor: __test } = await import('./schedule-door.js');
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
  const { scheduleDoor: __test } = await import('./schedule-door.js');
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
  const { scheduleDoor: __test } = await import('./schedule-door.js');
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

test('R17/E1: the comparison view opens with your own lane, unless you chose yourself', async () => {
  const { scheduleDoor: __test } = await import('./schedule-door.js');
  const pick = __test.initialOverviewSelection;
  assert.deepEqual(pick({ saved: [], hasSaved: false, eligibleIds: [1, 2, 3], ownId: 2 }), [2], 'never chosen: your own lane');
  assert.deepEqual(pick({ saved: [], hasSaved: false, eligibleIds: [1, 3], ownId: 2 }), [], 'you are not a selectable member: empty as before');
  assert.deepEqual(pick({ saved: [], hasSaved: false, eligibleIds: [1, 2], ownId: null }), []);
  assert.deepEqual(pick({ saved: [], hasSaved: true, eligibleIds: [1, 2, 3], ownId: 2 }), [], 'a cleared selection is a choice and stays empty');
  assert.deepEqual(pick({ saved: [3, 1], hasSaved: true, eligibleIds: [1, 2, 3], ownId: 2 }), [1, 3], 'a saved selection wins, in household order');
  // Dass load() die Regel mit gespeicherter Wahl und eigener Person ruft, misst test-schedule-page.js.
});

test('R17/E1: without anything to compare the start tab leads to the first action', async () => {
  const { installMiniDom } = await import('./mini-dom.js');
  installMiniDom();
  const { scheduleDoor: __test } = await import('./schedule-door.js');
  const st = __test.scheduleState();
  const before = { types: st.types, patterns: st.patterns, overrides: st.overrides, extras: st.extras };
  try {
    Object.assign(st, { types: [], patterns: [], overrides: [], extras: [] });
    const empty = __test.renderOverview();
    assert.match(empty, /data-action="go-to-shift-types"/, 'empty household: ONE way, to the tab where the FAB adds a shift type');
    assert.equal((empty.match(/empty-state__cta/g) || []).length, 1, 'one action instead of four equal pills (D5)');
    assert.doesNotMatch(empty, /schedule-overview__stepper|data-action="overview-week"/, 'no person picker and no week stepper above nothing');

    st.types = [{ id: 1, name: 'Frueh', color: '#0891b2', start_time: '06:00', end_time: '14:00', fields: [] }];
    const noPlan = __test.renderOverview();
    assert.match(noPlan, /data-action="open-create"[^>]*data-view="patterns"|data-view="patterns"[^>]*data-action="open-create"/, 'shift types but no plan: the button adds a plan');
    assert.doesNotMatch(noPlan, /schedule-overview__stepper/);
    // R24 S7b: Zeitraum, Woche/Tag und Personen stehen im Kopf - und nur dort,
    // wo es etwas zu vergleichen gibt.
    let nav = '';
    const slot = { ownerDocument: litDocument, replaceChildren(/** @type {unknown[]} */ ...n) { nav = nodesMarkup(n); }, querySelector: () => null };
    __test.setRootForTest({ querySelector: (sel) => (sel === '.schedule-nav' ? slot : null) });
    try {
      __test.renderOverviewNav();
      assert.equal(nav, '', 'no stepper in the head while there is nothing to compare');
      st.patterns = [{ id: 2, user_id: 1, name: 'Plan', anchor_date: '2026-10-05', cycle_length: 7, is_active: 1, days: [] }];
      __test.renderOverviewNav();
      assert.match(nav, /class="schedule-overview__stepper[ "]/, 'with a plan the comparison tools stand in the head');
    } finally {
      __test.setRootForTest(null);
    }
    assert.doesNotMatch(__test.renderOverview(), /schedule-overview--start/, 'with a plan the comparison itself stands');
  } finally {
    Object.assign(st, before);
  }
});

// Der Reiterklick selbst (navigate() statt activateView()) ist Verhalten in
// test-schedule-page.js; hier steht nur, was der Router dafuer registriert.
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

// Die Knopfzeile selbst ist Verhalten in test-schedule-dialogs.js; hier nur,
// dass ihr Etikett die Aktion nennt und nicht "Schnellstart".
test('the quick-start label names the action', () => {
  const de = JSON.parse(readFileSync(new URL('../public/locales/de.json', import.meta.url), 'utf8'));
  assert.equal(de.schedule.quickStartShiftTypes, 'Typische Schichtarten anlegen:');
});

test('the schedule-tabs helper resolves a path to exactly one of the four known tab ids, and back again (S-10)', async () => {
  const { scheduleViewFromPath, scheduleRouteForView, SCHEDULE_ROUTES } = await import('../public/utils/schedule-tabs.ts');
  assert.strictEqual(scheduleViewFromPath('/schedule'), null, 'the bare root has no specific tab - the caller decides the default');
  assert.strictEqual(scheduleViewFromPath('/schedule/shifts'), 'shifts');
  assert.strictEqual(scheduleViewFromPath('/schedule/patterns'), 'patterns');
  assert.strictEqual(scheduleViewFromPath('/schedule/statistics'), 'statistics');
  assert.strictEqual(scheduleViewFromPath('/schedule/overview'), 'overview');
  assert.strictEqual(scheduleViewFromPath('/schedule/nonsense'), null, 'an unknown sub-path is not a known tab');
  assert.strictEqual(scheduleViewFromPath('/other'), null);
  assert.strictEqual(scheduleViewFromPath(null), null);
  assert.strictEqual(scheduleRouteForView('statistics'), '/schedule/statistics');
  assert.deepEqual([...SCHEDULE_ROUTES].sort(), ['/schedule', '/schedule/overview', '/schedule/patterns', '/schedule/shifts', '/schedule/statistics'], 'die Adressen der Reiter bleiben');
  for (const route of SCHEDULE_ROUTES.filter((r) => r !== '/schedule')) {
    assert.strictEqual(scheduleRouteForView(scheduleViewFromPath(route)), route, `${route} must round-trip through scheduleViewFromPath/scheduleRouteForView`);
  }
});

test('a shift reminder deep-links into the Planning tab, not the bare module root (S-10)', async () => {
  const { REMINDER_ORIGINS } = await import('../server/services/notifications.js');
  for (const origin of /** @type {const} */ (['schedule_entry', 'schedule_extra_entry'])) {
    assert.deepEqual(REMINDER_ORIGINS[origin], { titleKey: 'nav.schedule', url: '/schedule/patterns' }, origin);
  }
});

test('scheduleEntryMatchKey() builds a stable, source-aware key so a click can find the exact entry again (S-17)', async () => {
  const { scheduleDoor: __test } = await import('./schedule-door.js');
  const patternEntry = { date_key: '2026-09-10', user_id: 1, source: 'pattern', pattern_id: 7, pattern_day_id: 42 };
  const overrideEntry = { date_key: '2026-09-10', user_id: 1, source: 'override', override_id: 5 };
  const extraEntry = { date_key: '2026-09-10', user_id: 1, source: 'extra', extra_id: 9 };
  assert.equal(__test.scheduleEntryMatchKey(patternEntry), '2026-09-10:1:pattern:42');
  assert.equal(__test.scheduleEntryMatchKey(overrideEntry), '2026-09-10:1:override:5');
  assert.equal(__test.scheduleEntryMatchKey(extraEntry), '2026-09-10:1:extra:9');
  // A free pattern day (no pattern_day_id, no explicit row) still gets a
  // unique-enough key via the pattern id itself.
  const freePatternEntry = { date_key: '2026-09-11', user_id: 1, source: 'pattern', pattern_id: 7, pattern_day_id: null };
  assert.equal(__test.scheduleEntryMatchKey(freePatternEntry), '2026-09-11:1:pattern:p7');
  // Two different sources on the same day/user never collide.
  assert.notEqual(__test.scheduleEntryMatchKey(patternEntry), __test.scheduleEntryMatchKey(overrideEntry));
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

// Seit R14 geteilt zwischen Zusatzschicht-Formular und Modulblatt (utils/schedule-reminder-offset.ts).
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

// ---------------------------------------------------------------------------
// Re-Critique 2026-09-27 (A2 P1/P2, Detektor side-tab), Runde 11 S3.
// ---------------------------------------------------------------------------

// R11 stellte "Meine Einstellungen" HINTER die Zahlen; R14 (Re-Critique
// 2026-09-28, A2 P2-3) nimmt sie ganz aus der Leseansicht ins Modulblatt
// (settings/pages/personal-schedule.ts) - zwei Orte fuer Schichtplan-
// Einstellungen waren einer zu viel, und der eine war versteckt.
test('Auswertung oeffnet mit den Zahlen, und "Meine Einstellungen" stehen im Modulblatt statt im Tab', async () => {
  const { scheduleDoor: __test } = await import('./schedule-door.js');
  // Seit R19 zeigt ein leerer Zeitraum EINEN Leerzustand - die Zahlen brauchen einen Eintrag.
  __test.setStatisticsEntries([{ date: '2026-10-01', shift_type: { id: 1, name: 'Frueh', short_code: 'F', color: '#0E7490', start_time: '06:00', end_time: '14:00' } }]);
  const html = __test.renderStatistics();
  const at = (needle) => html.indexOf(needle);
  assert.ok(at('schedule-stat-metrics') > 0, 'Vorbedingung: die Kennzahlen stehen im Markup');
  assert.ok(at('schedule-stat-filters') < at('schedule-stat-metrics'), 'der Zeitraum steht ueber den Zahlen');
  assert.equal(at('schedule-reminder-settings'), -1, 'keine Einstellungen in der Leseansicht');
  assert.doesNotMatch(html, /id="schedule-(?:reminder-toggle|overtime-toggle|weekly-hours)"/);
});

test('ein Primaerknopf je Tab: jeder Schichtplan-Leerzustand bietet seine Wege im Sekundaerton an', async () => {
  const { installMiniDom } = await import('./mini-dom.js');
  installMiniDom();
  const { scheduleDoor: __test } = await import('./schedule-door.js');
  const states = {
    shiftTypes: __test.emptyShiftTypesState(),
    patterns: __test.emptyPatternState(),
    overrides: __test.emptyOverrideState(),
    extras: __test.emptyExtraShiftsState(),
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
  const { scheduleDoor: __test } = await import('./schedule-door.js');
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
  for (const key of ['createShiftType', 'createCustomField', 'createOverride', 'addPattern', 'addExtraShift', 'addEntry']) {
    assert.match(de[key], /hinzufügen$/, `de ${key}: "${de[key]}" - vorher fuenf Verben (erstellen, anlegen, hinzufuegen)`);
    assert.match(en[key], /^Add /, `en ${key}: "${en[key]}"`);
  }
});

// R23 (Critique G1 P2): ein Reiterwechsel klappte den Kopf auf und zu. Er setzt seinen Stand selbst
// (update() meldet 'own-scroll', test-schedule-page.js), der Router nicht noch einmal.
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

test('das Gueltigkeitsfenster eines Musters steht hinter "Weitere Einstellungen", offen sobald gesetzt (W2/A2)', async () => {
  // "Zyklus beginnt am" und "Gueltig ab" standen als zwei Datumsfelder
  // untereinander - woertlich gelesen zweimal dasselbe. Das Fenster ist die
  // seltene Einstellung; gesetzt darf es trotzdem nicht verschwinden.
  // Gemessen am gezeichneten Markup: der Aufklapper ist das <details> von
  // advancedSectionMarkup() (utils/fold-markup.ts), offen heisst `open`.
  const { scheduleDoor: __test } = await import('./schedule-door.js');
  const leer = __test.patternFields({});
  const advanced = leer.indexOf('<details class="form-advanced"');
  assert.ok(advanced > 0, 'ohne Aufklapper stehen beide Datumsfelder offen im Formular');
  assert.ok(leer.indexOf('name="anchor_date"') < advanced, 'der Zyklusbeginn bleibt vorn');
  for (const name of ['valid_from', 'valid_until']) {
    assert.ok(leer.indexOf(`name="${name}"`) > advanced, `${name} steht hinter dem Aufklapper`);
  }
  assert.match(leer, /<details class="form-advanced">/, 'ohne gesetzte Grenze zugeklappt');
  const gesetzt = __test.patternFields({ valid_until: '2027-06-30' });
  assert.match(gesetzt, /<details class="form-advanced" open(="")?>/, 'eine gesetzte Grenze bleibt sichtbar');
  assert.match(gesetzt, /name="valid_until"[^>]*value="2027-06-30"/);
});

test('jedes Feld der Schichtplan-Dialoge hat einen zugaenglichen Namen (A2 P1-1)', async () => {
  // formField() schrieb ein <label> ohne for und ohne Verschachtelung - im
  // Schichtart- und im Eintrag-Dialog hoerte ein Screenreader nur
  // "Eingabefeld"; die Schalter "Aktiv" und "Erinnerung" standen neben einem
  // Label, das nur die Spur umschloss. Gemessen wird das gebaute Markup:
  // jedes beschriftbare Feld braucht ein <label for>, aria-label oder
  // aria-labelledby auf eine vorhandene id; die Datumsauswahl ihr label-Attribut.
  // Ein beschriftbares Feld reicht formField() als Funktion, die die id des
  // Labels bekommt (Schichtplan PR 2c) - so wie es die Dialoge tun.
  const { scheduleDoor: __test } = await import('./schedule-door.js');
  const { html: lit } = await import('lit-html');
  {
    const html = [
      __test.formField('Vorlage', (id) => lit`<select id="${id}" class="form-input" name="shift_preset"><option>x</option></select>`),
      __test.shiftFields({}),
      __test.patternFields({}),
      __test.reminderOffsetField(null),
      __test.formField('Raum', (id) => lit`<input id="${id}" class="form-input" data-field-value="3" data-id="9" maxlength="500" value="">`),
      __test.formField('Notiz', (id) => lit`<textarea id="${id}" class="form-input" name="note"></textarea>`),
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
  }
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

// P4 (Re-Critique 2026-09-28, A2 P2-6): Planung ohne Schichtart stapelte DREI
// Leerzustaende (Schichtplaene, Ausnahmen, Zusatzschichten) mit je einem
// Anlege-Knopf - drei Sackgassen, nur der erste nannte die Vorbedingung. Ein
// leerer Haushalt sieht jetzt EINEN Leerzustand mit EINEM Weg, "Zu den
// Schichtarten", und der FAB nennt dort das Nomen, das fehlt.
test('P4: planning without any shift type is ONE empty state that leads to the shift types', async () => {
  const { installMiniDom } = await import('./mini-dom.js');
  installMiniDom();
  const { scheduleDoor: __test } = await import('./schedule-door.js');
  assert.equal(typeof __test.planningPanel, 'function', 'die Planung rendert ueber planningPanel()');
  const st = __test.scheduleState();
  const before = { types: st.types, patterns: st.patterns, overrides: st.overrides, extras: st.extras };
  try {
    Object.assign(st, { types: [], patterns: [], overrides: [], extras: [] });
    const html = __test.planningPanel();
    assert.equal((html.match(/class="empty-state[\s"]/g) || []).length, 1, 'genau ein Leerzustand');
    assert.match(html, /data-action="go-to-shift-types"/, 'der eine Weg fuehrt zu den Schichtarten');
    assert.doesNotMatch(html, /data-action="open-create(?:-override|-extra)?"/, 'keine Anlege-Sackgasse ohne Schichtart');
    assert.equal(__test.scheduleFabIntent('patterns').view, 'shifts', 'der FAB legt dann die fehlende Schichtart an');

    st.types = [{ id: 1, name: 'Frueh', color: '#0891B2', fields: [] }];
    const withType = __test.planningPanel();
    assert.match(withType, /schedule-library--overrides/, 'mit Schichtart kommen die drei Abschnitte zurueck');
    assert.doesNotMatch(withType, /go-to-shift-types/);
    assert.equal(__test.scheduleFabIntent('patterns').view, 'patterns');
    // R23 S10: die Uebersicht legt einen Plan an (vorher kein Anlegeweg).
    assert.equal(__test.scheduleFabIntent('overview').view, 'patterns', 'die Uebersicht oeffnet denselben Plan-Dialog');
  } finally {
    Object.assign(st, before);
  }
});

// P12 (Re-Critique 2026-09-28, A2 P2-4): die Auswertung doppelte ihre Zahlen -
// Kachel "Schichtanzahl" und Kachel "STUNDEN JE SCHICHTART 0 h Gesamt" oben,
// darunter dieselben Summen als "Gesamt"-Zeile jeder Karte; die zweite Kachel
// hiess "je Schichtart", zeigte aber eine Summe. Jetzt: die Summe steht EINMAL
// (Kachel), die Kachel heisst, was sie zeigt ("Stunden gesamt").
test('P12: statistics show each total once, and the hours tile is named for the sum it shows', async () => {
  const { installMiniDom } = await import('./mini-dom.js');
  installMiniDom();
  const { scheduleDoor: __test } = await import('./schedule-door.js');
  __test.setStatisticsEntries([{ date: '2026-10-01', shift_type: { id: 1, name: 'Frueh', short_code: 'F', color: '#0E7490', start_time: '06:00', end_time: '14:00' } }]);
  const html = __test.renderStatistics();
  assert.match(html, /schedule-stat-metrics/, 'Vorbedingung: die Kennzahlen stehen im Markup');
  assert.doesNotMatch(html, /schedule-stat-total/, 'keine zweite Summenzeile unter den Karten');
  const labels = [...html.matchAll(/class="metric-card__label">([^<]+)</g)].map((m) => m[1]);
  assert.ok(labels.includes('schedule.totalHours'), `die Stunden-Kachel heisst "Stunden gesamt" (${labels.join(', ')})`);
  assert.ok(!labels.includes('schedule.workedHours'), 'nicht "je Schichtart" ueber einer Summe');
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
  const { scheduleDoor: __test } = await import('./schedule-door.js');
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
  const { scheduleDoor: __test } = await import('./schedule-door.js');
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

test('#1777: Von nach Bis meldet der Dialog am Feld "Bis" und sendet nichts', async () => {
  const { scheduleDoor: __test } = await import('./schedule-door.js');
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
    // Der Fall aus dem Ticket: Zusatzschicht, Von 08.10., Bis noch 07.10.
    const extra = await submit('pattern-create', [
      field('mode', 'add'), field('user_id', '1'), field('shift_type_id', '1'), field('note', ''),
      field('range_from', '2026-10-08'), field('range_to', '2026-10-07'),
    ]);
    assert.deepEqual(extra.sent, [], 'nichts geht an den Server');
    assert.deepEqual(extra.reported, [['range_to', 'schedule.rangeOrderError']], 'die Meldung steht am Feld "Bis"');
    assert.deepEqual(extra.toasts, [], 'und es gibt keinen Toast');

    // Dieselbe Pruefung im Modus "Abweichung" und in beiden Bearbeiten-Dialogen.
    const replace = await submit('pattern-create', [
      field('mode', 'replace'), field('user_id', '1'), field('shift_type_id', ''), field('note', ''),
      field('range_from', '2026-10-08'), field('range_to', '2026-10-07'),
    ]);
    assert.deepEqual([replace.reported, replace.sent], [[['range_to', 'schedule.rangeOrderError']], []]);
    for (const kind of ['override-edit', 'extra-edit-range']) {
      const edit = await submit(kind, [
        field('user_id', '1'), field('shift_type_id', '1'), field('note', ''), field('ids', '7'),
        field('original_from', '2026-10-01'), field('original_to', '2026-10-03'),
        field('from', '2026-10-08'), field('to', '2026-10-07'),
      ]);
      assert.deepEqual([edit.reported, edit.sent], [[['to', 'schedule.rangeOrderError']], []], kind);
    }

    // GEGENPROBEN - die Pruefung haelt nichts auf, was gehen soll.
    // Ein richtiger Zeitraum geht raus, ohne Meldung am Feld.
    const ok = await submit('pattern-create', [
      field('mode', 'add'), field('user_id', '1'), field('shift_type_id', '1'), field('note', ''),
      field('range_from', '2026-10-07'), field('range_to', '2026-10-08'),
    ]);
    assert.deepEqual(ok.reported, []);
    assert.equal(ok.sent[0]?.[1], '/schedule/extras/fill');
    assert.deepEqual([ok.sent[0][2].from, ok.sent[0][2].to], ['2026-10-07', '2026-10-08']);
    // Im Modus "Muster" ist das Feldpaar `disabled`: was dort steht, zaehlt nicht.
    const pattern = await submit('pattern-create', [
      field('mode', 'pattern'), field('user_id', '1'), field('name', 'Woche'), field('cycle_length', '7'), field('anchor_date', '2026-10-05'),
      field('range_from', '2026-10-08', true), field('range_to', '2026-10-07', true),
    ]);
    assert.deepEqual(pattern.reported, []);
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
  const { scheduleDoor: __test } = await import('./schedule-door.js');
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
  // Was das echte reportFieldError() am Feld tut (components/form-feedback.ts): markieren,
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

// R20 (Re-Critique 2026-10-17 a3 P3): "Drucken" stand ueber dem Leerzustand
// und druckte eine leere Seite.
test('R20: die Auswertung bietet Drucken nur an, wenn es Eintraege gibt', async () => {
  const { installMiniDom } = await import('./mini-dom.js');
  installMiniDom();
  const { scheduleDoor: __test } = await import('./schedule-door.js');
  __test.setStatisticsEntries([]);
  assert.doesNotMatch(__test.renderStatistics(), /data-action="print-statistics"/, 'leer: kein Drucken');
  __test.setStatisticsEntries([{ date: '2026-10-01', shift_type: { id: 1, name: 'Frueh', short_code: 'F', color: '#0E7490', start_time: '06:00', end_time: '14:00' } }]);
  assert.match(__test.renderStatistics(), /data-action="print-statistics"/, 'mit Eintraegen: Drucken');
});

// R20 (Re-Critique 2026-10-17 a3 P2-3): die Kurzcodes der Vorlagen standen in
// jeder Sprache englisch ("S · Krank" neben "L · Spätschicht").
test('R20: jede Sprache hat eigene Kurzcodes, eindeutig in jeder Vorlage', async () => {
  const { scheduleDoor: __test } = await import('./schedule-door.js');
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
  // Dass Schnellstart und Dialog den lokalisierten Code speichern, misst test-schedule-page.js.
});

// R20 (Re-Critique 2026-10-17 a3 P3): die Schichtarten standen lexikalisch -
// Urlaub zwischen Vorlesung und Tagschicht.
test('R20: Schichtarten stehen nach Tageszeit, Ganztaegiges als eigene Gruppe', async () => {
  const { scheduleDoor: __test } = await import('./schedule-door.js');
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

// Codex-Review PR #2053, zweite Runde (P2): eine Vorlage, die in einer anderen
// Sprache angelegt wurde ("Frühschicht", Code F), traf weder den Code noch den
// Namen der eigenen Sprache - "Arbeit" legte sie ein zweites Mal an.
test('R20: eine Vorlage aus einer anderen Sprache gilt als vorhanden (Symbol und Farbe)', async () => {
  const { scheduleDoor: __test } = await import('./schedule-door.js');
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
  // Dass der Schnellstart genau diese Regel fragt, misst test-schedule-dialogs.js am Knopf.
});

// -------------------------------------------------------------------------
// #1997: eine spaete Erfolgsantwort schliesst nur ihren EIGENEN Dialog
// -------------------------------------------------------------------------

// Kommt die Antwort erst, nachdem der Nutzer den Dialog geschlossen und einen
// anderen geoeffnet hat, darf das force-Schliessen nur den eigenen treffen. Ob
// der Slot noch denselben Dialog haelt, entscheidet closeModal({ context }) in
// components/modal/ (am echten Modul gemessen in test-modal-dead-time.js);
// hier zaehlt die Verdrahtung: jeder Weg, der nach einer Anfrage schliesst,
// reicht den Kontext von VOR der Anfrage hinein - und von vor einer Rueckfrage
// (confirmOverModal), die den Dialog parkt. Gefahren wird je Weg der echte
// Submit-Handler; Rueckfrage und schreibende Anfrage wechseln den Kontext.
test('#1997: Erfolg nach Dialogwechsel - jeder Speichern-Weg schliesst nur mit dem Kontext von VOR Rueckfrage und Anfrage', async () => {
  const { scheduleDoor: __test } = await import('./schedule-door.js');
  const saved = {
    FormData: globalThis.FormData, api: globalThis.__apiStub, confirm: globalThis.__confirmOverModal,
    close: globalThis.__closeModal, context: globalThis.__modalContextId, window: globalThis.window,
  };
  globalThis.FormData = class {
    constructor(form) { this.form = form; }
    * [Symbol.iterator]() { for (const field of this.form.fields) yield [field.name, field.value]; }
  };
  /** @type {Array<[string, string]>} */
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
  // Gezeichnet wird mit lit-html: der Inhaltsbereich gehoert dessen Dokument.
  const inhalt = litDocument.createElement('div');
  __test.setRootForTest({
    isConnected: true, querySelector: (selector) => (selector === '.schedule-body' ? inhalt : null),
    querySelectorAll: () => [], addEventListener() {},
  });
  const field = (name, value) => rangeFieldStub(name, value);
  const form = (kind, fields, extra = /** @type {{ dataset?: Record<string, string> }} */ ({})) => rangeFormStub(fields, {
    dataset: { form: kind, ...(extra.dataset ?? {}) },
    elements: { reminder_enabled: { checked: false }, is_active: { checked: true } },
  });
  // [Name, Handler, Formular, ob eine Rueckfrage kommt]
  const WEGE = [
    ['Schichtart anlegen', __test.saveCreatedSchedule,
      () => form('shift-create', [field('name', 'Frueh'), field('start_time', '06:00'), field('end_time', '14:00')]), false],
    ['Ausnahme ueber mehrere Tage bearbeiten (mit Rueckfrage)', __test.saveCreatedSchedule,
      () => form('override-edit', [
        field('user_id', '7'), field('shift_type_id', ''), field('note', ''),
        field('original_from', '2026-10-01'), field('original_to', '2026-10-03'), field('from', '2026-10-01'), field('to', '2026-10-03'),
      ]), true],
    ['Eigenes Feld speichern', (event) => __test.saveCustomField(event, null),
      () => form('custom-field', [field('name', 'Station')]), false],
    ['Schichtart bearbeiten', __test.saveShiftTypeEdit,
      () => form('shift-update', [field('name', 'Frueh')], { dataset: { id: '4' } }), false],
    ['Plan bearbeiten und aktiv schalten (mit Rueckfrage)', __test.savePatternEdit,
      () => form('pattern-update', [field('name', 'Woche'), field('cycle_length', '7'), field('valid_from', ''), field('valid_until', '')],
        { dataset: { id: '5' } }), true],
  ];
  try {
    for (const [name, handler, baue, mitRueckfrage] of WEGE) {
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
      globalThis.__confirmOverModal = async () => { gefragt += 1; kontext = 'die-rueckfrage'; return true; };
      const schreibe = (verb) => async (path) => {
        geschrieben.push(`${verb} ${path}`);
        kontext = 'ein-anderer-dialog';
        return { data: {} };
      };
      globalThis.__apiStub = {
        get: async () => ({ data: [] }), post: schreibe('POST'), put: schreibe('PUT'), delete: schreibe('DELETE'),
      };
      await handler({ preventDefault() {}, currentTarget: baue() });
      assert.equal(gefragt, mitRueckfrage ? 1 : 0, `${name}: die Rueckfrage kam ${gefragt}-mal`);
      assert.ok(geschrieben.length > 0, `${name}: der Weg schreibt`);
      assert.equal(toasts.some(([, kind]) => kind === 'danger'), false, `${name}: der Erfolg ist kein Fehler (${JSON.stringify(toasts)})`);
      // Die Quittung kommt an: ohne sie bliebe jeder dieser Wege stumm gruen.
      assert.deepEqual(toasts.filter(([, kind]) => kind === 'success').map(([text]) => text), ['schedule.saved'],
        `${name}: genau eine Erfolgsmeldung (${JSON.stringify(toasts)})`);
      assert.equal(geschlossen.length, 1, `${name}: genau ein Schliessen (${JSON.stringify(geschlossen)})`);
      assert.equal(geschlossen[0].force, true, `${name}: force wie bisher`);
      assert.equal(geschlossen[0].context, 'eigener-dialog',
        `${name}: geschlossen wird mit ${JSON.stringify(geschlossen[0].context)} statt mit dem Kontext von vor Rueckfrage und Anfrage - die spaete Antwort traefe den Dialog, der jetzt offen ist`);
    }
    // Und der Fehler meldet sich: lehnt der Server ab, steht ein Fehler-Toast da, keine Quittung.
    for (const [name, handler, baue] of WEGE) {
      __test.setOwnerContext({
        users: [{ id: 7, display_name: 'Ada' }], me: 7, mayManageOthers: true,
        patterns: [
          { id: 5, user_id: 7, name: 'Woche', is_active: 0, cycle_length: 7, valid_from: null, valid_until: null },
          { id: 6, user_id: 7, name: 'Alt', is_active: 1, cycle_length: 7, valid_from: null, valid_until: null },
        ],
      });
      toasts.length = 0;
      const g = /** @type {any} */ (globalThis);
      g.__confirmOverModal = async () => true;
      const lehneAb = async () => { throw Object.assign(new Error('nope'), { status: 500 }); };
      g.__apiStub = { get: async () => ({ data: [] }), post: lehneAb, put: lehneAb, delete: lehneAb };
      const ausloesen = /** @type {(event: object) => Promise<void>} */ (handler);
      await ausloesen({ preventDefault() {}, currentTarget: /** @type {() => object} */ (baue)() });
      assert.equal(toasts.filter(([, kind]) => kind === 'danger').length, 1, `${name}: genau ein Fehler-Toast (${JSON.stringify(toasts)})`);
      assert.equal(toasts.some(([, kind]) => kind === 'success'), false, `${name}: keine Quittung nach einer Ablehnung`);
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
test('R21: der erste Reiter heisst Uebersicht', () => {
  for (const file of ['de', 'en', 'fr', 'ja']) {
    const loc = JSON.parse(readFileSync(new URL(`../public/locales/${file}.json`, import.meta.url), 'utf8'));
    assert.equal(loc.schedule.overview, loc.health.tabs.overview, `${file}: der erste Reiter heisst wie die Uebersicht der Gesundheit`);
  }
  // Der versteckte Reiter und der Titel nur im Baum: test-schedule-page.js; dass
  // die Pfeiltasten einen versteckten Reiter ueberspringen: test-tablist.js.
});

// R22 (Critique a3 Klein, D5): "24 · 24-Stunden-Schicht" und "1 · 1. Stunde" -
// das Kuerzel wiederholte den Namen. EIN Etikett (utils/shift-label.ts) fuer
// Schichtplan, Kalender, Uebersicht und Heute-Blatt. Die Reiter des
// Schichtplans misst test-schedule-page.js, hier stehen die anderen Orte.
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
      assert.equal(row?.title, label, 'Heute-Blatt');
      const timeline = buildTodayTimeline(/** @type {any} */ ({ myShiftsToday: [entry] }), { now: new Date(2026, 9, 14, 12), includeShifts: true, viewer });
      assert.deepEqual([...new Set([...JSON.stringify(timeline).matchAll(/"title":"([^"]*)"/g)].map((m) => m[1]))], [label], 'Tageszeile, auch ihre Blattzeile');
      const tile = parseHtml(markupOf(renderScheduleWidget({ hasTypes: true, entries: [entry], people: [viewer] }, [viewer], '2x2')));
      assert.equal(select(tile, '.schedule-widget-row__shift')[0]?.textContent.trim(), label, 'Schichtplan-Kachel');
      const family = parseHtml(markupOf(renderFamilyWidget([viewer], /** @type {any} */ ({ schedule: { entries: [entry] } }))));
      assert.equal(select(family, '.family-member__status')[0]?.textContent.trim(), label, 'Familien-Kachel');
    }
  } finally {
    g.__openModal = saved;
  }
});

// -------------------------------------------------------------------------
// action(): die Tabelle der Aktionen und ihr gemeinsamer Abschluss
// -------------------------------------------------------------------------

// Seit 2b steht jede `data-action` als Eintrag in ACTION_HANDLERS. Ein Eintrag
// meldet `finished` (er hat alles selbst getan oder der Nutzer sagte nein) oder
// `deleted` (nach einer Rueckfrage geloescht: der Abschluss laedt neu, zeichnet,
// holt den Fokus zurueck und quittiert). Gemessen wird am echten action().
test('action(): a handler that finished ends there, a confirmed delete runs the shared tail, a declined one writes nothing', async () => {
  const { scheduleDoor: __test } = await import('./schedule-door.js');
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
  const knopf = (/** @type {Record<string, string>} */ dataset) => ({ currentTarget: /** @type {any} */ ({ dataset, closest: () => null }) });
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
    const nein = await lauf({ action: 'delete-pattern', id: '5' }, false);
    assert.deepEqual(nein, { toasts: [], geschrieben: [], zurueck: 0 }, 'ein abgelehntes Loeschen schreibt nichts, quittiert nichts und holt keinen Fokus');

    const ja = await lauf({ action: 'delete-pattern', id: '5' }, true);
    assert.deepEqual(ja.geschrieben, ['DELETE /schedule/patterns/5'], 'erst nach dem Ja wird geloescht');
    assert.deepEqual(ja.toasts, [['schedule.deleted', 'success']], 'der Abschluss quittiert das Loeschen');
    assert.equal(ja.zurueck, 1, 'nach der Rueckfrage zieht der Abschluss den Fokus nach (#1083)');

    const druck = await lauf({ action: 'print-statistics' }, true);
    assert.equal(gedruckt, 1, 'der Handler druckt');
    assert.deepEqual(druck, { toasts: [], geschrieben: [], zurueck: 0 }, 'ein fertiger Handler laeuft nicht in den Abschluss (kein "Gespeichert.")');

    // Lehnt der Server das Loeschen ab, meldet reportScheduleError() den Fehler: ein
    // Fehler-Toast, keine Quittung (die Aktionen der Seite kennen keinen zweiten Weg).
    g.__apiStub = { ...g.__apiStub, delete: async () => { throw Object.assign(new Error('nope'), { status: 500 }); } };
    const abgelehnt = await lauf({ action: 'delete-pattern', id: '5' }, true);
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
