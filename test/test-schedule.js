process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret';
process.env.DB_PATH = ':memory:';

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import express from 'express';
import { get } from '../server/db.js';
import scheduleRouter, { isStillReferenced, validateFieldValues, fieldValuesFor } from '../server/routes/schedule.js';
import { cyclePosition, resolveEntries } from '../server/services/schedule.js';
import { pageSource } from './page-files.js';
import { litDocument, nodesMarkup } from './lit-markup.js';
/**
 * One top-level function of the schedule folder read as a whole: from its signature to the next
 * top-level function. The parts of the cut page stand in file order, not in the order the old
 * single file had, so a slice between two named functions can run backwards (as test-frontend-audit).
 * @param {string} src
 * @param {string} signature
 */
const topFunction = (src, signature) => {
  const start = src.indexOf(signature);
  assert.ok(start > -1, `${signature} not found`);
  const next = src.slice(start + signature.length).search(/\n(?:export )?(?:async )?function /);
  return src.slice(start, next < 0 ? undefined : start + signature.length + next);
};
/**
 * The handler of one `data-action` in the action table of the schedule page: its entry in
 * ACTION_HANDLERS, or the function the entry names, up to its closing brace.
 * @param {string} src
 * @param {string} name
 */
const actionBranch = (src, name) => {
  const table = src.slice(src.indexOf('const ACTION_HANDLERS'));
  const entry = table.indexOf(`\n  '${name}': `);
  assert.ok(entry > -1, `${name}: no entry in ACTION_HANDLERS`);
  const named = /^: (\w+),$/.exec(table.slice(entry + name.length + 5, table.indexOf('\n', entry + 1)));
  if (named) {
    const start = src.search(new RegExp(`\\nasync function ${named[1]}\\(|\\nfunction ${named[1]}\\(`));
    assert.ok(start > -1, `${named[1]} not found`);
    return src.slice(start, src.indexOf('\n}\n', start) + 3);
  }
  return table.slice(entry, table.indexOf('\n  },', entry) + 5);
};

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

// The date arithmetic itself (rangeDifference) is exercised end-to-end by the
// server test above - deleting the middle of a filled range and asserting the
// exact remaining days IS the same computation the client runs locally before
// calling DELETE. This test only pins the wiring: the client groups before
// rendering, an edit reopens with editable bounds instead of a fixed date, and
// a range delete asks first (a single day did not, until it became a group of
// its own - one confirm dialog now covers both, so there is exactly one place
// that can forget to ask before deleting many days at once).
test('the Overrides section groups consecutive same-type days and edits/deletes them as a range', () => {
  const schedulePage = pageSource('schedule');
  assert.match(schedulePage, /function overrideGroups\(overrides = state\.overrides\)/);
  assert.match(schedulePage, /function rangeDifference\(oldFrom, oldTo, newFrom, newTo\)/);
  assert.match(schedulePage, /data-form="override-edit"/);
  // Seit R18 (2026-10-07) ein Eintrag im Mehr-Knopf der Zeile (editDeleteMenu),
  // mit denselben data-Attributen, die action() liest.
  assert.match(schedulePage, /remove: \{ action: 'delete-override-range', attrs: \{ 'data-from': group\.from, 'data-to': group\.to, 'data-user-id': group\.user_id \} \}/);
  assert.match(schedulePage, /overrideGroups\(\)\.find\(/);
  const editBranch = schedulePage.slice(schedulePage.indexOf("form.dataset.form === 'override-edit'"), schedulePage.indexOf('await reloadAfterWrite();', schedulePage.indexOf("form.dataset.form === 'override-edit'")));
  // confirmOverModal(), not confirmModal(): the create/edit form is still open
  // behind this confirm, and confirmModal() force-closes whatever modal is
  // already open (no stacking) before opening its own - it would have silently
  // destroyed every typed field on "Cancel", the only reason to ask at all
  // (see the confirmOverModal comment a few lines above this branch in
  // schedule.js). A loose confirm(Over)?Modal( alternation would stay green
  // even if this regressed back to the destructive variant.
  assert.match(editBranch, /confirmOverModal\(/, 'saving an edited range confirms before writing and deleting, via the non-destructive confirmOverModal (confirmModal would force-close the open form)');
  assert.doesNotMatch(editBranch, /confirmModal\(/, 'must not regress to the destructive confirmModal, which force-closes the still-open form ("confirmOverModal(" itself does not match this literal, so this is a real, separate check)');
  // Review of #1099: confirmOverModal's own default (closeOnConfirm: true)
  // closes the parked form as soon as the user confirms - BEFORE the write
  // below runs. A failed POST would then toast over an already-closed modal,
  // discarding everything typed. closeOnConfirm: false leaves that to the
  // shared success path at the end of saveCreatedSchedule().
  assert.match(editBranch, /confirmOverModal\([\s\S]*closeOnConfirm:\s*false/, 'a failed save must find the form still parked, not already closed by the confirmation itself');
  assert.match(editBranch, /rangeDifference\(/, 'shrinking a range removes what fell outside it, not just fills the new span');
  const deleteBranch = actionBranch(schedulePage, 'delete-override-range');
  assert.match(deleteBranch, /if \(!await confirmRangeDelete\(button\)\) return 'finished';[\s\S]*api\.delete\(/, 'deleting a range confirms first, unlike the old single-day delete');
  assert.match(topFunction(schedulePage, 'function confirmRangeDelete('), /confirmModal\(/);
});

// Review of #1099: the "replace" branch's own fill-range confirmation has the
// identical hazard as the override-edit one above - the POST that can fail
// runs after the user confirms, and confirmOverModal's default would already
// have closed the parked form by then.
test('saving a multi-day "replace" range parks the form through the confirmation, closing only on success', () => {
  const schedulePage = pageSource('schedule');
  const replaceBranch = schedulePage.slice(
    schedulePage.indexOf("} else if (data.mode === 'replace') {"),
    schedulePage.indexOf('\n      } else {', schedulePage.indexOf("} else if (data.mode === 'replace') {")),
  );
  assert.match(replaceBranch, /confirmOverModal\(/, 'a multi-day replace confirms before writing, via the non-destructive confirmOverModal');
  assert.match(replaceBranch, /confirmOverModal\([\s\S]*closeOnConfirm:\s*false/, 'a failed /schedule/overrides/fill must find the form still parked, not already closed by the confirmation itself');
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

// R22 (Critique a3 P2 "zwei Wochenraster", D6): die Uebersicht steht auf dem
// Raster des Kalenders. Die verdichtete Skala (computeActiveHours/
// collapsedMinutes, Live-Test 2026-09-04) ist entfallen: ein Block steht auf
// der vollen 24-Stunden-Achse an seiner Uhrzeit, gerechnet gegen dieselbe
// Stundenhoehe wie die Woche des Kalenders (hourOffset, utils/time-grid.js).
test('R22 D6: ein Block steht an seiner Uhrzeit auf der vollen Achse, eine Nachtschicht in zwei Haelften', async () => {
  const { scheduleDoor: __test } = await import('./schedule-door.js');
  const { hourOffset } = await import('../public/utils/time-grid.js');
  const type = (start_time, end_time) => ({ id: 1, name: 'Frueh', short_code: 'F', color: '#0891b2', start_time, end_time, fields: [] });
  const early = __test.overviewEntryBlock({ user_id: 7, date_key: '2026-10-19', source: 'pattern', shift_type: type('06:00', '14:00') });
  assert.ok(early.includes(`top:${hourOffset(6 * 60)};height:calc(${hourOffset(8 * 60)} - 2px)`), `06-14 steht ab 06:00, acht Stunden hoch: ${early}`);
  assert.match(early, /data-start="360"/, 'der Beginn steht am Block - der Morgen der Ansicht richtet sich nach ihm');
  const lesson = __test.overviewEntryBlock({ user_id: 7, date_key: '2026-10-19', source: 'pattern', shift_type: type('08:00', '08:45') });
  assert.ok(lesson.includes(`height:calc(${hourOffset(45)} - 2px)`), 'eine Schulstunde ist so hoch wie ihre 45 Minuten');
  const night = { user_id: 7, date_key: '2026-10-19', source: 'pattern', shift_type: type('22:00', '06:00') };
  const first = __test.overviewEntryBlock(night);
  assert.ok(first.includes(`top:${hourOffset(22 * 60)};height:calc(${hourOffset(2 * 60)} - 2px)`), 'die erste Haelfte endet an Mitternacht');
  const tail = __test.overviewEntryBlock({ ...night, __continuation: true });
  assert.ok(tail.includes(`top:${hourOffset(0)};height:calc(${hourOffset(6 * 60)} - 2px)`), 'die Fortsetzung beginnt um 00:00 und endet um 06:00');
  assert.doesNotMatch(tail, /data-start=/, 'eine Fortsetzung zaehlt nicht als Beginn des Morgens');
  const free = __test.overviewEntryBlock({ user_id: 7, date_key: '2026-10-19', source: 'pattern', shift_type: null });
  assert.match(free, /schedule-overview__block--allday/, 'ohne Uhrzeit steht der Eintrag in der Ganztagszone');
  const src = pageSource('schedule');
  assert.doesNotMatch(src, /computeActiveHours|collapsedMinutes|OVERVIEW_HOUR_PX/, 'keine zweite, verdichtete Skala neben der des Kalenders');
});

test('R22 D6: die Uebersicht baut Kopf, Achse und Jetzt-Linie aus dem geteilten Zeitraster', async () => {
  const { scheduleDoor: __test } = await import('./schedule-door.js');
  const { todayKey } = await import('../public/shared/date.js');
  __test.setOwnerContext({ users: [{ id: 7, display_name: 'Ada Lovelace' }, { id: 8, display_name: 'Bo Lovelace' }], people: [{ id: 7, display_name: 'Ada Lovelace' }, { id: 8, display_name: 'Bo Lovelace' }], patterns: [{ id: 1 }], me: 7 });
  const st = __test.scheduleState();
  const before = { types: st.types };
  const priorSurname = globalThis.__sharedSurname;
  globalThis.__sharedSurname = (await import('../public/components/user-multi-select.js')).sharedSurname;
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
    assert.equal((nav.match(/class="schedule-overview__stepper"/g) || []).length, 1, 'EIN Zeitraum im Kopf');
    assert.equal((nav.match(/data-action="overview-view-mode"/g) || []).length, 2, 'Woche/Tag im Kopf');
    assert.match(nav, /data-action="overview-people"[^>]*aria-label="schedule\.overviewPeopleCount/, 'die Personenwahl ist ein Knopf, ihre Zahl im Namen');
    assert.doesNotMatch(nav, /user-ms|data-ms-input/, 'keine Chipreihe mehr ueber der Woche');
  } finally {
    globalThis.__sharedSurname = priorSurname;
    Object.assign(st, before);
    __test.setOwnerContext({});
  }
  const src = pageSource('schedule');
  assert.match(src, /import \{[^}]*timeGridDayHeadHtml[^}]*\} from '\/utils\/time-grid\.js'/, 'der Kopf kommt aus dem Zeitraster');
  const calendar = pageSource('calendar');
  assert.match(calendar, /import \{[^}]*timeGridDayHeadHtml[^}]*\} from '\/utils\/time-grid\.js'/, 'derselbe Kopf im Kalender');
  for (const sheet of ['calendar.css', 'schedule.css']) {
    const css = readFileSync(new URL(`../public/styles/${sheet}`, import.meta.url), 'utf8');
    assert.match(css, /@import url\('\/styles\/time-grid\.css'\);/, `${sheet} bindet das geteilte Zeitraster ein`);
  }
});

test('R22 D6: das Raster steht beim Oeffnen auf der laufenden Stunde, der Morgen beginnt mit der ersten Schicht', async () => {
  const { alignedHourScroll } = await import('../public/utils/time-grid.js');
  const h = 56;
  assert.equal(alignedHourScroll({ hour: 15, hourHeight: h, max: 24 * h, visible: 13 * h }), 7 * h, 'Kalender-Regel: morgens ab 07:00');
  assert.equal(alignedHourScroll({ hour: 15, hourHeight: h, max: 24 * h, visible: 13 * h, morning: 6 }), 6 * h, 'eine Fruehschicht um 06:00 steht ganz da');
  assert.equal(alignedHourScroll({ hour: 15, hourHeight: h, max: 24 * h, visible: 13 * h, morning: 9 }), 7 * h, 'nie spaeter als 07:00');
  assert.equal(alignedHourScroll({ hour: 22, hourHeight: h, max: 24 * h, visible: 10 * h, morning: 6 }), 13 * h, 'abends steht die laufende Stunde unten im Bild');
  const src = pageSource('schedule');
  const align = src.slice(src.indexOf('function alignOverviewToNow()'), src.indexOf('function openOverviewPeople()'));
  // R24 S7b: DERSELBE Weg wie die Kalender-Woche, im eigenen Port.
  assert.match(align, /scrollGridToNow\(port, grid, \{ hour: nowFields\(\)\.hour,/, 'geteilter Weg, gerechnet mit der Uhr des Haushalts');
  const calendar = pageSource('calendar');
  assert.match(calendar, /scrollGridToNow\(scroll, body, \{ hour: nowFields\(\)\.hour \}\)/, 'der Kalender geht denselben Weg');
  assert.doesNotMatch(calendar, /function earliestBlockHour\(/, 'keine zweite Morgenregel im Kalender');
  // R22-Sichtpruefung, im Browser gemessen (390x844): heute lag rechts
  // ausserhalb (scrollLeft 0, x 560).
  assert.match(align, /\.schedule-overview__day\[data-date="\$\{todayKey\(\)\}"\]/, 'waagerecht auf heute');
  assert.match(align, /port\.scrollLeft = /, 'das Raster rollt auf heute');
  assert.match(src, /if \(view === 'overview'\) \{\n    if \(step === null\) overviewAlignPending = true;/, 'beim Oeffnen, nicht beim Blaettern');
});

// R24 S7b: die Tab-Leiste unten zaehlt nicht als sichtbar - der geteilte Weg
// zieht den Nachlauf der Shell (`scroll-padding-block-end`) ab, im Kalender
// wie im Schichtplan. Und ein Block, der um 00:00 beginnt (Fortsetzung von
// gestern), setzt den Morgen nicht.
test('R24 S7b: scrollGridToNow rechnet ohne die verdeckte Tab-Leiste, der Morgen ab dem ersten Block', async () => {
  const { scrollGridToNow } = await import('../public/utils/time-grid.js');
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

// R22-F (F1 Punkt 2): nach dem Ladebildlauf beginnt eine laufende Schicht ueber
// dem Bild. Bis R24 S7b rechnete die Seite den Versatz des Titels selbst
// (pinOverviewTitles), weil `position: sticky` am waagerechten Scroller
// haftete, der senkrecht nie rollte. Seit EIN Port beide Achsen rollt, klebt
// der Titel wie im Kalender an der sichtbaren Oberkante - die Zeit darunter.
test('R22-F: der Titel einer Schicht klebt an der sichtbaren Oberkante seines Blocks', async () => {
  const css = readFileSync(new URL('../public/styles/schedule.css', import.meta.url), 'utf8');
  const { eachRule } = await import('./css-rules.js');
  const rules = [...eachRule(css)];
  const title = rules.find((r) => r.selector === '.schedule-overview__lane > .schedule-overview__block > .schedule-overview__block-title');
  assert.match(title?.body ?? '', /position:\s*sticky/);
  assert.match(title?.body ?? '', /(^|[;\s])top:\s*0/, 'der Titel an der Oberkante des Ports');
  const time = rules.find((r) => r.selector === '.schedule-overview__lane > .schedule-overview__block > .schedule-overview__block-time');
  assert.match(time?.body ?? '', /position:\s*sticky/);
  assert.match(time?.body ?? '', /top:\s*calc\(var\(--text-xs\) \* 1\.3\)/, 'die Zeit eine Zeile darunter');
  assert.ok(!rules.some((r) => /--title-shift/.test(r.body)), 'kein gerechneter Versatz mehr');
  const port = rules.find((r) => r.selector === '.schedule-overview__scroll');
  assert.match(port?.body ?? '', /(^|[;\s])overflow:\s*auto/, 'EIN Port rollt beide Achsen - sonst haftete der Titel am falschen');
  const src = pageSource('schedule');
  assert.doesNotMatch(src, /pinOverviewTitles|wireOverviewTitlePins|pinnedTitleShift/, 'keine Rechnung in der Seite');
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

// Extras used to render one row per day even for a range created via
// /extras/fill - the same "nice summary" overrides already had was missing
// here (user feedback). Extras have no ON CONFLICT like overrides though (no
// unique (user_id, date_key) to upsert against), so editing a group can't
// reuse rangeDifference()/fill-in-place - it creates fresh rows for the new
// range first and only deletes the old ids afterwards, so a failed second
// step leaves a duplicate rather than losing data.
test('the Extra shifts section groups consecutive same-type days and edits/deletes them as a range', () => {
  const schedulePage = pageSource('schedule');
  assert.match(schedulePage, /function extraGroups\(extras = state\.extras\)/);
  assert.match(schedulePage, /data-form="extra-edit-range"/);
  // Seit R18 (2026-10-07) Eintraege im Mehr-Knopf der Zeile (editDeleteMenu).
  assert.match(schedulePage, /edit: \{ action: 'edit-extra-range', attrs: \{ 'data-ids': group\.ids\.join\(','\) \} \}/);
  assert.match(schedulePage, /remove: \{ action: 'delete-extra-range', attrs: \{ 'data-ids': group\.ids\.join\(','\), 'data-user-id': group\.user_id, 'data-from': group\.from, 'data-to': group\.to \} \}/);
  assert.match(schedulePage, /extraGroups\(\)\.find\(/);
  assert.doesNotMatch(schedulePage, /function openExtraEditModal\(/, 'the single-row edit modal is fully replaced by the group modal');
  assert.doesNotMatch(schedulePage, /data-action="edit-extra"/, 'no single-row edit action should remain');

  const groupsFn = schedulePage.slice(schedulePage.indexOf('function extraGroups('), schedulePage.indexOf('function extraRows()'));
  assert.match(groupsFn, /reminder_offset_minutes/, 'grouping must not merge extras with different reminder offsets into one row');

  const editBranch = schedulePage.slice(schedulePage.indexOf("form.dataset.form === 'extra-edit-range'"), schedulePage.indexOf('await load();', schedulePage.indexOf("form.dataset.form === 'extra-edit-range'")));
  assert.match(editBranch, /api\.post\('\/schedule\/extras'/, 'a single-day edit still uses the plain create endpoint');
  assert.match(editBranch, /api\.post\('\/schedule\/extras\/fill'/, 'a multi-day edit still uses the fill endpoint');
  assert.match(editBranch, /data\.ids\.split\(','\)/, 'the old ids are deleted individually, extras have no range-delete endpoint');
  const postIndex = editBranch.indexOf("api.post('/schedule/extras");
  const deleteIndex = editBranch.indexOf('api.delete');
  assert.ok(postIndex < deleteIndex, 'the new rows must be created before the old ones are deleted, so a failed create never loses data');

  const deleteBranch = actionBranch(schedulePage, 'delete-extra-range');
  assert.match(deleteBranch, /if \(!await confirmRangeDelete\(button\)\) return 'finished';[\s\S]*deleteUnlessGone\(/, 'deleting a range confirms first, matching the override range delete');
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

// The three library tabs (shift types, patterns, overrides) are one module,
// not three, and their empty states used to say otherwise: overrides fell back
// to a bare paragraph while its siblings already used the shared
// emptyStateHTML grammar (icon, title, description, CTA). Caught after a user
// noticed the mismatch directly - the same regression an add-only PR review
// would not catch, since a bare `<p>` still renders "something."
test('all three Schedule library tabs share the same empty-state grammar', () => {
  const schedulePage = pageSource('schedule');
  assert.match(schedulePage, /function emptyOverrideState\(\)/);
  const emptyOverrideBody = schedulePage.slice(schedulePage.indexOf('function emptyOverrideState'), schedulePage.indexOf('function overrideRows'));
  assert.match(emptyOverrideBody, /emptyStateHTML\(/, 'overrides must use the shared empty-state component, like patterns and shift types');
  assert.doesNotMatch(schedulePage, /if \(!groups\.length\) return '<p>'/, 'the old bare-paragraph empty state must not come back');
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
  const schedulePage = pageSource('schedule');
  const presetsBlock = schedulePage.slice(schedulePage.indexOf('const SHARED_PRESETS'), schedulePage.indexOf(']);') + 3);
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
  const schedulePage = pageSource('schedule');
  assert.match(schedulePage, /const PRESET_TEMPLATES = Object\.freeze\(\{/);
  assert.match(schedulePage, /work: Object\.freeze\(\[/);
  assert.match(schedulePage, /school: Object\.freeze\(\[/);
  assert.match(schedulePage, /university: Object\.freeze\(\[/);
  assert.match(schedulePage, /const QUICKSTART_TEMPLATES = \[\['work', 'schedule\.templateWork'\], \['school', 'schedule\.templateSchool'\], \['university', 'schedule\.templateUniversity'\]\];/);
  assert.match(schedulePage, /'data-action': 'quick-start-shifts', 'data-template': key/, 'the empty state builds one quickstart action per still-visible template');
  assert.match(schedulePage, /data-action="quick-start-shifts" data-template="\$\{template\}"/, 'the persistent header picker offers the same still-visible templates, not just the empty state');

  const handler = actionBranch(schedulePage, 'quick-start-shifts');
  assert.doesNotMatch(handler, /if \(state\.types\.length\) return;/, 'a second template must not be blocked just because a first one already ran');
  assert.match(handler, /if \(presetAlreadyThere\(preset, existing\)\) continue;/, 're-running (or a second) template must skip what already exists, not error or duplicate');
});

// Which templates are even offered is itself a household-wide preference
// (server/routes/preferences.js#schedule_hidden_templates) - a household that
// only needs Work shouldn't see School/University buttons forever. Both
// entry points (empty state and the persistent header) must respect it, and
// hiding every template must not leave a broken empty wrapper behind.
test('the quickstart template list is filtered by the household schedule_hidden_templates preference', () => {
  const schedulePage = pageSource('schedule');
  assert.match(schedulePage, /function visibleQuickstartTemplates\(\)/);
  assert.match(schedulePage, /const hidden = new Set\(state\.hiddenTemplates \?\? \[\]\);/);
  assert.match(schedulePage, /QUICKSTART_TEMPLATES\.filter\(\(\[key\]\) => !hidden\.has\(key\)\)/);
  assert.match(schedulePage, /visibleQuickstartTemplates\(\)\.map/, 'the empty state must consume the filtered list, not the raw one');
  // App-weite UX-Durchsicht 2026-09-12 (Batch 4): das Header-Picker-Markup
  // wechselte von `.segmented` (Umschalter-Optik fuer einmalige Aktionen, ein
  // Missbrauch des Idioms) auf eine schlichte Knopfreihe - die Bedingung
  // ("kein leerer Wrapper, sobald jede Vorlage ausgeblendet ist") gilt unveraendert.
  assert.match(schedulePage, /state\.types\.length && visibleQuickstartTemplates\(\)\.length\s*\? html`<div class="schedule-quickstart-actions schedule-quickstart-actions--more"/, 'the picker below the list must not render an empty wrapper once every template is hidden');
  assert.match(schedulePage, /hiddenTemplates: Array\.isArray\(householdPrefs\.data\?\.schedule_hidden_templates\)/, 'load() must read the household preference, not just default to showing everything');
});

// The icon-picker button is wired twice, on purpose: the create modal hangs
// off document.body (openScheduleCreateModal's onSave attaches directly,
// root's click delegate never reaches it), the inline shift-type edit form
// lives inside `root` and goes through action()'s delegate instead. Missing
// either wiring leaves that form's icon button doing nothing on click.
test('the shift-type icon picker is wired for both the create modal and inline edit', () => {
  const schedulePage = pageSource('schedule');
  assert.match(schedulePage, /async function pickShiftIcon\(button\)/);
  assert.match(schedulePage, /data-action="pick-shift-icon"/);
  assert.match(schedulePage, /querySelector\('\[data-action="pick-shift-icon"\]'\)\?\.addEventListener\('click'/, 'the create modal must attach its own listener - root\'s delegate cannot reach it');
  assert.match(actionBranch(schedulePage, 'pick-shift-icon'), /await pickShiftIcon\(button\)/, 'the inline edit form relies on the action() delegate');
  assert.match(schedulePage, /import\('\/components\/icon-picker\.js'\)/, 'reuses the shared icon picker rather than a new dialog');
});

// Overrides (replaces what a pattern says for a day) and extras (adds
// alongside it) are NOT folded into the same tab because they're the same
// thing - a separate Overrides tab was removed in favor of one Patterns tab
// showing all three lists (patterns, overrides, extras) and one create modal
// with a single upfront 3-way mode picker (pattern / replace / add) instead
// of two nested toggles - each mode lives in its own <fieldset> that's
// `disabled` whenever it isn't the active mode, so FormData and native
// validation both skip the inactive fields automatically (a hidden-but-still-
// required field previously blocked Save silently - see the git history for
// the repro).
test('the Patterns tab folds patterns, overrides, and extras into one tab and one 3-way create modal', () => {
  const schedulePage = pageSource('schedule');
  const tabsBlock = schedulePage.slice(schedulePage.indexOf('const tabs = ['), schedulePage.indexOf('];', schedulePage.indexOf('const tabs = [')));
  assert.doesNotMatch(tabsBlock, /'overrides'/, 'overrides must not be its own tab anymore');
  assert.match(tabsBlock, /'shifts'/);
  assert.match(tabsBlock, /'patterns'/);
  assert.match(tabsBlock, /'statistics'/);

  // Seit R14 (P4) rendert der Planung-Zweig ueber planningPanel() - die Regel
  // (drei Abschnitte in EINEM Tab) gilt fuer dessen Rumpf.
  assert.match(schedulePage.slice(schedulePage.indexOf("activeView === 'patterns'"), schedulePage.indexOf(': renderStatistics()')), /planningPanel\(\)/);
  const patternsBranch = topFunction(schedulePage, 'function planningPanel()');
  assert.match(patternsBranch, /schedule-library--patterns/);
  assert.match(patternsBranch, /schedule-library--overrides/, 'the overrides list must render inside the patterns branch, not a separate view');
  assert.match(patternsBranch, /schedule-library--extras/, 'the extras list must render inside the patterns branch, not a separate view');
  // App-weite UX-Durchsicht 2026-09-12 (Batch 4): der Abschnittskopf trug
  // frueher einen EIGENEN, immer sichtbaren Anlege-Knopf hier - das duplizierte
  // sich mit der eigenen Leerzustand-CTA (nur ohne Eintraege) und dem globalen
  // FAB. Siehe die eigene Test-Gruppe unten ("consolidated add affordances")
  // fuer die volle Begruendung; hier nur die Gegenprobe, dass der Kopf selbst
  // keinen eigenen Knopf mehr traegt.
  assert.doesNotMatch(patternsBranch, /data-action="open-create-override"/);
  assert.doesNotMatch(patternsBranch, /data-action="open-create-extra"/);

  const modalFn = schedulePage.slice(schedulePage.indexOf("function openScheduleCreateModal"), schedulePage.indexOf('async function saveCreatedSchedule'));
  assert.match(modalFn, /name="mode"/, 'a hidden field must carry the active mode');
  assert.match(modalFn, /\[\['pattern', 'schedule\.pattern'\], \['replace', 'schedule\.override'\], \['add', 'schedule\.extraBadgeLabel'\]\]/, 'the 3-way mode picker must offer pattern/replace/add');
  assert.match(modalFn, /data-mode="\$\{value\}"/, 'each segmented button must carry its own mode via data-mode');
  assert.match(modalFn, /data-field="mode-pattern"/);
  assert.match(modalFn, /data-field="one-time-shared"/);
  assert.match(modalFn, /data-field="mode-replace"/);
  assert.match(modalFn, /data-field="mode-add"/);
  // Every non-active fieldset must ship `disabled` in its initial markup too,
  // not just `hidden` - `hidden` alone is exactly the bug that shipped.
  assert.match(modalFn, /data-field="mode-pattern" \?hidden=\$\{mode !== 'pattern'\} \?disabled=\$\{mode !== 'pattern'\}/);
  assert.match(modalFn, /setGroup\('mode-pattern', mode === 'pattern'\)/, 'the mode-switch handler must toggle disabled, not just hidden');
  assert.match(modalFn, /typeOptions\(null\)/, 'the replace-mode type select must include the free-day option (default includeFree=true)');
  assert.match(modalFn, /typeOptions\(null, false\)/, 'the add-mode type select must exclude the free-day option - an extra always names a real shift');

  const saveFn = topFunction(schedulePage, 'async function saveCreatedSchedule');
  assert.match(saveFn, /data\.mode === 'pattern'/, 'must branch on the pattern mode');
  assert.match(saveFn, /data\.mode === 'replace'/, 'must branch on the replace mode');
  assert.match(saveFn, /api\.post\('\/schedule\/patterns', data\)/, 'pattern branch still posts a pattern');
  assert.match(saveFn, /api\.put\('\/schedule\/overrides\/'/, 'replace branch still posts an override');
  assert.match(saveFn, /api\.post\('\/schedule\/extras', /, 'add branch still posts an extra');
  assert.doesNotMatch(schedulePage, /function openExtraCreateModal/, 'the standalone extras-only create modal must be fully replaced by the unified one');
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

// Rebuilding .schedule-body on every renderPage() call can destroy whatever
// currently holds focus (e.g. the Statistics tab's own persistent form
// controls, which trigger a render on every change) - losing focus resets it
// to <body>, and the browser scrolls the tab's port back to the top. Since
// R24 S7b every tab scrolls in its OWN port (`.page-scrollport` inside
// .schedule-body), so renderPage() snapshots that port's position before the
// rebuild and writes it onto the new port after it - for the same tab only.
test('renderPage() preserves the tab port scroll position across its own DOM rebuild', () => {
  const schedulePage = pageSource('schedule');
  const body = topFunction(schedulePage, 'function renderPage()');
  assert.match(body, /const oldPort = root\?\.querySelector\('\.schedule-body \.page-scrollport'\);/);
  assert.match(body, /const keep = sameView && oldPort \? \{ top: oldPort\.scrollTop, left: oldPort\.scrollLeft \} : null;/, 'the same tab keeps its position, a new tab starts at the top');
  assert.match(body, /port\.scrollTop = keep\.top;/, 'must restore the scroll position after the DOM rebuild completes');
  assert.doesNotMatch(body, /getElementById\('main-content'\)/, 'the page itself no longer scrolls');
  const saveIndex = body.indexOf('const keep = ');
  const rebuildIndex = body.indexOf('body.replaceChildren(content)');
  const restoreIndex = body.indexOf('port.scrollTop = keep.top;');
  assert.ok(saveIndex < rebuildIndex && rebuildIndex < restoreIndex, 'save must happen before the rebuild and restore must happen after it, not interleaved');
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

test('the weekly-hours target is a per-user preference, fetched and saved through /schedule/preferences', () => {
  const schedulePage = pageSource('schedule');
  assert.match(schedulePage, /api\.get\('\/schedule\/preferences'\)/, 'die Auswertung liest die Wochenstunden weiter');
  // Seit R14 (A2 P2-3) steht das Feld im Modulblatt, nicht mehr im Tab.
  const settingsPage = readFileSync(new URL('../public/settings/pages/personal-schedule.js', import.meta.url), 'utf8');
  assert.match(settingsPage, /api\.get\('\/schedule\/preferences'\)/);
  assert.match(settingsPage, /save\(\{ weeklyHours: hours \}\)/);
  assert.match(settingsPage, /id="schedule-weekly-hours"/);
});

test('the Statistics tab offers a print action that leaves nav/tabs/filters off the page', () => {
  const schedulePage = pageSource('schedule');
  assert.match(schedulePage, /data-action="print-statistics"/);
  assert.match(schedulePage, /window\.print\(\)/);
  const scheduleCss = readFileSync(new URL('../public/styles/schedule.css', import.meta.url), 'utf8');
  const printBlock = scheduleCss.slice(scheduleCss.indexOf('@media print'));
  assert.match(printBlock, /\.schedule-tabs/, 'the tab bar has no purpose on a single printed view');
  assert.match(printBlock, /\.schedule-stat-filter-actions/, 'Save/Print buttons must not print themselves');
});

// R23 D14: Zeitbloecke sind die Vorgabe, die kompakten Chips eine bewusste Wahl;
// die Striche im Monat haben eine Legende im Filterblatt.
test('calendar defaults to Schedule time blocks, keeps compact strips as a choice, and keeps 24-hour shifts in their start-day strip', () => {
  const calendarPage = pageSource('calendar');
  assert.match(calendarPage, /scheduleDisplay: 'blocks'/);
  assert.match(calendarPage, /state\.scheduleDisplay = localStorage\.getItem\(SCHEDULE_DISPLAY_KEY\) === 'compact' \? 'compact' : 'blocks';/, 'nur wer Chips gewaehlt hat, behaelt sie');
  assert.match(calendarPage, /t\('schedule\.fullBlocksHint'\)\}<\/p>` \+ scheduleLegendHtml\(\)/, 'die Legende steht im Filterblatt beim Anzeigeschalter');
  const legend = calendarPage.slice(calendarPage.indexOf('function scheduleLegendHtml()'), calendarPage.indexOf('function scheduleLegendHtml()') + 1400);
  assert.match(legend, /class="month-day__shift"/, 'derselbe Strich wie am Tageskopf');
  assert.match(legend, /passesPersonFilters\(scheduleAsAssignable\(entry\)\)/, 'nur was die Personenwahl zeigt');
  assert.match(calendarPage, /schedule-entry__start/);
  assert.match(calendarPage, /function scheduleIsFullDayShift\(entry: CalendarScheduleEntry\): boolean/);
  assert.match(calendarPage, /scheduleHasTimes\(entry\) && !scheduleIsFullDayShift\(entry\)/);
  assert.match(calendarPage, /!scheduleHasTimes\(entry\) \|\| scheduleIsFullDayShift\(entry\)/);
});


test('schedule statistics tab uses the computed entries API and includes overnight and 24-hour durations', () => {
  const schedulePage = pageSource('schedule');
  assert.match(schedulePage, /\['statistics', t\('schedule\.statistics'\)\]/);
  assert.match(schedulePage, /\/schedule\/entries\?from=/);
  assert.match(schedulePage, /if \(end <= start\) end \+= 24 \* 60/);
  assert.match(schedulePage, /monthBounds\(statistics\.monthFrom\)/);
  assert.match(schedulePage, /yuvomi-datepicker required name="from" type="date"/);
  const submitHandler = schedulePage.slice(schedulePage.indexOf('async function submitForm'), schedulePage.indexOf('async function action'));
  assert.match(submitHandler, /form\.dataset\.form === 'statistics'/);
  assert.match(submitHandler, /formValue\(form, 'from'/);
  assert.match(submitHandler, /await refreshStatistics\(\)/);
  assert.match(schedulePage, /schedule-stat-loading/);
  assert.match(schedulePage, /class="segmented schedule-stat-range__choices"/);
});


test('Schedule uses the full desktop module shell and responsive library/statistics grids', () => {
  const schedulePage = pageSource('schedule');
  const scheduleCss = readFileSync(new URL('../public/styles/schedule.css', import.meta.url), 'utf8');
  assert.doesNotMatch(schedulePage, /page-measure--narrow schedule-page/);
  // Die Wurzel traegt die Modulklasse; seit dem Kompositionssystem stehen die
  // Layout-Primitives daneben (app-page app-page--full). Geprueft wird die Sache -
  // die Seite ist als schedule-page ausgezeichnet -, nicht die Schreibweise, sonst
  // wird dieser Guard bei jeder korrekten Erweiterung des Wurzelmarkups rot.
  assert.match(schedulePage, /<div class=\"schedule-page(?:\s[^\"]*)?\"/);
  assert.match(schedulePage, /schedule-library--shifts/);
  assert.match(scheduleCss, /container: schedule-page \/ inline-size/);
  assert.match(scheduleCss, /@container schedule-page \(min-width: 720px\)/);
  assert.match(scheduleCss, /@container schedule-page \(min-width: 900px\)/);
  assert.match(scheduleCss, /schedule-stat-dates/);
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

test('saving a pattern from its edit dialog prechecks cycle_length against the days IN THE DIALOG before PUTting, field-level not toast', () => {
  const schedulePage = pageSource('schedule');
  const start = schedulePage.indexOf('async function savePatternEdit(event) {');
  assert.ok(start !== -1, 'savePatternEdit() must exist');
  const branch = schedulePage.slice(start, schedulePage.indexOf('\n}\n', start));
  assert.match(branch, /const days = collectPatternDays\(form\);/);
  assert.match(branch, /patternDaysExceedingCycleLength\(days\.filter\(\(day\) => day\.shift_type_id != null\), data\.cycle_length\)/);
  assert.match(branch, /reportFieldError\(form\.querySelector\('\[name="cycle_length"\]'\), t\('schedule\.cycleLengthTooShort', conflict\)\)/);
  assert.match(branch, /if \(conflict\) \{[\s\S]*return;\s*\}/, 'a detected conflict must bail out before the PUT');
  assert.doesNotMatch(branch.slice(0, branch.indexOf('return;', branch.indexOf('if (conflict)'))), /api\.put\(/, 'no PUT may fire before the precheck has passed');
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

test('delete-shift now confirms before deleting, naming the type, like the other destructive actions', () => {
  const schedulePage = pageSource('schedule');
  const branch = actionBranch(schedulePage, 'delete-shift');
  assert.match(branch, /confirmModal\(/, 'must gate through the shared confirm dialog like delete-pattern/delete-custom-field');
  assert.match(branch, /danger:\s*true/);
  assert.match(branch, /detail:\s*t\('schedule\.deleteShiftTypeDetail'/);
  assert.match(branch, /if \(!confirmed\) return 'finished';/);
  // Das Loeschen darf erst NACH der Rueckfrage stehen (seit #1909 ueber
  // deleteUnlessGone: schon geloescht zaehlt als geloescht).
  const deleting = branch.indexOf('await deleteUnlessGone(`/schedule/shift-types/');
  assert.ok(deleting > -1, 'der Loeschaufruf steht nicht mehr da');
  assert.ok(branch.indexOf("if (!confirmed) return 'finished';") < deleting);
});

test('a mode-only switch in the Add-entry modal is excluded from the dirty comparison (S-14)', () => {
  const schedulePage = pageSource('schedule');
  assert.match(schedulePage, /name="mode" \$\{fieldDefault\(mode\)\} data-dirty-ignore>/,
    'the mode hidden field must opt out of the dirty comparison, otherwise a bare segment switch reads as unsaved input');

  const modalPage = readFileSync(new URL('../public/components/modal.js', import.meta.url), 'utf8');
  const serializeFn = modalPage.slice(modalPage.indexOf('function serializeForm'), modalPage.indexOf('function isFormDirty'));
  assert.match(serializeFn, /:not\(\[data-dirty-ignore\]\)/, 'serializeForm must exclude opted-out fields from the dirty snapshot/comparison');
});

test('an inverted or incomplete custom statistics range never fetches and never sets the generic error state (S-06)', () => {
  const schedulePage = pageSource('schedule');
  const fn = topFunction(schedulePage, 'async function refreshStatistics');
  assert.match(fn, /if \(!bounds\) \{[\s\S]*?return;\s*\}/, 'an invalid range must return early, not throw');
  assert.doesNotMatch(fn.slice(0, fn.indexOf('const userId')), /api\.get/, 'no fetch must happen before the bounds check passes');
  assert.doesNotMatch(fn, /throw new Error/, 'an invalid range is no longer reported as a thrown error (that surfaced as the generic connection-error tile)');

  assert.match(schedulePage, /formField\(t\('schedule\.rangeFrom'\), html`<yuvomi-datepicker required name="from"/, 'the custom-range field must use rangeFrom/rangeTo, not the pattern-vocabulary validFrom/validUntil');
  assert.match(schedulePage, /formField\(t\('schedule\.rangeTo'\), html`<yuvomi-datepicker required name="to"/);
});

// Review of #1099, finding 5: switching the statistics-range preset reset
// range/entries/bounds but never bumped statisticsRequestId nor `error` -
// an in-flight request from BEFORE the switch still passed its
// `statisticsRequest === statisticsRequestId` check in refreshStatistics()
// and drew the OLD range's numbers under the NEW range choice, and a prior
// error state survived the switch. Fix mirrors the Overview tab's own
// week-flip race (++overviewRequestId), which the review's "Verified"
// section already confirmed correct - same pattern, same file, so this test
// checks BOTH branches carry it, not just the new one, to catch either
// regressing independently.
test('switching the statistics range outdates any request in flight, matching the Overview week-flip race (S-06/S-14, #1099 finding 5)', () => {
  const schedulePage = pageSource('schedule');
  const rangeBranch = actionBranch(schedulePage, 'statistics-range');
  // Comments stripped before matching - this test's own explanatory comment
  // right above the code (added alongside the fix) uses the words
  // "++overviewRequestId" and "error: false" in prose, which would otherwise
  // satisfy the regexes below even if the real code regressed.
  // R9 M11: the segment and the narrow <select> share ONE setter, so the
  // guarantees are checked on it - and both entry points must go through it.
  assert.match(rangeBranch.replace(/^\s*\/\/.*$/gm, ''), /setStatisticsRange\(button\.dataset\.range\)/, 'the segment must switch through setStatisticsRange()');
  const changeBranch = schedulePage.slice(schedulePage.indexOf("event.target.matches('.schedule-stat-range__select')"));
  assert.match(changeBranch.slice(0, 300), /setStatisticsRange\(event\.target\.value\)/, 'the narrow select must switch through the same setter');
  // Review on #1493: moving "My settings" out of this handler left
  // `if (select) {} else if (select) { setStatisticsRange(...) }` - the call
  // stood within 300 characters but in a branch that can never run, so on a
  // phone the range select did nothing. The FIRST branch on the select must
  // carry the call, and the handler tests the select once.
  assert.match(changeBranch.replace(/^\s*\/\/.*$/gm, ''), /^event\.target\.matches\('\.schedule-stat-range__select'\)\)\s*\{\s*setStatisticsRange\(event\.target\.value\)/,
    'the first branch on the narrow select must switch the range, not an empty body');
  assert.equal(schedulePage.split("event.target.matches('.schedule-stat-range__select')").length - 1, 1,
    'the change handler tests the narrow select once - a second test is a dead branch');
  const setter = schedulePage.slice(schedulePage.indexOf('function setStatisticsRange('), schedulePage.indexOf('function renderStatistics('));
  const rangeCode = setter.replace(/^\s*\/\/.*$/gm, '').replace(/\/\*\*[\s\S]*?\*\//g, '');
  assert.match(rangeCode, /\+\+statisticsRequestId/, 'the range switch must bump the request generation counter, exactly like overview-week bumps ++overviewRequestId');
  assert.match(rangeCode, /error:\s*false/, 'a stale error state from before the switch must not survive it');

  const overviewBranch = actionBranch(schedulePage, 'overview-week');
  assert.match(overviewBranch, /await activateView\('overview'(?:, \{[^}]*\})?\)/, 'overview-week must route back through activateView(), which itself owns ++overviewRequestId - unlike statistics-range it does not need its own bump here');
});

test('R17/E1: shift types and plans are rows, edited in the create dialog with ONE save - no accordion, no inline form', async () => {
  const { installMiniDom } = await import('./mini-dom.js');
  installMiniDom();
  const { scheduleDoor: __test } = await import('./schedule-door.js');
  // setOwnerContext() ersetzt den Zustand: erst danach greifen.
  __test.setOwnerContext({ users: [{ id: 7, display_name: 'Ada' }], me: 7, mayManageOthers: true });
  const st = __test.scheduleState();
  const before = { types: st.types, patterns: st.patterns };
  try {
    st.types = [{ id: 3, name: 'Frueh', short_code: 'F', color: '#0891b2', start_time: '06:00', end_time: '14:00', created_by: 7, fields: [] }];
    st.patterns = [{ id: 9, user_id: 7, name: 'Wechselschicht', anchor_date: '2026-10-05', cycle_length: 7, is_active: 1, days: [{ position: 0, shift_type_id: 3, field_values: {} }] }];
    const typeRow = __test.shiftTypeRow(st.types[0]);
    const patternRow = __test.patternRow(st.patterns[0]);
    for (const [name, row] of [['shift type', typeRow], ['plan', patternRow]]) {
      assert.match(row, /^<div class="list-row /, `${name}: a list row like overrides and extra shifts`);
      assert.doesNotMatch(row, /<details|<summary|<form|<input|<select/, `${name}: the row carries no accordion and no inline form`);
    }
    assert.match(typeRow, /data-action="edit-shift-type" data-id="3"/);
    assert.match(typeRow, /data-action="delete-shift" data-id="3"/);
    assert.match(patternRow, /data-action="edit-pattern" data-id="9"/);
    assert.match(patternRow, /data-action="delete-pattern" data-id="9"/);
    assert.match(__test.planningPanel(), /<div class="row-carrier"><div class="list-row schedule-pattern-row"/, 'the plans stand in a row carrier');

    // The day editor that used to live in the card, now a block of the dialog.
    const editor = __test.patternDaysEditorHtml(st.patterns[0], true);
    assert.equal((editor.match(/data-day-group="/g) || []).length, 7, 'one group per cycle day');
    assert.doesNotMatch(editor, /data-action="save-days"|<button[^>]*type="submit"/, 'the day editor has no save button of its own');
  } finally {
    Object.assign(st, before);
    __test.setOwnerContext({});
  }

  const schedulePage = pageSource('schedule');
  assert.doesNotMatch(schedulePage, /<details class="card schedule-details"|data-action="save-days"|data-action="save-shift-fields"/, 'no accordion card and no second save button anywhere');
  for (const fn of ['openShiftTypeEditModal', 'openPatternEditModal']) {
    const start = schedulePage.indexOf(`function ${fn}(`);
    const body = schedulePage.slice(start, schedulePage.indexOf('\n}\n', start));
    assert.match(body, /class="form-stack schedule-modal-form"/, `${fn}: the form class of the create dialog`);
    assert.match(body, /modal-panel__footer modal-panel__footer--plain/, `${fn}: the footer of the create dialog`);
    assert.equal((body.match(/type="submit"/g) || []).length, 1, `${fn}: exactly one save`);
    assert.match(body, /openModal\(\{/);
  }
  // One save writes both halves.
  const saveType = schedulePage.slice(schedulePage.indexOf('async function saveShiftTypeEdit('), schedulePage.indexOf('function openPatternEditModal('));
  assert.match(saveType, /api\.put\(`\/schedule\/shift-types\/\$\{id\}`, formData\(form\)\);[\s\S]*api\.put\(`\/schedule\/shift-types\/\$\{id\}\/fields`, \{ fields \}\)/);
  // Typing the cycle length runs on every keystroke (7 -> "1" -> "14"). Days
  // beyond the typed length are hidden, never removed: removed groups came
  // back empty and Save wrote them over the assigned ones (review of #1767).
  const sync = topFunction(schedulePage, 'function syncPatternDayGroups(form) {');
  assert.ok(sync.length > 0, 'syncPatternDayGroups() must exist');
  assert.doesNotMatch(sync.replace(/\/\*[\s\S]*?\*\//g, ''), /\.remove\(\)/, 'no day group is removed while typing');
  assert.match(sync, /group\.hidden = Number\(group\.dataset\.dayGroup\) >= cycleLength/);
  assert.match(schedulePage, /form\.querySelectorAll\('\[data-day-group\]:not\(\[hidden\]\) \[data-day-row\]'\)/, 'hidden days are not collected');
  // Seit R21 S9a die EINE globale [hidden]-Regel (reset.css, D13).
  assert.ok((await import('./css-rules.js')).globalHiddenRule(), 'ein ausgeblendeter Tag verschwindet');
  // Half written (review of #1767): when the fields request fails after the
  // type was saved, the page reloads the server state instead of staying stale.
  assert.match(saveType, /typeSaved = true;/);
  assert.match(saveType, /catch \(error\) \{[\s\S]*if \(typeSaved\) \{[\s\S]*await reloadAfterWrite\(\); renderPage\(\);/);
  const savePattern = topFunction(schedulePage, 'async function savePatternEdit(');
  assert.match(savePattern, /for \(const step of patternSaveOrder\(pattern\.cycle_length, data\.cycle_length\)\)/);
  assert.match(savePattern, /api\.put\(`\/schedule\/patterns\/\$\{id\}`, data\)/);
  assert.match(savePattern, /api\.put\(`\/schedule\/patterns\/\$\{id\}\/days`, \{ days \}\)/);

  // The server refuses a cycle length that excludes stored days, and days
  // beyond the stored length: shrinking writes the days first, growing the plan first.
  assert.deepEqual(__test.patternSaveOrder(7, 5), ['days', 'pattern']);
  assert.deepEqual(__test.patternSaveOrder(7, 8), ['pattern', 'days']);
  assert.deepEqual(__test.patternSaveOrder(7, 7), ['pattern', 'days']);

  const css = readFileSync(new URL('../public/styles/schedule.css', import.meta.url), 'utf8');
  assert.doesNotMatch(css, /\.schedule-details/, 'the accordion card has no rules left');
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

test('a new ACTIVE pattern creation and re-activating one via the Active toggle both guard against silently outranking an existing active pattern (S-05)', () => {
  const schedulePage = pageSource('schedule');
  const createBranch = schedulePage.slice(
    schedulePage.indexOf("if (data.mode === 'pattern') {"),
    schedulePage.indexOf("} else if (data.mode === 'replace') {"),
  );
  assert.match(createBranch, /findOverlappingActivePattern\(state\.patterns, data\.user_id, data\.valid_from \|\| null, data\.valid_until \|\| null\)/);
  assert.match(createBranch, /confirmOverModal\(/, 'the Add-entry modal is still open, so the guard must park it (confirmOverModal), not destroy it');
  assert.match(createBranch, /confirmOverModal\([\s\S]*closeOnConfirm:\s*false/, 'a failed POST /schedule/patterns must find the Add-entry modal still parked, not already closed by the confirmation itself');
  assert.ok(createBranch.indexOf('if (!confirmed) return;') < createBranch.indexOf("await api.post('/schedule/patterns', data);"));

  const start = schedulePage.indexOf('async function savePatternEdit(event) {');
  const updateBranch = schedulePage.slice(start, schedulePage.indexOf('\n}\n', start));
  assert.match(updateBranch, /data\.is_active && !pattern\.is_active/, 'the guard must only fire on an off -> on transition, not on every save');
  assert.match(updateBranch, /findOverlappingActivePattern\(state\.patterns, pattern\.user_id, data\.valid_from \|\| null, data\.valid_until \|\| null, pattern\.id\)/);
  // Since R17 the plan is edited in a dialog: the question must park it, and a
  // failed PUT must find the typed fields still there.
  assert.match(updateBranch, /confirmOverModal\([\s\S]*closeOnConfirm:\s*false/);
  assert.doesNotMatch(updateBranch, /\bconfirmModal\(/, 'confirmModal would close the edit dialog and drop what was typed');
  assert.ok(updateBranch.indexOf('if (!confirmed) return;') < updateBranch.indexOf('api.put('));
});

// R17/E1: a write reloads through ONE helper. The comparison view is the start
// tab now, and a shift type or plan created from there has to appear in its
// grid without a tab change - reloadAfterWrite() refetches the week as well.
test('every write reloads through reloadAfterWrite(), which also refreshes the comparison week', () => {
  const schedulePage = pageSource('schedule');
  const loads = [...schedulePage.matchAll(/^\s*await load\(\);$/gm)];
  assert.equal(loads.length, 2, 'load() is awaited in reloadAfterWrite() and in render(), nowhere else');
  const start = schedulePage.indexOf('async function reloadAfterWrite() {');
  const helper = schedulePage.slice(start, schedulePage.indexOf('\n}\n', start));
  assert.match(helper, /await load\(\);\s*\n\s*if \(activeView !== 'overview'\) return;\s*\n\s*const requestId = \+\+overviewRequestId;\s*\n\s*try \{ await refreshOverview\(\); \}/);
  // Behind a write it runs through reloadAfterSave() (#2069): a failed reload
  // there is not a failed save.
  assert.ok((schedulePage.match(/await (?:reloadAfterSave\(\(\) => )?reloadAfterWrite\(\)\)?;/g) || []).length >= 6, 'the save, delete and quick-start paths all go through it');
});

test('R17/E1 + D3: the first visit lands on the comparison view - an empty household on "Shift types" (Critique 2026-10-16)', () => {
  const schedulePage = pageSource('schedule');
  const renderFn = schedulePage.slice(schedulePage.indexOf('export async function render'), schedulePage.indexOf('export async function update'));
  const branchStart = renderFn.indexOf('} else if (!initialViewDecided) {');
  assert.ok(branchStart !== -1, 'the fallback branch must exist for a bare-root visit with no explicit deep link');
  const fallbackBranch = renderFn.slice(branchStart, renderFn.indexOf('initialViewDecided = true;', branchStart) + 30);
  // An empty household (nothing to compare, nothing planned) starts where the
  // FAB "+ Shift type" is the one way forward - the comparison view is a
  // read-only tab without a FAB, and landed a first-time user on four equal
  // buttons (Critique 2026-10-16, Jordan).
  assert.match(fallbackBranch, /\n\s*activeView = planningNeedsShiftTypes\(\) \? 'shifts' : 'overview';\n/);
  assert.match(fallbackBranch, /initialViewDecided = true;/);

  // The comparison view is the first tab; the tab addresses stay. The tabs
  // live in scheduleHeadHtml() since the load error builds the same head
  // (re-critique 2026-10-17), so the slice starts there.
  const shellFn = schedulePage.slice(schedulePage.indexOf('function scheduleHeadHtml('), schedulePage.indexOf('scheduleTablist = wireTablist('));
  const order = [...shellFn.matchAll(/^\s*\['(\w+)', t\('schedule\.\w+'\)\],$/gm)].map((m) => m[1]);
  assert.deepEqual(order, ['overview', 'shifts', 'patterns', 'statistics']);
  const tabsJs = readFileSync(new URL('../public/utils/schedule-tabs.js', import.meta.url), 'utf8');
  for (const route of ['/schedule', '/schedule/shifts', '/schedule/patterns', '/schedule/statistics', '/schedule/overview']) {
    assert.ok(tabsJs.includes(`'${route}',`), `${route} stays a route`);
  }
});

test('R17/E1: the comparison view opens with your own lane, unless you chose yourself', async () => {
  const { scheduleDoor: __test } = await import('./schedule-door.js');
  const pick = __test.initialOverviewSelection;
  assert.deepEqual(pick({ saved: [], hasSaved: false, eligibleIds: [1, 2, 3], ownId: 2 }), [2], 'never chosen: your own lane');
  assert.deepEqual(pick({ saved: [], hasSaved: false, eligibleIds: [1, 3], ownId: 2 }), [], 'you are not a selectable member: empty as before');
  assert.deepEqual(pick({ saved: [], hasSaved: false, eligibleIds: [1, 2], ownId: null }), []);
  assert.deepEqual(pick({ saved: [], hasSaved: true, eligibleIds: [1, 2, 3], ownId: 2 }), [], 'a cleared selection is a choice and stays empty');
  assert.deepEqual(pick({ saved: [3, 1], hasSaved: true, eligibleIds: [1, 2, 3], ownId: 2 }), [1, 3], 'a saved selection wins, in household order');
  const schedulePage = pageSource('schedule');
  const loadFn = topFunction(schedulePage, 'async function load() {');
  assert.match(loadFn, /selectedIds: initialOverviewSelection\(\{[\s\S]*?hasSaved: hasSavedOverviewSelection\(\),[\s\S]*?ownId: currentUserId,/);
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
      assert.match(nav, /class="schedule-overview__stepper"/, 'with a plan the comparison tools stand in the head');
    } finally {
      __test.setRootForTest(null);
    }
    assert.doesNotMatch(__test.renderOverview(), /schedule-overview--start/, 'with a plan the comparison itself stands');
  } finally {
    Object.assign(st, before);
  }
});

// R24, Critique G1-Schichtplan-P2-2: die Zeile „Heute" klebte auf
// Schichtarten, Planung und Auswertung ohne Abstand unter der Reiterlinie und
// lag auf der Uebersicht ueber dem Bild (die Seite rollt zur laufenden Stunde).
// Heute steht im Raster der Uebersicht; die Konfigurations-Reiter sind ruhig.
test('R24 G1-Schichtplan-P2-2: keine Heute-Zeile ueber den Reitern, der Slot traegt nur die Warnung', async () => {
  const schedulePage = pageSource('schedule');
  assert.doesNotMatch(schedulePage, /schedule-today__|function renderToday\(/, 'keine Heute-Zeile mehr');
  const cardFn = topFunction(schedulePage, 'function renderTodayCard()');
  assert.match(cardFn, /draw\(slot, renderScheduleWarnings\(\)\)/, 'der Slot traegt die Ueberschneidungs-Warnung');
  const { eachRule } = await import('./css-rules.js');
  const rules = [...eachRule(readFileSync(new URL('../public/styles/schedule.css', import.meta.url), 'utf8'))];
  assert.ok(!rules.some((r) => /\.schedule-today(?![-\w])/.test(r.selector)), 'keine Regel fuer die alte Zeile');
  const empty = rules.find((r) => r.selector.trim() === '.schedule-today-slot:empty');
  assert.match(empty?.body ?? '', /display:\s*none/, 'ein leerer Slot nimmt keine Rasterzeile');
  assert.ok(!rules.some((r) => r.selector.trim() === '.schedule-toolbar' && /margin-bottom:\s*calc\(var\(--space-\d\) \* -1\)/.test(r.body)),
    'kein negativer Rand mehr unter dem Kopf - der erste Abschnitt hat die Luecke des Seitenrasters');
});

test('R17/E1: seven day columns fit the 996px stage for one person', async () => {
  const { eachRule } = await import('./css-rules.js');
  const rules = [...eachRule(readFileSync(new URL('../public/styles/schedule.css', import.meta.url), 'utf8'))];
  const host = rules.find((r) => r.selector.trim() === '.schedule-overview' && /--schedule-lane-min/.test(r.body));
  const rem = Number(/--schedule-lane-min:\s*([\d.]+)rem/.exec(host?.body ?? '')?.[1]);
  assert.ok(rem > 0, 'the lane minimum is a rem value on .schedule-overview');
  // 996px stage - 52px time column (44 + 8) - seven 12px day gaps = 860px for
  // seven days; a lane adds 3px of its own. With 8rem the Sunday stood 36px out.
  const perDay = (996 - 52 - 7 * 12) / 7;
  assert.ok(rem * 16 + 3 <= perDay, `a day needs ${rem * 16 + 3}px, the stage gives ${perDay.toFixed(1)}px`);
});

test('an explicit tab deep link (URL path) always wins over the remembered tab, but the bare root still falls back to it (S-10)', () => {
  const schedulePage = pageSource('schedule');
  const renderFn = schedulePage.slice(schedulePage.indexOf('export async function render'), schedulePage.indexOf('export async function update'));
  assert.match(renderFn, /const requestedView = scheduleViewFromPath\(window\.location\.pathname\);\s*\n\s*if \(requestedView\) \{\s*\n\s*activeView = requestedView;\s*\n\s*initialViewDecided = true;\s*\n\s*\} else if \(!initialViewDecided\)/);
  // The address bar is normalized to the resolved tab's own route afterwards,
  // so a bare '/schedule' visit becomes a reloadable, back-button-able link.
  assert.match(renderFn, /history\.replaceState\(\{ path: resolvedRoute \}, '', resolvedRoute\)/);
});

test('switching tabs navigates through the router (URL + history entry), and the router registers one exact route per tab (S-10)', () => {
  const schedulePage = pageSource('schedule');
  const guardedFn = schedulePage.slice(schedulePage.indexOf('function navigateToView(id) {'), schedulePage.indexOf('/**\n * Builds the toolbar'));
  assert.match(guardedFn, /\bnavigate\(scheduleRouteForView\(id\)\)/, 'a tab click must go through navigate(), not a bare activateView() call, or the URL never updates');
  assert.match(schedulePage, /import \{ navigate \} from '\/shell\/navigation\.ts';/, 'navigate() is the shell\'s, not a global');

  const routerJs = readFileSync(new URL('../public/router.js', import.meta.url), 'utf8');
  assert.match(routerJs, /import \{ SCHEDULE_ROUTES \} from '\/utils\/schedule-tabs\.js';/);
  assert.match(routerJs, /const SCHEDULE_PAGE_ROUTES = SCHEDULE_ROUTES\.map\(\(path\) => \(\{\s*\n\s*path, page: '\/pages\/schedule\/index\.ts', requiresAuth: true, module: 'schedule', titleKey: 'nav\.schedule',\s*\n\s*\}\)\);/);
  assert.match(routerJs, /ROUTES\.push\(\.\.\.SCHEDULE_PAGE_ROUTES\);/);
  // The single literal '/schedule' entry must be gone from the base ROUTES array -
  // it would shadow SCHEDULE_PAGE_ROUTES's own '/schedule' entry and, worse, register
  // the module without its four sub-tab routes.
  assert.ok(!/\{ path: '\/schedule', page: '\/pages\/schedule\/index\.ts'/.test(routerJs));

  // Review of #1099, finding 13: topLevelSection()'s nav-highlight/direction
  // mapping used a bare path.startsWith('/schedule'), which also matches a
  // hypothetical future route like '/schedules...' that is not one of ours.
  // Must match exactly '/schedule' or a '/schedule/'-prefixed path.
  assert.match(routerJs, /path === '\/schedule' \|\| path\.startsWith\('\/schedule\/'\)\)\) return '\/schedule'/);
  assert.ok(!/\(typeof path === 'string' && path\.startsWith\('\/schedule'\)\) return '\/schedule'/.test(routerJs), 'must not regress to a bare startsWith, which also matches /schedules...');
});

// Review of #1099, nice-to-have: budget.js's equivalent tab-content container
// (#budget-body) carries role="tabpanel" - .schedule-body did not.
test('.schedule-body carries the same tabpanel ARIA wiring as budget.js\'s #budget-body', () => {
  const schedulePage = pageSource('schedule');
  // scheduleHeadHtml() (tabs) + renderShell() (panel): the head is shared
  // with the load error since the re-critique 2026-10-17.
  const shellFn = schedulePage.slice(schedulePage.indexOf('function scheduleHeadHtml('), schedulePage.indexOf('scheduleTablist = wireTablist'));
  assert.match(shellFn, /<div class="schedule-body" id="schedule-body" role="tabpanel" tabindex="0"><\/div>/);
  assert.match(shellFn, /id="schedule-tab-\$\{id\}"[\s\S]{0,80}aria-controls="schedule-body"/, 'each tab button must point at the panel it controls, like budget.js\'s tab buttons do at #budget-body');
});

test('the schedule-tabs helper resolves a path to exactly one of the four known tab ids, and back again (S-10)', async () => {
  const { scheduleViewFromPath, scheduleRouteForView, SCHEDULE_ROUTES } = await import('../public/utils/schedule-tabs.js');
  assert.strictEqual(scheduleViewFromPath('/schedule'), null, 'the bare root has no specific tab - the caller decides the default');
  assert.strictEqual(scheduleViewFromPath('/schedule/shifts'), 'shifts');
  assert.strictEqual(scheduleViewFromPath('/schedule/patterns'), 'patterns');
  assert.strictEqual(scheduleViewFromPath('/schedule/statistics'), 'statistics');
  assert.strictEqual(scheduleViewFromPath('/schedule/overview'), 'overview');
  assert.strictEqual(scheduleViewFromPath('/schedule/nonsense'), null, 'an unknown sub-path is not a known tab');
  assert.strictEqual(scheduleViewFromPath('/other'), null);
  assert.strictEqual(scheduleViewFromPath(null), null);
  assert.strictEqual(scheduleRouteForView('statistics'), '/schedule/statistics');
  for (const route of SCHEDULE_ROUTES.filter((r) => r !== '/schedule')) {
    assert.strictEqual(scheduleRouteForView(scheduleViewFromPath(route)), route, `${route} must round-trip through scheduleViewFromPath/scheduleRouteForView`);
  }
});

test('a shift reminder deep-links into the Planning tab, not the bare module root (S-10)', () => {
  const notifications = readFileSync(new URL('../server/services/notifications.js', import.meta.url), 'utf8');
  assert.match(notifications, /schedule_entry:\s*\{ titleKey: 'nav\.schedule',\s*url: '\/schedule\/patterns' \}/);
  assert.match(notifications, /schedule_extra_entry:\s*\{ titleKey: 'nav\.schedule',\s*url: '\/schedule\/patterns' \}/);
});

test('the empty Planning state points to creating shift types first when the household has none, reusing the existing hint key (S-07)', () => {
  const schedulePage = pageSource('schedule');
  const start = schedulePage.indexOf('function emptyPatternState');
  const body = schedulePage.slice(start, schedulePage.indexOf('\n}\n', start));
  assert.match(body, /state\.types\.length/);
  assert.match(body, /t\('schedule\.noShiftTypesHint'\)/, 'must reuse the existing key, not introduce a new one');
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

test('view-schedule-entry is a read action, reachable by a read-only member (S-17)', () => {
  const schedulePage = pageSource('schedule');
  const setStart = schedulePage.indexOf('const READ_SAFE_ACTIONS = new Set([');
  const setBody = schedulePage.slice(setStart, schedulePage.indexOf(']);', setStart));
  assert.match(setBody, /'view-schedule-entry'/);
  assert.match(schedulePage, /openModal\(\{ title: t\('schedule\.entryDetailTitle'\), size: 'sm', mount: \(body\) => draw\(body, renderScheduleEntryDetailContent\(entry\)\), dirtyGuard: false \}\)/);
});

test('a read-only Schedule member can still save their own reminder offset and weekly hours (S-12)', async () => {
  // Client side: "My settings" must no longer disable the toggle/select/input
  // based on readOnly() - this is a personal preference (own reminder lead
  // time / own overtime target), not a write to shared schedule data.
  // Seit R14 (A2 P2-3) im Modulblatt: settings/pages/personal-schedule.js.
  const settingsPage = readFileSync(new URL('../public/settings/pages/personal-schedule.js', import.meta.url), 'utf8');
  const fnStart = settingsPage.indexOf('export function scheduleSettingsHtml(');
  const fnBody = settingsPage.slice(fnStart, settingsPage.indexOf('\n}\n', fnStart));
  assert.ok(fnStart > 0, 'the settings renderer exists');
  assert.ok(!settingsPage.includes('readOnly') && !settingsPage.includes('isNavModuleReadOnly'), 'the settings sheet must not call the module read-only check');
  assert.ok(!fnBody.includes('const locked'), 'the old client-side lock variable must be fully removed, not just unused');
  // R11 S3: der Schalter (`control: 'switch'`) ist Kanon und kein Sperr-Flag.
  // R19: the switch is a row of the settings group (settingSwitchRowHtml).
  assert.match(fnBody, /settingSwitchRowHtml\(\{ label: t\('schedule\.reminderToggle'\), checked: active, attrs: \{ id: 'schedule-reminder-toggle' \} \}\)/, 'the toggle must no longer pass a disabled flag');

  // Server side: the blanket module read-only/denied gate must lower the
  // REQUIRED ACCESS LEVEL to 'read' for exactly this path (review of #1099:
  // a null module key made moduleAccessVerdict() allow unconditionally, even
  // for a member with `none` access - and a startsWith comparison would also
  // have caught a longer path like '/schedule/preferencesX'). The module key
  // itself stays 'schedule' (moduleForPath()), so `none` is still denied; the
  // decision lives in the small named helper next to moduleForPath() in
  // scopes.js, not inlined here. The API-token scope check above it (still
  // keyed on moduleForPath()/requiredAccess(), unchanged) is untouched.
  const scopesSrc = readFileSync(new URL('../server/scopes.js', import.meta.url), 'utf8');
  const helperStart = scopesSrc.indexOf('function sessionModuleAccessRequirement(');
  assert.ok(helperStart !== -1, 'sessionModuleAccessRequirement() must exist next to moduleForPath()');
  const helperBody = scopesSrc.slice(helperStart, scopesSrc.indexOf('\n}\n', helperStart));
  assert.match(helperBody, /moduleForPath\(path\)/);
  // Die Ausnahme steht seit #1290 in einer Tabelle (`READ_LEVEL_WRITES`), die
  // beide Gates und der Client lesen. Geprueft wird deshalb das URTEIL, nicht
  // die Schreibweise: exakt dieser Pfad, Modul bleibt `schedule`, nur Sitzungen.
  const { sessionModuleAccessRequirement, tokenAccessRequirement } = await import('../server/scopes.js');
  assert.deepEqual(sessionModuleAccessRequirement('/schedule/preferences', 'PUT'), { moduleKey: 'schedule', access: 'read' });
  assert.deepEqual(sessionModuleAccessRequirement('/schedule/preferencesX', 'PUT'), { moduleKey: 'schedule', access: 'write' });
  assert.deepEqual(sessionModuleAccessRequirement('/schedule/shifts', 'PUT'), { moduleKey: 'schedule', access: 'write' });
  assert.equal(tokenAccessRequirement('/schedule/preferences', 'PUT').access, 'write',
    'ein Token bleibt an schedule:write gebunden');
  assert.match(scopesSrc, /export \{[\s\S]*sessionModuleAccessRequirement,[\s\S]*\};/, 'the helper must be exported for server/index.js to use');

  const serverIndex = readFileSync(new URL('../server/index.js', import.meta.url), 'utf8');
  assert.match(serverIndex, /sessionModuleAccessRequirement\(req\.path, req\.method\)/);
  assert.ok(!/req\.path\.startsWith\('\/schedule\/preferences'\)/.test(serverIndex), 'a startsWith comparison would also match a longer path like /schedule/preferencesX');
});

test('the Statistics owner select is self-only for non-admins, full list for admins (S-13)', () => {
  const schedulePage = pageSource('schedule');
  assert.match(schedulePage, /formField\(t\('schedule\.owner'\), \(id\) => html`<select id="\$\{id\}" class="form-input" required name="user_id">\$\{userOptions\(canManageOthers \? selectedUser : currentUserId\)\}<\/select>`/);
  // Must NOT be the raw, unfiltered state.users list anymore (the original finding).
  assert.ok(!/formField\(t\('schedule\.owner'\)[^\n]*state\.users\.map/.test(schedulePage));
});

test('the shift-type preset picker groups presets by template, respecting the household template toggles (S-22)', () => {
  const schedulePage = pageSource('schedule');
  assert.match(schedulePage, /function shiftPresetOptgroups\(\)/);
  const fnBody = schedulePage.slice(schedulePage.indexOf('function shiftPresetOptgroups()'), schedulePage.indexOf('function shiftPresetOptions()'));
  assert.match(fnBody, /visibleQuickstartTemplates\(\)/, 'must respect the same household toggle as the quick-start buttons');
  assert.match(fnBody, /shared\.add\('exam'\)/, 'exam is identical across School/University and belongs in one shared group, not two');
  const optionsFn = schedulePage.slice(schedulePage.indexOf('function shiftPresetOptions()'), schedulePage.indexOf('function setShiftIconButtonIcon'));
  assert.match(optionsFn, /<optgroup label="/, 'the select must actually render optgroups, not a flat list');
});

test('the reminder-offset select accepts a custom value beyond the fixed presets, matching the server\'s 0-1440 range (S-23)', () => {
  // Seit R14 geteilt zwischen Zusatzschicht-Formular und Modulblatt.
  const schedulePage = readFileSync(new URL('../public/utils/schedule-reminder-offset.js', import.meta.url), 'utf8');
  assert.match(schedulePage, /async function pickCustomReminderOffset\(select, onResolved\)/);
  const fnBody = schedulePage.slice(schedulePage.indexOf('async function pickCustomReminderOffset'), schedulePage.indexOf('async function pickCustomReminderOffset') + 1200);
  assert.match(fnBody, /minutes < 0 \|\| minutes > 1440/, 'must mirror the server\'s own MAX_OFFSET_MINUTES range, not invent a narrower one');
  assert.match(fnBody, /select\.value = previous;/, 'cancelling or an invalid value must revert the select, not leave "custom" selected');
  // The options builder must offer the escape hatch and must render an already-
  // stored out-of-preset value as a real selected option, not silently as nothing selected.
  const optionsFn = schedulePage.slice(schedulePage.indexOf('export function reminderOffsetOptions('), schedulePage.indexOf('/**\n * S-23: "Custom...'));
  assert.match(optionsFn, /!REMINDER_OFFSET_PRESETS\.includes\(effective\)/);
  assert.match(optionsFn, /<option value="custom">/);
});

test('an overnight shift\'s continuation fragment in Overview names its end time, not the full origin-day range (S-30)', () => {
  const schedulePage = pageSource('schedule');
  const fnBody = schedulePage.slice(schedulePage.indexOf('function overviewEntryBlock('), schedulePage.indexOf('function scheduleOverviewEntryTitle('));
  assert.match(fnBody, /entry\.__continuation\s*\n\s*\? t\('schedule\.continuesUntil', \{ time: clockText\(type\.end_time, \{ suffix: false \}\) \}\)/, 'a continuation block must use a distinct label naming only the end time, not clockLabel()\'s full origin-day range');
});

test('an "overtime tracking" toggle exists separate from the weekly-hours number, and turning it off suppresses the overtime card entirely (S-24)', () => {
  const schedulePage = pageSource('schedule');

  // Seit R14 (A2 P2-3) im Modulblatt: settings/pages/personal-schedule.js.
  const settingsFn = readFileSync(new URL('../public/settings/pages/personal-schedule.js', import.meta.url), 'utf8');
  // R19: a switch row of the settings group, its hint underneath.
  assert.match(settingsFn, /settingSwitchRowHtml\(\{\s*label: t\('schedule\.overtimeTrackingToggle'\), checked: overtimeEnabled,[\s\S]*?attrs: \{ id: 'schedule-overtime-toggle' \},\s*\}\)/);
  assert.match(settingsFn, /id="schedule-weekly-hours" value="\$\{esc\(String\(weeklyHours\)\)\}"\$\{overtimeEnabled \? '' : ' disabled'\}/, 'the weekly-hours input must disable itself when overtime tracking is off, not just visually decorate around it');

  const statsFn = schedulePage.slice(schedulePage.indexOf('function renderStatistics()'), schedulePage.indexOf('function renderStatistics()') + 800);
  assert.match(statsFn, /const overtime = state\.overtimeEnabled \? overtimeInfo\(statistics\.entries, weeklyHours\) : null;/, 'the overtime card must not just hide visually - it must not compute at all when the toggle is off');

  // The toggle change handler must save overtimeEnabled and immediately (dis)able the hours input,
  // the same immediate-lock pattern the reminder toggle (S-25) already established.
  assert.match(settingsFn, /if \(hoursInput\) hoursInput\.disabled = !overtimeToggle\.checked;/);
  assert.match(settingsFn, /save\(\{ overtimeEnabled: overtimeToggle\.checked \}\)/);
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

test('the warnings slot lives above `.schedule-body` and no longer depends on the active tab', () => {
  const schedulePage = pageSource('schedule');
  // renderShell() builds the slot exactly once, as a sibling of `.schedule-body`
  // - never inside it, so a tab switch (which only rebuilds `.schedule-body`)
  // cannot make it appear/disappear inside the tab content.
  const shellFn = schedulePage.slice(schedulePage.indexOf('function renderShell()'), schedulePage.indexOf('function renderTodayCard()'));
  assert.match(shellFn, /<div class="schedule-today-slot"><\/div>\s*\n\s*<div class="schedule-body"[^>]*><\/div>/, 'the slot must be a sibling that precedes .schedule-body, built once in renderShell()');
  const todayCardFn = schedulePage.slice(schedulePage.indexOf('function renderTodayCard()'), schedulePage.indexOf('function renderTodayCard()') + 400);
  assert.doesNotMatch(todayCardFn, /activeView/, 'the slot must not be gated on which tab is active');
  const renderPageFn = topFunction(schedulePage, 'function renderPage()');
  assert.match(renderPageFn, /renderTodayCard\(\);/);
});

test('Planning tab: Override/Extra no longer duplicate their "add" affordance in the section head (consolidated add affordances)', () => {
  const schedulePage = pageSource('schedule');
  // Seit R14 (P4) steht die Planung in planningPanel() statt inline in renderPage().
  const renderPageFn = topFunction(schedulePage, 'function planningPanel()')
    + topFunction(schedulePage, 'function renderPage()');
  // The section head must be a bare title (same shape as the Patterns section
  // right above it) - no unconditional header button competing with the
  // section's own empty-state CTA and with the page FAB.
  assert.match(renderPageFn, /<section class="schedule-library schedule-library--overrides"><h2 class="u-section-title">\$\{t\('schedule\.overrides'\)\}<\/h2>\$\{overrideRows\(\)\}<\/section>/);
  assert.match(renderPageFn, /<section class="schedule-library schedule-library--extras"><h2 class="u-section-title">\$\{t\('schedule\.extraShifts'\)\}<\/h2>\$\{extraRows\(\)\}<\/section>/);
  assert.doesNotMatch(renderPageFn, /data-action="open-create-override"/, 'the header must not carry its own always-visible "create override" button anymore');
  assert.doesNotMatch(renderPageFn, /data-action="open-create-extra"/, 'the header must not carry its own always-visible "add extra shift" button anymore');
  // The action itself must still exist - only reachable via the FAB and each
  // section's own (contextual, empty-only) empty-state CTA now (emptyStateHTML's
  // `attrs` object, not a literal HTML string - it is serialized at runtime).
  assert.match(schedulePage, /attrs: \{ 'data-action': 'open-create-override' \}/, 'the action must still be reachable, e.g. from the empty state');
  assert.match(schedulePage, /attrs: \{ 'data-action': 'open-create-extra' \}/, 'the action must still be reachable, e.g. from the empty state');
  // And the click handler that both the FAB-opened modal and the empty-state
  // CTA ultimately share must still be wired.
  assert.match(actionBranch(schedulePage, 'open-create-override'), /openScheduleCreateModal\('patterns', \{ mode: 'replace' \}\)/);
  assert.match(actionBranch(schedulePage, 'open-create-extra'), /openScheduleCreateModal\('patterns', \{ mode: 'add' \}\)/);
});

test('Shift types quick-start: plain buttons replace the misused `.segmented` control (one-shot actions, not exclusive state)', () => {
  const schedulePage = pageSource('schedule');
  // Seit Schichtplan PR 2c zeichnet der Reiter in einer eigenen Funktion.
  const shiftsPanel = topFunction(schedulePage, 'function shiftsPanel(');
  assert.doesNotMatch(shiftsPanel, /class="segmented"/, 'the quick-start template triggers must not be styled as a segmented/exclusive-state control');
  assert.match(shiftsPanel, /class="schedule-quickstart-actions schedule-quickstart-actions--more"/, 'a plain button row replaces it');
  // R20: below the list once types exist; the empty state keeps them as its action.
  // R24 (G1-Schichtplan-P3-2): small secondary buttons like the waste templates,
  // behind a label that says what they do - not sparkle ghost links.
  assert.match(shiftsPanel, /class="btn btn--secondary btn--sm" data-action="quick-start-shifts"/, 'each template is a small secondary button');
  assert.match(shiftsPanel, /class="schedule-quickstart-actions__label u-meta" id="schedule-quickstart-label">\$\{t\('schedule\.quickStartShiftTypes'\)\}/, 'the label explains the row');
  const de = JSON.parse(readFileSync(new URL('../public/locales/de.json', import.meta.url), 'utf8'));
  assert.equal(de.schedule.quickStartShiftTypes, 'Typische Schichtarten anlegen:', 'the label names the action, not "Schnellstart"');
  // Die Zeile entsteht als Konstante vor dem Template; die Reihenfolge
  // entscheidet, wo sie im Template steht.
  const drawn = shiftsPanel.slice(shiftsPanel.indexOf('return html`'));
  assert.ok(drawn.indexOf('shiftTypeListHtml()') > 0 && drawn.indexOf('shiftTypeListHtml()') < drawn.indexOf('${quickstart}'), 'the quick start follows the list, it no longer sits in the header');
  // The household template visibility filter must be respected unchanged.
  assert.match(shiftsPanel, /visibleQuickstartTemplates\(\)\.map\(\(\[template, key\]\)/);
});

// R24 S7b (Entscheidung S7-F1): die Bauart der Kalender-Woche. Die Seite ist
// gedeckelt, die Werkzeuge stehen im Kopf, das Raster rollt in einem eigenen
// Port; die klebende Inhaltszeile `.schedule-overview__dock` und ihre
// Klebekante aus dem angedockten Kopf entfallen.
test('Compare/Overview tab: Werkzeuge im Kopf, Tageskoepfe ueber dem eigenen Port; Woche/Tag bleibt ein Segment', async () => {
  const { eachRule } = await import('./css-rules.js');
  const scheduleCss = readFileSync(new URL('../public/styles/schedule.css', import.meta.url), 'utf8');
  const all = [...eachRule(scheduleCss)];
  assert.ok(!all.some((r) => /schedule-overview__dock|--schedule-dock-top|schedule-toolbar--held/.test(r.selector + r.body)), 'keine klebende Inhaltszeile, keine Klebekante, kein gehaltener Kopf');
  const page = all.find((r) => r.selector.trim() === '.schedule-page' && !r.at.length);
  assert.match(page?.body ?? '', /overflow:\s*hidden/, 'die Seite ist gedeckelt wie Kalender und Budget - der Kopf klappt per Klasse ein');
  assert.match(page.body, /block-size:\s*100%/);
  const port = all.find((r) => r.selector.trim() === '.schedule-content.page-scrollport' && !r.at.length);
  assert.match(port?.body ?? '', /overflow-y:\s*auto/, 'jeder andere Reiter scrollt in seinem eigenen Port');
  const head = all.find((r) => r.selector.trim() === '.schedule-overview__head' && !r.at.length);
  assert.match(head?.body ?? '', /flex:\s*0 0 auto/, 'die Tageskoepfe stehen ueber dem Port, wie im Kalender');
  const joint = all.find((r) => r.selector.trim() === '.schedule-content > .schedule-overview');
  assert.match(joint?.body ?? '', /gap:\s*0/, 'Kopfzeile und Raster stossen aneinander, ohne den Abstand der Reiter-Abschnitte');

  const schedulePage = pageSource('schedule');
  assert.match(schedulePage, /<header class="page-toolbar page-toolbar--wrap page-toolbar--period page-toolbar--period-inline schedule-toolbar">\s*<h1 class="page-toolbar__title">[^\n]*\n\s*<div class="page-toolbar__center schedule-nav"><\/div>/, 'der Zeitraum steht im Center-Slot des Kopfs, wie im Budget');
  assert.match(schedulePage, /data-action="overview-view-mode" data-mode="week"/, 'the week/day density toggle is legitimate mutually-exclusive state and must remain a segmented control');
  assert.match(schedulePage, /class="segmented schedule-overview__mode"[^>]*>\s*\n\s*<button type="button" class="segmented__item\$\{overview\.viewMode === 'week'/);
  assert.doesNotMatch(schedulePage, /syncOverviewDock|holdHeadForAlign|releaseHeadHold|getElementById\('main-content'\)/, 'keine Andock-Logik gegen den Seitenport');
  assert.match(schedulePage, /wirePeriodArrowKeys\(root\.querySelector\('\.schedule-nav'\)\)/, 'Pfeiltasten am Slot, der den Neuaufbau ueberlebt');
});

test('Shift types grid: the section head and the empty state span both desktop columns, so the first card starts in column 1', async () => {
  const { eachRule } = await import('./css-rules.js');
  const schedulePage = pageSource('schedule');
  const scheduleCss = readFileSync(new URL('../public/styles/schedule.css', import.meta.url), 'utf8');
  // The element the page really renders as the first child of the shifts
  // section - read from the markup, so a future wrapper change turns this red
  // instead of leaving the CSS aimed at a child that no longer exists.
  const head = schedulePage.match(/<section class="schedule-library schedule-library--shifts">\s*<(\w+)(?: class="([^"]+)")?/);
  assert.ok(head, 'the shifts section markup must be findable');
  const headSelector = head[2] ? '.' + head[2].split(/\s+/)[0] : head[1];
  const spanning = [...eachRule(scheduleCss)]
    .filter((rule) => rule.at.some((a) => /@container schedule-page \(min-width: 720px\)/.test(a)))
    .filter((rule) => /grid-column:\s*1\s*\/\s*-1/.test(rule.body))
    .flatMap((rule) => rule.selector.split(',').map((s) => s.trim().replace(/\s+/g, ' ')));
  assert.ok(spanning.includes('.schedule-library--shifts > ' + headSelector), `the rendered head (${headSelector}) must span the 2-column grid, got: ${spanning.join(' | ')}`);
  assert.ok(spanning.includes('.schedule-library--shifts > .empty-state'), 'the empty state must span the grid instead of sitting in column 2 next to the heading');
});

test('Compare tab on phones: the section track and the week nav may shrink below their content, so nothing pushes the page sideways', async () => {
  const { eachRule } = await import('./css-rules.js');
  const scheduleCss = readFileSync(new URL('../public/styles/schedule.css', import.meta.url), 'utf8');
  const rules = [...eachRule(scheduleCss)].filter((rule) => rule.at.length === 0);
  const bodyOf = (selector) => rules
    .filter((rule) => rule.selector.split(',').map((s) => s.trim()).includes(selector))
    .map((rule) => rule.body).join('\n');
  // `.schedule-content > section` makes every tab section a grid; without an
  // explicit column the implicit track is `auto` (max-content) and the
  // toolbar's natural width (441px at 390) sets the whole section's width.
  assert.match(bodyOf('.schedule-overview'), /grid-template-columns:\s*minmax\(0,\s*1fr\)/, 'the compare section needs a shrinkable column');
  const stepper = bodyOf('.schedule-overview__stepper');
  assert.match(stepper, /min-width:\s*0/, 'the stepper must be allowed to shrink inside the one tool row');
  const phone = [...eachRule(scheduleCss)].filter((rule) => rule.at.some((a) => /max-width:\s*767px/.test(a)));
  const label = phone.find((rule) => rule.selector.trim() === '.schedule-overview__stepper > .schedule-overview__week-label');
  assert.match(label?.body ?? '', /text-overflow:\s*ellipsis/, 'the range label shortens instead of pushing the row sideways');
});

// R9 M11 (Re-Critique 2026-09-27, A2 P2): the statistics range scrolled
// sideways below 400px (scrollWidth 387 in a 324px field, "Eigener Zeitraum"
// ended at x=418). Below the width the segment needs, the same three choices
// stand as a native <select>; the field itself is the container, not the window.
test('statistics range: a narrow field shows a select with the same choices instead of a scrolling segment (R9 M11)', async () => {
  const { eachRule } = await import('./css-rules.js');
  const schedulePage = pageSource('schedule');
  const scheduleCss = readFileSync(new URL('../public/styles/schedule.css', import.meta.url), 'utf8');
  const rules = [...eachRule(scheduleCss)];
  const sel = (r, s) => r.selector.split(',').some((x) => x.trim() === s);

  assert.ok(!rules.some((r) => sel(r, '.schedule-stat-range__choices') && /overflow-x\s*:\s*(auto|scroll)/.test(r.body)),
    'the range segment must not scroll sideways - a hidden third choice is found only by swiping');
  assert.ok(rules.some((r) => sel(r, '.schedule-stat-range') && !r.at.length && /container\s*:\s*schedule-stat-range\s*\/\s*inline-size/.test(r.body)),
    'the range field must be the query container');
  const narrow = (r) => r.at.some((a) => /@container\s+schedule-stat-range\s*\(max-width:\s*399px\)/.test(a));
  assert.ok(rules.some((r) => narrow(r) && sel(r, '.schedule-stat-range__choices') && /display\s*:\s*none/.test(r.body)), 'narrow: the segment goes');
  assert.ok(rules.some((r) => narrow(r) && sel(r, '.schedule-stat-range__select') && /display\s*:\s*block/.test(r.body)), 'narrow: the select comes');
  assert.ok(rules.some((r) => !r.at.length && sel(r, '.schedule-stat-range__select') && /display\s*:\s*none/.test(r.body)), 'wide: the select stays hidden');

  // Both forms render from ONE list and switch through ONE setter.
  const render = topFunction(schedulePage, 'function renderStatistics(');
  assert.match(render, /class="form-input schedule-stat-range__select"[^>]*aria-label="\$\{t\('schedule\.statisticsRange'\)\}"/);
  assert.equal((render.match(/STATISTICS_RANGES\.map\(/g) ?? []).length, 2, 'segment and select must both be built from STATISTICS_RANGES');
});

// ---------------------------------------------------------------------------
// Re-Critique 2026-09-27 (A2 P1/P2, Detektor side-tab), Runde 11 S3.
// ---------------------------------------------------------------------------

// R11 stellte "Meine Einstellungen" HINTER die Zahlen; R14 (Re-Critique
// 2026-09-28, A2 P2-3) nimmt sie ganz aus der Leseansicht ins Modulblatt
// (settings/pages/personal-schedule.js) - zwei Orte fuer Schichtplan-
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

  const { scheduleSettingsHtml } = await import('../public/settings/pages/personal-schedule.js');
  const sheet = scheduleSettingsHtml({ reminderOffsetMinutes: null, weeklyHours: null, overtimeEnabled: false });
  assert.match(sheet, /role="switch"[^>]*id="schedule-reminder-toggle"|id="schedule-reminder-toggle"[^>]*role="switch"/,
    'eine Einstellung ist ein Schalter (Komponenten-Kanon)');
  // R19: das Etikett der Zeile (settingRowHtml), Etikett links, Auswahl rechts.
  assert.match(sheet, /<label class="settings-setting-row__label form-row__label" for="schedule-reminder-offset">/, 'die Vorlauf-Auswahl traegt einen Namen');
  assert.match(sheet, /<select[^>]*id="schedule-reminder-offset"[^>]*disabled/, 'Erinnerung aus: der Vorlauf ist gesperrt');
  assert.match(sheet, /id="schedule-weekly-hours" value="40" disabled/, 'Ueberstunden aus: das Feld ist gesperrt, Vorgabe 40');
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

// R23 (Critique G1 P2, "zwei Blocksprachen im Zeitraster"): auf der Achse
// spricht der Schichtblock wie der Termin im Kalender (Vollton-Kante,
// Mischtinte, Titel halbfett); den Punkt tragen nur Eintraege OHNE Stunde -
// Feiertag und Ganztagszone -, wie die Schicht-Chips des Kalenders.
test('Planblock auf der Achse wie der Kalender-Termin, Punkt nur ohne Stunde', async () => {
  const { eachRule } = await import('./css-rules.js');
  const scheduleCss = readFileSync(new URL('../public/styles/schedule.css', import.meta.url), 'utf8');
  const calendarCss = readFileSync(new URL('../public/styles/calendar.css', import.meta.url), 'utf8');
  const rules = [...eachRule(scheduleCss)].filter((r) => !r.at.length);
  const timed = rules.find((r) => r.selector.trim() === '.schedule-overview__block:not(.schedule-overview__block--allday)');
  assert.ok(timed, 'eine Regel fuer den Block mit Uhrzeit');
  const week = [...eachRule(calendarCss)].find((r) => r.selector.trim() === '.week-event' && !r.at.length);
  assert.match(week.body, /border-inline-start:\s*var\(--cal-event-edge\) solid var\(--ev-color\)/, 'Vorbedingung: das Rezept des Kalenders');
  assert.match(timed.body, /border-inline-start:\s*var\(--cal-event-edge\) solid var\(--schedule-color\)/, 'dieselbe Vollton-Kante');
  assert.match(timed.body, /color:\s*color-mix\(in srgb, var\(--schedule-color\) 35%, var\(--color-text-primary\)\)/, 'dieselbe Mischtinte');
  const title = rules.find((r) => r.selector.trim() === '.schedule-overview__block:not(.schedule-overview__block--allday) .schedule-overview__block-title');
  assert.match(title?.body ?? '', /font-weight:\s*var\(--font-weight-semibold\)/, 'Titel halbfett wie .week-event__title');
  // Der Punkt: Feiertag und Ganztag, nie der Block auf der Achse.
  const dot = rules.filter((r) => /::before/.test(r.selector) && /background\s*:\s*var\(--dot-color\)/.test(r.body));
  const dotSelectors = dot.flatMap((r) => r.selector.split(',').map((x) => x.trim()));
  assert.ok(dotSelectors.includes('.schedule-overview__holiday > span::before'), 'der Feiertag traegt den Punkt');
  assert.ok(dotSelectors.includes('.schedule-overview__block--allday .schedule-overview__block-title::before'), 'der Ganztagseintrag traegt den Punkt');
  assert.ok(!dotSelectors.includes('.schedule-overview__block-title::before'), 'der Block auf der Achse traegt keinen Punkt mehr');
  const stripe = /border-(?:inline-start|left)\s*:/;
  const holiday = rules.filter((r) => r.selector.split(',').some((part) => part.trim().startsWith('.schedule-overview__holiday')));
  assert.ok(!holiday.some((r) => stripe.test(r.body)), 'der Feiertag bleibt ohne Kante');
});

// R23 (Critique G1 P2): am Telefon stand der erste sichtbare Tag halb unter
// der Stundenachse, und ein Reiterwechsel klappte den Kopf auf und zu.
test('Uebersicht: Tage rasten an der Achse ein, am Telefon ganze Tage; ein Reiterwechsel haelt seinen Stand', async () => {
  const { eachRule } = await import('./css-rules.js');
  const css = readFileSync(new URL('../public/styles/schedule.css', import.meta.url), 'utf8');
  const js = pageSource('schedule');
  const router = readFileSync(new URL('../public/utils/router-navigate.js', import.meta.url), 'utf8');
  const all = [...eachRule(css)];
  const scroller = all.find((r) => r.selector.trim() === '.schedule-overview__scroll' && !r.at.length);
  assert.match(scroller.body, /scroll-snap-type:\s*x mandatory/);
  assert.match(scroller.body, /scroll-padding-inline-start:\s*var\(--cal-gutter-width\)/, 'eingerastet wird an der Kante der Achse');
  const day = all.find((r) => r.selector.trim() === '.schedule-overview__day' && !r.at.length);
  assert.match(day.body, /scroll-snap-align:\s*start/);
  const phone = all.find((r) => r.selector.trim() === '.schedule-overview' && r.at.some((a) => /max-width:\s*767px/.test(a)));
  assert.ok(phone && phone.at.some((a) => /@supports/.test(a) || /round\(/.test(a)), 'nur wo round() gilt');
  assert.match(phone.body, /--schedule-day-fit:\s*max\(1, min\(var\(--schedule-days, 7\), round\(down, 3 \/ var\(--schedule-lanes, 1\), 1\)\)\)/, 'drei Tage bei einer Person, sonst einer, nie mehr als die Ansicht hat');
  assert.match(phone.body, /--schedule-columns:[^;]*\/ var\(--schedule-day-fit\)/, 'ein Tag ist der Rest neben der Achse, geteilt durch diese Zahl');
  // Der Reiterwechsel setzt seinen Stand selbst, der Router nicht noch einmal.
  assert.match(js, /return 'own-scroll';/, 'update() meldet den eigenen Stand');
  assert.match(router, /if \(main && !\(handled === 'own-scroll' && pushState\)\) main\.scrollTop = scrollTarget;/, 'der Router laesst ihn stehen, Zurueck stellt weiter her');
  assert.match(js, /const keep = sameView && oldPort \? \{ top: oldPort\.scrollTop, left: oldPort\.scrollLeft \} : null;/, 'ein neuer Reiter beginnt oben in seinem Port');
});

// R23 S11b (Rest aus S9): bei 1024px war der Weg (108px) kuerzer als ein Tag
// (112px) - vom ersten Tag stand ein 4px-Streifen neben der Achse, der Rest
// darunter. Neben der Seitenleiste passen jetzt so viele GANZE Tage, wie das
// Mindestmass erlaubt; gemessen am Abschnitt (cqi), nicht am Viewport.
test('Uebersicht neben der Seitenleiste: ganze Tage, gemessen am Abschnitt', async () => {
  const { eachRule } = await import('./css-rules.js');
  const css = readFileSync(new URL('../public/styles/schedule.css', import.meta.url), 'utf8');
  const wide = [...eachRule(css)].find((r) => r.selector.trim() === '.schedule-overview' && r.at.some((a) => /min-width:\s*768px/.test(a)));
  assert.ok(wide, 'eine Regel ab 768px');
  assert.ok(wide.at.some((a) => /@supports/.test(a)), 'nur wo Laengen geteilt werden koennen');
  assert.match(wide.body, /container-type:\s*inline-size/, 'der Abschnitt ist sein eigenes Mass');
  assert.match(wide.body, /--schedule-day-room:\s*calc\(100cqi - var\(--cal-gutter-width\)\)/);
  assert.match(wide.body, /--schedule-day-fit:\s*max\(1, min\(var\(--schedule-days, 7\), round\(down, var\(--schedule-day-room\) \/ \(var\(--schedule-lanes, 1\) \* var\(--schedule-lane-min\)\), 1\)\)\)/, 'so viele ganze Tage, wie das Mindestmass erlaubt');
  assert.match(wide.body, /--schedule-columns:[^;]*calc\(var\(--schedule-day-room\) \/ var\(--schedule-day-fit\)\)/, 'die ganzen Tage teilen sich die Breite');
});

// R23 S10 (Rest aus S9): die Planung war mobil kuerzer als Port + Lead-Zone -
// der Browser kappte den Stand, der Kopf klappte beim Wechsel auf; R23 gab dem
// Reiter einen gemessenen Nachlauf (`--schedule-tail`). Seit R24 S7b liegt der
// Kopf ausserhalb jedes Ports: ein kurzer Reiter kappt keinen Stand, der ihn
// betraefe, und der Nachlauf entfaellt mitsamt seiner Messung.
test('R24 S7b: ein kurzer Reiter braucht keinen Nachlauf - der Kopf liegt ausserhalb des Ports', async () => {
  const { eachRule } = await import('./css-rules.js');
  const js = pageSource('schedule');
  const css = readFileSync(new URL('../public/styles/schedule.css', import.meta.url), 'utf8');
  assert.doesNotMatch(js, /--schedule-tail/, 'kein gemessener Nachlauf');
  assert.ok(![...eachRule(css)].some((r) => /--schedule-tail/.test(r.body)), 'keine Regel liest ihn');
  const body = [...eachRule(css)].find((r) => r.selector.trim() === '.schedule-body' && !r.at.length);
  assert.match(body?.body ?? '', /min-block-size:\s*0/, 'der Inhalt nimmt den Rest unter dem Kopf und scrollt darin');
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

// P9 (Re-Critique 2026-09-28, Detektor-Bericht B): die Schicht-Presets waren
// 700-900er Toene, nur gegen Weiss gewaehlt - im Dark lagen 14 von 15 unter
// 3:1 (Nacht, Pruefung, Urlaub, Labor sahen gleich aus). Jetzt ziehen sie aus
// der EINEN, in beiden Themes gemessenen Startpalette (public/utils/color.js).
// Die Regel, nicht die Schreibweise: JEDES Farbliteral der Seite muss in der
// Palette stehen - ein neues Preset mit eigenem Hex faellt hier auf.
test('P9: every shift preset colour comes from the shared user palette, none in the brand voice', async () => {
  const { USER_COLORS, USER_COLOR_DEFAULT } = await import('../public/utils/color.js');
  const palette = new Set(USER_COLORS.map((hex) => hex.toUpperCase()));
  const schedulePage = pageSource('schedule');
  const literals = [...schedulePage.matchAll(/color:\s*'(#[0-9A-Fa-f]{6})'/g)].map((m) => m[1].toUpperCase());
  assert.ok(literals.length >= 10, 'die Presets tragen weiter ihre Startfarben');
  for (const hex of literals) {
    assert.ok(palette.has(hex), `${hex} steht nicht in USER_COLORS`);
    assert.ok(!['#6C3AED', '#7C3AED'].includes(hex), `${hex} ist die Stimme`);
  }
  const { scheduleDoor: __test } = await import('./schedule-door.js');
  const fresh = /<input type="hidden" name="color" value="(#[0-9A-Fa-f]{6})">/.exec(__test.shiftFields({}))?.[1];
  assert.equal(fresh?.toUpperCase(), USER_COLOR_DEFAULT.toUpperCase(), 'eine neue Schichtart startet auf der Palettenvorgabe');
});

// Server-Seite derselben Regel: POST ohne Farbe schrieb bisher '#6C3AED' -
// die Marke selbst - in einen NEUEN Datensatz. Bestand bleibt unberuehrt.
test('P9: a shift type created without a colour starts on the palette default, not the brand', async () => {
  const { USER_COLOR_DEFAULT } = await import('../public/utils/color.js');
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
  const css = readFileSync(new URL('../public/styles/schedule.css', import.meta.url), 'utf8');
  const rules = [...eachRule(css)].filter((r) => /\.schedule-swatch\b/.test(r.selector) && /box-shadow:\s*inset 0 0 0 1px var\(--/.test(r.body));
  assert.ok(rules.some((r) => /:root\[data-theme="dark"\]/.test(r.selector)), 'erzwungenes Dark');
  assert.ok(rules.some((r) => /prefers-color-scheme: dark/.test(r.at.join(' ')) && /:root:not\(\[data-theme="light"\]\)/.test(r.selector)), 'System-Dark');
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

// R19 (Critique 2026-10-16, Schichtplan-Auswertung): kein Anwenden-Knopf
// (jede Aenderung rechnet neu), eine Grundlinie fuer nebeneinanderstehende
// Karten, keine Karte in der Karte, und ein leerer Zeitraum ist EIN Zustand.
test('R19: die Auswertung rechnet ohne Anwenden-Knopf, leer ist ein Zustand, Karten fluchten', async () => {
  const { installMiniDom } = await import('./mini-dom.js');
  installMiniDom();
  const { scheduleDoor: __test } = await import('./schedule-door.js');
  __test.setStatisticsEntries([]);
  const leer = __test.renderStatistics();
  assert.doesNotMatch(leer, /schedule-stat-metrics|schedule-stat-card/, 'leer: keine Null-Kacheln und keine leeren Karten');
  assert.match(leer, /class="empty-state/, 'leer: ein Leerzustand');
  assert.doesNotMatch(leer, /schedule\.applyStatistics|<button class="btn btn--primary">/, 'kein Anwenden-Knopf');
  const src = pageSource('schedule');
  assert.match(src, /function applyStatistics\(\) \{\s*root\?\.querySelector\('form\[data-form="statistics"\]'\)\?\.requestSubmit\?\.\(\);/);
  assert.match(src, /renderPage\(\);\s*applyStatistics\(\);\s*\}/, 'der Zeitraum-Wechsel rechnet sofort');
  assert.match(src, /event\.target\.closest\('form\[data-form="statistics"\]'\)\) \{[\s\S]{0,120}applyStatistics\(\);/, 'Person und Daten ebenso');
  const css = readFileSync(new URL('../public/styles/schedule.css', import.meta.url), 'utf8');
  assert.match(css, /\.schedule-stat-card \{\s*align-content: start;/, 'die Zeilen stehen oben, nebeneinander auf einer Linie');
  const list = css.match(/\.schedule-stat-list \{[^}]*\}/)?.[0] ?? '';
  assert.doesNotMatch(list, /background|padding/, 'keine zweite Flaeche in der Karte');
});

// P12 (Re-Critique 2026-09-28, A2 P2-5): der Vergleich passte am Desktop nicht
// in die Breite - `.schedule-overview__lane { min-width: 220px }` und die Tage
// als `flex: 0 0 auto` ergaben mit EINER Person 1676px Inhalt in 1156px, Sa/So
// hinter einem Seitwaerts-Scroll. Das Kalender-Wochenraster fasst 7 Tage in
// dieselbe Breite. Jetzt: eine Spur braucht mindestens 8rem, die Tage teilen
// sich den Rest; gescrollt wird erst, wenn mehrere Personen das Minimum
// ueberschreiten.
test('P12: the comparison fits seven days of one person into the desktop width', async () => {
  const { eachRule } = await import('./css-rules.js');
  const css = readFileSync(new URL('../public/styles/schedule.css', import.meta.url), 'utf8');
  const schedulePage = pageSource('schedule');
  const rules = [...eachRule(css)].filter((r) => !r.at.length);
  const sel = (r, s) => r.selector.split(',').some((x) => x.trim() === s);
  const overview = schedulePage.slice(schedulePage.indexOf('function renderOverview()'), schedulePage.indexOf('function syncOverviewDock()'));
  assert.doesNotMatch(overview, /minmax\(220px/, 'keine feste 220px-Spur im Markup');
  const minRule = rules.find((r) => sel(r, '.schedule-overview') && /--schedule-lane-min\s*:/.test(r.body));
  const rem = Number(/--schedule-lane-min\s*:\s*([\d.]+)rem/.exec(minRule?.body ?? '')?.[1]);
  assert.ok(rem > 0, 'die Mindestbreite ist in rem gesetzt');
  // Seit R22 (D6) EIN Spaltenmass fuer Kopf und Raster: Zeitspalte des
  // Kalenders, dann je Tag die Spuren - mindestens ihre Mindestbreite, sonst
  // ein Anteil am Rest.
  assert.match(minRule.body, /--schedule-columns:\s*var\(--cal-gutter-width\) repeat\(var\(--schedule-days, 7\), minmax\(calc\(var\(--schedule-lanes, 1\) \* var\(--schedule-lane-min\)\), 1fr\)\)/);
  // 1440 abzueglich Seitenleiste und Rand: 1156px Inhaltsbreite (A2-Messung).
  const oneLaneWeek = 64 + 7 * rem * 16;
  assert.ok(oneLaneWeek <= 1156, `eine Person, 7 Tage: ${oneLaneWeek}px passen in 1156px`);
  assert.ok(!rules.some((r) => sel(r, '.schedule-overview__lane') && /min-width\s*:\s*220px/.test(r.body)), 'keine 220px-Spur im CSS');
  for (const s2 of ['.schedule-overview__head-row', '.schedule-overview__grid']) {
    assert.ok(rules.some((r) => sel(r, s2) && /grid-template-columns:\s*var\(--schedule-columns\)/.test(r.body)), `${s2} nimmt das eine Spaltenmass`);
  }
});

/* R16 (Critique 2026-10-05, P1 mobil): BEDIENFLAECHE VOR DEM INHALT. Vergleich
 * 263px (Personenwahl in drei Chipreihen, Ansicht + Stepper + Label auf zwei
 * Zeilen), Auswertung 257px (Formularkarte, je Feld eine Zeile). Beide sind
 * mobil zwei Zeilen: gemessen 110 bzw. 104px, Inhalt ab y=248 bzw. 242. */
test('R16/R22: Uebersicht mobil EINE Werkzeugzeile, Auswertung zwei Bedienzeilen', async () => {
  const { eachRule } = await import('./css-rules.js');
  const css = readFileSync(new URL('../public/styles/schedule.css', import.meta.url), 'utf8');
  const src = pageSource('schedule');
  const all = [...eachRule(css)].map((r) => ({ ...r, selector: r.selector.trim() }));
  const at = (re) => all.filter((r) => r.at.some((a) => re.test(a)));
  const phone = at(/max-width:\s*767px/);
  const body = (list, sel) => list.filter((r) => r.selector === sel).map((r) => r.body).join(';');

  // Seit R22 (D6) EINE Werkzeugzeile: Zeitraum, Woche/Tag, Personen. Die
  // Reihenfolge des Zeitraum-Kopfs steht im Markup (zurueck, Wert, vor, dahinter
  // der Reset; utils/period-stepper.js), "Heute" verbirgt sich, wenn heute zu
  // sehen ist, und liegt mobil AUF dem Wert wie im Kalender.
  assert.match(src, /<div class="schedule-overview__stepper" role="group"[^>]*>\$\{foreign\(periodStepperHtml\(\{[\s\S]*?'data-direction': 'prev'[\s\S]*?schedule-overview__week-label[\s\S]*?'data-direction': 'next'[\s\S]*?current: showsToday[\s\S]*?'data-direction': 'today'[\s\S]*?<\/div>/);
  assert.match(src, /const showsToday = weekDays\.includes\(todayKey\(\)\);/);
  const stepper = src.match(/<div class="schedule-overview__stepper"[\s\S]*?<\/div>/)[0];
  assert.doesNotMatch(stepper, /calendar\.back|calendar\.forward/, 'die Pfeile nennen ihr Objekt (Woche/Tag), nicht nur die Richtung');
  assert.match(stepper, /calendar\.prevWeek[\s\S]*calendar\.nextWeek/);
  assert.match(body(phone, '.schedule-overview__stepper > .period-stepper__reset'), /position:\s*absolute/, 'Heute liegt auf dem Wert');
  assert.match(body(phone, '.schedule-overview__stepper > .period-stepper__reset'), /color:\s*transparent/);
  // R24 S7b: die Zeile ist der Center-Slot des Kopfs. Am Telefon steht sie
  // als eigene, letzte Zeile UNTER den Reitern (volle Basis, Reihenfolge hinter
  // der Bar), damit die Reiter auf jedem Reiter an derselben Stelle stehen;
  // die Selektorform schlaegt die 0,4,0-Regeln von `--wrap` in layout.css.
  const row = phone.find((r) => r.selector === '.page-toolbar.schedule-toolbar:not(.page-toolbar--in-group):has(> .page-toolbar__title) > .page-toolbar__center.schedule-nav');
  assert.ok(row, 'die mobile Werkzeugzeile hat ihre Regel');
  assert.match(row.body, /order:\s*5/, 'hinter der Reiterleiste');
  assert.match(row.body, /flex:\s*1 1 100%/, 'eine ganze Zeile');
  const empty = all.find((r) => r.selector === '.schedule-nav:empty');
  assert.match(empty?.body ?? '', /display:\s*none/, 'auf den anderen Reitern oeffnet der leere Slot keine Zeile');

  const narrow = at(/max-width:\s*639px/);
  assert.match(body(narrow, '.schedule-stat-filters'), /grid-template-columns:\s*repeat\(2, minmax\(0, 1fr\)\)/,
    'Person und Zeitraum stehen nebeneinander');
  const labels = narrow.find((r) => r.selector.includes('.schedule-stat-range > .form-label'));
  assert.match(labels?.body ?? '', /clip-path:\s*inset\(50%\)/, 'die Feld-Labels bleiben im Baum');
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

test('#1777: jeder Dialog mit Von und Bis verdrahtet das Mitziehen', () => {
  // Die Funktion oben misst das Verhalten; hier steht, dass die drei Dialoge
  // sie auch RUFEN - je einmal, direkt vor dem Verdrahten des Sendens.
  const page = pageSource('schedule');
  const forms = page.split("form?.addEventListener('submit', saveCreatedSchedule);").length - 1;
  const wired = page.split("wireRangeFollow(form);\n      form?.addEventListener('submit', saveCreatedSchedule);").length - 1;
  assert.equal(forms, 3, 'drei Dialoge senden ueber saveCreatedSchedule()');
  assert.equal(wired, forms);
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
  const prevStub = globalThis.__apiStub;
  let calls = 0;
  globalThis.__apiStub = {
    get: async () => {
      calls += 1;
      const err = /** @type {Error & { status?: number }} */ (new Error('Too many requests'));
      err.status = 429;
      throw err;
    },
  };
  try {
    const page = await import('../public/pages/schedule/index.ts');
    // Die Seite zeichnet mit lit-html: der Container gehoert dessen Dokument.
    const container = /** @type {HTMLElement} */ (/** @type {unknown} */ (litDocument.createElement('div')));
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
    assert.match(out, /class="page-toolbar page-toolbar--wrap page-toolbar--period page-toolbar--period-inline schedule-toolbar"[\s\S]*class="schedule-body"/,
      'der Kopf mit Titel und Reitern steht ueber dem Inhalt');
    assert.equal((out.match(/role="tab"/g) ?? []).length, 4, 'alle vier Reiter');
    const src = pageSource('schedule');
    const catchBlock = src.slice(src.indexOf('loadFailed = true;'), src.indexOf('return;', src.indexOf('loadFailed = true;')));
    assert.match(catchBlock, /mountLoadError\(container\.querySelector\('\.schedule-body'\)/,
      'der Ladefehler steht im Inhalt, nicht anstelle der Seite');
    assert.equal(await page.update({ path: '/schedule/shifts' }), false,
      'nach einem Ladefehler rendert ein Reiterwechsel die Seite neu (laedt erneut), statt leere Daten zu zeigen');
  } finally {
    if (prevStub === undefined) delete globalThis.__apiStub; else globalThis.__apiStub = prevStub;
    restore();
  }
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
  const src = pageSource('schedule');
  assert.match(src, /short_code: code,/, 'der Quickstart speichert den lokalisierten Code');
  assert.match(src, /form\.elements\.short_code\.value = presetShortCode\(selected\);/, 'die Einzelvorlage im Formular ebenso');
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

// R20 (Aufraeumen, Ulas 2026-10-17): schedule.css laedt nur auf /schedule, die
// Leseansicht rendert "Meine Einstellungen" seit R14 nicht mehr. Regeln auf
// `.schedule-reminder-settings*` erreichten damit nichts - das Blatt in den
// Einstellungen laedt settings.css.
test('schedule.css traegt keine Regeln fuer das Einstellungsblatt, das sie nie laedt', () => {
  const css = readFileSync(new URL('../public/styles/schedule.css', import.meta.url), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(css, /\.schedule-reminder-settings/);
  const page = pageSource('schedule');
  assert.doesNotMatch(page, /schedule-reminder-settings/, 'die Leseansicht rendert die Einstellungen wieder - dann gehoeren die Regeln zurueck');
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
  const src = pageSource('schedule');
  const handler = actionBranch(src, 'quick-start-shifts');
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
test('R21: der erste Reiter heisst Uebersicht, fehlt solange nichts geplant ist, und kein Titel wiederholt den Reiter', () => {
  const src = pageSource('schedule');
  for (const file of ['de', 'en', 'fr', 'ja']) {
    const loc = JSON.parse(readFileSync(new URL(`../public/locales/${file}.json`, import.meta.url), 'utf8'));
    assert.equal(loc.schedule.overview, loc.health.tabs.overview, `${file}: der erste Reiter heisst wie die Uebersicht der Gesundheit`);
  }
  assert.match(src, /overviewTab\.hidden = planningNeedsShiftTypes\(\) && activeView !== 'overview';/, 'ohne Schichtart steht kein leerer Reiter vorn');
  assert.match(src, /<h2 class="u-section-title sr-only">\$\{t\('schedule\.shiftTypes'\)\}/, 'der Titel unter dem gleichnamigen Reiter steht nur im Baum');
  const tablist = readFileSync(new URL('../public/utils/tablist.js', import.meta.url), 'utf8');
  assert.match(tablist, /const buttons = \(\) => \[\.\.\.container\.querySelectorAll\('\[data-tab-id\]'\)\]\.filter\(\(b\) => !b\.hidden\);/,
    'ein ausgeblendeter Reiter ist kein Ziel der Pfeiltasten');
});

// R21 S7 (Critique a3, 1440): das Auswertungs-Segment lief 788px breit (jedes
// Segment 260px um ein Wort), und die Planung stapelte drei Leerzustaende
// (299 + 145 + 145px). Das Segment steht in seiner Inhaltsbreite; Ausnahmen
// und Zusatzschichten ohne Eintrag sind eine ruhige Zeile (56px).
test('R21 S7: Segment in Inhaltsbreite, Nebenabschnitte ohne Eintrag als ruhige Zeile', async () => {
  const { eachRule } = await import('./css-rules.js');
  const css = readFileSync(new URL('../public/styles/schedule.css', import.meta.url), 'utf8');
  const rules = [...eachRule(css)];
  const seg = rules.find((r) => r.selector.trim() === '.schedule-stat-range__choices' && !r.at.length);
  assert.match(seg?.body ?? '', /inline-size:\s*fit-content/, 'das Segment ist so breit wie seine Worte');
  const item = rules.find((r) => r.selector.trim() === '.schedule-stat-range__choices .segmented__item');
  assert.match(item?.body ?? '', /flex:\s*0 0 auto/, 'kein Segment waechst in die Breite');
  const row = rules.find((r) => /\.schedule-library--overrides > \.empty-state--compact/.test(r.selector) && /\.schedule-library--extras > \.empty-state--compact$/.test(r.selector.trim()));
  assert.match(row?.body ?? '', /flex-direction:\s*row/, 'Satz und Aktion nebeneinander');
  assert.match(row.body, /text-align:\s*start/, 'buendig wie eine Zeile, nicht mittig');
});

// R22 (Critique a3 Klein, D5): "24 · 24-Stunden-Schicht" und "1 · 1. Stunde" -
// das Kuerzel wiederholte den Namen. EIN Etikett (utils/shift-label.js) fuer
// Schichtplan, Kalender, Uebersicht und Heute-Blatt; das Kuerzel steht nur, wo
// es etwas sagt, was der Name nicht schon sagt.
test('R22 D5: das Kuerzel doppelt den Namen nicht, und kein Ort schreibt das Etikett selbst', async () => {
  const { scheduleDoor: __test } = await import('./schedule-door.js');
  __test.setOwnerContext({ users: [{ id: 7, display_name: 'Ada' }], me: 7 });
  const st = __test.scheduleState();
  const before = { entries: st.entries };
  try {
    const type = (short_code, name) => ({ id: 9, name, short_code, color: '#d97706', start_time: '10:00', end_time: '10:00', fields: [] });
    st.entries = [
      { user_id: 7, date_key: '2026-10-07', source: 'pattern', shift_type: type('24', '24-Stunden-Schicht') },
      { user_id: 7, date_key: '2026-10-07', source: 'pattern', shift_type: type('1', '1. Stunde') },
      { user_id: 7, date_key: '2026-10-07', source: 'pattern', shift_type: type('F', 'Frühschicht') },
      { user_id: 7, date_key: '2026-10-07', source: 'pattern', shift_type: type('N', 'n') },
    ];
    // Seit R24 (keine Heute-Zeile) traegt der Block der Uebersicht dasselbe Etikett.
    const html = st.entries.map((entry) => __test.overviewEntryBlock(entry)).join('');
    assert.doesNotMatch(html, /24 · 24-Stunden-Schicht/, 'die 24-Stunden-Schicht nennt ihre 24 einmal');
    assert.match(html, /schedule-overview__block-title">24-Stunden-Schicht</);
    assert.match(html, /schedule-overview__block-title">1\. Stunde</, 'die erste Stunde ebenso');
    assert.match(html, /schedule-overview__block-title">F · Frühschicht</, 'ein Buchstabe vor einem Wort sagt weiter etwas');
    assert.match(html, /schedule-overview__block-title">n</, 'ein Kuerzel gleich dem Namen faellt weg');
  } finally {
    Object.assign(st, before);
    __test.setOwnerContext({});
  }
  for (const file of ['pages/schedule.js', 'pages/calendar/', 'pages/dashboard/', 'utils/today-sheet.js']) {
    const src = file === 'pages/dashboard/' ? pageSource('dashboard') : file === 'pages/calendar/' ? pageSource('calendar') : file === 'pages/schedule.js' ? pageSource('schedule') : readFileSync(new URL(`../public/${file}`, import.meta.url), 'utf8');
    assert.doesNotMatch(src, /short_code\}? ?(?:\+ ' · ' \+|· \$\{)/, `${file}: das Etikett kommt aus shiftTypeLabel()`);
  }
});

// R24, Critique G1-Schichtplan-P3-2: in der Planung war das Datum der
// Zeilentitel und die Schicht nur Meta - eine Liste von Daten. Jetzt ist die
// Schicht der Titel, Datum und Person stehen darunter.
test('R24 G1-Schichtplan-P3-2: Ausnahme und Zusatzschicht tragen die Schicht als Titel', async () => {
  const { scheduleDoor: __test } = await import('./schedule-door.js');
  __test.setOwnerContext({ users: [{ id: 7, display_name: 'Ada' }], me: 7 });
  const st = __test.scheduleState();
  const before = { types: st.types, overrides: st.overrides, extras: st.extras, patterns: st.patterns };
  try {
    st.types = [
      { id: 5, name: 'Urlaub', short_code: 'U', color: '#6b7280', start_time: null, end_time: null, fields: [] },
      { id: 6, name: 'Bereitschaft', short_code: 'B', color: '#d97706', start_time: '18:00', end_time: '22:00', fields: [] },
    ];
    st.patterns = [];
    st.overrides = [{ id: 1, user_id: 7, date_key: '2026-11-02', shift_type_id: 5, note: null }];
    st.extras = [{ id: 2, user_id: 7, date_key: '2026-10-28', shift_type_id: 6, note: null }];
    const html = __test.planningPanel();
    const names = [...html.matchAll(/class="list-row__name">([^<]*)</g)].map((m) => m[1]);
    assert.ok(names.includes('U · Urlaub'), `die Ausnahme heisst nach ihrer Schicht: ${names}`);
    assert.ok(names.includes('B · Bereitschaft'), `die Zusatzschicht ebenso: ${names}`);
    const metas = [...html.matchAll(/class="list-row__meta">([^<]*)</g)].map((m) => m[1]);
    assert.ok(metas.some((m) => /Ada$/.test(m) && !/Urlaub|Bereitschaft/.test(m)), `Datum und Person in der Meta, die Schicht nicht doppelt: ${metas}`);
  } finally {
    Object.assign(st, before);
    __test.setOwnerContext({});
  }
  const { eachRule } = await import('./css-rules.js');
  const typo = [...eachRule(readFileSync(new URL('../public/styles/typography.css', import.meta.url), 'utf8'))];
  const group = typo.find((r) => r.selector.split(',').map((x) => x.trim()).includes('.schedule-type-group__title'));
  assert.match(group?.body ?? '', /font-size:\s*var\(--text-xs\)/, '„Mit Uhrzeit" ist ein Gruppenlabel, keine zweite Abschnittsstufe');
  assert.doesNotMatch(pageSource('schedule'), /schedule-type-group__title u-meta/);
});

// R24, Critique G1-Schichtplan-P2-1: die Uebersicht rollte die Seite beim
// Oeffnen zur laufenden Stunde, und der Kopf stand damit schon angedockt
// („Planu..."). Beim Ausrichten haelt er seine volle Hoehe; erst die Geste des
// Nutzers gibt ihn frei.
// R24 G1-Schichtplan-P2-1, seit S7b ohne Halten: beim Laden stand der Kopf
// schon angedockt, weil die SEITE zur laufenden Stunde rollte. S7 hielt ihn
// dafuer offen, bis eine Geste ihn freigab (holdHeadForAlign). Mit eigenem
// Port rollt beim Ausrichten nur das Raster - der Kopf liegt ausserhalb, und
// die Shell klappt ihn nur bei einem Nutzer-Scroll ein.
test('R24 G1-Schichtplan-P2-1: das Ausrichten rollt nur den Port, der Kopf bleibt offen', async () => {
  const js = pageSource('schedule');
  const align = js.slice(js.indexOf('function alignOverviewToNow()'), js.indexOf('function openOverviewPeople()'));
  assert.match(align, /const port = section\?\.querySelector\('\.schedule-overview__scroll'\);/, 'gerollt wird der Port des Rasters');
  assert.doesNotMatch(align, /main-content|schedule-toolbar|is-docked/, 'kein Griff an Seitenport oder Kopf');
  const { eachRule } = await import('./css-rules.js');
  const css = [...eachRule(readFileSync(new URL('../public/styles/schedule.css', import.meta.url), 'utf8'))];
  assert.ok(!css.some((r) => /schedule-toolbar--held/.test(r.selector)), 'kein gehaltener Kopf mehr');
  const label = css.find((r) => r.at.length === 0 && r.selector.trim() === '.schedule-overview__week-label');
  assert.match(label?.body ?? '', /font-size:\s*var\(--text-base\)/, 'der Zeitraum 16 wie im Budget (G1-Schichtplan-P3-3)');
  assert.match(label.body, /font-weight:\s*var\(--font-weight-semibold\)/);
});

// R23 S10 (Critique G1 P3, D14): der FAB nennt den Plan, nicht "Eintrag", und
// steht auch auf der Uebersicht; freie Tage sind kein Balken unter den Schichten.
test('FAB nennt den Schichtplan und fehlt nur in der Auswertung; freie Tage stehen in der Notiz', () => {
  const js = pageSource('schedule');
  const fab = js.slice(js.indexOf('function updateScheduleFab()'), js.indexOf('function updateScheduleFab()') + 2600);
  assert.match(fab, /patterns: t\('schedule\.addPlan'\)/);
  assert.match(fab, /patterns: t\('newLabel\.schedulePlan'\)/);
  assert.match(fab, /hidden: readOnly\(\) \|\| activeView === 'statistics',/, 'die Uebersicht behaelt ihren Anlegeweg');
  const stats = js.slice(js.indexOf('function renderStatistics()'), js.indexOf('function renderStatistics()') + 6000);
  assert.doesNotMatch(stats, /countItems\.push/, 'kein Balken fuer freie Tage');
  assert.match(stats, /t\('schedule\.freeDaysCount', \{ count: summary\.freeDays \}\)/);
});

// R24 S12 (Dialogregel D4, PENDING primary-disabled): "Extra" ohne einen
// einzigen Schichttyp sperrte den Primaerknopf - grau, ohne zu sagen, was
// fehlt. Jetzt bleibt er bedienbar, und das Absenden macht den Hinweis an der
// Stelle der Typ-Auswahl zur Meldung (role=alert, Fokus) und sendet nichts.
test('R24 S12: Extra ohne Schichttyp meldet sich beim Absenden am Hinweis, statt den Knopf zu sperren', async () => {
  const { scheduleDoor: __test } = await import('./schedule-door.js');
  const src = pageSource('schedule');
  assert.doesNotMatch(src, /saveButton\.disabled\s*=/, 'kein gesperrter Speichern-Knopf');
  assert.match(src, /if \(reportFieldErrors\(constraintErrors\(form\)\)\) return;\s*if \(reportMissingShiftTypes\(form\)\) return;/,
    'saveCreatedSchedule fragt vor dem Senden');
  const typesBefore = __test.scheduleState().types;
  const attrs = /** @type {Record<string, string>} */ ({});
  const classes = new Set();
  let focused = false;
  const hint = {
    classList: { add: (c) => classes.add(c) },
    setAttribute: (k, v) => { attrs[k] = v; },
    focus: () => { focused = true; },
  };
  let mode = 'add';
  const form = {
    dataset: { form: 'pattern-create' },
    querySelector: (sel) => (sel === '[name="mode"]' ? { value: mode } : sel === '.schedule-no-types-hint' ? hint : null),
  };
  try {
    __test.scheduleState().types = [];
    assert.equal(__test.reportMissingShiftTypes(form), true, 'nichts senden');
    assert.ok(classes.has('form-hint--danger') && attrs.role === 'alert' && focused, 'der Hinweis wird zur Meldung und nimmt den Fokus');
    mode = 'replace';
    assert.equal(__test.reportMissingShiftTypes(form), false, 'andere Modi brauchen keinen Typ an dieser Stelle');
    mode = 'add';
    __test.scheduleState().types = [{ id: 1, name: 'Frueh' }];
    assert.equal(__test.reportMissingShiftTypes(form), false, 'mit Schichttyp gilt die Auswahl');
  } finally {
    __test.scheduleState().types = typesBefore;
  }
});

// #3130: die Feldzeile einer Schichtart passt auf schmalen Schirmen nicht in
// eine Flex-Zeile (Griff + Name + Schalter + drei 48px-Knoepfe). Gemessen bei
// 360px brach die erste Fassung (`flex: 1 1 100%` am Namen) in VIER Zeilen:
// Griff allein, Name, Schalter + Pfeile, x allein. Jetzt zwei Zeilen: Griff +
// Name, darunter Schalter + Pfeile + x - in DOM- und damit Fokusreihenfolge.
// Ein komponenteninterner Umbruch ist eine Container-Query (DESIGN.md,
// Breakpoints), kein neuer Viewport-Breakpoint. Gefragt wird die Kaskade an
// der Zeile, die die echte shiftTypeFieldsEditor() schreibt (test/css-cascade.js),
// nicht die Schreibweise des Blatts: 302px ist die Liste im Dialog eines
// 360px-Telefons, 486px die im Desktop-Dialog.
test('#3130: die Feldzeile bricht per Container-Query in zwei Zeilen, Griff + Name oben', async () => {
  const { scheduleDoor: __test } = await import('./schedule-door.js');
  const { elementOf, parseHtml, sheet, PHONE, DESKTOP } = await import('./css-cascade.js');
  const css = sheet('schedule.css');
  const state = /** @type {{ customFields: Array<{ id: number, name: string }> }} */ (/** @type {unknown} */ (__test.scheduleState()));
  const savedFields = state.customFields;
  state.customFields = [{ id: 11, name: 'Station' }];
  try {
    const editor = parseHtml(__test.shiftTypeFieldsEditor({ id: 5, fields: [{ id: 11, name: 'Station', show_in_overlay: 1 }] }));
    const list = elementOf(editor, '.schedule-type-fields-rows');
    assert.equal(css.value(list, 'container-name', { env: PHONE }), 'schedule-type-fields', 'die Liste ist der benannte Container der Zeilen');
    assert.equal(css.value(list, 'container-type', { env: PHONE }), 'inline-size');
    const row = elementOf(list, '.schedule-type-field-row');
    // Die Raster-Platzierung unten ergibt nur mit genau diesen sechs Kindern in
    // dieser Reihenfolge zwei Reihen; ein siebtes Kind oeffnet eine dritte.
    assert.deepEqual(row.children.map((c) => c.getAttribute('data-direction') ?? c.getAttribute('data-action') ?? String(c.getAttribute('class')).split(' ').at(-1)),
      ['schedule-type-field-row__handle', 'schedule-type-field-row__name', 'schedule-type-field-row__overlay', 'up', 'down', 'remove-type-field'],
      'Griff, Name, Schalter, hoch, runter, entfernen');
    const phone = { env: { ...PHONE, containers: { 'schedule-type-fields': 302 } } };
    assert.equal(css.value(row, 'display', phone), 'grid', 'schmal ist die Zeile ein Raster');
    assert.equal(css.value(row, 'grid-template-columns', phone), 'auto 1fr auto auto auto', 'Spalten: Griff, Rest, drei Knoepfe');
    const name = elementOf(row, '.schedule-type-field-row__name');
    assert.deepEqual([css.value(name, 'grid-column-start', phone), css.value(name, 'grid-column-end', phone)], ['2', '-1'], 'der Name nimmt die erste Reihe neben dem Griff');
    const overlay = elementOf(row, '.schedule-type-field-row__overlay');
    assert.deepEqual([css.value(overlay, 'grid-column-start', phone), css.value(overlay, 'grid-column-end', phone)], ['1', '3'], 'der Schalter beginnt die zweite Reihe, die Knoepfe folgen');
    const desktop = { env: { ...DESKTOP, containers: { 'schedule-type-fields': 486 } } };
    assert.notEqual(css.value(row, 'display', desktop), 'grid', 'der Desktop-Dialog bleibt einzeilig');
    // Kein Viewport-Breakpoint: ein schmales Fenster allein macht noch kein Raster.
    assert.notEqual(css.value(row, 'display', { env: { ...PHONE, viewport: 320 } }), 'grid', 'nur die Breite der Liste schaltet um, nicht die des Fensters');
  } finally {
    state.customFields = savedFields;
  }
});

// #3130, Folge: DIE SCHWELLE. Die Desktop-Liste hat 486px, mit einer 17px-
// Scrollbar im Dialogkoerper 469px - bei 16px Grundschrift bleibt die Zeile
// dort einzeilig; 30rem (480px) kippte sie in zwei Zeilen. Griff, Schalter
// samt Label, drei Knoepfe und Abstaende brauchen einzeilig 391px bei 16px
// Grundschrift, 398px bei 17px, 405px bei 18px (fr, Maus; Touch 8px mehr;
// gemessen in Chrome, nicht hier). Die Schwelle hat darum einen px-Teil fuer
// 16px und einen rem-Teil, der mit der Grundschrift waechst (schedule.css);
// ab 18px steht der Name im Desktop-Dialog in eigener Zeile, darunter blieben
// ihm 38 bis 81px. `rem` in der Umgebung rechnet die Query-Laengen mit dieser
// Grundschrift (test/css-cascade.js). Eine Container-Query fragt die Breite
// der Liste, nicht das Fenster: DESKTOP steht hier nur als Umgebung. Ob der
// Name wirklich in seinen Kasten passt, misst
// test/test-schedule-field-row-browser.js im Browser.
test('#3130: die Feldzeile bleibt im Desktop-Dialog bei 16px Grundschrift einzeilig und bricht, bevor der Name zu schmal wird', async () => {
  const { scheduleDoor: __test } = await import('./schedule-door.js');
  const { elementOf, parseHtml, sheet, DESKTOP } = await import('./css-cascade.js');
  const css = sheet('schedule.css');
  const state = /** @type {{ customFields: Array<{ id: number, name: string }> }} */ (/** @type {unknown} */ (__test.scheduleState()));
  const savedFields = state.customFields;
  state.customFields = [{ id: 11, name: 'Station' }];
  try {
    const editor = parseHtml(__test.shiftTypeFieldsEditor({ id: 5, fields: [{ id: 11, name: 'Station', show_in_overlay: 1 }] }));
    const row = elementOf(editor, '.schedule-type-field-row');
    const at = (/** @type {number} */ width, /** @type {number} */ rem) => css.value(row, 'display', { env: { ...DESKTOP, rem, containers: { 'schedule-type-fields': width } } });
    assert.notEqual(at(469, 16), 'grid', '16px Grundschrift, Desktop-Dialog mit 17px-Scrollbar: einzeilig (78px fuer den Namen)');
    assert.equal(at(468, 16), 'grid', '16px, 468px: darunter liegen nur schmale Fenster und Telefone, zwei Zeilen');
    assert.notEqual(at(486, 17), 'grid', '17px, Desktop-Dialog: einzeilig (88px fuer den Namen)');
    assert.equal(at(476, 17), 'grid', '17px, 476px: der rem-Teil (28rem) kippt die Zeile');
    assert.equal(at(486, 18), 'grid', '18px, Desktop-Dialog: einzeilig blieben 81px (Touch 73px), der Name bekommt die eigene Zeile');
    assert.equal(at(486, 24), 'grid', '24px, Desktop-Dialog: einzeilig blieben 43px, ohne rem-Teil liefe der Name in den Schalter');
  } finally {
    state.customFields = savedFields;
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
