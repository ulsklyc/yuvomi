/**
 * Test: Schichtplan - Sammel-Schreiben (PUT /schedule/overrides/bulk)
 * Zweck: der Monats-Editor speichert einen Monat unregelmaessiger Schichten mit
 *        EINEM Aufruf. Geprueft wird der Vertrag: `days` setzt Overrides (null =
 *        freier Tag), `clear` loescht sie (fehlende werden uebergangen), eine
 *        Notiz bleibt, Feldwerte bleiben bei gleicher Schichtart und gehen bei
 *        einer anderen, fremde Besitzer gibt 403, Grenzen und Doppelte gibt 400
 *        ohne dass etwas geschrieben wird, ein Fehler mittendrin rollt ALLES
 *        zurueck, und die Erinnerungen werden einmal abgeglichen, nicht je Tag.
 * Ausführen: npm run test:schedule-bulk
 *            (NICHT nackt `node --test` - siehe test-schedule-extras.js: ohne
 *            den Shell-Prefix des npm-Skripts oeffnet server/db.js die echte DB.)
 */

process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret';
process.env.DB_PATH = ':memory:';

import test from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error express ships no types
import express from 'express';
import { get } from '../server/db.js';
import scheduleRouter from '../server/routes/schedule.js';
import { shiftDateKey, todayKey } from '../server/utils/timezone.js';

const database = get();
database.prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES ('bulk-alice', 'Alice', 'x', 'member')").run();
database.prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES ('bulk-bob', 'Bob', 'x', 'member')").run();
database.prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES ('bulk-admin', 'Admin', 'x', 'admin')").run();

const ALICE = { id: 1, role: 'member' };
const BOB = { id: 2, role: 'member' };
const ADMIN = { id: 3, role: 'admin' };
const early = database.prepare("INSERT INTO schedule_shift_types (name, start_time, end_time, color) VALUES ('Early', '06:00', '14:00', '#6C3AED')").run().lastInsertRowid;
const late = database.prepare("INSERT INTO schedule_shift_types (name, start_time, end_time, color) VALUES ('Late', '14:00', '22:00', '#0891B2')").run().lastInsertRowid;
const fieldId = database.prepare("INSERT INTO schedule_custom_fields (name) VALUES ('Ward')").run().lastInsertRowid;
database.prepare('INSERT INTO schedule_shift_type_fields (shift_type_id, custom_field_id, position, show_in_overlay) VALUES (?, ?, 0, 1)').run(early, fieldId);

const { defaultEmptyBody } = await import('../server/middleware/empty-body.js');
const { createErrorHandler } = await import('../server/middleware/error-handler.js');
let actor = ALICE;
const app = express();
app.use((/** @type {any} */ req, /** @type {any} */ _res, /** @type {() => void} */ next) => {
  req.authUserId = actor.id;
  req.authRole = actor.role;
  req.session = { userId: actor.id, role: actor.role };
  next();
});
app.use(express.json());
app.use(defaultEmptyBody);
app.use('/api/v1/schedule', scheduleRouter);
app.use(createErrorHandler({ warn: () => {}, error: () => {} }));
const server = app.listen(0, '127.0.0.1');
const baseUrl = await new Promise((resolveServer) => server.on('listening', () => resolveServer(`http://127.0.0.1:${/** @type {any} */ (server.address()).port}/api/v1/schedule`)));
test.after(() => server.close());

/** @param {string} method @param {string} path @param {{ as?: typeof ALICE, body?: unknown }} [options] */
async function call(method, path, { as = ALICE, body } = {}) {
  actor = as;
  const headers = /** @type {Record<string, string>} */ (body === undefined ? {} : { 'Content-Type': 'application/json' });
  const response = await fetch(`${baseUrl}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const contentType = response.headers.get('content-type') || '';
  return { status: response.status, body: contentType.includes('application/json') ? await response.json() : null };
}
const bulk = (/** @type {unknown} */ body, as = ALICE) => call('PUT', '/overrides/bulk', { as, body });
const rows = (userId = ALICE.id) => database.prepare('SELECT date_key, shift_type_id, note FROM schedule_overrides WHERE user_id = ? ORDER BY date_key').all(userId);
const valueRows = () => database.prepare("SELECT entry_id, custom_field_id, value FROM schedule_custom_field_values WHERE entry_type = 'override'").all();
const reset = () => {
  database.prepare("DELETE FROM schedule_custom_field_values WHERE entry_type = 'override'").run();
  database.prepare('DELETE FROM schedule_overrides').run();
};
const seed = (/** @type {any} */ userId, /** @type {string} */ dateKey, /** @type {any} */ typeId, /** @type {string | null} */ note = null) => database.prepare('INSERT INTO schedule_overrides (user_id, date_key, shift_type_id, note) VALUES (?, ?, ?, ?) RETURNING id').get(userId, dateKey, typeId, note).id;

test('is not swallowed by /overrides/:dateKey and writes new days, including an explicit day off', async () => {
  reset();
  const res = await bulk({ user_id: ALICE.id, days: [{ date_key: '2027-01-04', shift_type_id: early }, { date_key: '2027-01-05', shift_type_id: null }], clear: [] });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { data: { written: 2, cleared: 0 } });
  assert.deepEqual(rows(), [
    { date_key: '2027-01-04', shift_type_id: early, note: null },
    { date_key: '2027-01-05', shift_type_id: null, note: null },
  ]);
});

test('user_id left out is the caller', async () => {
  reset();
  assert.equal((await bulk({ days: [{ date_key: '2027-01-04', shift_type_id: late }], clear: [] })).status, 200);
  assert.equal(rows().length, 1);
  assert.deepEqual((await bulk({ days: [], clear: ['2027-01-04'] })).body, { data: { written: 0, cleared: 1 } });
  assert.equal(rows().length, 0);
});

test('an existing override is changed in place and keeps its note', async () => {
  reset();
  seed(ALICE.id, '2027-01-04', early, 'swap with Bob');
  const res = await bulk({ user_id: ALICE.id, days: [{ date_key: '2027-01-04', shift_type_id: late }], clear: [] });
  assert.equal(res.status, 200);
  assert.deepEqual(rows(), [{ date_key: '2027-01-04', shift_type_id: late, note: 'swap with Bob' }]);
  await bulk({ user_id: ALICE.id, days: [{ date_key: '2027-01-04', shift_type_id: null }], clear: [] });
  assert.equal(rows()[0].note, 'swap with Bob', 'a day off keeps the note too');
});

test('field values stay while the shift type is unchanged and are cleared when it changes', async () => {
  reset();
  const keep = seed(ALICE.id, '2027-01-04', early);
  const change = seed(ALICE.id, '2027-01-05', early);
  const insertValue = database.prepare("INSERT INTO schedule_custom_field_values (entry_type, entry_id, custom_field_id, value) VALUES ('override', ?, ?, 'North')");
  insertValue.run(keep, fieldId);
  insertValue.run(change, fieldId);
  const res = await bulk({ user_id: ALICE.id, days: [{ date_key: '2027-01-04', shift_type_id: early }, { date_key: '2027-01-05', shift_type_id: late }], clear: [] });
  assert.equal(res.status, 200);
  assert.deepEqual(valueRows(), [{ entry_id: keep, custom_field_id: fieldId, value: 'North' }]);
  // Type changes back: the cleared value does not come back, a day off clears too.
  insertValue.run(change, fieldId);
  await bulk({ user_id: ALICE.id, days: [{ date_key: '2027-01-05', shift_type_id: null }], clear: [] });
  assert.deepEqual(valueRows().map((/** @type {any} */ v) => v.entry_id), [keep]);
});

test('clear deletes overrides with their field values and ignores days without one', async () => {
  reset();
  const gone = seed(ALICE.id, '2027-01-04', early);
  seed(ALICE.id, '2027-01-06', late);
  seed(BOB.id, '2027-01-04', late);
  database.prepare("INSERT INTO schedule_custom_field_values (entry_type, entry_id, custom_field_id, value) VALUES ('override', ?, ?, 'North')").run(gone, fieldId);
  const res = await bulk({ user_id: ALICE.id, days: [], clear: ['2027-01-04', '2027-01-05'] });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { data: { written: 0, cleared: 1 } }, 'the missing 2027-01-05 is not counted');
  assert.deepEqual(rows().map((/** @type {any} */ r) => r.date_key), ['2027-01-06']);
  assert.deepEqual(valueRows(), []);
  assert.equal(rows(BOB.id).length, 1, 'another member keeps their override');
});

test('a member may not write for someone else (403 before validation); an admin may', async () => {
  reset();
  const body = { user_id: BOB.id, days: [{ date_key: '2027-01-04', shift_type_id: early }], clear: [] };
  assert.equal((await bulk(body, ALICE)).status, 403);
  assert.equal((await bulk({ user_id: BOB.id, days: 'nonsense' }, ALICE)).status, 403, 'even with a broken body');
  assert.equal(rows(BOB.id).length, 0);
  const ok = await bulk(body, ADMIN);
  assert.equal(ok.status, 200);
  assert.equal(rows(BOB.id).length, 1);
});

test('refuses more than 366 dates, duplicates, bad dates, unknown types and unknown users - and writes nothing', async () => {
  reset();
  seed(ALICE.id, '2027-02-01', early);
  const dates = (/** @type {number} */ n) => Array.from({ length: n }, (_, i) => shiftDateKey('2027-01-01', i));
  const day = (/** @type {string} */ date_key, /** @type {any} */ shift_type_id = early) => ({ date_key, shift_type_id });
  const refused = async (/** @type {Record<string, unknown>} */ body, /** @type {string} */ reason = '') => {
    const res = await bulk({ user_id: ALICE.id, ...body });
    assert.equal(res.status, 400, JSON.stringify(body).slice(0, 80));
    if (reason) assert.equal(res.body.reason, reason);
    assert.deepEqual(rows().map((/** @type {any} */ r) => r.date_key), ['2027-02-01'], 'nothing written');
  };
  const year = dates(366);
  assert.equal((await bulk({ user_id: ALICE.id, days: year.map((d) => day(d)), clear: [] })).status, 200, '366 dates are fine');
  reset();
  seed(ALICE.id, '2027-02-01', early);
  const more = dates(367);
  await refused({ days: more.slice(0, 200).map((d) => day(d)), clear: more.slice(200) }, 'schedule_bulk_too_many_days');
  await refused({ days: [day('2027-03-01'), day('2027-03-01', late)], clear: [] }, 'schedule_bulk_duplicate_day');
  await refused({ days: [day('2027-03-01')], clear: ['2027-03-01'] }, 'schedule_bulk_duplicate_day');
  await refused({ days: [], clear: ['2027-03-01', '2027-03-01'] }, 'schedule_bulk_duplicate_day');
  await refused({ days: [day('2027-02-30')], clear: [] });
  await refused({ days: [], clear: ['not-a-date'] });
  // Two bad dates are not "a date twice".
  for (const body of [{ days: [day('2027-02-30'), day('2027-02-31')], clear: [] }, { days: [], clear: ['nope', 'nada'] }]) {
    const res = await bulk({ user_id: ALICE.id, ...body });
    assert.equal(res.status, 400);
    assert.notEqual(res.body.reason, 'schedule_bulk_duplicate_day');
  }
  // One array over the cap carries the same reason as both together.
  await refused({ days: dates(367).map((d) => day(d)), clear: [] }, 'schedule_bulk_too_many_days');
  await refused({ days: [], clear: dates(367) }, 'schedule_bulk_too_many_days');
  // days and clear are both required: a misspelled key is no silent no-op.
  await refused({ dayz: [day('2027-03-01')], clear: [] });
  await refused({ days: [day('2027-03-01')] });
  await refused({ days: [day('2027-03-01', 99999)], clear: [] }, 'schedule_selected_shift_type_not_found');
  await refused({ days: [{ date_key: '2027-03-01' }], clear: [] });
  await refused({ days: [day('2027-03-01', 'abc')], clear: [] });
  assert.equal((await bulk({ user_id: 99999, days: [], clear: [] }, ADMIN)).status, 400, 'unknown user');
});

test('a new plan for a non-member is refused (#1207); an existing plan of one stays editable', async () => {
  reset();
  const workerId = database.prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES ('bulk-worker', 'Worker', 'x', 'member')").run().lastInsertRowid;
  database.prepare('INSERT INTO housekeeping_workers (user_id) VALUES (?)').run(workerId);
  const days = [{ date_key: '2027-01-04', shift_type_id: early }];
  const refused = await bulk({ user_id: workerId, days, clear: [] }, ADMIN);
  assert.equal(refused.status, 400);
  assert.equal(rows(workerId).length, 0, 'nothing written');
  seed(workerId, '2027-01-09', late);
  assert.equal((await bulk({ user_id: workerId, days, clear: [] }, ADMIN)).status, 200);
  assert.equal(rows(workerId).length, 2);
});

test('is all-or-nothing: an error in the middle rolls every write and delete back', async () => {
  reset();
  seed(ALICE.id, '2027-01-10', early);
  const original = database.prepare.bind(database);
  database.prepare = (/** @type {string} */ sql, /** @type {any[]} */ ...rest) => {
    const statement = original(sql, ...rest);
    if (typeof sql === 'string' && sql.startsWith('DELETE FROM schedule_overrides WHERE id')) {
      return { run: () => { throw new Error('injected failure'); }, get: statement.get.bind(statement) };
    }
    return statement;
  };
  let res;
  try {
    res = await bulk({ user_id: ALICE.id, days: [{ date_key: '2027-01-04', shift_type_id: early }, { date_key: '2027-01-11', shift_type_id: late }], clear: ['2027-01-10'] });
  } finally {
    database.prepare = original;
  }
  assert.equal(res.status, 500, 'the failure surfaces');
  assert.deepEqual(rows(), [{ date_key: '2027-01-10', shift_type_id: early, note: null }]);
});

test('resyncs the reminders once for the whole batch, not once per day', async () => {
  reset();
  database.prepare("INSERT INTO sync_config (key, value) VALUES ('household_timezone', 'UTC') ON CONFLICT(key) DO UPDATE SET value = excluded.value").run();
  database.prepare("INSERT INTO sync_config (key, value) VALUES ('disabled_modules', '[]') ON CONFLICT(key) DO UPDATE SET value = excluded.value").run();
  database.prepare('UPDATE users SET schedule_reminder_offset_minutes = 30 WHERE id = ?').run(ALICE.id);
  const timed = database.prepare("INSERT INTO schedule_shift_types (name, start_time, end_time, color) VALUES ('Timed', '09:00', '17:00', '#0a0a0a')").run().lastInsertRowid;
  const upcoming = (/** @type {number} */ offset) => shiftDateKey(todayKey(database), offset);
  const original = database.prepare.bind(database);
  let syncs = 0;
  database.prepare = (/** @type {string} */ sql, /** @type {any[]} */ ...rest) => {
    // Counts one internal statement of syncScheduleRemindersForUser(); reword it there and this needs the new text.
    if (typeof sql === 'string' && sql.includes('SELECT id, schedule_reminder_offset_minutes FROM users')) syncs += 1;
    return original(sql, ...rest);
  };
  try {
    assert.equal((await bulk({ user_id: ALICE.id, days: [{ date_key: upcoming(1), shift_type_id: timed }], clear: [] })).status, 200);
    assert.equal(syncs, 1, 'a single day resyncs once');
    syncs = 0;
    const res = await bulk({ user_id: ALICE.id, days: [1, 2, 3, 4].map((n) => ({ date_key: upcoming(n), shift_type_id: timed })), clear: [upcoming(5)] });
    assert.equal(res.status, 200);
    assert.equal(syncs, 1, 'four days and a clear still resync once');
    syncs = 0;
    assert.deepEqual((await bulk({ user_id: ALICE.id, days: [], clear: [upcoming(40)] })).body, { data: { written: 0, cleared: 0 } });
    assert.equal(syncs, 0, 'a call that changed nothing does not resync');
  } finally {
    database.prepare = original;
  }
  const anchors = database.prepare('SELECT count(*) AS c FROM schedule_reminder_entries WHERE user_id = ?').get(ALICE.id).c;
  assert.equal(anchors, 4, 'the reminders for the written days exist right away');
  // A resync that throws does not fail the write.
  database.prepare = (/** @type {string} */ sql, /** @type {any[]} */ ...rest) => {
    if (typeof sql === 'string' && sql.includes('schedule_reminder_entries')) throw new Error('injected resync failure');
    return original(sql, ...rest);
  };
  let res;
  try { res = await bulk({ user_id: ALICE.id, days: [{ date_key: upcoming(6), shift_type_id: timed }], clear: [] }); } finally { database.prepare = original; }
  assert.equal(res.status, 200);
  database.prepare('UPDATE users SET schedule_reminder_offset_minutes = NULL WHERE id = ?').run(ALICE.id);
});

test('a day\'s note and field values can be written with it: removed days come back in one call', async () => {
  reset();
  const res = await bulk({ user_id: ALICE.id, clear: [], days: [
    { date_key: '2027-03-01', shift_type_id: early, note: 'swap with Kim', field_values: { [String(fieldId)]: '3B' } },
    { date_key: '2027-03-02', shift_type_id: null, note: 'sick', field_values: {} },
  ] });
  assert.equal(res.status, 200);
  assert.deepEqual(rows(), [
    { date_key: '2027-03-01', shift_type_id: early, note: 'swap with Kim' },
    { date_key: '2027-03-02', shift_type_id: null, note: 'sick' },
  ]);
  assert.deepEqual(valueRows().map((/** @type {any} */ row) => row.value), ['3B']);
  await bulk({ user_id: ALICE.id, clear: [], days: [{ date_key: '2027-03-01', shift_type_id: early }] });
  assert.equal(rows()[0].note, 'swap with Kim', 'left out means as it is');
  assert.deepEqual(valueRows().map((/** @type {any} */ row) => row.value), ['3B']);
});

test('a field the shift type does not have refuses the whole body', async () => {
  reset();
  const res = await bulk({ user_id: ALICE.id, clear: [], days: [
    { date_key: '2027-03-01', shift_type_id: early },
    { date_key: '2027-03-02', shift_type_id: late, field_values: { [String(fieldId)]: '3B' } },
  ] });
  assert.equal(res.status, 400);
  assert.deepEqual(rows(), []);
});

// An undo restores removed and overwritten days with this route. Rows and reminders have to end up as the single PUT
// leaves them, which is what it did before.
test('restoring days in one call leaves rows, own times, values and reminders as the single writes do', async () => {
  database.prepare('UPDATE users SET schedule_reminder_offset_minutes = 30 WHERE id = ?').run(ALICE.id);
  const upcoming = (/** @type {number} */ offset) => shiftDateKey(todayKey(database), offset);
  const day = (/** @type {number} */ offset, /** @type {Record<string, unknown>} */ values) => ({ date_key: upcoming(offset), note: null, field_values: {}, start_time: null, end_time: null, keep_lessons: false, ...values });
  const before = [
    day(2, { shift_type_id: early, note: 'swap', field_values: { [String(fieldId)]: '3B' } }),
    day(3, { shift_type_id: late, start_time: '07:00', end_time: '09:00', keep_lessons: true }),
    day(4, { shift_type_id: early, start_time: '07:00', end_time: '09:00' }),
    day(5, { shift_type_id: null, keep_lessons: true }),
    day(6, { shift_type_id: late }),
  ];
  const dates = before.map((item) => item.date_key);
  const single = (/** @type {any} */ { date_key, ...body }) => call('PUT', `/overrides/${date_key}`, { body });
  const state = () => ({
    rows: database.prepare(`SELECT o.date_key, o.shift_type_id, o.note, t.start_time, t.end_time, coalesce(t.keep_lessons, 0) AS keep FROM schedule_overrides o LEFT JOIN schedule_entry_times t ON t.override_id = o.id ORDER BY o.date_key`).all(),
    values: database.prepare("SELECT o.date_key, v.custom_field_id, v.value FROM schedule_custom_field_values v JOIN schedule_overrides o ON o.id = v.entry_id AND v.entry_type = 'override' ORDER BY o.date_key").all(),
    reminders: database.prepare("SELECT a.date_key, a.shift_type_id, r.remind_at, r.dismissed FROM reminders r JOIN schedule_reminder_entries a ON a.id = r.entity_id WHERE r.entity_type = 'schedule_entry' ORDER BY a.date_key").all(),
  });
  // Set up, then what a fill does: days 2 to 4 overwritten, days 5 and 6 removed, day 7 new.
  const changed = async () => {
    reset();
    for (const item of before) assert.equal((await single(item)).status, 200);
    assert.equal((await bulk({ days: [2, 3, 4].map((offset) => day(offset, { shift_type_id: late, note: 'filled' })).concat(day(7, { shift_type_id: early })), clear: dates.slice(3) })).status, 200);
  };
  await changed();
  assert.equal((await call('DELETE', `/overrides/${upcoming(7)}`)).status, 204);
  for (const item of before) assert.equal((await single(item)).status, 200);
  const singles = state();
  await changed();
  assert.equal((await bulk({ days: before, clear: [upcoming(7)] })).status, 200);
  assert.deepEqual(state(), singles);
  assert.equal(singles.reminders.length, 4, 'the days with a time have a reminder');
  assert.equal(singles.rows.length, 5);
  database.prepare('UPDATE users SET schedule_reminder_offset_minutes = NULL WHERE id = ?').run(ALICE.id);
});
