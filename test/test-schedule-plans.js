/**
 * Test: schedule plans, subjects, day changes, own times and the conversion of a
 * rotation, through the routes and every server-side reader. Module rights
 * (read-only, no access) are held over the real server in
 * test-schedule-plans-gate.js.
 */

process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret';
process.env.DB_PATH = ':memory:';

import { test, mock, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error express 5 ships no type declarations (TS7016)
import express from 'express';

const NOW = new Date('2027-01-04T05:00:00Z');
mock.timers.enable({ apis: ['Date'], now: NOW });

const dbmod = await import('../server/db.js');
const { default: scheduleRouter } = await import('../server/routes/schedule.js');
const { default: extrasRouter } = await import('../server/routes/schedule-extras.js');
const { default: plansRouter } = await import('../server/routes/schedule-plans.ts');
const { default: daysRouter } = await import('../server/routes/schedule-days.ts');
const { buildScheduleFeed } = await import('../server/services/schedule-ics.js');
const { syncScheduleRemindersForUser } = await import('../server/services/schedule-reminders.js');
const { scheduleOverviewSlice } = await import('../server/services/schedule-slices.ts');
const { processDueNotifications } = await import('../server/services/notifications.js');
const { schedulePaths } = await import('../server/openapi/paths/schedule.js');
const { removeUser } = await import('../server/services/user-removal.js');
const { defaultEmptyBody } = await import('../server/middleware/empty-body.js');
const { createErrorHandler } = await import('../server/middleware/error-handler.js');
// removeUser() ends the sessions; the table is created by the sign-in module.
await import('../server/auth.js');
const db = dbmod.get();

const run = (/** @type {any} */ sql, /** @type {any[]} */ ...args) => Number(db.prepare(sql).run(...args).lastInsertRowid);
const count = (/** @type {any} */ table) => db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
const setting = (/** @type {any} */ key, /** @type {any} */ value) => run('INSERT INTO sync_config (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, value);
setting('household_timezone', 'UTC');
setting('disabled_modules', '[]');

const user = (/** @type {any} */ name, role = 'member') => run("INSERT INTO users (username, display_name, password_hash, role, family_role) VALUES (?, ?, 'x', ?, 'parent')", name, name, role);
const admin = user('admin', 'admin');
const sam = user('sam');
const mia = user('mia');

let actor = admin;
const app = express();
app.use(express.json());
app.use(defaultEmptyBody);
app.use((/** @type {any} */ req, /** @type {any} */ _res, /** @type {any} */ next) => { req.authUserId = actor; req.authRole = actor === admin ? 'admin' : 'member'; req.sessionModuleAccess = actor === admin ? null : {}; req.authScopes = null; next(); });
app.use('/api/v1/schedule/extras', extrasRouter);
app.use('/api/v1/schedule', plansRouter);
app.use('/api/v1/schedule', daysRouter);
app.use('/api/v1/schedule', scheduleRouter);
app.use(createErrorHandler({ warn: () => {}, error: () => {} }));
const server = app.listen(0, '127.0.0.1');
await new Promise((resolve) => server.on('listening', resolve));
server.unref();

/**
 * A save of a plan names the revision it read. The tests that are not about that
 * get the current one; `revision` given (also as `null`) is sent as it is.
 */
function withRevision(/** @type {any} */ method, /** @type {any} */ path, /** @type {any} */ body) {
  const planId = /^\/plans\/(\d+)$/.exec(path)?.[1];
  if (!planId || (method !== 'PUT' && method !== 'DELETE')) return [path, body];
  const revision = db.prepare('SELECT revision FROM schedule_plans WHERE id = ?').get(planId)?.revision ?? 1;
  if (method === 'DELETE') return [`${path}?revision=${revision}`, body];
  return [path, body.revision === undefined ? { revision, ...body } : body];
}

async function call(/** @type {any} */ method, /** @type {any} */ target, /** @type {any} */ sent = undefined) {
  const [path, body] = withRevision(method, target, sent);
  const res = await fetch(`http://127.0.0.1:${server.address().port}/api/v1/schedule${path}`, {
    method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: res.status === 204 ? null : await res.json() };
}
async function ok(/** @type {any} */ method, /** @type {any} */ path, /** @type {any} */ body = undefined) {
  const res = await call(method, path, body);
  assert.ok(res.status < 300, `${method} ${path} -> ${res.status} ${JSON.stringify(res.body)}`);
  return res.body?.data;
}
async function refused(/** @type {any} */ method, /** @type {any} */ path, /** @type {any} */ body, /** @type {any} */ status, /** @type {any} */ reason = undefined) {
  const res = await call(method, path, body);
  assert.equal(res.status, status, `${method} ${path} -> ${JSON.stringify(res.body)}`);
  if (reason) assert.equal(res.body.reason, reason, JSON.stringify(res.body));
}

/**
 * Own times through the single routes: an override is written whole, an extra in part.
 * @returns {[string, string, any]}
 */
const overrideTimes = (/** @type {any} */ dateKey, /** @type {any} */ userId, /** @type {any} */ times) => {
  const row = db.prepare('SELECT * FROM schedule_overrides WHERE user_id = ? AND date_key = ?').get(userId, dateKey);
  return ['PUT', `/overrides/${dateKey}`, { user_id: userId, shift_type_id: row.shift_type_id, note: row.note, field_values: {}, ...times }];
};

beforeEach(() => {
  actor = admin;
  for (const table of ['schedule_day_changes', 'schedule_plans', 'schedule_subjects', 'schedule_extra_shifts', 'schedule_overrides',
    'schedule_patterns', 'schedule_reminder_entries', 'reminders', 'schedule_custom_field_values', 'schedule_shift_types', 'schedule_custom_fields', 'holiday_cache']) {
    db.exec(`DELETE FROM ${table}`);
  }
  db.exec("DELETE FROM sync_config WHERE key LIKE 'holiday_%'");
  db.exec('UPDATE users SET schedule_reminder_offset_minutes = NULL');
});

const entries = async (/** @type {any} */ from, to = from, userId = sam) => (await ok('GET', `/entries?from=${from}&to=${to}&user_id=${userId}`)).entries;
const titles = (/** @type {any} */ list) => list.map((/** @type {any} */ entry) => `${entry.date_key} ${entry.shift_type?.name ?? '-'}`);

const item = (/** @type {any} */ weekday, /** @type {any} */ title, extra = {}) => ({ weekday, title, start_time: '08:00', end_time: '09:00', ...extra });
const plan = (/** @type {any} */ body) => ok('POST', '/plans', { user_id: sam, name: 'School', category: 'school', anchor_date: '2027-01-04', ...body });
const type = (/** @type {any} */ name, /** @type {string | null} */ start = '06:00', /** @type {string | null} */ end = '14:00') => run('INSERT INTO schedule_shift_types (name, short_code, start_time, end_time, color) VALUES (?, ?, ?, ?, ?)', name, name[0], start, end, '#111111');
const rotation = (/** @type {any} */ userId, /** @type {any} */ typeId, { length = 7, positions = [0], anchor = '2027-01-04' } = {}) => {
  const id = run('INSERT INTO schedule_patterns (user_id, name, anchor_date, cycle_length) VALUES (?, ?, ?, ?)', userId, 'Rotation', anchor, length);
  for (const position of positions) run('INSERT INTO schedule_pattern_days (pattern_id, position, shift_type_id) VALUES (?, ?, ?)', id, position, typeId);
  return id;
};

async function school() {
  const maths = await ok('POST', '/subjects', { user_id: sam, name: 'Maths', short_name: 'Ma', room: 'B12', teacher: 'Weber', color: '#2563EB' });
  const art = await ok('POST', '/subjects', { user_id: sam, name: 'Art', short_name: 'Ar', room: 'A1', teacher: 'Klee', color: '#B45309' });
  const created = await plan({
    periods: [{ number: 1, start_time: '08:00', end_time: '08:45' }, { number: 2, start_time: '08:50', end_time: '09:35' }],
    items: [{ weekday: 1, period: 1, subject_id: maths.id }, { weekday: 1, period: 2, subject_id: art.id }],
  });
  return { maths, art, plan: created, first: created.items[0], second: created.items[1] };
}

test('a lesson carries the plan, the effective values and a shift-type shape', async () => {
  const { plan: created, first, maths } = await school();
  const [lesson] = await entries('2027-01-11');
  assert.deepEqual(lesson, {
    user_id: sam, date_key: '2027-01-11', source: 'plan', plan_id: created.id, plan_item_id: first.id, shift_type_id: null, note: null,
    is_free: false, counts_as_work: false, cancelled: false, change: null,
    plan: { name: 'School', category: 'school', kind: 'timetable' },
    lesson: { subject_id: maths.id, title: 'Maths', label: null, room: 'B12', teacher: 'Weber', period: 1, week_index: null },
    shift_type: { id: null, name: 'Maths', short_code: 'Ma', start_time: '08:00', end_time: '08:45', color: '#2563EB', icon: null, created_by: null, created_at: null, updated_at: null, fields: [] },
    crosses_midnight: false, field_values: {},
  });
});

test('two plans of one person run side by side, and only for that person', async () => {
  await plan({ items: [item(1, 'Lecture')] });
  await plan({ name: 'Job', category: 'work', kind: 'times', items: [item(1, 'Office', { start_time: '14:00', end_time: '18:00' })] });
  const list = await entries('2027-01-11');
  assert.deepEqual(titles(list), ['2027-01-11 Lecture', '2027-01-11 Office']);
  assert.deepEqual(list.map((/** @type {any} */ entry) => entry.counts_as_work), [false, true]);
  assert.deepEqual(await entries('2027-01-11', '2027-01-11', mia), []);
});

test('blocks keep a plan inside its date ranges, validity around them', async () => {
  await plan({ valid_from: '2027-01-11', valid_until: '2027-03-01', blocks: [{ from: '2027-01-04', to: '2027-01-17' }, { from: '2027-02-08', to: '2027-02-14' }], items: [item(1, 'Block')] });
  assert.deepEqual(titles(await entries('2027-01-01', '2027-03-31')), ['2027-01-11 Block', '2027-02-08 Block']);
});

test('a three-week rotation keeps counting over the year change', async () => {
  await plan({ weeks: 3, anchor_date: '2026-12-23', items: ['A', 'B', 'C'].map((name, week) => item(1, name, { week_index: week })) });
  assert.deepEqual(titles(await entries('2026-12-21', '2027-01-18')),
    ['2026-12-21 A', '2026-12-28 B', '2027-01-04 C', '2027-01-11 A', '2027-01-18 B']);
  assert.deepEqual(titles(await entries('2026-12-14')), ['2026-12-14 C'], 'before the anchor too');
});

test('a single date item happens once', async () => {
  await plan({ items: [{ date: '2027-01-15', title: 'Exam', start_time: '10:00', end_time: '12:00' }] });
  assert.deepEqual(titles(await entries('2027-01-01', '2027-02-01')), ['2027-01-15 Exam']);
});

test('a new plan without a date starts on the day of the household, not of UTC', async () => {
  setting('household_timezone', 'Europe/Berlin');
  mock.timers.setTime(Date.parse('2027-01-10T23:30:00Z'));
  try {
    const made = await ok('POST', '/plans', { user_id: sam, name: 'School', category: 'school', items: [item(1, 'Maths')] });
    assert.equal(made.anchor_date, '2027-01-11');
  } finally {
    mock.timers.setTime(NOW.getTime());
    setting('household_timezone', 'UTC');
  }
});

test('school and public holidays pause the plans that ask for it, in the own region while switched on', async () => {
  setting('holiday_country', 'DE');
  setting('holiday_extra_regions', JSON.stringify([{ country: 'AT', color: '#123456' }]));
  setting('holiday_show_public', '1');
  setting('holiday_show_school', '1');
  run("INSERT INTO holiday_cache (type, country, start_date, end_date, name, year) VALUES ('public', 'DE', '2027-01-11', '2027-01-11', 'Feast', 2027)");
  run("INSERT INTO holiday_cache (type, country, subdivision, start_date, end_date, name, year) VALUES ('school', 'DE', '', '2027-01-18', '2027-01-22', 'Break', 2027)");
  run("INSERT INTO holiday_cache (type, country, start_date, end_date, name, year) VALUES ('public', 'AT', '2027-01-25', '2027-01-25', 'Abroad', 2027)");
  await plan({ pause_public_holidays: true, pause_school_holidays: true, items: [item(1, 'Both')] });
  await plan({ name: 'P', pause_public_holidays: true, items: [item(1, 'Public')] });
  await plan({ name: 'Club', category: 'club', items: [item(1, 'Club')] });
  const range = async () => titles(await entries('2027-01-11', '2027-01-25')).map((/** @type {any} */ line) => line.slice(8));
  assert.deepEqual(await range(), ['11 Club', '18 Public', '18 Club', '25 Both', '25 Public', '25 Club']);
  setting('holiday_show_school', '0');
  assert.ok((await range()).includes('18 Both'), 'a layer that is off pauses nothing');
});

test('a fill-in plan applies only where no rotation shift and no other plan is', async () => {
  const early = type('Early');
  rotation(sam, early);
  await plan({ items: [item(2, 'Seminar')] });
  await plan({ name: 'Cafe', category: 'work', only_without_others: true, items: [1, 2, 3].map((weekday) => item(weekday, 'Cafe')) });
  await plan({ name: 'Club', category: 'club', only_without_others: true, items: [item(3, 'Club')] });
  const list = await entries('2027-01-11', '2027-01-13');
  assert.deepEqual(titles(list), ['2027-01-11 Early', '2027-01-12 Seminar', '2027-01-13 Cafe', '2027-01-13 Club']);
  const [seminar] = (await ok('GET', `/plans?user_id=${sam}`)).find((/** @type {any} */ row) => row.name === 'School').items;
  await ok('PUT', '/day-changes', { changes: [{ item_id: seminar.id, date_key: '2027-01-12', cancelled: true }] });
  assert.deepEqual(titles(await entries('2027-01-12')), ['2027-01-12 Seminar'], 'a cancelled lesson still counts');
});

test('a free rotation day does not hide lessons, an override replaces them', async () => {
  rotation(sam, type('Early'), { positions: [0] });
  await plan({ items: [item(2, 'Lesson')] });
  let list = await entries('2027-01-12', '2027-01-13');
  assert.deepEqual(list.map((/** @type {any} */ entry) => [entry.date_key, entry.source, entry.is_free]), [['2027-01-12', 'plan', false], ['2027-01-13', 'pattern', true]]);
  await ok('PUT', '/overrides/2027-01-12', { user_id: sam, shift_type_id: null, note: null, field_values: {} });
  list = await entries('2027-01-12');
  assert.deepEqual(list.map((/** @type {any} */ entry) => [entry.source, entry.is_free]), [['override', true]]);
});

test('cancel, substitute, other room, other time and note, and undo from the answer', async () => {
  const { first, second, art } = await school();
  const day = '2027-01-11';
  const written = await ok('PUT', '/day-changes', { changes: [
    { item_id: first.id, date_key: day, cancelled: true, room: 'ignored', note: 'Teacher ill' },
    { item_id: second.id, date_key: day, start_time: '10:00', end_time: '10:45', room: 'Hall' },
  ] });
  assert.equal(written.written, 2);
  assert.deepEqual(written.previous.map((/** @type {any} */ row) => row.change), [null, null]);
  let [cancelled, moved] = await entries(day);
  assert.equal(cancelled.cancelled, true);
  assert.equal(cancelled.note, 'Teacher ill');
  assert.equal(cancelled.lesson.room, 'B12');
  assert.equal(cancelled.change.room, 'ignored', 'kept, not shown');
  assert.deepEqual([moved.shift_type.start_time, moved.lesson.room, moved.original.start_time, moved.original.room], ['10:00', 'Hall', '08:50', 'A1']);

  const again = await ok('PUT', '/day-changes', { changes: [{ item_id: first.id, date_key: day, subject_id: art.id }] });
  [cancelled] = await entries(day);
  assert.deepEqual([cancelled.lesson.title, cancelled.shift_type.short_code, cancelled.lesson.teacher, cancelled.lesson.room, cancelled.original.name], ['Art', 'Ar', 'Klee', 'A1', 'Maths']);
  assert.equal(cancelled.cancelled, false);

  // undo
  await ok('PUT', '/day-changes', { changes: again.previous.map((/** @type {any} */ { item_id, date_key, change }) => ({ item_id, date_key, ...change })) });
  assert.equal((await entries(day))[0].cancelled, true);

  await ok('PUT', '/day-changes', { changes: [{ item_id: first.id, date_key: day, title: 'Study hall' }, { item_id: second.id, date_key: day, note: 'Bring paint' }] });
  [cancelled, moved] = await entries(day);
  assert.deepEqual([cancelled.lesson.title, cancelled.lesson.subject_id, cancelled.lesson.teacher, cancelled.lesson.room], ['Study hall', null, null, 'B12']);
  assert.deepEqual([moved.note, moved.lesson.room, moved.shift_type.start_time], ['Bring paint', 'A1', '08:50']);

  const cleared = await ok('PUT', '/day-changes', { clear: [{ item_id: first.id, date_key: day }, { item_id: second.id, date_key: day }] });
  assert.equal(cleared.cleared, 2);
  assert.ok((await entries(day)).every((/** @type {any} */ entry) => entry.change === null));
});

test('cancelling keeps what was changed about a lesson, and nothing shows it until the lesson takes place again', async () => {
  const { first, second, art } = await school();
  const day = '2027-01-04';
  const kept = { subject_id: art.id, room: 'Hall', teacher: 'Roth', start_time: '07:00', end_time: '07:45', note: 'Bring a brush' };
  await ok('PUT', '/day-changes', { changes: [{ item_id: first.id, date_key: day, ...kept }] });
  const [held] = await entries(day);
  const { id: _id, ...stored } = held.change;
  await ok('PUT', '/day-changes', { changes: [{ item_id: first.id, date_key: day, ...stored, cancelled: true }] });

  const [off] = await entries(day);
  assert.equal(off.cancelled, true);
  assert.deepEqual([off.lesson.title, off.lesson.subject_id, off.lesson.room, off.lesson.teacher, off.shift_type.start_time, off.shift_type.end_time, off.shift_type.short_code],
    ['Maths', first.subject_id, 'B12', 'Weber', '08:00', '08:45', 'Ma']);
  assert.deepEqual([off.change.subject_id, off.change.room, off.change.start_time, off.note], [art.id, 'Hall', '07:00', 'Bring a brush']);
  const feed = buildScheduleFeed(db, sam, NOW);
  assert.ok(!feed.includes(`${day}-plan-${first.id}@`) && !feed.includes('Hall') && feed.includes(`${day}-plan-${second.id}@`));
  const slice = scheduleOverviewSlice(db, /** @type {any} */ (null), { today: day, zone: 'UTC', now: NOW }, { userId: sam });
  assert.deepEqual(slice.myShiftsToday.map((row) => row.shift_type.name), ['Art'], 'only the second lesson');

  const [again] = await entries(day);
  const { id: _other, ...back } = again.change;
  await ok('PUT', '/day-changes', { changes: [{ item_id: first.id, date_key: day, ...back, cancelled: false }] });
  const [on] = await entries(day);
  assert.deepEqual([on.lesson.title, on.lesson.room, on.lesson.teacher, on.shift_type.start_time, on.shift_type.end_time, on.note],
    ['Art', 'Hall', 'Roth', '07:00', '07:45', 'Bring a brush']);

  // The request states the whole change: left out is gone.
  await ok('PUT', '/day-changes', { changes: [{ item_id: first.id, date_key: day, cancelled: true }] });
  assert.equal((await entries(day))[0].change.room, null);
  // What is kept is checked like any change.
  await refused('PUT', '/day-changes', { changes: [{ item_id: first.id, date_key: day, cancelled: true, start_time: '10:00' }] }, 400);
  await refused('PUT', '/day-changes', { changes: [{ item_id: first.id, date_key: day, cancelled: true, subject_id: 999999 }] }, 400, 'schedule_subject_not_found');
});

test('a substitute subject deleted while its lesson is cancelled still comes back with name, room and colour', async () => {
  const { first } = await school();
  const gym = await ok('POST', '/subjects', { user_id: sam, name: 'Gym', teacher: 'Roth', color: '#059669' });
  const day = '2027-01-11';
  await ok('PUT', '/day-changes', { changes: [{ item_id: first.id, date_key: day, subject_id: gym.id }] });
  const look = (/** @type {any} */ entry) => [entry.lesson.title, entry.lesson.room, entry.lesson.teacher, entry.shift_type.color];
  const before = look((await entries(day))[0]);
  await ok('PUT', '/day-changes', { changes: [{ item_id: first.id, date_key: day, subject_id: gym.id, cancelled: true }] });
  await ok('DELETE', `/subjects/${gym.id}`);

  const [off] = await entries(day);
  assert.deepEqual([off.lesson.title, off.change.subject_id, off.change.title], ['Maths', null, 'Gym']);
  const { id: _id, ...stored } = off.change;
  await ok('PUT', '/day-changes', { changes: [{ item_id: first.id, date_key: day, ...stored, cancelled: false }] });
  assert.deepEqual(look((await entries(day))[0]), before);
});

test('a day change is refused when it names nothing, a date twice or a day without the lesson, and then writes nothing', async () => {
  const { first, second } = await school();
  const change = (/** @type {any} */ extra = {}) => ({ item_id: first.id, date_key: '2027-01-11', cancelled: true, ...extra });
  await refused('PUT', '/day-changes', { changes: [change({ cancelled: false })] }, 400, 'schedule_change_empty');
  await refused('PUT', '/day-changes', { changes: [change()], clear: [{ item_id: first.id, date_key: '2027-01-11' }] }, 400, 'schedule_change_duplicate');
  await refused('PUT', '/day-changes', { changes: [change(), { item_id: second.id, date_key: '2027-01-12', cancelled: true }] }, 400, 'schedule_change_no_occurrence');
  await refused('PUT', '/day-changes', { changes: [change({ item_id: 9999 })] }, 404, 'schedule_plan_item_not_found');
  await refused('PUT', '/day-changes', { changes: [change({ cancelled: false, start_time: '10:00' })] }, 400);
  assert.equal(count('schedule_day_changes'), 0);
});

test('saving a plan keeps item ids and day changes, and drops what no longer fits', async () => {
  const { plan: created, first, second } = await school();
  await ok('PUT', '/day-changes', { changes: [
    { item_id: first.id, date_key: '2027-01-11', cancelled: true },
    { item_id: second.id, date_key: '2027-01-11', cancelled: true },
  ] });
  const saved = await call('PUT', `/plans/${created.id}`, { items: [first, { ...second, weekday: 2 }, item(3, 'New')] });
  assert.equal(saved.body.ended_plan, null);
  assert.deepEqual(saved.body.data.items.slice(0, 2).map((/** @type {any} */ row) => row.id), [first.id, second.id]);
  assert.equal(count('schedule_day_changes'), 1, 'the change of the moved item is gone');
  await ok('PUT', `/plans/${created.id}`, { items: [{ ...second, weekday: 2 }] });
  assert.equal(count('schedule_day_changes'), 0, 'a deleted item takes its changes along');
});

test('a plan write is refused when the parts do not fit together', async () => {
  const { plan: created } = await school();
  const other = await ok('POST', '/subjects', { user_id: mia, name: 'Maths' });
  const put = (/** @type {any} */ body, /** @type {any} */ reason) => refused('PUT', `/plans/${created.id}`, body, 400, reason);
  await put({ items: [{ weekday: 1, title: 'x' }] }, 'schedule_plan_invalid_item');
  await put({ items: [{ weekday: 1, date: '2027-01-11', title: 'x', period: 1 }] }, 'schedule_plan_invalid_item');
  await put({ items: [{ weekday: 1, period: 1 }] }, 'schedule_plan_invalid_item');
  await put({ items: [{ weekday: 1, period: 1, title: 'x', week_index: 1 }] }, 'schedule_plan_invalid_item');
  await put({ items: [{ weekday: 1, period: 9, title: 'x' }] }, 'schedule_plan_period_missing');
  await put({ periods: [] }, 'schedule_plan_period_missing');
  await put({ items: [{ weekday: 1, period: 1, subject_id: other.id }] }, 'schedule_subject_not_found');
  await put({ items: [{ id: 9999, weekday: 1, period: 1, title: 'x' }] }, 'schedule_plan_item_not_found');
  await put({ valid_from: '2027-02-01', valid_until: '2027-01-01' }, 'range_reversed');
  await put({ effective_from: '2027-02-02' }, 'schedule_effective_from_not_monday');
  assert.equal((await ok('GET', `/plans/${created.id}`)).items.length, 2);
});

test('effective from splits the plan and later day changes move along', async () => {
  const { plan: created, first, second } = await school();
  await ok('PUT', `/plans/${created.id}`, { valid_until: '2027-06-30' });
  await ok('PUT', '/day-changes', { changes: [
    { item_id: first.id, date_key: '2027-01-11', cancelled: true },
    { item_id: first.id, date_key: '2027-02-08', cancelled: true },
    { item_id: second.id, date_key: '2027-02-08', cancelled: true },
  ] });
  const res = await call('PUT', `/plans/${created.id}`, { effective_from: '2027-02-01', items: [{ ...first, period: 2 }] });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const { data, ended_plan: ended } = res.body;
  assert.notEqual(data.id, created.id);
  assert.deepEqual([data.series_id, data.valid_from, data.valid_until, ended.id, ended.valid_until], [created.id, '2027-02-01', '2027-06-30', created.id, '2027-01-31']);
  assert.equal(ended.items.length, 2);
  assert.equal(data.items.length, 1);
  assert.notEqual(data.items[0].id, first.id);
  assert.deepEqual((await entries('2027-01-25')).map((/** @type {any} */ entry) => entry.shift_type.start_time), ['08:00', '08:50']);
  assert.deepEqual((await entries('2027-02-01')).map((/** @type {any} */ entry) => entry.shift_type.start_time), ['08:50']);
  assert.equal((await entries('2027-01-11'))[0].cancelled, true);
  assert.equal((await entries('2027-02-08'))[0].cancelled, true, 'moved to the new item');
  assert.equal(count('schedule_day_changes'), 2, 'the change of the dropped item is gone');

  await refused('PUT', `/plans/${created.id}`, { effective_from: '2027-03-01' }, 400, 'schedule_effective_from_outside');
  const whole = await call('PUT', `/plans/${data.id}`, { effective_from: '2027-02-01', name: 'Renamed' });
  assert.deepEqual([whole.body.data.id, whole.body.ended_plan], [data.id, null], 'from its first day there is nothing to split');
});

test('deleting a subject keeps lessons and changes as they looked', async () => {
  const { first, second, maths, art } = await school();
  await ok('PUT', '/day-changes', { changes: [{ item_id: second.id, date_key: '2027-01-11', subject_id: maths.id }] });
  const before = await entries('2027-01-11');
  await ok('DELETE', `/subjects/${maths.id}`);
  const after = await entries('2027-01-11');
  const seen = (/** @type {any} */ list) => list.map((/** @type {any} */ entry) => [entry.lesson.title, entry.lesson.room, entry.lesson.teacher, entry.shift_type.color]);
  assert.deepEqual(seen(after).map((/** @type {any} */ row) => row.slice(0, 3)), seen(before).map((/** @type {any} */ row) => row.slice(0, 3)));
  assert.equal(after[0].shift_type.color, '#2563EB');
  assert.equal(after[0].lesson.subject_id, null);
  assert.equal(after[1].lesson.title, 'Maths');
  await ok('DELETE', `/subjects/${art.id}`);
  assert.equal((await entries('2027-01-11')).length, 2);
  assert.equal(count('schedule_subjects'), 0);
  assert.equal(first.subject_id, maths.id);
});

test('subject names are unique per person regardless of case', async () => {
  const subject = await ok('POST', '/subjects', { user_id: sam, name: 'Ökologie' });
  await refused('POST', '/subjects', { user_id: sam, name: 'ökologie' }, 409, 'schedule_subject_name_taken');
  await ok('POST', '/subjects', { user_id: mia, name: 'Ökologie' });
  await ok('PUT', `/subjects/${subject.id}`, { name: 'ÖKOLOGIE' });
});

test('own times of an override and an extra reach entries, reminders, feed and dashboard', async () => {
  const early = type('Early');
  const holiday = type('Holiday', null, null);
  await ok('PUT', '/overrides/2027-01-05', { user_id: sam, shift_type_id: early, note: null, field_values: {} });
  const extra = await ok('POST', '/extras', { user_id: sam, date_key: '2027-01-05', shift_type_id: holiday, reminder_offset_minutes: 60 });
  run('UPDATE users SET schedule_reminder_offset_minutes = 30 WHERE id = ?', sam);
  await ok(...overrideTimes('2027-01-05', sam, { start_time: '07:00', end_time: '10:00' }));
  await ok('PUT', `/extras/${extra.id}`, { start_time: '10:00', end_time: '14:00' });

  const [main, half] = await entries('2027-01-05');
  assert.deepEqual([main.own_times, main.shift_type.start_time, main.shift_type.end_time, main.type_times], [true, '07:00', '10:00', { start_time: '06:00', end_time: '14:00' }]);
  assert.deepEqual([half.shift_type.start_time, half.type_times], ['10:00', { start_time: null, end_time: null }]);
  assert.deepEqual(db.prepare('SELECT remind_at FROM reminders ORDER BY remind_at').all().map((/** @type {any} */ row) => row.remind_at), ['2027-01-05T06:30']);
  const feed = buildScheduleFeed(db, sam, NOW);
  assert.match(feed, /DTSTART:20270105T070000Z\r\nDTEND:20270105T100000Z/);
  assert.match(feed, /DTSTART:20270105T100000Z\r\nDTEND:20270105T140000Z/);
  const slice = scheduleOverviewSlice(db, /** @type {any} */ (null), { today: '2027-01-05', zone: 'UTC', now: NOW }, { userId: sam });
  assert.deepEqual(slice.myShiftsToday.map((row) => row.shift_type.start_time), ['07:00', '10:00']);

  // Saving the same shift again keeps them, another shift drops them.
  await ok('PUT', '/overrides/2027-01-05', { user_id: sam, shift_type_id: early, note: 'x', field_values: {} });
  assert.equal(count('schedule_entry_times'), 2);
  await ok('PUT', '/overrides/bulk', { user_id: sam, days: [{ date_key: '2027-01-05', shift_type_id: type('Late') }], clear: [] });
  assert.equal(count('schedule_entry_times'), 1);
  await ok('PUT', `/extras/${extra.id}`, { shift_type_id: early });
  assert.equal(count('schedule_entry_times'), 0);
});

test('own times go with their row and need a shift', async () => {
  const early = type('Early', '06:00', '14:00');
  await ok('PUT', '/overrides/2027-01-05', { user_id: sam, shift_type_id: null, note: null, field_values: {} });
  await refused(...overrideTimes('2027-01-05', sam, { start_time: '07:00', end_time: '10:00' }), 400, 'schedule_times_need_shift');
  await ok('PUT', '/overrides/2027-01-06', { user_id: sam, shift_type_id: early, note: null, field_values: {} });
  await refused(...overrideTimes('2027-01-06', sam, { start_time: '07:00' }), 400);
  await ok(...overrideTimes('2027-01-06', sam, { start_time: '07:00', end_time: '10:00' }));
  await ok(...overrideTimes('2027-01-06', sam, { start_time: null, end_time: null }));
  assert.equal((await entries('2027-01-06'))[0].own_times, undefined);
  assert.equal(count('schedule_entry_times'), 0);
  await ok(...overrideTimes('2027-01-06', sam, { start_time: '07:00', end_time: '10:00' }));
  await ok('DELETE', `/overrides/2027-01-06?user_id=${sam}`);
  const extra = await ok('POST', '/extras', { user_id: sam, date_key: '2027-01-07', shift_type_id: early, start_time: '07:00', end_time: '10:00' });
  assert.deepEqual([extra.start_time, extra.end_time, extra.keep_lessons], ['07:00', '10:00', undefined]);
  await ok('DELETE', `/extras/${extra.id}`);
  assert.equal(count('schedule_entry_times'), 0);
  await ok('DELETE', '/overrides/2027-01-05?user_id=' + sam);
  await ok('DELETE', `/shift-types/${early}`);
});

test('lessons reach the feed and the dashboard, cancelled ones do not, and none reminds', async () => {
  const { first, second } = await school();
  run('UPDATE users SET schedule_reminder_offset_minutes = 30 WHERE id = ?', sam);
  await ok('PUT', '/day-changes', { changes: [{ item_id: first.id, date_key: '2027-01-04', cancelled: true }] });
  syncScheduleRemindersForUser(db, sam, NOW);
  assert.equal(count('reminders'), 0);
  const events = buildScheduleFeed(db, sam, NOW).split('BEGIN:VEVENT').slice(1);
  const of = (/** @type {any} */ dateKey, /** @type {any} */ itemId) => events.find((event) => event.includes(`UID:schedule-entry-${sam}-${dateKey}-plan-${itemId}@yuvomi`));
  assert.equal(of('2027-01-04', first.id), undefined);
  assert.match(/** @type {string} */ (of('2027-01-04', second.id)), /SUMMARY:Ar · Art\r\nLOCATION:A1\r\nDESCRIPTION:Klee/);
  assert.match(/** @type {string} */ (of('2027-01-11', first.id)), /DTSTART:20270111T080000Z/);
  const slice = scheduleOverviewSlice(db, /** @type {any} */ (null), { today: '2027-01-04', zone: 'UTC', now: NOW }, { userId: sam });
  assert.deepEqual(slice.myShiftsToday.map((row) => [row.source, row.shift_type.id, row.shift_type.name]), [['plan', -second.id, 'Art']]);
});

test('converting a timetable rotation keeps every lesson where and as it was', async () => {
  const subjectField = run("INSERT INTO schedule_custom_fields (name) VALUES ('Subject')");
  const roomField = run("INSERT INTO schedule_custom_fields (name) VALUES ('Room')");
  const first = type('1st', '08:00', '08:45');
  const second = type('2nd', '08:50', '09:35');
  const free = type('Trip', null, null);
  for (const typeId of [first, second]) {
    run('INSERT INTO schedule_shift_type_fields (shift_type_id, custom_field_id, position, show_in_overlay) VALUES (?, ?, 0, 1)', typeId, subjectField);
    run('INSERT INTO schedule_shift_type_fields (shift_type_id, custom_field_id, position, show_in_overlay) VALUES (?, ?, 1, 0)', typeId, roomField);
  }
  // Two weeks, anchored on a Wednesday.
  const patternId = rotation(sam, first, { length: 14, positions: [0, 5, 8], anchor: '2027-01-06' });
  run('INSERT INTO schedule_pattern_days (pattern_id, position, shift_type_id) VALUES (?, 0, ?)', patternId, second);
  run('INSERT INTO schedule_pattern_days (pattern_id, position, shift_type_id) VALUES (?, 1, ?)', patternId, free);
  const rows = db.prepare('SELECT * FROM schedule_pattern_days WHERE pattern_id = ? AND shift_type_id IN (?, ?) ORDER BY id').all(patternId, first, second);
  ['Maths', 'English', 'maths', 'Art'].forEach((name, index) => {
    run("INSERT INTO schedule_custom_field_values (entry_type, entry_id, custom_field_id, value) VALUES ('pattern_day', ?, ?, ?)", rows[index].id, subjectField, name);
    run("INSERT INTO schedule_custom_field_values (entry_type, entry_id, custom_field_id, value) VALUES ('pattern_day', ?, ?, ?)", rows[index].id, roomField, `R${index}`);
  });
  const english = await ok('POST', '/subjects', { user_id: sam, name: 'English', short_name: 'En' });
  const lessons = async () => (await entries('2027-01-06', '2027-03-02'))
    .filter((/** @type {any} */ entry) => entry.shift_type?.start_time)
    .map((/** @type {any} */ entry) => `${entry.date_key} ${entry.shift_type.start_time} ${(entry.lesson?.title ?? entry.field_values[subjectField]).toLowerCase()} ${entry.lesson?.room ?? entry.field_values[roomField]}`)
    .sort();
  const before = await lessons();
  assert.ok(before.length >= 12);

  const preview = await ok('POST', `/patterns/${patternId}/convert`, { dry_run: true, room_field_id: roomField });
  assert.deepEqual([preview.mapping.subject_field_id, preview.skipped, preview.plan.weeks, preview.plan.periods.length, preview.plan.items.length], [subjectField, 1, 2, 2, 4]);
  assert.equal(preview.plan.id, undefined);
  assert.equal(count('schedule_plans'), 0);
  // The answer to "pause in the school holidays?" goes into the plan; left out it stays off.
  assert.equal(preview.plan.pause_school_holidays, false);
  assert.equal((await ok('POST', `/patterns/${patternId}/convert`, { dry_run: true, pause_school_holidays: true })).plan.pause_school_holidays, true);

  const done = await ok('POST', `/patterns/${patternId}/convert`, { room_field_id: roomField });
  assert.equal(db.prepare('SELECT is_active FROM schedule_patterns WHERE id = ?').get(patternId).is_active, 0);
  assert.deepEqual(await lessons(), before);
  const subjects = await ok('GET', `/subjects?user_id=${sam}`);
  assert.deepEqual(subjects.map((/** @type {any} */ row) => row.name), ['Art', 'English', 'Maths']);
  assert.equal(done.plan.category, 'school');
  // It names what it made, not what was there; an undo deletes only what nothing uses.
  assert.deepEqual([...done.created_subject_ids].sort(), subjects.filter((/** @type {any} */ row) => row.id !== english.id).map((/** @type {any} */ row) => row.id).sort());
  await refused('DELETE', `/subjects/${english.id}?only_unused=1`, undefined, 409, 'schedule_subject_in_use');
  const spare = await ok('POST', '/subjects', { user_id: sam, name: 'Latin' });
  await ok('DELETE', `/subjects/${spare.id}?only_unused=1`);
  await refused('POST', `/patterns/${patternId}/convert`, {}, 400, 'schedule_convert_inactive');
  await refused('POST', `/patterns/${rotation(sam, first, { length: 5 })}/convert`, {}, 400, 'schedule_convert_cycle_length');
  await refused('POST', `/patterns/${rotation(sam, free)}/convert`, {}, 400, 'schedule_convert_nothing');
});

test('a member writes only their own plans, subjects, changes and times; an admin anyone\'s; everyone reads', async () => {
  const { plan: created, first, maths } = await school();
  const early = type('Early');
  await ok('PUT', '/overrides/2027-01-05', { user_id: sam, shift_type_id: early, note: null, field_values: {} });
  const extra = await ok('POST', '/extras', { user_id: sam, date_key: '2027-01-05', shift_type_id: early });
  const patternId = rotation(sam, early);
  actor = mia;
  const times = { start_time: '07:00', end_time: '10:00' };
  for (const [method, path, body] of [
    ['POST', '/subjects', { user_id: sam, name: 'x' }],
    ['PUT', `/subjects/${maths.id}`, { name: 'x' }],
    ['DELETE', `/subjects/${maths.id}`],
    ['POST', '/plans', { user_id: sam, name: 'x', category: 'other' }],
    ['PUT', `/plans/${created.id}`, { name: 'x' }],
    ['DELETE', `/plans/${created.id}`],
    ['PUT', '/day-changes', { changes: [{ item_id: first.id, date_key: '2027-01-11', cancelled: true }] }],
    ['PUT', '/overrides/2027-01-05', { user_id: sam, shift_type_id: early, note: null, field_values: {}, ...times }],
    ['PUT', `/extras/${extra.id}`, times],
    ['PUT', '/days/2027-01-05', { user_id: sam, main: { shift_type_id: early, ...times } }],
    ['PUT', '/days/2027-01-05', { user_id: sam, extras: { remove: [extra.id] } }],
    ['POST', `/patterns/${patternId}/convert`, {}],
  ]) await refused(method, path, body, 403);
  assert.equal((await ok('GET', `/plans?user_id=${sam}`)).length, 1);
  assert.equal((await ok('GET', `/subjects?user_id=${sam}`)).length, 2);
  const own = await ok('POST', '/plans', { name: 'Mine', category: 'club', items: [item(1, 'Choir')] });
  assert.equal(own.user_id, mia);
  await ok('DELETE', `/plans/${own.id}`);
  actor = admin;
  await ok('PUT', `/plans/${created.id}`, { name: 'By the admin' });
});

test('deleting a plan or a person leaves no rows behind', async () => {
  const { plan: created, first } = await school();
  await ok('PUT', '/day-changes', { changes: [{ item_id: first.id, date_key: '2027-01-11', cancelled: true }] });
  await ok('DELETE', `/plans/${created.id}`);
  for (const table of ['schedule_plan_items', 'schedule_plan_periods', 'schedule_day_changes']) assert.equal(count(table), 0, table);

  db.exec('DELETE FROM schedule_subjects');
  const leaver = user('leaver');
  const subject = await ok('POST', '/subjects', { user_id: leaver, name: 'Maths' });
  const theirs = await ok('POST', '/plans', { user_id: leaver, name: 'P', category: 'school', blocks: [{ from: '2027-01-01', to: '2027-12-31' }], periods: [{ number: 1, start_time: '08:00', end_time: '09:00' }], items: [{ weekday: 1, period: 1, subject_id: subject.id }] });
  await ok('PUT', '/day-changes', { changes: [{ item_id: theirs.items[0].id, date_key: '2027-01-11', cancelled: true }] });
  const early = type('Early');
  await ok('PUT', '/overrides/2027-01-05', { user_id: leaver, shift_type_id: early, note: null, field_values: {} });
  await ok(...overrideTimes('2027-01-05', leaver, { start_time: '07:00', end_time: '10:00' }));
  assert.equal(removeUser(db, leaver).outcome, 'deleted', 'a schedule of one\'s own is no trace');
  for (const table of ['schedule_subjects', 'schedule_plans', 'schedule_plan_blocks', 'schedule_plan_periods', 'schedule_plan_items', 'schedule_day_changes', 'schedule_entry_times']) {
    assert.equal(count(table), 0, table);
  }
  assert.deepEqual(db.pragma('foreign_key_check'), []);
});

// ---- revisions and parts of a series

test('a save from an older copy writes nothing and learns how the plan stands', async () => {
  const { plan: opened, first, second } = await school();
  assert.equal(opened.revision, 1);
  const a = await call('PUT', `/plans/${opened.id}`, { revision: 1, items: [first, second, item(2, 'Added by A')] });
  assert.equal(a.body.data.revision, 2);
  const added = a.body.data.items.find((/** @type {any} */ row) => row.title === 'Added by A');
  await ok('PUT', '/day-changes', { changes: [{ item_id: added.id, date_key: '2027-01-12', cancelled: true }] });

  const b = await call('PUT', `/plans/${opened.id}`, { revision: 1, items: [first, { ...second, room: 'Z' }] });
  assert.deepEqual([b.status, b.body.reason, b.body.data.plan.revision, b.body.data.plan.items.length, b.body.data.series.length], [409, 'schedule_plan_changed', 2, 3, 1]);
  assert.equal(count('schedule_plan_items'), 3);
  assert.equal(count('schedule_day_changes'), 1);
  await refused('PUT', `/plans/${opened.id}`, { revision: null, name: 'x' }, 400, 'validation');
  // `call` adds the current revision to a DELETE, so the stale one goes past it.
  const stale = await fetch(`http://127.0.0.1:${server.address().port}/api/v1/schedule/plans/${opened.id}?revision=1`, { method: 'DELETE' });
  assert.equal(stale.status, 409);
  assert.equal(count('schedule_plans'), 1);
});

test('a split raises the revision of the ended part, and no part can be reopened into the next', async () => {
  const { plan: opened } = await school();
  const res = await call('PUT', `/plans/${opened.id}`, { effective_from: '2027-02-01', name: 'New' });
  assert.deepEqual([res.body.ended_plan.revision, res.body.data.revision], [2, 1]);
  // The other device still has the plan from before the split, open end included.
  const stale = await call('PUT', `/plans/${opened.id}`, { revision: 1, name: 'Old', valid_until: null });
  assert.deepEqual([stale.status, stale.body.reason, stale.body.data.series.map((/** @type {any} */ row) => row.id)], [409, 'schedule_plan_changed', [opened.id, res.body.data.id]]);
  await refused('PUT', `/plans/${opened.id}`, { valid_until: null }, 400, 'schedule_plan_series_overlap');
  await refused('PUT', `/plans/${opened.id}`, { valid_until: '2027-02-01' }, 400, 'schedule_plan_series_overlap');
  await refused('PUT', `/plans/${res.body.data.id}`, { valid_from: '2027-01-31' }, 400, 'schedule_plan_series_overlap');
  assert.equal((await ok('GET', `/plans/${opened.id}`)).valid_until, '2027-01-31');
});

test('deleting a subject raises the revision of the plans that used it', async () => {
  const { plan: opened, maths } = await school();
  await ok('DELETE', `/subjects/${maths.id}`);
  assert.equal((await ok('GET', `/plans/${opened.id}`)).revision, 2);
});

test('a plan save says how many day changes it removed', async () => {
  const { plan: opened, first, second } = await school();
  await ok('PUT', '/day-changes', { changes: [{ item_id: first.id, date_key: '2027-01-11', cancelled: true }, { item_id: second.id, date_key: '2027-01-11', cancelled: true }] });
  const moved = await call('PUT', `/plans/${opened.id}`, { items: [{ ...first, weekday: 2 }] });
  assert.equal(moved.body.dropped_day_changes, 2);
  assert.equal((await call('PUT', `/plans/${opened.id}`, { name: 'x' })).body.dropped_day_changes, 0);
});

// ---- validity, blocks and one-offs

const oneOff = (/** @type {any} */ dateKey, /** @type {any} */ title = 'Exam') => ({ date: dateKey, title, start_time: '10:00', end_time: '11:00' });

test('the last day of a block and of the validity still belongs to the plan', async () => {
  await plan({ valid_from: '2027-01-04', valid_until: '2027-01-18', items: [item(1, 'A')] });
  await plan({ name: 'Blocks', blocks: [{ from: '2027-02-01', to: '2027-02-08' }], items: [item(1, 'B')] });
  assert.deepEqual(titles(await entries('2027-01-18', '2027-02-15')), ['2027-01-18 A', '2027-02-01 B', '2027-02-08 B']);
});

test('a one-off must be a day the plan can apply, and a split does not lose it', async () => {
  const created = await plan({ valid_from: '2027-01-04', valid_until: '2027-06-30', blocks: [{ from: '2027-01-04', to: '2027-03-31' }], items: [oneOff('2027-01-05')] });
  await refused('PUT', `/plans/${created.id}`, { items: [...created.items, oneOff('2027-04-01')] }, 400, 'schedule_plan_date_outside');
  await refused('POST', '/plans', { user_id: sam, name: 'x', category: 'school', valid_from: '2027-01-04', items: [oneOff('2027-01-03')] }, 400, 'schedule_plan_date_outside');
  await refused('PUT', `/plans/${created.id}`, { effective_from: '2027-02-01', items: [...created.items, oneOff('2027-01-20')] }, 400, 'schedule_plan_date_before_effective');
  await refused('PUT', `/plans/${created.id}`, { effective_from: '2027-02-01', items: [{ ...created.items[0], title: 'Moved' }] }, 400, 'schedule_plan_date_before_effective');
  // An unchanged one-off before the split stays with the old part, once.
  const split = await call('PUT', `/plans/${created.id}`, { effective_from: '2027-02-01' });
  assert.deepEqual([split.body.data.items.length, split.body.ended_plan.items.length], [0, 1]);
  assert.deepEqual(titles(await entries('2027-01-05')), ['2027-01-05 Exam']);
});

test('a substitute subject of another person is refused', async () => {
  const { first } = await school();
  const theirs = await ok('POST', '/subjects', { user_id: mia, name: 'Latin' });
  await refused('PUT', '/day-changes', { changes: [{ item_id: first.id, date_key: '2027-01-11', subject_id: theirs.id }] }, 400, 'schedule_subject_not_found');
});

test('a split counts towards the plan limit', async () => {
  const created = await plan({ items: [item(1, 'A')] });
  for (let index = 1; index < 50; index += 1) await plan({ name: `P${index}` });
  await refused('PUT', `/plans/${created.id}`, { effective_from: '2027-02-01' }, 400, 'schedule_plan_limit');
});

test('start equal to end is a 24-hour entry', async () => {
  await plan({ items: [item(1, 'Duty', { start_time: '08:00', end_time: '08:00' })] });
  assert.equal((await entries('2027-01-11'))[0].crosses_midnight, true);
});

test('deleting a substitute subject leaves the changed lesson looking the same', async () => {
  const subject = (/** @type {any} */ name, /** @type {any} */ rest) => ok('POST', '/subjects', { user_id: sam, name, ...rest });
  const maths = await subject('Maths', { room: 'B12', color: '#2563EB' });
  const art = await subject('Art', {});
  const gym = await subject('Gym', { room: 'Hall', color: '#B45309' });
  const created = await plan({ items: [item(1, null, { title: null, subject_id: maths.id }), item(2, null, { title: null, subject_id: gym.id })] });
  const [monday, tuesday] = created.items;
  // Art has no room and no colour; on Tuesday Art replaces the subject that goes.
  await ok('PUT', '/day-changes', { changes: [{ item_id: monday.id, date_key: '2027-01-11', subject_id: art.id }, { item_id: tuesday.id, date_key: '2027-01-12', subject_id: art.id }] });
  const look = async () => (await entries('2027-01-11', '2027-01-12')).map((/** @type {any} */ entry) => [entry.lesson.title, entry.lesson.room, entry.shift_type.color]);
  const before = await look();
  await ok('DELETE', `/subjects/${art.id}`);
  assert.deepEqual(await look(), before);
  await ok('DELETE', `/subjects/${gym.id}`);
  assert.deepEqual(await look(), before);
});

test('thousands of lessons in one read do not overflow', async () => {
  const items = Array.from({ length: 400 }, (_value, index) => item((index % 7) + 1, `L${index}`));
  for (let index = 0; index < 7; index += 1) await plan({ name: `Big${index}`, items });
  const list = await entries('2027-01-04', '2029-01-03');
  assert.ok(list.length > 140000, String(list.length));
});

// ---- own times, keep_lessons, one day in one write

async function dutyDay() {
  const early = type('Early');
  const standby = type('Standby', '18:00', '20:00');
  const holiday = type('Holiday', null, null);
  const patternId = rotation(sam, early);
  run('INSERT INTO schedule_pattern_days (pattern_id, position, shift_type_id) VALUES (?, 0, ?)', patternId, standby);
  await plan({ name: 'Choir', category: 'club', kind: 'times', items: [item(1, 'Choir', { start_time: '20:00', end_time: '21:00' })] });
  return { early, standby, holiday };
}
const dayOf = async () => (await entries('2027-01-11')).map((/** @type {any} */ entry) => `${entry.source} ${entry.shift_type?.name ?? '-'} ${entry.shift_type?.start_time ?? ''}`).sort();

test('leaving early keeps the lessons, is one write and is undone by one', async () => {
  const { early, standby, holiday } = await dutyDay();
  const before = await dayOf();
  const res = await ok('PUT', '/days/2027-01-11', {
    user_id: sam,
    main: { shift_type_id: early, start_time: '06:00', end_time: '10:00' },
    extras: { add: [{ shift_type_id: holiday, start_time: '10:00', end_time: '14:00' }, { shift_type_id: standby }] },
  });
  assert.deepEqual(await dayOf(), ['extra Holiday 10:00', 'extra Standby 18:00', 'override Early 06:00', 'plan Choir 20:00']);
  assert.deepEqual(res.entries.map((/** @type {any} */ entry) => entry.source).sort(), ['extra', 'extra', 'override', 'plan']);
  assert.equal(res.previous.main, null);
  await ok('PUT', '/days/2027-01-11', res.previous);
  assert.deepEqual(await dayOf(), before);
  assert.equal(count('schedule_overrides') + count('schedule_extra_shifts') + count('schedule_entry_times'), 0);
});

test('a whole-day change replaces the lessons too, keep_lessons says otherwise', async () => {
  const { early, holiday } = await dutyDay();
  await ok('PUT', '/days/2027-01-11', { user_id: sam, main: { shift_type_id: holiday } });
  assert.deepEqual(await dayOf(), ['override Holiday ']);
  await ok('PUT', '/days/2027-01-11', { user_id: sam, main: { shift_type_id: null } });
  assert.deepEqual(await dayOf(), ['override - ']);
  await ok('PUT', '/days/2027-01-11', { user_id: sam, main: { shift_type_id: early, start_time: '06:00', end_time: '10:00', keep_lessons: false } });
  assert.deepEqual(await dayOf(), ['override Early 06:00']);
  await ok('PUT', '/days/2027-01-11', { user_id: sam, main: { shift_type_id: early, keep_lessons: true } });
  assert.deepEqual(await dayOf(), ['override Early 06:00', 'plan Choir 20:00']);
});

test('the undo of a day restores changed and removed rows with their times and values', async () => {
  const { early, holiday } = await dutyDay();
  const field = run("INSERT INTO schedule_custom_fields (name) VALUES ('Ward')");
  run('INSERT INTO schedule_shift_type_fields (shift_type_id, custom_field_id, position, show_in_overlay) VALUES (?, ?, 0, 1)', early, field);
  await ok('PUT', '/days/2027-01-11', { user_id: sam, main: { shift_type_id: early, start_time: '07:00', end_time: '09:00', note: 'n', field_values: { [field]: '2' } } });
  const extra = await ok('POST', '/extras', { user_id: sam, date_key: '2027-01-11', shift_type_id: holiday, start_time: '10:00', end_time: '14:00', note: 'h', reminder_offset_minutes: 15 });
  // A row that was removed comes back under a new id.
  const snapshot = async () => (await entries('2027-01-11')).map((/** @type {any} */ entry) => ({ ...entry, extra_id: undefined, override_id: undefined }));
  const before = await snapshot();

  const changed = await ok('PUT', '/days/2027-01-11', { user_id: sam, main: { shift_type_id: holiday }, extras: { update: [{ id: extra.id, shift_type_id: early }] } });
  await ok('PUT', '/days/2027-01-11', changed.previous);
  assert.deepEqual(await snapshot(), before);
  const removed = await ok('PUT', '/days/2027-01-11', { user_id: sam, main: null, extras: { remove: [extra.id] } });
  await ok('PUT', '/days/2027-01-11', removed.previous);
  assert.deepEqual(await snapshot(), before);
});

test('a refused day writes nothing, and only that person\'s rows of that day are touched', async () => {
  const { early, holiday } = await dutyDay();
  const other = await ok('POST', '/extras', { user_id: mia, date_key: '2027-01-11', shift_type_id: early });
  const tomorrow = await ok('POST', '/extras', { user_id: sam, date_key: '2027-01-12', shift_type_id: early });
  const put = (/** @type {any} */ body, /** @type {any} */ status, /** @type {any} */ reason) => refused('PUT', '/days/2027-01-11', { user_id: sam, main: { shift_type_id: holiday }, ...body }, status, reason);
  await put({ extras: { remove: [other.id] } }, 404, 'schedule_extra_shift_not_found');
  await put({ extras: { update: [{ id: tomorrow.id, note: 'x' }] } }, 404, 'schedule_extra_shift_not_found');
  await put({ extras: { add: [{ shift_type_id: 9999 }] } }, 400, 'schedule_selected_shift_type_not_found');
  await put({ extras: { remove: [other.id, other.id] } }, 400, 'schedule_day_duplicate');
  await refused('PUT', '/days/2027-01-11', { user_id: sam, main: { shift_type_id: null, start_time: '07:00', end_time: '08:00' } }, 400, 'schedule_times_need_shift');
  assert.equal(count('schedule_overrides'), 0);
  assert.equal(count('schedule_extra_shifts'), 2);
  actor = mia;
  await refused('PUT', '/days/2027-01-11', { user_id: sam, main: null }, 403);
});

test('the lists return own times, and every edit path keeps or restores them', async () => {
  const early = type('Early');
  const late = type('Late', '14:00', '22:00');
  const whole = { user_id: sam, shift_type_id: early, note: null, field_values: {} };
  const listed = async () => (await ok('GET', `/overrides?user_id=${sam}`))[0];
  await ok('PUT', '/overrides/2027-01-05', { ...whole, start_time: '07:00', end_time: '10:00' });
  assert.deepEqual([(await listed()).start_time, (await listed()).end_time, (await listed()).keep_lessons], ['07:00', '10:00', true]);
  // Left out = kept: the note of a changed day, and the month editor saving the same shift.
  await ok('PUT', '/overrides/2027-01-05', { ...whole, note: 'x' });
  await ok('PUT', '/overrides/bulk', { user_id: sam, days: [{ date_key: '2027-01-05', shift_type_id: early }], clear: [] });
  assert.equal((await listed()).start_time, '07:00');
  // keep_lessons alone leaves the times where they are.
  await ok('PUT', '/overrides/2027-01-05', { ...whole, keep_lessons: false });
  assert.deepEqual([(await listed()).start_time, (await listed()).keep_lessons], ['07:00', undefined]);
  // Another shift drops them; going back with them restores them.
  await ok('PUT', '/overrides/bulk', { user_id: sam, days: [{ date_key: '2027-01-05', shift_type_id: late }], clear: [] });
  assert.equal((await listed()).start_time, undefined);
  await ok('PUT', '/overrides/bulk', { user_id: sam, days: [{ date_key: '2027-01-05', shift_type_id: early, start_time: '07:00', end_time: '10:00', keep_lessons: false }], clear: [] });
  assert.deepEqual([(await listed()).start_time, (await listed()).keep_lessons], ['07:00', undefined]);
  await ok('POST', '/overrides/fill', { user_id: sam, from: '2027-01-05', to: '2027-01-05', shift_type_id: early });
  assert.equal((await listed()).start_time, undefined);

  const extra = await ok('POST', '/extras', { user_id: sam, date_key: '2027-01-05', shift_type_id: early, start_time: '07:00', end_time: '10:00' });
  await ok('PUT', `/extras/${extra.id}`, { note: 'x' });
  assert.equal((await ok('GET', `/extras?user_id=${sam}`))[0].start_time, '07:00');
  await ok('PUT', `/extras/${extra.id}`, { start_time: null, end_time: null });
  assert.equal((await ok('GET', `/extras?user_id=${sam}`))[0].start_time, undefined);
});

test('an absence with own times says so and reminds nobody', async () => {
  const holiday = type('Holiday', null, null);
  const early = type('Early');
  run('UPDATE users SET schedule_reminder_offset_minutes = 30 WHERE id = ?', sam);
  await ok('PUT', '/days/2027-01-05', { user_id: sam, main: { shift_type_id: holiday, start_time: '10:00', end_time: '14:00' }, extras: { add: [{ shift_type_id: early, start_time: '06:00', end_time: '10:00' }] } });
  assert.deepEqual((await entries('2027-01-05')).map((/** @type {any} */ entry) => entry.absence), [true, false]);
  syncScheduleRemindersForUser(db, sam, NOW);
  assert.equal(count('reminders'), 0);
  const slice = scheduleOverviewSlice(db, /** @type {any} */ (null), { today: '2027-01-05', zone: 'UTC', now: NOW }, { userId: sam });
  assert.deepEqual(slice.myShiftsToday.map((row) => row.absence), [true, undefined]);
});

// ---- conversion

test('converting warns of newer rotations and is done once', async () => {
  const lesson = type('Lesson', '08:00', '09:00');
  const older = rotation(sam, lesson);
  const newer = rotation(sam, lesson);
  run("UPDATE schedule_patterns SET valid_from = '2027-01-01' WHERE id = ?", newer);
  const preview = await ok('POST', `/patterns/${older}/convert`, { dry_run: true });
  assert.deepEqual([preview.overlapping_pattern_ids, preview.revealed_pattern_ids], [[newer], []]);
  const done = await ok('POST', `/patterns/${older}/convert`, {});
  assert.equal(done.plan.source_pattern_id, older);
  run('UPDATE schedule_patterns SET is_active = 1 WHERE id = ?', older);
  await refused('POST', `/patterns/${older}/convert`, {}, 409, 'schedule_convert_done');
  await refused('POST', `/patterns/${older}/convert`, { dry_run: true }, 409, 'schedule_convert_done');
  assert.equal(count('schedule_plans'), 1);
  await ok('DELETE', `/plans/${done.plan.id}`);
  await ok('POST', `/patterns/${older}/convert`, {});
});

test('a rotation with more lessons than a plan holds is not converted', async () => {
  const lesson = type('Lesson', '08:00', '09:00');
  const id = rotation(sam, lesson);
  for (let index = 0; index < 400; index += 1) run('INSERT INTO schedule_pattern_days (pattern_id, position, shift_type_id) VALUES (?, 0, ?)', id, lesson);
  await refused('POST', `/patterns/${id}/convert`, {}, 400, 'schedule_convert_too_large');
});

// ---- the push text

test('the push for a shift with own times names that time', async () => {
  const early = type('Early');
  run('UPDATE users SET schedule_reminder_offset_minutes = 30 WHERE id = ?', sam);
  await ok('PUT', '/overrides/2027-01-05', { user_id: sam, shift_type_id: early, note: null, field_values: {}, start_time: '09:00', end_time: '12:00' });
  await ok('POST', '/extras', { user_id: sam, date_key: '2027-01-05', shift_type_id: early, start_time: '15:00', end_time: '16:00', reminder_offset_minutes: 30 });
  run("INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth) VALUES (?, 'https://push.example/x', 'k', 'a')", sam);
  syncScheduleRemindersForUser(db, sam, NOW);
  const sent = /** @type {string[]} */ ([]);
  const pushService = /** @type {any} */ ({ sendPushToUser: async (/** @type {any} */ _db, /** @type {any} */ _user, /** @type {any} */ payload) => { sent.push(payload.body); return 1; } });
  await processDueNotifications(db, { pushService, now: new Date('2027-01-05T15:00:00Z') });
  assert.deepEqual(sent.map((body) => body.slice(-5)).sort(), ['09:00', '15:00']);
});

// ---- the contract text

test('the API description says that main in PUT /days removes what it leaves out', () => {
  const main = schedulePaths()['/api/v1/schedule/days/{dateKey}'].put.requestBody.content['application/json'].schema.properties.main.properties;
  for (const key of ['start_time', 'end_time', 'note']) assert.match(main[key].description, /left out, .*removes/i, key);
  assert.match(main.keep_lessons.description, /else false/);
  for (const [key, value] of Object.entries(main)) assert.doesNotMatch(/** @type {any} */ (value).description, /left out keeps|kept as stored/i, key);
});

// The plans page claims that single days cover a plan only where this list says so.
test('hidden_days names the days on which an override alone keeps a plan away, not days the plan pauses anyway', async () => {
  setting('holiday_country', 'DE');
  setting('holiday_show_school', '1');
  run("INSERT INTO holiday_cache (type, country, subdivision, start_date, end_date, name, year) VALUES ('school', 'DE', '', '2027-01-18', '2027-01-22', 'Break', 2027)");
  const off = type('Off', null, null);
  const school = await plan({ pause_school_holidays: true, items: [item(1, 'Lesson')] });
  const read = async (/** @type {string} */ query = '&hidden_days=1') => ok('GET', `/entries?from=2027-01-11&to=2027-01-25&user_id=${sam}${query}`);
  const listed = async () => (await read()).hidden_days.map((/** @type {any} */ row) => `${row.plan_id} ${row.date_key}`);
  const override = (/** @type {string} */ date, extra = {}) => ok('PUT', '/overrides/bulk', { user_id: sam, days: [{ date_key: date, shift_type_id: off, ...extra }], clear: [] });

  // In the holidays, and on a day of the week without a lesson.
  await override('2027-01-18');
  await override('2027-01-12');
  assert.deepEqual(await listed(), []);
  await override('2027-01-11');
  assert.deepEqual(await listed(), [`${school.id} 2027-01-11`]);
  assert.equal('hidden_days' in (await read('')), false, 'only where asked');
  const [named] = (await read()).hidden_days;
  assert.deepEqual([named.category, named.kind], ['school', 'timetable'], 'what kind of plan stays away');
  await override('2027-01-11', { keep_lessons: true });
  assert.deepEqual(await listed(), [], 'the lessons stay beside it');

  // A fill-in plan would not show over a rotation shift either.
  const early = type('Early');
  rotation(sam, early, { positions: [1] });
  const cafe = await plan({ name: 'Cafe', category: 'work', only_without_others: true, items: [2, 3].map((weekday) => item(weekday, 'Cafe')) });
  await override('2027-01-12');
  await override('2027-01-13');
  assert.deepEqual(await listed(), [`${cafe.id} 2027-01-13`]);
});

test('the overview names the plan of a lesson', async () => {
  const { plan: made } = await school();
  const { scheduleOverviewSlice } = await import('../server/services/schedule-slices.ts');
  const { myShiftsToday } = scheduleOverviewSlice(db, /** @type {any} */ (null), /** @type {any} */ ({ today: '2027-01-11' }), { userId: sam });
  assert.deepEqual(myShiftsToday.map((row) => row.plan), Array(2).fill({ id: made.id, name: 'School', category: 'school', kind: 'timetable' }));
});
