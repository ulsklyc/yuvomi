/**
 * Module: default reminder for tasks with a due date (#1036)
 * Purpose: a household default with a personal override, applied through the
 *          existing `reminders` rows. Held here: the time it rings at (household
 *          zone, DST, tasks without a time), that a reminder set or removed by
 *          hand wins, what happens when the task changes, and who gets one.
 *
 * Network-free: in-memory SQLite over the full migration chain, the push service
 * is a stub, the real routers listen on a loopback port. Dates are relative to
 * today because the routes read the real clock.
 * Run: npm run test:task-default-reminders
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
// @ts-ignore -- express ships no types here
import express from 'express';
// @ts-ignore -- the cipher fork ships no types
import Database from 'better-sqlite3-multiple-ciphers';

process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret';
process.env.DB_PATH = ':memory:';

const { MIGRATIONS, _setTestDatabase } = await import('../server/db.js');
const reminders = (await import('../server/routes/reminders.js')).default;
const tasks = (await import('../server/routes/tasks/index.ts')).default;
const preferences = (await import('../server/routes/preferences.js')).default;
const { defaultRemindAt, syncTaskDefaultReminders } = await import('../server/services/task-default-reminders.ts');
const { processDueNotifications } = await import('../server/services/notifications.js');
const { createNotificationChannelStore } = await import('../server/services/notification-channels.js');
const { moveRoutinesOn } = await import('../server/services/routines.ts');
const { resolvePermissions, buildSessionModuleAccess } = await import('../server/authorize/index.ts');

const DAY = 86400000;
const { todayKey } = await import('../server/utils/timezone.js');
/** @param {number} offset */
const dayKey = (offset) => todayKey(db, new Date(Date.now() + offset * DAY));
const HOUR_LEAD = 60;
const DAY_LEAD = 1440;
const WEEK_LEAD = 10080;

/** @type {any} */
let db = null;
let currentUid = 0;
let userSeq = 0;

function freshDb() {
  db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version INTEGER PRIMARY KEY, description TEXT NOT NULL,
    applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')))`);
  for (const m of MIGRATIONS) {
    if (typeof m.up === 'function') m.up(db); else db.exec(m.up);
    if (typeof m.afterUp === 'function') m.afterUp(db);
    db.prepare('INSERT INTO schema_migrations (version, description) VALUES (?, ?)').run(m.version, m.description);
  }
  _setTestDatabase(db);
  config('household_timezone', 'UTC');
  config('disabled_modules', '[]');
  return db;
}

/** @param {string} key @param {unknown} value */
function config(key, value) {
  db.prepare(`INSERT INTO sync_config (key, value) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(key, String(value));
}

function user({ role = 'member', familyRole = 'other' } = {}) {
  userSeq += 1;
  const id = Number(db.prepare(
    `INSERT INTO users (username, display_name, password_hash, role, family_role) VALUES (?, ?, '$2b$12$x', ?, ?)`,
  ).run(`tdr-u${userSeq}`, `User ${userSeq}`, role, familyRole).lastInsertRowid);
  db.prepare('INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth) VALUES (?, ?, ?, ?)')
    .run(id, `https://push.test/${id}`, 'p', 'a');
  return id;
}

const app = express();
app.use(express.json());
app.use((/** @type {any} */ req, /** @type {unknown} */ _res, /** @type {() => void} */ next) => {
  const row = db.prepare('SELECT id, role, family_role FROM users WHERE id = ?').get(currentUid);
  req.authUserId = currentUid;
  req.authRole = row.role;
  req.session = { userId: currentUid, role: row.role };
  req.authScopes = null;
  req.sessionModuleAccess = buildSessionModuleAccess(resolvePermissions(db, row));
  next();
});
app.use('/api/v1/reminders', reminders);
app.use('/api/v1/tasks', tasks);
app.use('/api/v1/preferences', preferences);
const server = http.createServer((req, res) => {
  res.setHeader('Connection', 'close');
  app(req, res);
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)));
const base = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}/api/v1`;
test.after(() => server.close());

/** @param {number} userId @param {string} method @param {string} path @param {unknown} [body] */
async function call(userId, method, path, body) {
  currentUid = userId;
  const res = await fetch(`${base}${path}`, {
    method,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

/** @param {number} userId @param {string} method @param {string} path @param {unknown} [body] */
async function ok(userId, method, path, body) {
  const res = await call(userId, method, path, body);
  assert.ok(res.status < 300, `${method} ${path}: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body?.data;
}

/** @param {number} admin @param {number|string|null} lead */
const household = (admin, lead) => ok(admin, 'PUT', '/preferences', { tasks_reminder_offset_default: lead });
/** @param {number} me @param {number|string|null} lead */
const personal = (me, lead) => ok(me, 'PUT', '/preferences', { tasks_reminder_offset: lead });
/** @param {number} me @param {Record<string, unknown>} [over] */
const task = (me, over = {}) => ok(me, 'POST', '/tasks', { title: 'Bins', due_date: dayKey(10), ...over });
/** @param {number} me @param {number} id */
const get = (me, id) => ok(me, 'GET', `/reminders?entity_type=task&entity_id=${id}`);
/** @param {number} me @param {number} id */
const mine = async (me, id) => (await get(me, id))?.remind_at ?? null;
/** @param {number} taskId @returns {any[]} */
const rows = (taskId) => db.prepare(
  "SELECT * FROM reminders WHERE entity_type = 'task' AND entity_id = ? ORDER BY created_by, id",
).all(taskId);
/** @param {Date} [now] */
const sync = (now) => syncTaskDefaultReminders(db, now);

/** @param {Date} now */
async function deliver(now) {
  /** @type {{ userId: number | string, body: unknown }[]} */
  const push = [];
  await processDueNotifications(db, /** @type {any} */ ({
    channelStore: createNotificationChannelStore({ db }),
    pushService: { sendPushToUser: async (/** @type {unknown} */ _db, /** @type {number} */ userId, /** @type {any} */ payload) => { push.push({ userId, body: payload.body }); return 1; } },
    providers: { ntfy: { id: 'ntfy', send: async (/** @type {any} */ { payload }) => { push.push({ userId: 'household', body: payload.body }); return { ok: true, status: 200 }; } } },
    now,
  }));
  return push;
}

function setup() {
  freshDb();
  const admin = user({ role: 'admin' });
  const anna = user();
  const ben = user();
  return { admin, anna, ben };
}

// ------------------------------------------------------------------ the time

test('time: a lead of whole days keeps the wall time across both DST changes', () => {
  // Berlin goes to summer time on 2027-03-28 and back on 2027-10-31.
  assert.equal(defaultRemindAt('2027-03-28', '18:00', DAY_LEAD, 'Europe/Berlin')?.remindAt, '2027-03-27T17:00:00');
  assert.equal(defaultRemindAt('2027-03-29', '18:00', DAY_LEAD, 'Europe/Berlin')?.remindAt, '2027-03-28T16:00:00');
  assert.equal(defaultRemindAt('2027-11-01', '18:00', WEEK_LEAD, 'Europe/Berlin')?.remindAt, '2027-10-25T16:00:00');
});

test('time: a lead under a day counts back from the moment the task is due', () => {
  assert.equal(defaultRemindAt('2027-07-01', '18:00', HOUR_LEAD, 'Europe/Berlin')?.remindAt, '2027-07-01T15:00:00');
  assert.equal(defaultRemindAt('2027-07-01', '18:00', 0, 'Europe/Berlin')?.remindAt, '2027-07-01T16:00:00');
  assert.equal(defaultRemindAt('2027-07-01', '00:10', 15, 'UTC')?.remindAt, '2027-06-30T23:55:00');
});

test('time: a task without a time rings at 09:00 household time, whole days before', () => {
  assert.equal(defaultRemindAt('2027-07-01', null, DAY_LEAD, 'Europe/Berlin')?.remindAt, '2027-06-30T07:00:00');
  for (const lead of [0, 15, HOUR_LEAD]) {
    assert.equal(defaultRemindAt('2027-07-01', null, lead, 'America/New_York')?.remindAt, '2027-07-01T13:00:00');
  }
});

test('time: a date that is none yields nothing', () => {
  assert.equal(defaultRemindAt('2027-99-99', null, DAY_LEAD, 'UTC'), null);
});

// ------------------------------------------------------------------ settings

test('setting: off by default, and nothing is written', async () => {
  const { anna } = setup();
  const { id } = await task(anna);
  assert.equal(await mine(anna, id), null);
  await deliver(new Date(Date.now() + 30 * DAY));
  assert.deepEqual(rows(id), []);
});

test('setting: household default, personal override, "off", and following again', async () => {
  const { admin, anna, ben } = setup();
  await household(admin, DAY_LEAD);
  const { id } = await task(anna, { assigned_to: [anna, ben], due_time: '12:00' });
  await personal(ben, WEEK_LEAD);
  assert.equal(await mine(anna, id), `${dayKey(9)}T12:00:00`);
  assert.equal(await mine(ben, id), `${dayKey(3)}T12:00:00`);

  await personal(ben, 'off');
  assert.equal(await mine(ben, id), null);
  await personal(ben, null);
  assert.equal(await mine(ben, id), `${dayKey(9)}T12:00:00`);
  await household(admin, HOUR_LEAD);
  assert.equal(await mine(ben, id), `${dayKey(10)}T11:00:00`, 'follows the household, not a copy');
});

test('setting: a member cannot set the household default, and only known leads are taken', async () => {
  const { admin, anna } = setup();
  assert.equal((await call(anna, 'PUT', '/preferences', { tasks_reminder_offset_default: DAY_LEAD })).status, 403);
  assert.equal((await call(admin, 'PUT', '/preferences', { tasks_reminder_offset_default: 7 })).status, 400);
  assert.equal((await call(anna, 'PUT', '/preferences', { tasks_reminder_offset: 'never' })).status, 400);
  const prefs = await ok(anna, 'GET', '/preferences');
  assert.equal(prefs.tasks_reminder_offset, null);
  assert.equal(prefs.tasks_reminder_offset_default, null);
});

// ------------------------------------------------------------------ delivery

test('delivery: the default goes out once, through the existing path', async () => {
  const { anna } = setup();
  await personal(anna, DAY_LEAD);
  const { id } = await task(anna);
  const due = new Date(`${dayKey(9)}T09:00:30Z`);
  assert.deepEqual(await deliver(new Date(due.getTime() - 60000)), []);
  assert.deepEqual(await deliver(due), [{ userId: anna, body: 'Bins' }]);
  assert.deepEqual(await deliver(new Date(due.getTime() + 60000)), []);
  assert.equal(rows(id).length, 1);
});

test('delivery: switching it on brings no burst for times already past', async () => {
  const { anna } = setup();
  const past = await task(anna, { due_date: dayKey(-3) });
  const tomorrow = await task(anna, { due_date: dayKey(1) });
  const later = await task(anna, { due_date: dayKey(20) });
  await personal(anna, WEEK_LEAD);
  assert.deepEqual(await deliver(new Date()), []);
  assert.deepEqual([past, tomorrow, later].map((t) => rows(t.id).length), [0, 0, 1]);
});

test('delivery: two assignees with the same default are one message in the household channel', async () => {
  const { admin, anna, ben } = setup();
  createNotificationChannelStore({ db }).createChannel({
    provider: 'ntfy', name: 'family', enabled: true,
    config: { baseUrl: 'https://ntfy.test', topic: 'family' }, secrets: {},
  });
  await household(admin, DAY_LEAD);
  await task(anna, { assigned_to: [anna, ben] });
  const sent = await deliver(new Date(`${dayKey(9)}T09:00:30Z`));
  assert.equal(sent.filter((s) => s.userId === 'household').length, 1);
});

// ------------------------------------------------------------------ by hand

test('hand: an own reminder wins and is not doubled', async () => {
  const { anna } = setup();
  const { id } = await task(anna);
  await ok(anna, 'POST', '/reminders', { entity_type: 'task', entity_id: id, remind_at: `${dayKey(5)}T08:00:00` });
  await personal(anna, DAY_LEAD);
  sync();
  assert.deepEqual(rows(id).map((/** @type {any} */ r) => r.remind_at), [`${dayKey(5)}T08:00:00`]);
});

test('hand: setting one over the default replaces it for good', async () => {
  const { anna } = setup();
  await personal(anna, DAY_LEAD);
  const { id } = await task(anna);
  await get(anna, id);
  await ok(anna, 'POST', '/reminders', { entity_type: 'task', entity_id: id, remind_at: `${dayKey(5)}T08:00:00` });
  await personal(anna, WEEK_LEAD);
  assert.equal(await mine(anna, id), `${dayKey(5)}T08:00:00`);
  await personal(anna, 'off');
  assert.equal(await mine(anna, id), `${dayKey(5)}T08:00:00`);
});

test('hand: writing the default\'s own time by hand makes it one\'s own', async () => {
  const { anna } = setup();
  await personal(anna, DAY_LEAD);
  const { id } = await task(anna);
  const at = await mine(anna, id);
  await ok(anna, 'PUT', `/reminders?entity_type=task&entity_id=${id}`, { remind_ats: [at] });
  await ok(anna, 'PUT', `/tasks/${id}`, { due_date: dayKey(12) });
  await personal(anna, 'off');
  assert.equal(await mine(anna, id), at);
});

for (const [name, remove] of /** @type {[string, (me: number, id: number) => Promise<unknown>][]} */ ([
  ['DELETE by entity', (/** @type {number} */ me, /** @type {number} */ id) => ok(me, 'DELETE', `/reminders?entity_type=task&entity_id=${id}`)],
  ['DELETE by id', async (/** @type {number} */ me, /** @type {number} */ id) => ok(me, 'DELETE', `/reminders/${(await get(me, id)).id}`)],
  ['PUT with an empty set', (/** @type {number} */ me, /** @type {number} */ id) => ok(me, 'PUT', `/reminders?entity_type=task&entity_id=${id}`, { remind_ats: [] })],
])) {
  test(`hand: a removed default reminder never comes back (${name})`, async () => {
    const { anna, ben } = setup();
    await personal(anna, DAY_LEAD);
    await personal(ben, DAY_LEAD);
    const { id } = await task(anna, { assigned_to: [anna, ben] });
    await get(anna, id);
    await remove(anna, id);
    assert.equal(await mine(anna, id), null);
    await ok(anna, 'PUT', `/tasks/${id}`, { due_date: dayKey(12) });
    await personal(anna, WEEK_LEAD);
    await personal(anna, 'off');
    await personal(anna, DAY_LEAD);
    assert.equal(await mine(anna, id), null);
    assert.equal(await mine(ben, id), `${dayKey(11)}T09:00:00`, 'only for the person who removed it');
  });
}

test('hand: a DELETE where nothing was there does not opt the task out', async () => {
  const { anna } = setup();
  const { id } = await task(anna);
  await ok(anna, 'DELETE', `/reminders?entity_type=task&entity_id=${id}`);
  await personal(anna, DAY_LEAD);
  assert.equal(await mine(anna, id), `${dayKey(9)}T09:00:00`);
});

// ------------------------------------------------------------------ the task changes

test('task: the reminder follows the due date and time, and rings again for a new date', async () => {
  const { anna } = setup();
  await personal(anna, DAY_LEAD);
  const { id } = await task(anna, { due_date: dayKey(3) });
  assert.equal(await mine(anna, id), `${dayKey(2)}T09:00:00`);
  await deliver(new Date(`${dayKey(2)}T09:00:30Z`));
  assert.ok(rows(id)[0].pushed_at);
  await ok(anna, 'PUT', `/tasks/${id}`, { due_date: dayKey(8), due_time: '17:30' });
  assert.equal(await mine(anna, id), `${dayKey(7)}T17:30:00`);
  assert.equal(rows(id)[0].pushed_at, null);
  assert.equal((await deliver(new Date(`${dayKey(7)}T17:30:30Z`))).length, 1);
});

test('task: a due date moved into the past takes the default reminder away', async () => {
  const { anna } = setup();
  await personal(anna, DAY_LEAD);
  const { id } = await task(anna);
  await get(anna, id);
  await ok(anna, 'PUT', `/tasks/${id}`, { due_date: dayKey(-2) });
  assert.equal(await mine(anna, id), null);
  assert.deepEqual(await deliver(new Date()), []);
});

test('task: a longer default whose time has passed keeps the reminder that was waiting', async () => {
  const { anna } = setup();
  await personal(anna, DAY_LEAD);
  const { id } = await task(anna, { due_date: dayKey(3) });
  await get(anna, id);
  await personal(anna, WEEK_LEAD);
  assert.equal(await mine(anna, id), `${dayKey(2)}T09:00:00`);
});

test('task: clearing the due date removes it, a new date brings the default back', async () => {
  const { anna, ben } = setup();
  await personal(anna, DAY_LEAD);
  await personal(ben, DAY_LEAD);
  const { id } = await task(anna, { assigned_to: [anna, ben] });
  sync();
  const cleared = await call(anna, 'PUT', `/tasks/${id}`, { due_date: null });
  assert.equal(cleared.body.data.reminders_removed_others, 0, 'default rows are not somebody\'s own');
  assert.deepEqual(cleared.body.data.reminders_removed_own, []);
  assert.deepEqual(rows(id), []);
  await ok(anna, 'PUT', `/tasks/${id}`, { due_date: dayKey(6) });
  assert.equal(await mine(anna, id), `${dayKey(5)}T09:00:00`);
});

test('task: a task others assign to me follows my default, and leaves with me', async () => {
  const { anna, ben } = setup();
  await personal(anna, WEEK_LEAD);
  await personal(ben, DAY_LEAD);
  const { id } = await task(anna, { assigned_to: [ben] });
  sync();
  assert.deepEqual(rows(id).map((/** @type {any} */ r) => [r.created_by, r.remind_at]), [[ben, `${dayKey(9)}T09:00:00`]]);
  await ok(anna, 'PUT', `/tasks/${id}`, { assigned_to: [anna] });
  sync();
  assert.deepEqual(rows(id).map((/** @type {any} */ r) => r.created_by), [anna]);
  await ok(anna, 'PUT', `/tasks/${id}`, { assigned_to: [] });
  sync();
  assert.deepEqual(rows(id).map((/** @type {any} */ r) => r.created_by), [anna], 'unassigned: the creator');
});

test('task: a new household time zone moves the reminder to the new 09:00', async () => {
  const { anna } = setup();
  await personal(anna, DAY_LEAD);
  const { id } = await task(anna);
  assert.equal(await mine(anna, id), `${dayKey(9)}T09:00:00`);
  config('household_timezone', 'Asia/Tokyo');
  assert.equal(await mine(anna, id), `${dayKey(9)}T00:00:00`);
});

test('task: a routine that moves on has one default reminder, for its new turn', async () => {
  const { anna } = setup();
  await personal(anna, HOUR_LEAD);
  const { id } = await task(anna, { due_date: dayKey(2), due_time: '12:00', is_recurring: true, recurrence_rule: 'FREQ=WEEKLY', is_routine: true });
  sync();
  assert.equal(rows(id).length, 1);
  const later = new Date(Date.now() + 5 * DAY);
  moveRoutinesOn(db, todayKey(db, later), later);
  sync(later);
  assert.equal(db.prepare('SELECT due_date FROM tasks WHERE id = ?').get(id).due_date, dayKey(9));
  assert.deepEqual(rows(id).map((/** @type {any} */ r) => [r.from_default, r.remind_at]), [[1, `${dayKey(9)}T11:00:00`]]);
});

test('task: done sends nothing, reopened before the time rings, deleted leaves nothing', async () => {
  const { anna } = setup();
  await personal(anna, DAY_LEAD);
  const { id } = await task(anna);
  await get(anna, id);
  await ok(anna, 'PATCH', `/tasks/${id}/status`, { status: 'done' });
  sync();
  assert.equal(rows(id).length, 1);
  await ok(anna, 'PATCH', `/tasks/${id}/status`, { status: 'open' });
  assert.equal((await deliver(new Date(`${dayKey(9)}T09:00:30Z`))).length, 1);
  await ok(anna, 'DELETE', `/tasks/${id}`);
  sync();
  assert.deepEqual(rows(id), []);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM task_reminder_optouts').get().n, 0);
});

test('task: the next round of a repeating task gets the default once, and keeps a removal', async () => {
  const { anna, ben } = setup();
  await personal(anna, DAY_LEAD);
  await personal(ben, DAY_LEAD);
  const { id } = await task(anna, { assigned_to: [anna, ben], is_recurring: true, recurrence_rule: 'FREQ=WEEKLY' });
  await get(anna, id);
  await get(ben, id);
  await ok(ben, 'DELETE', `/reminders?entity_type=task&entity_id=${id}`);
  await ok(anna, 'PATCH', `/tasks/${id}/status`, { status: 'done' });
  const next = db.prepare('SELECT id, due_date FROM tasks WHERE id > ? ORDER BY id DESC LIMIT 1').get(id);
  sync();
  assert.deepEqual(rows(next.id).map((/** @type {any} */ r) => [r.created_by, r.from_default]), [[anna, 1]]);
});

test('task: the default switched off later takes its own rows and no others', async () => {
  const { admin, anna, ben } = setup();
  await household(admin, DAY_LEAD);
  const { id } = await task(anna, { assigned_to: [anna, ben] });
  sync();
  await ok(anna, 'POST', '/reminders', { entity_type: 'task', entity_id: id, remind_at: `${dayKey(4)}T08:00:00` });
  await household(admin, null);
  sync();
  assert.deepEqual(rows(id).map((/** @type {any} */ r) => r.created_by), [anna]);
});

test('task: subtasks get no default', async () => {
  const { anna } = setup();
  await personal(anna, DAY_LEAD);
  const parent = await task(anna);
  const sub = await task(anna, { parent_task_id: parent.id });
  sync();
  assert.deepEqual(rows(sub.id), []);
});

// ------------------------------------------------------------------ who

test('privacy: an assignee who may not see the task gets nothing, and loses the row', async () => {
  const { anna, ben } = setup();
  await personal(ben, DAY_LEAD);
  const { id } = await task(anna, { assigned_to: [ben], visibility: 'private' });
  sync();
  assert.deepEqual(rows(id), []);
  await ok(anna, 'PUT', `/tasks/${id}`, { visibility: 'all' });
  sync();
  assert.equal(rows(id).length, 1);
  await ok(anna, 'PUT', `/tasks/${id}`, { visibility: 'private' });
  assert.deepEqual(await deliver(new Date(`${dayKey(9)}T09:00:30Z`)), []);
  assert.deepEqual(rows(id), []);
});

test('who: no access to tasks, or the module off, writes no row', async () => {
  const { admin, anna, ben } = setup();
  await household(admin, DAY_LEAD);
  db.prepare("INSERT INTO access_permissions (subject_type, subject_id, resource_type, resource_key, access) VALUES ('user', ?, 'module', 'tasks', 'none')").run(String(ben));
  const { id } = await task(anna, { assigned_to: [ben] });
  sync();
  assert.deepEqual(rows(id), []);
  db.prepare('DELETE FROM access_permissions').run();
  sync();
  assert.equal(rows(id).length, 1);
  config('disabled_modules', '["tasks"]');
  sync();
  assert.deepEqual(rows(id), []);
});

test('who: a split-expense guest gets none', async () => {
  const { admin, anna } = setup();
  const guest = user();
  db.prepare('INSERT INTO split_expense_guest_users (user_id, created_by) VALUES (?, ?)').run(guest, admin);
  await household(admin, DAY_LEAD);
  const { id } = await task(anna);
  db.prepare('INSERT INTO task_assignments (task_id, user_id) VALUES (?, ?)').run(id, guest);
  sync();
  assert.deepEqual(rows(id), []);
});

test('client: a default reminder is not written back when a cleared due date is undone', async () => {
  const { ownRemindAts, sentRemindAts } = await import('../public/utils/task-due.ts');
  const list = [{ remind_at: 'a', from_default: 1, pushed_at: 'x' }, { remind_at: 'b', from_default: 0, pushed_at: 'x' }];
  assert.deepEqual(ownRemindAts(list), ['b']);
  assert.deepEqual(sentRemindAts(list), ['b']);
});
