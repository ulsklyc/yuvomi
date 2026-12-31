/**
 * Module: routines (#1713)
 * Purpose: a routine is a recurring task that lets a missed turn go, stays out
 *          of the calendar and is never overdue - and an ordinary or recurring
 *          task next to it behaves as before. Real routers on a migrated
 *          database; `moveRoutinesOn()` with a fixed day where the day matters.
 * Run: npm run test:task-routines
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import test, { after, beforeEach, describe } from 'node:test';
// @ts-expect-error no types ship with the driver
import Database from 'better-sqlite3-multiple-ciphers';

process.env.DB_PATH = ':memory:';
process.env.SESSION_SECRET = 'task-routines-test-secret';
process.env.TZ = 'UTC';

const { MIGRATIONS, get, _setTestDatabase } = await import('../server/db.js');
const { default: remindersRouter } = await import('../server/routes/reminders.js');
const { default: tasksRouter } = await import('../server/routes/tasks/index.ts');
const { moveRoutinesOn, routineGate } = await import('../server/services/routines.ts');
const { routineMovesOn, routinePeriodDays } = await import('../public/shared/routine.ts');
const { filterTasksForCalendar } = await import('../public/pages/calendar/day-items.ts');
const { createCalendarApp } = await import('./calendar-app.js');
const { shiftDateKey, todayKey } = await import('../server/utils/timezone.js');
const { getCountdowns } = await import('../server/services/countdowns.js');
const { processDueNotifications } = await import('../server/services/notifications.js');
const { tasksSearchSlice } = await import('../server/services/tasks-slices.ts');

const moduleDatabase = get();
const db = new Database(':memory:');
db.pragma('foreign_keys = ON');
db.exec(`CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, description TEXT NOT NULL,
  applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')))`);
for (const migration of MIGRATIONS) {
  if (typeof migration.up === 'function') migration.up(db);
  else db.exec(migration.up);
  if (typeof migration.afterUp === 'function') migration.afterUp(db);
}
_setTestDatabase(db);
moduleDatabase.close();

/** @param {string} name @param {string} role */
const addUser = (name, role) => Number(db.prepare(
  "INSERT INTO users (username, display_name, password_hash, avatar_color, role) VALUES (?, ?, 'hash', '#007AFF', ?)",
).run(name, name, role).lastInsertRowid);
const ALICE = addUser('Alice', 'admin');
const BEN = addUser('Ben', 'member');
db.prepare('INSERT INTO reward_participants (user_id, enabled) VALUES (?, 1)').run(BEN);

/** The gate of server/index.js stands before every route; a test that needs a passed turn to stay switches it on itself. */
let gated = false;
const gate = routineGate(() => db, () => !gated);

const app = await createCalendarApp({
  mount: ['dashboard'],
  auth: (/** @type {any} */ req, /** @type {any} */ _res, /** @type {() => void} */ next) => {
    const id = Number(req.headers['x-user'] || ALICE);
    const role = id === ALICE ? 'admin' : 'member';
    req.authUserId = id;
    req.authRole = role;
    req.session = { userId: id, role };
    req.sessionModuleAccess = null;
    next();
  },
  before: [['/api/v1', gate], ['/api/v1/reminders', remindersRouter], ['/api/v1/tasks', tasksRouter]],
});
const server = http.createServer(app);
// No idle timeout on the keep-alive sockets: a case that computes for more than
// five seconds blocks server and fetch alike, and the next request would go to
// a socket the server is just closing (ECONNRESET, #3813).
server.keepAliveTimeout = 0;
await new Promise((r) => server.listen(0, '127.0.0.1', () => r(undefined)));
const base = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}/api/v1`;
test.after(() => { server.close(); db.close(); });

/** @param {string} method @param {string} path @param {unknown} [body] */
async function call(method, path, body, user = ALICE) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { 'x-user': String(user), 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = await res.json();
  return { status: res.status, data: json.data, body: json };
}

const day = (offset = 0) => shiftDateKey(todayKey(db), offset);
/** @param {number} id */
const row = (id) => db.prepare('SELECT * FROM tasks WHERE id = ?').get(id);
/** @param {string} sql @param {unknown[]} args */
const count = (sql, ...args) => db.prepare(sql).get(...args).n;

/** A routine whose stored turn lies `behind` days back, as time would leave it. */
/** @param {string} title @param {string} rule */
async function routine(title, rule, behind = 0, extra = {}) {
  const made = await call('POST', '/tasks', {
    title, is_recurring: 1, recurrence_rule: rule, is_routine: 1, due_date: day(), ...extra,
  });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  if (behind) db.prepare('UPDATE tasks SET due_date = ? WHERE id = ?').run(day(-behind), made.data.id);
  return made.data.id;
}

test('a rule that comes round at least weekly moves on, a longer one does not', () => {
  for (const rule of ['FREQ=DAILY', 'FREQ=DAILY;INTERVAL=7', 'FREQ=DAILY;BYDAY=MO,TU', 'FREQ=WEEKLY', 'FREQ=WEEKLY;BYDAY=MO,TH']) {
    assert.equal(routineMovesOn(rule), true, rule);
  }
  for (const rule of ['FREQ=DAILY;INTERVAL=8', 'FREQ=WEEKLY;INTERVAL=2', 'FREQ=MONTHLY', 'FREQ=YEARLY']) {
    assert.equal(routineMovesOn(rule), false, rule);
  }
  assert.equal(routinePeriodDays('FREQ=WEEKLY;INTERVAL=2'), 14);
  assert.equal(routinePeriodDays('FREQ=MONTHLY;INTERVAL=6'), 180);
});

test('a routine needs no interval, is no subtask, and the choice can be undone', async () => {
  const bare = await call('POST', '/tasks', { title: 'No interval', is_routine: 1 });
  assert.equal(bare.status, 201, JSON.stringify(bare.body));
  assert.deepEqual([bare.data.is_routine, bare.data.is_recurring, bare.data.recurrence_rule, bare.data.due_date], [1, 0, null, null]);

  const parent = await call('POST', '/tasks', { title: 'Parent' });
  const sub = await call('POST', '/tasks', {
    title: 'Sub', parent_task_id: parent.data.id, is_recurring: 1, recurrence_rule: 'FREQ=DAILY', is_routine: 1,
  });
  assert.equal(sub.body.reason, 'tasks_routine_subtask');

  const plain = await call('POST', '/tasks', { title: 'Repeats', is_recurring: 1, recurrence_rule: 'FREQ=MONTHLY', due_date: day(), countdown: 1 });
  const on = await call('PUT', `/tasks/${plain.data.id}`, { is_routine: 1 });
  assert.equal(on.status, 200);
  assert.deepEqual(
    [on.data.is_routine, on.data.recurrence_from_completion, on.data.countdown],
    [1, 0, 1], 'the stored switches stay as they were, for the way back',
  );
  const off = await call('PUT', `/tasks/${plain.data.id}`, { is_routine: 0 });
  assert.equal(off.data.is_routine, 0);

  await call('PUT', `/tasks/${plain.data.id}`, { is_routine: 1 });
  const noRepeat = await call('PUT', `/tasks/${plain.data.id}`, { is_recurring: 0, recurrence_rule: null });
  assert.equal(noRepeat.status, 200);
  assert.equal(noRepeat.data.is_routine, 1, 'taking the repetition away turns it into an interval-less routine');
  const titleEdit = await call('PUT', `/tasks/${noRepeat.data.id}`, { title: 'Still a routine' });
  assert.equal(titleEdit.status, 200);
  assert.equal(titleEdit.data.is_routine, 1, 'editing without naming is_routine keeps an interval-less routine');
  const turnOff = await call('PUT', `/tasks/${noRepeat.data.id}`, { is_routine: 0 });
  assert.equal(turnOff.data.is_routine, 0);
});

test('a task kept in a CalDAV list cannot become a routine, and a routine takes no target', async () => {
  const mirrored = await call('POST', '/tasks', { title: 'Mirrored', is_recurring: 1, recurrence_rule: 'FREQ=DAILY', due_date: day() });
  db.prepare("UPDATE tasks SET external_source = 'caldav', external_uid = 'x' WHERE id = ?").run(mirrored.data.id);
  const res = await call('PUT', `/tasks/${mirrored.data.id}`, { is_routine: 1 });
  assert.equal(res.body.reason, 'tasks_routine_synced');

  const id = await routine('Local only', 'FREQ=DAILY', 0, { sync_target: 'caldav:1|https://dav.example/list/' });
  assert.equal(row(id).target_caldav_account_id, null);
});

test('a daily routine without a due date starts today', async () => {
  const made = await call('POST', '/tasks', { title: 'Feed the dog', is_recurring: 1, recurrence_rule: 'FREQ=DAILY', is_routine: 1 });
  assert.equal(made.data.due_date, day());
});

test('a missed turn moves on without a row or a history entry, reminders and checklist with it', async () => {
  const id = await routine('Water plants', 'FREQ=DAILY', 3);
  db.prepare('UPDATE tasks SET start_date = ? WHERE id = ?').run(day(-3), id);
  db.prepare("INSERT INTO reminders (entity_type, entity_id, remind_at, created_by, pushed_at, dismissed) VALUES ('task', ?, ?, ?, ?, 1)")
    .run(id, `${day(-3)}T18:00:00`, ALICE, `${day(-3)}T18:00:00Z`);
  const sub = await call('POST', '/tasks', { title: 'Balcony', parent_task_id: id });
  db.prepare("UPDATE tasks SET status = 'done' WHERE id = ?").run(sub.data.id);
  const rows = count('SELECT COUNT(*) AS n FROM tasks');

  assert.equal(moveRoutinesOn(db, day()), 1);
  assert.equal(row(id).due_date, day());
  assert.equal(row(id).start_date, day());
  assert.equal(row(id).status, 'open');
  assert.equal(row(sub.data.id).status, 'open');
  const reminder = db.prepare("SELECT * FROM reminders WHERE entity_type = 'task' AND entity_id = ?").get(id);
  assert.deepEqual([reminder.remind_at, reminder.pushed_at, reminder.dismissed], [`${day()}T18:00:00`, null, 0]);
  assert.equal(count('SELECT COUNT(*) AS n FROM tasks'), rows, 'no row for a skipped day');
  assert.equal(count('SELECT COUNT(*) AS n FROM task_completions'), 0);
  assert.equal(moveRoutinesOn(db, day()), 0, 'a second look changes nothing');
});

test('the reminder of a checklist item moves on with its turn, by the rules of the routine (#3813)', async () => {
  const id = await routine('Water plants', 'FREQ=DAILY', 1);
  const remind = (/** @type {number} */ task, /** @type {string} */ at, /** @type {string | null} */ pushed) => Number(db.prepare(
    "INSERT INTO reminders (entity_type, entity_id, remind_at, created_by, pushed_at, dismissed) VALUES ('task', ?, ?, ?, ?, ?)",
  ).run(task, at, ALICE, pushed, pushed ? 1 : 0).lastInsertRowid);
  const item = async (/** @type {string} */ title) => (await call('POST', '/tasks', { title, parent_task_id: id, due_date: day(-1) })).data.id;
  const [rang, waits, early] = [await item('Balcony'), await item('Kitchen'), await item('Cellar')];
  const reminders = [
    remind(rang, `${day(-1)}T08:00:00`, `${day(-1)}T08:00:00Z`),
    remind(waits, `${day(-1)}T20:00:00`, null),
    remind(early, `${day(-2)}T08:00:00`, `${day(-2)}T08:00:00Z`),
  ];
  assert.equal(moveRoutinesOn(db, day(), new Date(`${day()}T06:00:00Z`)), 1);
  const read = (/** @type {number} */ reminder) => {
    const r = db.prepare('SELECT * FROM reminders WHERE id = ?').get(reminder);
    return [r.remind_at, r.pushed_at !== null, r.dismissed];
  };
  assert.equal(row(rang).due_date, day());
  assert.deepEqual(read(reminders[0]), [`${day()}T08:00:00`, false, 0], 'one that rang rings on the new turn');
  assert.deepEqual(read(reminders[1]), [`${day()}T20:00:00`, false, 0], 'one still to come has the new day');
  assert.deepEqual(read(reminders[2]), [`${day(-1)}T08:00:00`, true, 1], 'one over before today moves along silently');

  // Just due and not sent yet: the turn waits for it, as for a reminder of the routine.
  db.prepare('UPDATE reminders SET remind_at = ? WHERE id = ?').run(`${day()}T23:59:59`, reminders[1]);
  // Other cases leave routines behind, so this one is read, not the number that moved.
  moveRoutinesOn(db, day(1), new Date(`${day(1)}T00:00:01Z`));
  assert.equal(row(id).due_date, day(), 'not before it rang');
  db.prepare('UPDATE reminders SET pushed_at = ? WHERE id = ?').run(`${day(1)}T00:00:02Z`, reminders[1]);
  moveRoutinesOn(db, day(1), new Date(`${day(1)}T00:00:03Z`));
  assert.equal(row(id).due_date, day(1));
  assert.deepEqual(read(reminders[1]), [`${day(1)}T23:59:59`, false, 0]);
  db.prepare('DELETE FROM reminders').run();
  db.prepare('DELETE FROM tasks WHERE id = ?').run(id);
});

test('a turn somebody had started and not finished starts over as open', async () => {
  const id = await routine('Vacuum', 'FREQ=DAILY', 1);
  db.prepare("UPDATE tasks SET status = 'in_progress' WHERE id = ?").run(id);
  assert.equal(moveRoutinesOn(db, day()), 1);
  assert.deepEqual([row(id).status, row(id).due_date], ['open', day()]);
  db.prepare('DELETE FROM tasks WHERE id = ?').run(id);
});

test('a turn another process has moved on or ticked off in between is left alone', async () => {
  const id = await routine('Bins', 'FREQ=DAILY', 1);
  db.prepare("INSERT INTO reminders (entity_type, entity_id, remind_at, created_by) VALUES ('task', ?, ?, ?)").run(id, `${day()}T18:00:00`, ALICE);
  // What the other process wrote after this one had read its list.
  for (const change of ["due_date = '" + day() + "'", "status = 'done'"]) {
    db.prepare("UPDATE tasks SET status = 'open', due_date = ? WHERE id = ?").run(day(-1), id);
    let raced = false;
    const racing = new Proxy(db, { get(target, key) {
      if (key === 'prepare') return (/** @type {string} */ sql) => {
        if (/^\s*UPDATE tasks SET/.test(sql) && !raced) { raced = true; target.prepare(`UPDATE tasks SET ${change} WHERE id = ?`).run(id); }
        return target.prepare(sql);
      };
      const value = target[key];
      return typeof value === 'function' ? value.bind(target) : value;
    } });
    assert.equal(moveRoutinesOn(racing, day()), 0, change);
    assert.equal(raced, true, 'the race took place');
    assert.equal(db.prepare("SELECT remind_at FROM reminders WHERE entity_id = ? AND entity_type = 'task'").pluck().get(id), `${day()}T18:00:00`, change);
  }
  db.prepare('DELETE FROM tasks WHERE id = ?').run(id);
  db.prepare("DELETE FROM reminders WHERE entity_id = ? AND entity_type = 'task'").run(id);
});

test('a carried reminder is sent again on the next turn, not only marked unsent', async () => {
  const id = await routine('Feed the cat', 'FREQ=DAILY', 0);
  db.prepare("INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth) VALUES (?, 'https://push.example/1', 'k', 'a')").run(ALICE);
  db.prepare("INSERT INTO reminders (entity_type, entity_id, remind_at, created_by) VALUES ('task', ?, ?, ?)")
    .run(id, `${day()}T08:00:00`, ALICE);
  let pushes = 0;
  const pushService = /** @type {any} */ ({ sendPushToUser: async () => { pushes += 1; return 1; } });
  const run = (/** @type {number} */ offset) => processDueNotifications(db, { pushService, now: new Date(`${day(offset)}T09:00:00Z`) });
  await run(0);
  assert.equal(pushes, 1, 'the first turn rings');
  await run(1);
  assert.equal(row(id).due_date, day(1));
  assert.equal(pushes, 2, 'the next turn rings too');
  db.prepare('DELETE FROM tasks WHERE id = ?').run(id);
  db.prepare('DELETE FROM reminders WHERE entity_id = ? AND entity_type = ?').run(id, 'task');
  db.prepare('DELETE FROM push_subscriptions').run();
});

test('a checklist step with points is paid again on the next turn, the first payment stays', async () => {
  const id = await routine('Kitchen', 'FREQ=DAILY', 0, { assigned_to: [BEN] });
  const step = await call('POST', '/tasks', { title: 'Wipe', parent_task_id: id, points: 4, assigned_to: [BEN] });
  const paid = () => db.prepare("SELECT COALESCE(SUM(delta), 0) AS n FROM reward_ledger WHERE user_id = ? AND reason = 'Wipe'").get(BEN).n;
  await call('PATCH', `/tasks/${step.data.id}/status`, { status: 'done' }, BEN);
  assert.equal(paid(), 4);
  db.prepare('UPDATE tasks SET due_date = ? WHERE id = ?').run(day(-1), id);
  db.prepare("UPDATE reward_ledger SET created_at = strftime('%Y-%m-%d %H:%M:%S', created_at, '-1 day') WHERE reason = 'Wipe'").run();
  moveRoutinesOn(db, day());
  await call('PATCH', `/tasks/${step.data.id}/status`, { status: 'done' }, BEN);
  assert.equal(paid(), 8);
  db.prepare('DELETE FROM tasks WHERE id = ?').run(id);
});

test('a weekly routine keeps its weekday, longer and ordinary ones stay where they are', async () => {
  const weekly = await routine('Bins', 'FREQ=WEEKLY', 10);
  const monthly = await routine('Descale', 'FREQ=MONTHLY', 40);
  const plain = await call('POST', '/tasks', { title: 'Ordinary', is_recurring: 1, recurrence_rule: 'FREQ=DAILY', due_date: day(-5) });
  moveRoutinesOn(db, day());
  assert.equal(row(weekly).due_date, day(4), 'ten days back on the same weekday is four days ahead');
  assert.equal(row(monthly).due_date, day(-40));
  assert.equal(row(plain.data.id).due_date, day(-5));
});

test('the day is the household day, and a reminder keeps its wall time across DST', async () => {
  db.prepare("INSERT OR REPLACE INTO sync_config (key, value) VALUES ('household_timezone', 'Europe/Berlin')").run();
  try {
    // 23:30 UTC on the 28th is already the 29th in Berlin (summer time starts that night).
    assert.equal(todayKey(db, new Date('2026-03-28T23:30:00Z')), '2026-03-29');
    const id = await routine('Lights', 'FREQ=DAILY');
    db.prepare("UPDATE tasks SET due_date = '2026-03-28' WHERE id = ?").run(id);
    db.prepare("INSERT INTO reminders (entity_type, entity_id, remind_at, created_by) VALUES ('task', ?, '2026-03-28T17:00:00', ?)").run(id, ALICE);
    moveRoutinesOn(db, '2026-03-29');
    assert.equal(row(id).due_date, '2026-03-29');
    assert.equal(db.prepare("SELECT remind_at FROM reminders WHERE entity_id = ? AND entity_type = 'task'").get(id).remind_at,
      '2026-03-29T16:00:00', '18:00 in Berlin both before and after the change');
    db.prepare('DELETE FROM tasks WHERE id = ?').run(id);
  } finally {
    db.prepare("DELETE FROM sync_config WHERE key = 'household_timezone'").run();
  }
});

test('the request gate moves routines on and lets the request through', async () => {
  const id = await routine('Gate', 'FREQ=DAILY', 2);
  let passed = false;
  routineGate(() => db)(null, null, () => { passed = true; });
  assert.equal(passed, true);
  assert.equal(row(id).due_date, day());
});

test('completing keeps who did it, spawns the next turn as a routine and reads back as last done', async () => {
  const id = await routine('Walk the dog', 'FREQ=DAILY', 0, { assigned_to: [ALICE, BEN], points: 5, locked: 1 });
  const done = await call('PATCH', `/tasks/${id}/status`, { status: 'done', done_by_user_id: BEN });
  assert.equal(done.status, 200);
  assert.equal(done.data.next_due_date, day(1));
  const next = db.prepare('SELECT * FROM tasks WHERE recurrence_origin_id = ?').get(id);
  assert.deepEqual([next.is_routine, next.locked, next.points, next.due_date], [1, 1, 5, day(1)]);

  const seen = await call('GET', `/tasks/${next.id}`);
  assert.equal(seen.data.last_completion.person_name, 'Ben');
  const listed = (await call('GET', '/tasks')).data.find((/** @type {any} */ task) => task.id === next.id);
  assert.equal(listed.last_completion.person_name, 'Ben');
  // A done turn is history: looking its series up again for each of them grew with every turn.
  const listedDone = (await call('GET', '/tasks')).data.find((/** @type {any} */ task) => task.id === id);
  assert.equal(listedDone.status, 'done');
  assert.equal('last_completion' in listedDone, false);

  const toggled = await call('PUT', `/tasks/${next.id}`, { is_routine: 0 }, BEN);
  assert.equal(toggled.status, 403, 'on a locked task the choice is part of the definition');
  const untouched = await call('PUT', `/tasks/${next.id}`, { is_routine: 1 }, BEN);
  assert.equal(untouched.status, 200);

  await call('PATCH', `/tasks/${id}/status`, { status: 'open' });
  assert.equal(row(next.id), undefined, 'taking the tick back takes the next turn back');
});

test('taking a tick back takes the next turn back, also a monthly one and one that has moved on since', async () => {
  const next = (/** @type {number} */ id) => db.prepare('SELECT * FROM tasks WHERE recurrence_origin_id = ? AND parent_task_id IS NULL').get(id);
  const monthly = await routine('Descale again', 'FREQ=MONTHLY', 9);
  await call('PATCH', `/tasks/${monthly}/status`, { status: 'done' });
  assert.ok(next(monthly));
  await call('PATCH', `/tasks/${monthly}/status`, { status: 'open' });
  assert.equal(next(monthly), undefined, 'the interval counts from the completion, not from the stored switch');

  // Done four days ago: the turn of the day after has passed since and moved on.
  const daily = await routine('Dishes', 'FREQ=DAILY', 0, { start_date: day(-1) });
  await call('PATCH', `/tasks/${daily}/status`, { status: 'done' });
  const spawned = next(daily).id;
  db.prepare('UPDATE tasks SET due_date = ?, start_date = ? WHERE id = ?').run(day(-4), day(-5), daily);
  db.prepare('UPDATE tasks SET due_date = ?, start_date = ?, created_at = ? WHERE id = ?').run(day(-3), day(-4), `${day(-4)}T12:00:00Z`, spawned);
  moveRoutinesOn(db, day());
  assert.deepEqual([row(spawned).due_date, row(spawned).start_date], [day(), day(-1)], 'precondition: it moved on');
  await call('PATCH', `/tasks/${daily}/status`, { status: 'open' });
  assert.equal(next(daily), undefined, 'moving on by itself is nobody\'s edit');

  // A next turn somebody turned into an ordinary task stays.
  const changed = await routine('Sweep', 'FREQ=DAILY');
  await call('PATCH', `/tasks/${changed}/status`, { status: 'done' });
  await call('PUT', `/tasks/${next(changed).id}`, { is_routine: 0 });
  await call('PATCH', `/tasks/${changed}/status`, { status: 'open' });
  assert.ok(next(changed), 'the choice is an edit');
});

test('a longer interval counts from the day it was done and is paid in full', async () => {
  db.prepare("INSERT OR REPLACE INTO sync_config (key, value) VALUES ('tasks_late_decay_enabled', '1')").run();
  const id = await routine('Filter', 'FREQ=DAILY;INTERVAL=30', 9, { assigned_to: [BEN], points: 10 });
  const done = await call('PATCH', `/tasks/${id}/status`, { status: 'done' }, BEN);
  assert.equal(done.data.next_due_date, day(30));
  assert.equal(db.prepare("SELECT delta FROM reward_ledger WHERE task_id = ? AND type = 'earn'").get(id).delta, 10);
  db.prepare("DELETE FROM sync_config WHERE key = 'tasks_late_decay_enabled'").run();
});

test('the overview never counts a routine as overdue', async () => {
  const before = (await call('GET', '/dashboard')).body.overdueTaskCount;
  await routine('Waiting long', 'FREQ=YEARLY', 100);
  assert.equal((await call('GET', '/dashboard')).body.overdueTaskCount, before);
});

test('a private routine stays private', async () => {
  const id = await routine('Secret', 'FREQ=DAILY', 0, { visibility: 'private' });
  await call('PATCH', `/tasks/${id}/status`, { status: 'done' });
  const next = db.prepare('SELECT id FROM tasks WHERE recurrence_origin_id = ?').get(id);
  assert.equal((await call('GET', `/tasks/${next.id}`, undefined, BEN)).status, 404);
  assert.ok(!(await call('GET', '/tasks', undefined, BEN)).data.some((/** @type {any} */ task) => task.title === 'Secret'));
});

test('turning a task into a routine and back loses no setting, reminder, sub-step or history', async () => {
  for (const [rule, fromCompletion] of [['FREQ=DAILY', 1], ['FREQ=MONTHLY', 0]]) {
    const made = await call('POST', '/tasks', {
      title: `Back and forth ${rule}`, is_recurring: 1, recurrence_rule: rule, due_date: day(1),
      recurrence_from_completion: fromCompletion, countdown: 1, points: 3,
    });
    const id = made.data.id;
    const sub = await call('POST', '/tasks', { title: 'Step', parent_task_id: id });
    db.prepare("UPDATE tasks SET status = 'done' WHERE id = ?").run(sub.data.id);
    db.prepare("INSERT INTO reminders (entity_type, entity_id, remind_at, created_by) VALUES ('task', ?, ?, ?)")
      .run(id, `${day(1)}T18:00:00`, ALICE);
    const before = [row(id), row(sub.data.id), db.prepare("SELECT * FROM reminders WHERE entity_type = 'task' AND entity_id = ?").all(id)];

    assert.equal((await call('PUT', `/tasks/${id}`, { is_routine: 1 })).status, 200);
    assert.equal((await call('PUT', `/tasks/${id}`, { is_routine: 0 })).status, 200);

    const after = [row(id), row(sub.data.id), db.prepare("SELECT * FROM reminders WHERE entity_type = 'task' AND entity_id = ?").all(id)];
    const bare = (/** @type {unknown} */ rows) => JSON.parse(JSON.stringify(rows, (key, value) => (key === 'updated_at' ? undefined : value)));
    assert.deepEqual(bare(after), bare(before), String(rule));
  }
});

test('the interval, not the stored switch, decides where a routine counts its next turn from', async () => {
  const id = await routine('Short, was from completion', 'FREQ=DAILY;INTERVAL=3', 0, { recurrence_from_completion: 1 });
  db.prepare('UPDATE tasks SET due_date = ? WHERE id = ?').run(day(2), id);
  assert.equal((await call('PATCH', `/tasks/${id}/status`, { status: 'done' })).data.next_due_date, day(5));
});

test('a routine never counts down, and counts down again once it is ordinary', async () => {
  const made = await call('POST', '/tasks', { title: 'Countdown', is_recurring: 1, recurrence_rule: 'FREQ=MONTHLY', due_date: day(3), countdown: 1 });
  const counting = () => getCountdowns(db, { userId: ALICE, todayKey: day() }).items.some((item) => item.id === made.data.id && item.source === 'task');
  assert.equal(counting(), true);
  await call('PUT', `/tasks/${made.data.id}`, { is_routine: 1 });
  assert.equal(counting(), false);
  await call('PUT', `/tasks/${made.data.id}`, { is_routine: 0 });
  assert.equal(counting(), true);
});

test('the list and the board leave routines out, their own view holds only them', async () => {
  const { state } = await import('../public/pages/tasks/state.ts');
  const { filteredTasks, taskQuery } = await import('../public/pages/tasks/data.ts');
  state.tasks = [
    { id: 1, title: 'Ordinary', status: 'open', is_routine: 0 },
    { id: 2, title: 'Routine', status: 'open', is_routine: 1 },
    { id: 3, title: 'Done routine', status: 'done', is_routine: 1 },
  ];
  const ids = (/** @type {'list' | 'kanban' | 'routines'} */ mode) => { state.viewMode = mode; return filteredTasks().map((/** @type {any} */ task) => task.id); };
  assert.deepEqual(ids('list'), [1]);
  assert.deepEqual(ids('kanban'), [1]);
  assert.deepEqual(ids('routines'), [2]);
  assert.match(taskQuery(), /include_future=1/);
  assert.deepEqual(new URLSearchParams(taskQuery()).getAll('status'), ['open', 'in_progress'], 'done turns stay on the server');
  state.viewMode = 'list';
});

test('search still finds a routine, and only for who may see it', async () => {
  await routine('Zebrafish feeding', 'FREQ=DAILY');
  await routine('Zebrafish secret', 'FREQ=DAILY', 0, { visibility: 'private' });
  const titles = (/** @type {number} */ userId) => tasksSearchSlice(db, { userId }, { text: 'Zebrafish', match: '"Zebrafish"*' })
    .map((/** @type {any} */ hit) => hit.title).sort();
  assert.deepEqual(titles(ALICE), ['Zebrafish feeding', 'Zebrafish secret']);
  assert.deepEqual(titles(BEN), ['Zebrafish feeding']);
});

test('a recurring task from before the migration stays an ordinary task', () => {
  const old = new Database(':memory:');
  old.pragma('foreign_keys = ON');
  old.exec(`CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, description TEXT NOT NULL,
    applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')))`);
  const apply = (/** @type {any} */ migration) => {
    if (typeof migration.up === 'function') migration.up(old);
    else old.exec(migration.up);
    if (typeof migration.afterUp === 'function') migration.afterUp(old);
  };
  MIGRATIONS.filter((m) => m.version < 302).forEach(apply);
  old.prepare("INSERT INTO users (username, display_name, password_hash, avatar_color, role) VALUES ('a', 'a', 'h', '#007AFF', 'admin')").run();
  old.prepare(`INSERT INTO tasks (title, created_by, is_recurring, recurrence_rule, due_date)
    VALUES ('Old', 1, 1, 'FREQ=DAILY', '2020-01-01')`).run();
  MIGRATIONS.filter((m) => m.version >= 302).forEach(apply);
  assert.equal(moveRoutinesOn(old, day()), 0);
  assert.deepEqual(old.prepare('SELECT is_routine, due_date FROM tasks').get(), { is_routine: 0, due_date: '2020-01-01' });
  old.close();
});

test('Today on the overview names a waiting routine and does not call it overdue', async () => {
  const { buildTodayProgram } = await import('../public/pages/dashboard/today/program.ts');
  const { renderUrgentTasks } = await import('../public/pages/dashboard/tiles/tasks.ts');
  /** @type {any[]} */
  const tasks = [{ id: 1, title: 'Waiting', status: 'open', priority: 'none', due_date: day(-2), is_routine: 1 }];
  const rows = buildTodayProgram({ urgentTasks: tasks }).rows.filter((entry) => entry.kind === 'task');
  assert.deepEqual(rows.map((entry) => [entry.title, entry.overdue]), [['Waiting', false]]);
  assert.ok(rows[0].timeLabel);
  assert.doesNotThrow(() => renderUrgentTasks(tasks, 1));
});

test('the calendar shows the recurring task and not the routine', () => {
  /** @type {any[]} */
  const tasks = [
    { id: 1, status: 'open', due_date: day(), is_routine: 0 },
    { id: 2, status: 'open', due_date: day(), is_routine: 1 },
  ];
  assert.deepEqual(filterTasksForCalendar(tasks).map((/** @type {any} */ task) => task.id), [1]);
});

describe('moving on, saving and reminders', () => {
  const remindersOf = (/** @type {number} */ id, /** @type {number} */ user = ALICE) => db.prepare(
    "SELECT * FROM reminders WHERE entity_type = 'task' AND entity_id = ? AND created_by = ?").all(id, user);
  const remind = (/** @type {number} */ id, /** @type {string} */ at, /** @type {number} */ user = ALICE) => db.prepare(
    "INSERT INTO reminders (entity_type, entity_id, remind_at, created_by) VALUES ('task', ?, ?, ?)").run(id, at, user);

  beforeEach(() => {
    db.prepare('DELETE FROM reminders').run();
    db.prepare('DELETE FROM tasks').run();
    gated = false;
  });
  after(() => { gated = false; db.prepare('DELETE FROM push_subscriptions').run(); });

  /**
   * The scheduler: one run a minute, and a request through the gate ten seconds before each.
   * @param {string} from @param {string} to @returns {Promise<string[]>} the minutes something rang at
   */
  async function minutes(from, to) {
    db.prepare("INSERT OR IGNORE INTO push_subscriptions (user_id, endpoint, p256dh, auth) VALUES (?, 'https://push.example/minutes', 'k', 'a')").run(ALICE);
    /** @type {string[]} */
    const rang = [];
    for (let at = Date.parse(from); at <= Date.parse(to); at += 60_000) {
      const now = new Date(at);
      const request = new Date(at - 10_000);
      moveRoutinesOn(db, todayKey(db, request), request);
      const pushService = /** @type {any} */ ({ sendPushToUser: async () => { rang.push(now.toISOString().slice(0, 16)); return 1; } });
      await processDueNotifications(db, { pushService, now });
    }
    return rang;
  }

  test('"at the due time" without a time rings once every night, though the turn passes a second later', async () => {
    const id = await routine('Lock the door', 'FREQ=DAILY');
    remind(id, `${day()}T23:59:59`);
    const rang = await minutes(`${day()}T12:00:30Z`, `${day(3)}T12:00:30Z`);
    assert.deepEqual(rang, [1, 2, 3].map((n) => `${day(n)}T00:00`));
    assert.equal(row(id).due_date, day(3), 'and the turn moved on each time');
  });

  test('without a push target the turn moves on in the next minute, without any run after five', async () => {
    const id = await routine('Quiet', 'FREQ=DAILY');
    remind(id, `${day()}T23:59:59`);
    const at = (/** @type {string} */ time) => new Date(`${day(1)}T${time}Z`);
    moveRoutinesOn(db, day(1), at('00:00:20'));
    assert.equal(row(id).due_date, day(), 'the reminder has not gone out yet');
    db.prepare('DELETE FROM push_subscriptions').run();
    await processDueNotifications(db, { pushService: /** @type {any} */ ({ sendPushToUser: async () => 0 }), now: at('00:00:30') });
    moveRoutinesOn(db, day(1), at('00:01:20'));
    assert.equal(row(id).due_date, day(1));
    // Nobody notes anything as sent now: the limit lets the turn go.
    moveRoutinesOn(db, day(2), new Date(`${day(2)}T00:04:00Z`));
    assert.equal(row(id).due_date, day(1));
    moveRoutinesOn(db, day(2), new Date(`${day(2)}T00:05:00Z`));
    assert.equal(row(id).due_date, day(2));
  });

  test('a lead as long as the interval never rings at midnight, a shorter one rings on its next turn', async () => {
    const daily = await routine('Daily, a day ahead', 'FREQ=DAILY');
    remind(daily, `${day(-1)}T18:00:00`);
    db.prepare('UPDATE reminders SET pushed_at = ?, dismissed = 1').run(`${day(-1)}T18:00:30Z`);
    assert.deepEqual(await minutes(`${day()}T23:50:30Z`, `${day(2)}T19:00:30Z`), []);
    assert.deepEqual([row(daily).due_date, remindersOf(daily)[0].remind_at, remindersOf(daily)[0].dismissed],
      [day(2), `${day(1)}T18:00:00`, 1], 'it moves along silently');

    db.prepare('DELETE FROM tasks').run();
    db.prepare('DELETE FROM reminders').run();
    const every = await routine('Every other day, a day ahead', 'FREQ=DAILY;INTERVAL=2');
    remind(every, `${day(-1)}T18:00:00`);
    db.prepare('UPDATE reminders SET pushed_at = ?').run(`${day(-1)}T18:00:30Z`);
    assert.deepEqual(await minutes(`${day()}T23:50:30Z`, `${day(2)}T19:00:30Z`), [`${day(1)}T18:00`]);
  });

  test('a dialog left open overnight: PUT, a request, POST - nobody\'s reminder moves twice', async () => {
    const id = await routine('Feed the fish', 'FREQ=DAILY', 0, { start_date: day(-1) });
    remind(id, `${day()}T17:00:00`, BEN);
    gated = true;
    const saved = await call('PUT', `/tasks/${id}`, { title: 'Feed the fishes', due_date: day(-1), start_date: day(-2) });
    assert.deepEqual([saved.data.due_date, saved.data.start_date], [day(), day(-1)], 'stored and answered as the turn it stands on');
    await call('GET', '/tasks');
    assert.equal(remindersOf(id, BEN)[0].remind_at, `${day()}T17:00:00`);
    const set = await call('POST', '/reminders', { entity_type: 'task', entity_id: id, remind_at: `${saved.data.due_date}T17:45:00` });
    assert.equal(set.status, 201);
    await call('GET', '/tasks');
    assert.deepEqual([row(id).due_date, remindersOf(id)[0].remind_at], [day(), `${day()}T17:45:00`]);
  });

  test('a locked routine takes a save from a dialog left open overnight', async () => {
    const id = await routine('Homework', 'FREQ=DAILY', 0, { locked: 1, start_date: day(), assigned_to: [BEN] });
    const saved = await call('PUT', `/tasks/${id}`, { status: 'in_progress', due_date: day(-1), start_date: day(-1) }, BEN);
    assert.equal(saved.status, 200, 'the same turn is no other definition');
  });

  test('a routine created with a passed date starts on its current turn', async () => {
    gated = true;
    const made = await call('POST', '/tasks', {
      title: 'Bins', is_recurring: 1, recurrence_rule: 'FREQ=WEEKLY', is_routine: 1, due_date: day(-10), start_date: day(-11),
    });
    assert.deepEqual([made.data.due_date, made.data.start_date], [day(4), day(3)]);
    await call('POST', '/reminders', { entity_type: 'task', entity_id: made.data.id, remind_at: `${made.data.due_date}T08:00:00` });
    await call('GET', '/tasks');
    assert.deepEqual([row(made.data.id).due_date, remindersOf(made.data.id)[0].remind_at], [day(4), `${day(4)}T08:00:00`]);
  });

  test('an overdue task made a routine answers with today, and its reminders and steps came along', async () => {
    const made = await call('POST', '/tasks', { title: 'Plants', is_recurring: 1, recurrence_rule: 'FREQ=DAILY', due_date: day(-3) });
    const step = await call('POST', '/tasks', { title: 'Balcony', parent_task_id: made.data.id, due_date: day(-3) });
    remind(made.data.id, `${day(-3)}T23:59:59`, BEN);
    const saved = await call('PUT', `/tasks/${made.data.id}`, { is_routine: 1 });
    assert.equal(saved.data.due_date, day());
    assert.equal(remindersOf(made.data.id, BEN)[0].remind_at, `${day()}T23:59:59`);
    assert.equal(row(step.data.id).due_date, day());
  });

  test('a done turn is history: saving it keeps the day', async () => {
    const id = await routine('Was done', 'FREQ=DAILY');
    db.prepare("UPDATE tasks SET status = 'done', due_date = ? WHERE id = ?").run(day(-4), id);
    const saved = await call('PUT', `/tasks/${id}`, { due_date: day(-5) });
    assert.equal(saved.data.due_date, day(-5));
  });

  test('the gate asks the database nothing while a restore runs', () => {
    let asked = 0;
    let passed = 0;
    const ask = () => { asked += 1; return db; };
    routineGate(ask, () => true)(null, null, () => { passed += 1; });
    assert.deepEqual([asked, passed], [0, 1]);
    routineGate(ask, () => false)(null, null, () => { passed += 1; });
    assert.deepEqual([asked, passed], [1, 2]);
  });

  test('a private turn stays out of the "last done" of a visible one', async () => {
    const id = await routine('Diary', 'FREQ=DAILY', 0, { visibility: 'private' });
    await call('PATCH', `/tasks/${id}/status`, { status: 'done' });
    const next = db.prepare('SELECT id FROM tasks WHERE recurrence_origin_id = ?').get(id).id;
    assert.equal((await call('PUT', `/tasks/${next}`, { visibility: 'all' })).status, 200);
    assert.equal((await call('GET', `/tasks/${next}`)).data.last_completion.person_name, 'Alice');
    assert.equal((await call('GET', `/tasks/${next}`, undefined, BEN)).data.last_completion, null);
    const listed = (await call('GET', '/tasks', undefined, BEN)).data.find((/** @type {any} */ task) => task.id === next);
    assert.equal(listed.last_completion, null);
  });

  test('the dialog offers only leads a routine can ring with', async () => {
    const { limitReminderLeads } = await import('../public/pages/tasks/dialogs/reminder.ts');
    /** @param {string | null} rule */
    const offered = (rule, chosen = 'offset_15m') => {
      const options = ['offset_15m', 'offset_1d', 'offset_2d', 'offset_1w', 'offset_2w'].map((value) => ({ value, hidden: false, disabled: false }));
      const select = { value: chosen, querySelector: (/** @type {string} */ s) => options.find((o) => s === `option[value="${o.value}"]`) };
      limitReminderLeads(/** @type {any} */ ({ querySelector: () => select }), rule);
      return options.filter((o) => !o.hidden && !o.disabled).map((o) => o.value.slice(7)).join(' ');
    };
    assert.equal(offered('FREQ=DAILY'), '15m');
    assert.equal(offered('FREQ=DAILY', 'offset_1d'), '15m 1d', 'a chosen one stays');
    assert.equal(offered('FREQ=DAILY;INTERVAL=2'), '15m 1d');
    assert.equal(offered('FREQ=WEEKLY'), '15m 1d 2d');
    assert.equal(offered('FREQ=WEEKLY;BYDAY=MO,TU'), '15m 1d 2d', 'Monday can still ring on Sunday');
    assert.equal(offered('FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR,SA,SU'), '15m');
    // The longest gap between two chosen days counts, also across the weekend (#3813).
    assert.equal(offered('FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR,SA'), '15m 1d', 'Saturday to Monday is two days');
    assert.equal(offered('FREQ=DAILY;BYDAY=MO,TU,WE,TH,FR'), '15m 1d 2d', 'Friday to Monday is three');
    assert.equal(offered('FREQ=WEEKLY;BYDAY=SU,WE'), '15m 1d 2d');
    assert.equal(offered('FREQ=WEEKLY;BYDAY=TH'), '15m 1d 2d', 'one day: a week');
    for (const rule of [null, 'FREQ=MONTHLY', 'FREQ=WEEKLY;INTERVAL=2']) assert.equal(offered(rule), '15m 1d 2d 1w 2w');
  });
});

test('the MCP list says which task is a routine', async () => {
  const { callTool } = await import('../server/mcp/tools.js');
  const id = await routine('Descale for MCP', 'FREQ=MONTHLY', 40);
  const plain = await call('POST', '/tasks', { title: 'Taxes for MCP', due_date: day(-40) });
  const listed = /** @type {any} */ (await callTool(/** @type {any} */ ({ db, actor: { kind: 'token', userId: ALICE, role: 'admin' } }), 'list_tasks', {}));
  const rows = Array.isArray(listed) ? listed : JSON.parse(listed.content[0].text);
  const of = (/** @type {number} */ taskId) => rows.find((/** @type {any} */ task) => task.id === taskId).is_routine;
  assert.deepEqual([of(id), of(plain.data.id)], [true, false]);
});

// The gate runs before every API request: it may read the routines, not the task history.
test('the gate reads through the routine index, in the order of the ids', () => {
  const sql = /** @type {string[]} */ ([]);
  const prepare = db.prepare;
  db.prepare = (/** @type {string} */ text) => { sql.push(text); return prepare.call(db, text); };
  try { moveRoutinesOn(db, day()); } finally { db.prepare = prepare; }
  const behind = sql.find((text) => text.includes('is_routine = 1'));
  const plan = db.prepare(`EXPLAIN QUERY PLAN ${behind}`).all(day(), null, null).map((/** @type {any} */ step) => step.detail);
  assert.match(plan[0], /USING INDEX idx_tasks_routine_due \(due_date<\?\)/);
  assert.match(String(behind), /ORDER BY/);
});

describe('interval-less routines (#4156)', () => {
  test('converting an ordinary task without repetition keeps or omits its one-off due date', async () => {
    const noDate = await call('POST', '/tasks', { title: 'Clean oven' });
    const made1 = await call('PUT', `/tasks/${noDate.data.id}`, { is_routine: 1 });
    assert.equal(made1.status, 200);
    assert.deepEqual([made1.data.is_routine, made1.data.is_recurring, made1.data.due_date], [1, 0, null]);

    const withDate = await call('POST', '/tasks', { title: 'Descale kettle', due_date: day(-3), start_date: day(-4), due_time: '09:30' });
    const made2 = await call('PUT', `/tasks/${withDate.data.id}`, { is_routine: 1 });
    assert.equal(made2.status, 200);
    assert.deepEqual([made2.data.is_routine, made2.data.is_recurring, made2.data.due_date, made2.data.due_time], [1, 0, day(-3), '09:30']);
    assert.equal(moveRoutinesOn(db, day()), 0, 'a one-off due date in the past never moves on');
  });

  test('ticking off records completion, clears any one-off due date, keeps the routine active, and undoes cleanly', async () => {
    const made = await call('POST', '/tasks', {
      title: 'Descale coffee machine',
      is_routine: 1,
      due_date: day(2),
      start_date: day(1),
      due_time: '14:00',
      assigned_to: [ALICE, BEN],
      points: 3,
      locked: 1,
    });
    assert.equal(made.status, 201);
    const id = made.data.id;
    const sub = await call('POST', '/tasks', { title: 'Run rinse cycle', parent_task_id: id, due_date: day(2), start_date: day(1) });
    db.prepare("UPDATE tasks SET status = 'done' WHERE id = ?").run(sub.data.id);
    db.prepare("INSERT INTO reminders (entity_type, entity_id, remind_at, created_by) VALUES ('task', ?, ?, ?)").run(id, `${day(2)}T13:00:00`, ALICE);

    const done1 = await call('PATCH', `/tasks/${id}/status`, { status: 'done', done_by_user_id: BEN });
    assert.equal(done1.status, 200);
    assert.equal(done1.data.next_due_date, null, 'no next due date generated');

    const follow1 = db.prepare('SELECT * FROM tasks WHERE recurrence_origin_id = ? AND parent_task_id IS NULL').get(id);
    assert.ok(follow1, 'active routine follow-up created');
    assert.deepEqual(
      [follow1.is_routine, follow1.is_recurring, follow1.recurrence_rule, follow1.due_date, follow1.start_date, follow1.due_time, follow1.locked, follow1.points],
      [1, 0, null, null, null, null, 1, 3],
    );
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM reminders WHERE entity_type = 'task' AND entity_id = ?").get(follow1.id).n, 0, 'one-off reminder is not carried');
    const sub1 = db.prepare('SELECT status, due_date, start_date FROM tasks WHERE parent_task_id = ?').get(follow1.id);
    assert.deepEqual([sub1.status, sub1.due_date, sub1.start_date], ['open', null, null]);

    const seen1 = await call('GET', `/tasks/${follow1.id}`);
    assert.equal(seen1.data.last_completion.person_name, 'Ben');
    const listed1 = (await call('GET', '/tasks')).data.find((/** @type {any} */ task) => task.id === follow1.id);
    assert.equal(listed1.last_completion.person_name, 'Ben');

    // Undo restores the original row with its one-off due date and time.
    const undo = await call('PATCH', `/tasks/${id}/status`, { status: 'open' });
    assert.equal(undo.status, 200);
    assert.equal(row(follow1.id), undefined, 'untouched follow-up discarded');
    assert.equal(row(id).due_date, day(2));
    assert.equal(row(id).due_time, '14:00');

    // Tick off twice in a row -> both completions recorded, second becomes last_completion.
    await call('PATCH', `/tasks/${id}/status`, { status: 'done', done_by_user_id: BEN });
    const next1 = db.prepare('SELECT * FROM tasks WHERE recurrence_origin_id = ? AND parent_task_id IS NULL').get(id);
    assert.equal(next1.due_date, null);
    const done2 = await call('PATCH', `/tasks/${next1.id}/status`, { status: 'done', done_by_user_id: ALICE });
    assert.equal(done2.data.next_due_date, null);
    const next2 = db.prepare('SELECT * FROM tasks WHERE recurrence_origin_id = ? AND parent_task_id IS NULL').get(next1.id);
    assert.ok(next2);
    const seen2 = await call('GET', `/tasks/${next2.id}`);
    assert.equal(seen2.data.last_completion.person_name, 'Alice');
    const history = (await call('GET', `/tasks/${next2.id}/completions`)).data;
    assert.equal(history.length, 2, 'both completions appear in series history');

    // A non-owner cannot turn off a locked interval-less routine.
    const toggled = await call('PUT', `/tasks/${next2.id}`, { is_routine: 0 }, BEN);
    assert.equal(toggled.status, 403);
  });

  test('private interval-less routine stays private and hides private completion', async () => {
    const made = await call('POST', '/tasks', { title: 'Personal deep clean', is_routine: 1, visibility: 'private' });
    await call('PATCH', `/tasks/${made.data.id}/status`, { status: 'done' });
    const next = db.prepare('SELECT id FROM tasks WHERE recurrence_origin_id = ? AND parent_task_id IS NULL').get(made.data.id);
    assert.equal((await call('GET', `/tasks/${next.id}`, undefined, BEN)).status, 404);
    assert.equal((await call('PUT', `/tasks/${next.id}`, { visibility: 'all' })).status, 200);
    assert.equal((await call('GET', `/tasks/${next.id}`, undefined, BEN)).data.last_completion, null);
    assert.equal((await call('GET', `/tasks/${next.id}`)).data.last_completion.person_name, 'Alice');
  });

  test('undo keeps an interval-less follow-up if someone added a new due date to it', async () => {
    const made = await call('POST', '/tasks', { title: 'Wash windows', is_routine: 1 });
    await call('PATCH', `/tasks/${made.data.id}/status`, { status: 'done' });
    const next = db.prepare('SELECT id FROM tasks WHERE recurrence_origin_id = ? AND parent_task_id IS NULL').get(made.data.id);
    await call('PUT', `/tasks/${next.id}`, { due_date: day(5) });
    await call('PATCH', `/tasks/${made.data.id}/status`, { status: 'open' });
    assert.ok(row(next.id), 'edited follow-up is preserved');
  });

  test('routines view places interval-less routines in As needed unless they have a due date, and sorts by last done', async () => {
    const { state } = await import('../public/pages/tasks/state.ts');
    const { routineGroups } = await import('../public/pages/tasks/views/routines.ts');
    /** @type {any[]} */
    const sample = [
      { id: 1, title: 'Daily due', status: 'open', is_routine: 1, due_date: day(), recurrence_rule: 'FREQ=DAILY', last_completion: { completed_at: '2026-12-20T10:00:00Z', person_name: 'Alice' } },
      { id: 2, title: 'Future due', status: 'open', is_routine: 1, due_date: day(3), recurrence_rule: 'FREQ=WEEKLY', last_completion: { completed_at: '2026-12-25T10:00:00Z', person_name: 'Ben' } },
      { id: 3, title: 'One-off waiting', status: 'open', is_routine: 1, due_date: day(-1), recurrence_rule: null, last_completion: { completed_at: '2026-11-01T10:00:00Z', person_name: 'Alice' } },
      { id: 4, title: 'One-off later', status: 'open', is_routine: 1, due_date: day(2), recurrence_rule: null, last_completion: null },
      { id: 5, title: 'Manual older', status: 'open', is_routine: 1, due_date: null, recurrence_rule: null, last_completion: { completed_at: '2026-10-01T10:00:00Z', person_name: 'Ben' } },
      { id: 6, title: 'Manual never', status: 'open', is_routine: 1, due_date: null, recurrence_rule: null, last_completion: null },
    ];
    state.routineSort = 'due';
    const byDue = routineGroups(sample);
    assert.deepEqual(
      byDue.map((g) => [g.id, g.tasks.map((t) => t.id)]),
      [
        ['routines-now', [3, 1]],
        ['routines-later', [4, 2]],
        ['routines-manual', [6, 5]],
      ],
    );
    state.routineSort = 'last_done';
    const byLastDone = routineGroups(sample);
    assert.deepEqual(
      byLastDone.map((g) => [g.id, g.tasks.map((t) => t.id)]),
      [['routines-last-done', [6, 4, 5, 3, 1, 2]]],
    );
    state.routineSort = 'due';
  });
});
