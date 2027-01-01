/**
 * Tests: schedule override entries (#1566)
 * Focus: (1) migration 0336 backfills existing single-type overrides into
 *            schedule_override_entries (NULL stays 0 entries = free day).
 *        (2) resolveEntries() and scheduleData() emit every entry with its
 *            own resolved start/end time without mutating the shift type.
 *        (3) PUT /overrides/:dateKey, POST /overrides/fill and GET /overrides
 *            accept/return entries while staying compatible with legacy
 *            single shift_type_id callers; permissions and validation hold.
 *        (4) ICS feed, shift reminders, and dashboard overview slice all
 *            reflect multi-entry overrides and custom times.
 * Run:   npm run test:schedule-override-entries
 */

process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret-override-entries-32ch';
process.env.DB_PATH = ':memory:';

import test from 'node:test';
import assert from 'node:assert/strict';

// @ts-expect-error express 5 ships no type declarations (TS7016)
const { default: express } = await import('express');

const { default: Database } = await import('../server/utils/sqlite-driver.js');
const { migrate } = await import('../server/db/migrate.ts');
const { MIGRATIONS } = await import('../server/migrations/index.ts');
const { get } = await import('../server/db.js');
const { default: scheduleRouter } = await import('../server/routes/schedule.js');
const { scheduleData, resolveEntries } = await import('../server/services/schedule.js');
const { buildScheduleFeed } = await import('../server/services/schedule-ics.js');
const { syncScheduleRemindersForUser } = await import('../server/services/schedule-reminders.js');
const { processDueNotifications } = await import('../server/services/notifications.js');
const { scheduleOverviewSlice } = await import('../server/services/schedule-slices.ts');
const { defaultEmptyBody } = await import('../server/middleware/empty-body.js');
const { createErrorHandler } = await import('../server/middleware/error-handler.js');

const db = get();
db.prepare("INSERT INTO sync_config (key, value) VALUES ('household_timezone', 'UTC') ON CONFLICT(key) DO UPDATE SET value = excluded.value").run();
db.prepare("INSERT INTO sync_config (key, value) VALUES ('disabled_modules', '[]') ON CONFLICT(key) DO UPDATE SET value = excluded.value").run();

const alice = Number(db.prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES ('ov-alice', 'Alice', 'x', 'member')").run().lastInsertRowid);
const bob = Number(db.prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES ('ov-bob', 'Bob', 'x', 'member')").run().lastInsertRowid);
const admin = Number(db.prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES ('ov-admin', 'Admin', 'x', 'admin')").run().lastInsertRowid);

const ALICE = { id: alice, role: 'member' };
const BOB = { id: bob, role: 'member' };
const ADMIN = { id: admin, role: 'admin' };

const amType = Number(db.prepare("INSERT INTO schedule_shift_types (name, short_code, start_time, end_time, color, created_by) VALUES ('AM', 'AM', '09:00', '12:00', '#0891B2', ?)").run(alice).lastInsertRowid);
const pmType = Number(db.prepare("INSERT INTO schedule_shift_types (name, short_code, start_time, end_time, color, created_by) VALUES ('PM', 'PM', '14:00', '18:00', '#2563EB', ?)").run(alice).lastInsertRowid);
const vacType = Number(db.prepare("INSERT INTO schedule_shift_types (name, short_code, start_time, end_time, color, created_by) VALUES ('Vacation', 'V', NULL, NULL, '#16A34A', ?)").run(alice).lastInsertRowid);
const nightType = Number(db.prepare("INSERT INTO schedule_shift_types (name, short_code, start_time, end_time, color, created_by) VALUES ('Night', 'N', '22:00', '06:00', '#7C3AED', ?)").run(alice).lastInsertRowid);
const secondOnlyType = Number(db.prepare("INSERT INTO schedule_shift_types (name, short_code, start_time, end_time, color, created_by) VALUES ('SecondOnly', 'SO', '15:00', '17:00', '#D97706', ?)").run(alice).lastInsertRowid);

let actor = ALICE;
const app = express();
app.use((/** @type {any} */ req, /** @type {any} */ _res, /** @type {any} */ next) => {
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
const baseUrl = await new Promise((resolve) => server.on('listening', () => resolve(`http://127.0.0.1:${server.address().port}/api/v1/schedule`)));
test.after(() => server.close());

/**
 * @param {string} method
 * @param {string} path
 * @param {{ as?: typeof ALICE, body?: unknown }} [opts]
 */
async function call(method, path, { as = ALICE, body } = {}) {
  actor = as;
  /** @type {Record<string, string>} */
  const headers = body === undefined ? {} : { 'Content-Type': 'application/json' };
  const res = await fetch(`${baseUrl}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const contentType = res.headers.get('content-type') || '';
  return { status: res.status, body: contentType.includes('application/json') ? await res.json() : null };
}

test('migration 0336 backfills non-null schedule_overrides into schedule_override_entries and leaves NULL as 0 entries', () => {
  const fresh = new Database(':memory:');
  fresh.pragma('foreign_keys = ON');
  const before336 = MIGRATIONS.filter((m) => m.version <= 335);
  migrate(fresh, before336);
  const uid = Number(fresh.prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES ('mig-u', 'Mig', 'x', 'member')").run().lastInsertRowid);
  const tid = Number(fresh.prepare("INSERT INTO schedule_shift_types (name, start_time, end_time, color) VALUES ('Early', '06:00', '14:00', '#0891B2')").run().lastInsertRowid);
  const workOvId = Number(fresh.prepare("INSERT INTO schedule_overrides (user_id, date_key, shift_type_id, note) VALUES (?, '2027-01-02', ?, 'Work')").run(uid, tid).lastInsertRowid);
  const freeOvId = Number(fresh.prepare("INSERT INTO schedule_overrides (user_id, date_key, shift_type_id, note) VALUES (?, '2027-01-03', NULL, 'Free')").run(uid).lastInsertRowid);

  migrate(fresh, MIGRATIONS);

  const workRows = fresh.prepare('SELECT override_id, position, shift_type_id, start_time, end_time FROM schedule_override_entries WHERE override_id = ?').all(workOvId);
  assert.deepEqual(workRows.map((/** @type {any} */ r) => ({ ...r })), [{
    override_id: workOvId,
    position: 0,
    shift_type_id: tid,
    start_time: null,
    end_time: null,
  }]);
  const freeRows = fresh.prepare('SELECT * FROM schedule_override_entries WHERE override_id = ?').all(freeOvId);
  assert.deepEqual(freeRows, []);
  fresh.close();
});

test('resolveEntries() expands override entries and keeps legacy fallback when entries is omitted', () => {
  const multi = resolveEntries({
    from: '2027-02-01',
    to: '2027-02-01',
    userId: alice,
    patterns: [{ id: 1, anchor_date: '2027-02-01', cycle_length: 1, valid_from: null, valid_until: null }],
    patternDays: new Map([['1:0', [{ id: 10, shift_type_id: amType }]]]),
    overrides: [{
      id: 99,
      date_key: '2027-02-01',
      shift_type_id: vacType,
      note: 'Half vacation',
      entries: [
        { id: 201, position: 0, shift_type_id: vacType, start_time: '09:00', end_time: '12:00' },
        { id: 202, position: 1, shift_type_id: pmType, start_time: null, end_time: null },
      ],
    }],
  });
  assert.equal(multi.entries.length, 2);
  assert.equal(multi.entries[0].override_entry_id, 201);
  assert.equal(multi.entries[0].shift_type_id, vacType);
  assert.equal(multi.entries[0].start_time, '09:00');
  assert.equal(multi.entries[0].end_time, '12:00');
  assert.equal(multi.entries[0].is_free, false);
  assert.equal(multi.entries[1].override_entry_id, 202);
  assert.equal(multi.entries[1].shift_type_id, pmType);
  assert.equal(multi.entries[1].start_time, null);
  assert.equal(multi.entries[1].end_time, null);

  const empty = resolveEntries({
    from: '2027-02-01',
    to: '2027-02-01',
    userId: alice,
    patterns: [{ id: 1, anchor_date: '2027-02-01', cycle_length: 1, valid_from: null, valid_until: null }],
    patternDays: new Map([['1:0', [{ id: 10, shift_type_id: amType }]]]),
    overrides: [{ id: 100, date_key: '2027-02-01', shift_type_id: null, note: 'Off', entries: [] }],
  });
  assert.equal(empty.entries.length, 1);
  assert.equal(empty.entries[0].is_free, true);
  assert.equal(empty.entries[0].override_entry_id, null);
});

test('PUT /overrides/:dateKey saves multi-entry half-day vacation with custom times without mutating shift type', async () => {
  const dateKey = '2027-03-10';
  const saved = await call('PUT', `/overrides/${dateKey}`, {
    as: ALICE,
    body: {
      user_id: alice,
      note: 'Half-day vacation',
      field_values: {},
      entries: [
        { shift_type_id: vacType, start_time: '09:00', end_time: '12:00' },
        { shift_type_id: pmType },
      ],
    },
  });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.equal(saved.body.data.entries.length, 2);
  assert.deepEqual(
    saved.body.data.entries.map((/** @type {any} */ e) => ({ position: e.position, shift_type_id: e.shift_type_id, start_time: e.start_time, end_time: e.end_time })),
    [
      { position: 0, shift_type_id: vacType, start_time: '09:00', end_time: '12:00' },
      { position: 1, shift_type_id: pmType, start_time: null, end_time: null },
    ],
  );

  // Another day using Vacation remains timeless (custom times belong to that override entry only).
  const otherDay = await call('PUT', '/overrides/2027-03-11', {
    as: ALICE,
    body: { user_id: alice, shift_type_id: vacType, note: 'Full vacation', field_values: {} },
  });
  assert.equal(otherDay.status, 200);
  assert.equal(otherDay.body.data.entries.length, 1);
  assert.equal(otherDay.body.data.entries[0].start_time, null);
  assert.equal(otherDay.body.data.entries[0].end_time, null);

  // GET /entries resolves custom times on 2027-03-10 and timeless on 2027-03-11; Bob can read household schedule.
  const entriesRes = await call('GET', '/entries?from=2027-03-10&to=2027-03-11&user_id=' + alice, { as: BOB });
  assert.equal(entriesRes.status, 200);
  const day10 = entriesRes.body.data.entries.filter((/** @type {any} */ e) => e.date_key === '2027-03-10');
  assert.equal(day10.length, 2);
  assert.equal(day10[0].shift_type.id, vacType);
  assert.equal(day10[0].shift_type.start_time, '09:00');
  assert.equal(day10[0].shift_type.end_time, '12:00');
  assert.equal(day10[0].crosses_midnight, false);
  assert.equal(day10[1].shift_type.id, pmType);
  assert.equal(day10[1].shift_type.start_time, '14:00');
  assert.equal(day10[1].shift_type.end_time, '18:00');

  const day11 = entriesRes.body.data.entries.filter((/** @type {any} */ e) => e.date_key === '2027-03-11');
  assert.equal(day11.length, 1);
  assert.equal(day11[0].shift_type.start_time, null);
  assert.equal(day11[0].shift_type.end_time, null);

  // Shift type itself is untouched.
  const typeRow = db.prepare('SELECT start_time, end_time FROM schedule_shift_types WHERE id = ?').get(vacType);
  assert.equal(typeRow.start_time, null);
  assert.equal(typeRow.end_time, null);

  // GET /overrides includes entries.
  const listRes = await call('GET', `/overrides?user_id=${alice}&from=2027-03-10&to=2027-03-11`, { as: ALICE });
  assert.equal(listRes.status, 200);
  assert.equal(listRes.body.data[0].entries.length, 2);
  assert.equal(listRes.body.data[1].entries.length, 1);
});

test('custom times recalculate crosses_midnight per entry', async () => {
  // Daytime type overridden to overnight.
  await call('PUT', '/overrides/2027-03-15', {
    as: ALICE,
    body: { user_id: alice, note: 'Overnight swap', field_values: {}, entries: [{ shift_type_id: amType, start_time: '22:00', end_time: '06:00' }] },
  });
  // Overnight type overridden to daytime.
  await call('PUT', '/overrides/2027-03-16', {
    as: ALICE,
    body: { user_id: alice, note: 'Early finish', field_values: {}, entries: [{ shift_type_id: nightType, start_time: '09:00', end_time: '15:30' }] },
  });
  const data = scheduleData(db, '2027-03-15', '2027-03-16', alice);
  const d15 = data.entries.find((e) => e.date_key === '2027-03-15');
  const d16 = data.entries.find((e) => e.date_key === '2027-03-16');
  assert.equal(d15.crosses_midnight, true);
  assert.equal(d16.crosses_midnight, false);
  assert.equal(d16.shift_type.end_time, '15:30');
});

test('entries: [] saves an explicit free day that beats a pattern', async () => {
  const pat = Number(db.prepare("INSERT INTO schedule_patterns (user_id, name, anchor_date, cycle_length, valid_from, valid_until) VALUES (?, 'DayPat', '2027-04-01', 1, '2027-04-01', '2027-04-01')").run(alice).lastInsertRowid);
  db.prepare('INSERT INTO schedule_pattern_days (pattern_id, position, shift_type_id) VALUES (?, 0, ?)').run(pat, amType);

  const saved = await call('PUT', '/overrides/2027-04-01', {
    as: ALICE,
    body: { user_id: alice, note: 'Day off', field_values: {}, entries: [] },
  });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.data.shift_type_id, null);
  assert.deepEqual(saved.body.data.entries, []);

  const data = scheduleData(db, '2027-04-01', '2027-04-01', alice);
  assert.equal(data.entries.length, 1);
  assert.equal(data.entries[0].source, 'override');
  assert.equal(data.entries[0].is_free, true);
  assert.equal(data.entries[0].shift_type, null);
});

test('POST /overrides/fill accepts entries and replaces every day in range', async () => {
  const filled = await call('POST', '/overrides/fill', {
    as: ALICE,
    body: {
      user_id: alice,
      from: '2027-04-10',
      to: '2027-04-11',
      note: 'Two half days',
      entries: [
        { shift_type_id: vacType, start_time: '09:00', end_time: '12:00' },
        // The dialog sends the nulls it read from its empty time fields.
        { shift_type_id: pmType, start_time: null, end_time: null },
      ],
    },
  });
  assert.equal(filled.status, 200, JSON.stringify(filled.body));
  const data = scheduleData(db, '2027-04-10', '2027-04-11', alice);
  assert.equal(data.entries.length, 4);
  assert.equal(data.entries[0].shift_type.start_time, '09:00');
  assert.equal(data.entries[2].shift_type.start_time, '09:00');
});

test('validation and permissions: half-time, bad format, missing type, foreign user, and RESTRICT on secondary entry', async () => {
  const halfTime = await call('PUT', '/overrides/2027-05-01', {
    as: ALICE,
    body: { user_id: alice, note: null, field_values: {}, entries: [{ shift_type_id: amType, start_time: '10:00' }] },
  });
  assert.equal(halfTime.status, 400);

  const badFormat = await call('PUT', '/overrides/2027-05-01', {
    as: ALICE,
    body: { user_id: alice, note: null, field_values: {}, entries: [{ shift_type_id: amType, start_time: '25:00', end_time: '15:00' }] },
  });
  assert.equal(badFormat.status, 400);

  const missingType = await call('PUT', '/overrides/2027-05-01', {
    as: ALICE,
    body: { user_id: alice, note: null, field_values: {}, entries: [{ shift_type_id: 999999 }] },
  });
  assert.equal(missingType.status, 400);
  assert.equal(missingType.body.reason, 'schedule_selected_shift_type_not_found');

  const zeroType = await call('PUT', '/overrides/2027-05-01', {
    as: ALICE,
    body: { user_id: alice, note: null, field_values: {}, entries: [{ shift_type_id: 0 }] },
  });
  assert.equal(zeroType.status, 400);

  for (const entries of ['AM', [null], Array.from({ length: 21 }, () => ({ shift_type_id: amType }))]) {
    const refused = await call('PUT', '/overrides/2027-05-01', { as: ALICE, body: { user_id: alice, note: null, field_values: {}, entries } });
    assert.equal(refused.status, 400, JSON.stringify(entries).slice(0, 40));
  }

  // Still the whole override: a body that leaves the field values out is refused.
  const noFields = await call('PUT', '/overrides/2027-05-01', { as: ALICE, body: { user_id: alice, note: null, entries: [] } });
  assert.equal(noFields.status, 400);

  const foreign = await call('PUT', '/overrides/2027-05-01', {
    as: BOB,
    body: { user_id: alice, note: null, field_values: {}, entries: [{ shift_type_id: amType }] },
  });
  assert.equal(foreign.status, 403);

  const asAdmin = await call('PUT', '/overrides/2027-05-01', {
    as: ADMIN,
    body: { user_id: alice, note: 'Admin edit', field_values: {}, entries: [{ shift_type_id: amType }, { shift_type_id: secondOnlyType, start_time: '15:00', end_time: '17:00' }] },
  });
  assert.equal(asAdmin.status, 200);

  const delUsed = await call('DELETE', `/shift-types/${secondOnlyType}`, { as: ALICE });
  assert.equal(delUsed.status, 409);
  assert.equal(delUsed.body.reason, 'schedule_shift_type_in_use');
});

test('ICS feed, shift reminders, and dashboard overview slice reflect multi-entry overrides and custom times', async () => {
  db.exec('DELETE FROM schedule_overrides; DELETE FROM schedule_patterns; DELETE FROM schedule_reminder_entries; DELETE FROM reminders;');
  const today = db.prepare("SELECT date('now') AS d").get().d;
  const saved = await call('PUT', `/overrides/${today}`, {
    as: ALICE,
    body: {
      user_id: alice,
      note: 'Split day',
      field_values: {},
      entries: [
        { shift_type_id: vacType, start_time: '09:00', end_time: '12:00' },
        { shift_type_id: pmType, start_time: '14:00', end_time: '15:30' },
      ],
    },
  });
  assert.equal(saved.status, 200);
  const [e0, e1] = saved.body.data.entries;

  // ICS feed: 2 timed VEVENTs with distinct UIDs and custom times (not all-day).
  const ics = buildScheduleFeed(db, alice);
  const compact = today.replace(/-/g, '');
  assert.equal((ics.match(/BEGIN:VEVENT/g) || []).length, 2);
  assert.match(ics, new RegExp(`DTSTART:${compact}T090000Z$`, 'm'));
  assert.match(ics, new RegExp(`DTEND:${compact}T120000Z$`, 'm'));
  assert.match(ics, new RegExp(`DTSTART:${compact}T140000Z$`, 'm'));
  assert.match(ics, new RegExp(`DTEND:${compact}T153000Z$`, 'm'));
  assert.doesNotMatch(ics, /DTSTART;VALUE=DATE/);
  const uids = [...ics.matchAll(/^UID:(.+)$/gm)].map((m) => m[1]);
  assert.equal(new Set(uids).size, 2, 'both override entries must have distinct UIDs');
  assert.ok(e0.id !== e1.id);

  // Shift reminders: 2 separate anchors and 2 separate reminders at custom start times minus offset.
  db.prepare('UPDATE users SET schedule_reminder_offset_minutes = 30 WHERE id = ?').run(alice);
  const now = new Date(`${today}T04:00:00Z`);
  syncScheduleRemindersForUser(db, alice, now);
  const anchors = db.prepare('SELECT * FROM schedule_reminder_entries WHERE user_id = ? AND date_key = ? ORDER BY id').all(alice, today);
  assert.equal(anchors.length, 2, 'both timed override entries get their own reminder anchor');
  const remindAts = anchors.map((/** @type {any} */ a) => db.prepare("SELECT remind_at FROM reminders WHERE entity_type = 'schedule_entry' AND entity_id = ?").get(a.id)?.remind_at).sort();
  assert.deepEqual(remindAts, [`${today}T08:30`, `${today}T13:30`]);

  // Dashboard overview slice: returns both entries with custom times.
  const slice = scheduleOverviewSlice(db, /** @type {any} */ ({}), { today, zone: 'UTC', now }, { userId: alice });
  assert.equal(slice.myShiftsToday.length, 2);
  assert.deepEqual(
    slice.myShiftsToday.map((s) => [s.shift_type.id, s.shift_type.start_time, s.shift_type.end_time]),
    [[vacType, '09:00', '12:00'], [pmType, '14:00', '15:30']],
  );
});

test('a shift reminder message names the entry\'s own start time, not the type\'s', async () => {
  db.exec('DELETE FROM schedule_overrides; DELETE FROM schedule_reminder_entries; DELETE FROM reminders;');
  const day = '2027-06-07';
  await call('PUT', `/overrides/${day}`, { body: { user_id: alice, note: null, field_values: {}, entries: [{ shift_type_id: pmType, start_time: '16:15', end_time: '18:00' }] } });
  db.prepare('UPDATE users SET schedule_reminder_offset_minutes = 30 WHERE id = ?').run(alice);
  db.prepare("INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth) VALUES (?, 'https://push.invalid/ov', 'k', 'a')").run(alice);
  syncScheduleRemindersForUser(db, alice, new Date(`${day}T04:00:00Z`));

  /** @type {any[]} */
  const sent = [];
  await processDueNotifications(db, {
    now: new Date(`${day}T15:50:00Z`),
    pushService: /** @type {any} */ ({ sendPushToUser: async (/** @type {any} */ _db, /** @type {number} */ _user, /** @type {any} */ payload) => { sent.push(payload); return 1; } }),
    channelStore: /** @type {any} */ ({ listEnabledChannelsForUser: () => [] }),
  });
  assert.match(JSON.stringify(sent), /PM - 16:15/);
});

test('saving the same list again keeps the entry ids, so a shown reminder stays', async () => {
  // Inside the real reminder window: every PUT resyncs against the real clock.
  const day = db.prepare("SELECT date('now', '+3 days') AS d").get().d;
  const body = { user_id: alice, note: null, field_values: {}, entries: [{ shift_type_id: amType }, { shift_type_id: pmType, start_time: '14:00', end_time: '15:30' }] };
  const first = await call('PUT', `/overrides/${day}`, { body });
  syncScheduleRemindersForUser(db, alice, new Date(`${day}T04:00:00Z`));
  const remindersOf = () => db.prepare("SELECT r.id FROM reminders r JOIN schedule_reminder_entries e ON e.id = r.entity_id WHERE r.entity_type = 'schedule_entry' AND e.date_key = ? ORDER BY r.id").all(day).map((/** @type {any} */ r) => r.id);
  const before = remindersOf();
  assert.equal(before.length, 2);

  const second = await call('PUT', `/overrides/${day}`, { body: { ...body, note: 'only the note changed' } });
  assert.deepEqual(second.body.data.entries.map((/** @type {any} */ e) => e.id), first.body.data.entries.map((/** @type {any} */ e) => e.id));
  assert.deepEqual(remindersOf(), before);

  // Dropping one entry and retiming the other keeps the survivor's id.
  const third = await call('PUT', `/overrides/${day}`, { body: { ...body, field_values: {}, entries: [{ shift_type_id: pmType, start_time: '14:00', end_time: '16:00' }] } });
  assert.deepEqual(third.body.data.entries.map((/** @type {any} */ e) => [e.id, e.position, e.end_time]), [[first.body.data.entries[1].id, 0, '16:00']]);
});

test('an older client that sends no entries keeps the list unless it changes the shift type', async () => {
  const day = '2027-06-09';
  await call('PUT', `/overrides/${day}`, { body: { user_id: alice, note: null, field_values: {}, entries: [{ shift_type_id: vacType, start_time: '09:00', end_time: '12:00' }, { shift_type_id: pmType }] } });
  const listed = await call('GET', `/overrides?user_id=${alice}&from=${day}&to=${day}`);
  const typeId = listed.body.data[0].shift_type_id;
  const times = () => scheduleData(db, day, day, alice).entries.map((/** @type {any} */ e) => [e.shift_type?.id ?? null, e.shift_type?.start_time ?? null]);

  const noteOnly = await call('PUT', `/overrides/${day}`, { body: { user_id: alice, shift_type_id: typeId, note: 'Doctor', field_values: {} } });
  assert.equal(noteOnly.status, 200);
  assert.deepEqual(times(), [[vacType, '09:00'], [pmType, '14:00']]);

  const refilled = await call('POST', '/overrides/fill', { body: { user_id: alice, from: day, to: day, shift_type_id: typeId, note: 'Again' } });
  assert.equal(refilled.status, 200);
  assert.deepEqual(times(), [[vacType, '09:00'], [pmType, '14:00']]);

  await call('PUT', `/overrides/${day}`, { body: { user_id: alice, shift_type_id: nightType, note: null, field_values: {} } });
  assert.deepEqual(times(), [[nightType, '22:00']]);

  await call('PUT', `/overrides/${day}`, { body: { user_id: alice, shift_type_id: null, note: null, field_values: {} } });
  assert.deepEqual(times(), [[null, null]]);
});

test('migration 0336 moves the reminder anchor of an existing override onto its entry', () => {
  const fresh = new Database(':memory:');
  fresh.pragma('foreign_keys = ON');
  migrate(fresh, MIGRATIONS.filter((m) => m.version <= 335));
  const uid = Number(fresh.prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES ('mig-a', 'Mig', 'x', 'member')").run().lastInsertRowid);
  const tid = Number(fresh.prepare("INSERT INTO schedule_shift_types (name, start_time, end_time, color) VALUES ('Early', '06:00', '14:00', '#0891B2')").run().lastInsertRowid);
  fresh.prepare("INSERT INTO schedule_overrides (user_id, date_key, shift_type_id) VALUES (?, '2027-01-02', ?)").run(uid, tid);
  const anchor = Number(fresh.prepare("INSERT INTO schedule_reminder_entries (user_id, date_key, shift_type_id) VALUES (?, '2027-01-02', ?)").run(uid, tid).lastInsertRowid);

  migrate(fresh, MIGRATIONS);

  const entry = fresh.prepare('SELECT id FROM schedule_override_entries').get();
  assert.equal(fresh.prepare('SELECT override_entry_id FROM schedule_reminder_entries WHERE id = ?').get(anchor).override_entry_id, entry.id);
  fresh.close();
});

test('a custom start time follows the household clock across a clock change', async () => {
  db.prepare("UPDATE sync_config SET value = 'Europe/Berlin' WHERE key = 'household_timezone'").run();
  try {
    db.prepare('UPDATE users SET schedule_reminder_offset_minutes = 0 WHERE id = ?').run(alice);
    // 28 March 2027 is the spring change in Berlin: 09:00 is 07:00 UTC from then on, 08:00 the day before.
    for (const day of ['2027-03-27', '2027-03-28']) {
      await call('PUT', `/overrides/${day}`, { body: { user_id: alice, note: null, field_values: {}, entries: [{ shift_type_id: vacType, start_time: '09:00', end_time: '12:00' }] } });
    }
    syncScheduleRemindersForUser(db, alice, new Date('2027-03-26T00:00:00Z'));
    const at = db.prepare("SELECT r.remind_at FROM reminders r JOIN schedule_reminder_entries e ON e.id = r.entity_id WHERE r.entity_type = 'schedule_entry' AND e.date_key IN ('2027-03-27', '2027-03-28') ORDER BY e.date_key").all().map((/** @type {any} */ r) => r.remind_at);
    assert.deepEqual(at, ['2027-03-27T08:00', '2027-03-28T07:00']);
  } finally {
    db.prepare("UPDATE sync_config SET value = 'UTC' WHERE key = 'household_timezone'").run();
  }
});

test('a row without entry rows lists as its one shift, as it resolves', async () => {
  const day = '2027-07-01';
  db.prepare('INSERT INTO schedule_overrides (user_id, date_key, shift_type_id) VALUES (?, ?, ?)').run(alice, day, pmType);
  const listed = await call('GET', `/overrides?user_id=${alice}&from=${day}&to=${day}`);
  assert.deepEqual(listed.body.data[0].entries.map((/** @type {any} */ e) => [e.shift_type_id, e.start_time]), [[pmType, null]]);
  assert.deepEqual(scheduleData(db, day, day, alice).entries.map((/** @type {any} */ e) => e.shift_type.id), [pmType]);
});
