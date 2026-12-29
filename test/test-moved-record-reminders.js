/**
 * Tests: reminders follow an event or a task that is moved (#4184)
 * Focus: the real routes `PUT /calendar/:id` and `PUT /tasks/:id` move the
 *        reminders of every member by the same distance, once. The clock and
 *        the household zone are fixed: whether a moved reminder may ring again
 *        depends on "now".
 * Run: npm run test:moved-record-reminders
 */

import { test, after, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error express 5 ships no type declarations (TS7016)
import express from 'express';

process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret';
process.env.DB_PATH = ':memory:';

const db = (await import('../server/db.js')).get();
const { default: calendarRouter } = await import('../server/routes/calendar.js');
const { default: tasksRouter } = await import('../server/routes/tasks/index.ts');
const { default: remindersRouter } = await import('../server/routes/reminders.js');
const { resolveRequestModuleAccess } = await import('../server/authorize/index.ts');
const { createErrorHandler } = await import('../server/middleware/error-handler.js');

/** @param {string} name @param {string} role */
const seedUser = (name, role) => Number(db.prepare(`
  INSERT INTO users (username, display_name, password_hash, role) VALUES (?, ?, 'x', ?)
`).run(name, name, role).lastInsertRowid);
const OWNER = seedUser('owner', 'admin');
const MEMBER = seedUser('member', 'member');
const THIRD = seedUser('third', 'member');

const app = express();
app.use(express.json());
app.use((/** @type {any} */ req, /** @type {unknown} */ _res, /** @type {() => void} */ next) => {
  req.authUserId = OWNER;
  req.authRole = 'admin';
  req.authMethod = 'session';
  req.session = { userId: OWNER, role: 'admin' };
  req.sessionModuleAccess = resolveRequestModuleAccess(db, req);
  next();
});
app.use('/api/v1/calendar', calendarRouter);
app.use('/api/v1/tasks', tasksRouter);
app.use('/api/v1/reminders', remindersRouter);
app.use(createErrorHandler({ warn: () => {}, error: () => {} }));
const server = app.listen(0, '127.0.0.1');
await new Promise((resolve) => server.on('listening', resolve));
const base = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}/api/v1`;

// Thursday, 1 October 2026, 12:00 UTC. Only `Date`, the timers of fetch run on.
mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-10-01T12:00:00Z') });
after(() => { mock.timers.reset(); server.close(); });

/** @param {string} zone */
const setZone = (zone) => db.prepare("INSERT OR REPLACE INTO sync_config (key, value) VALUES ('household_timezone', ?)").run(zone);
beforeEach(() => {
  for (const table of ['reminders', 'event_assignments', 'calendar_events', 'tasks']) db.prepare(`DELETE FROM ${table}`).run();
  setZone('UTC');
});

/** @param {string} path @param {object} body @param {string} [method] @returns {Promise<any>} */
async function send(path, body, method = 'PUT') {
  const res = await fetch(`${base}${path}`, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const answer = /** @type {any} */ (await res.json());
  assert.ok(res.ok, `${method} ${path}: ${JSON.stringify(answer)}`);
  return answer.data;
}

/** @param {string} table @param {Record<string, any>} row */
function insert(table, row) {
  const keys = Object.keys(row);
  return Number(db.prepare(`INSERT INTO ${table} (${keys.join(', ')}) VALUES (${keys.map((k) => `@${k}`).join(', ')})`).run(row).lastInsertRowid);
}
/** @param {Record<string, any>} [fields] */
const seedEvent = (fields = {}) => insert('calendar_events', {
  title: 'Event', start_datetime: '2026-10-15T10:00', end_datetime: '2026-10-15T11:00',
  all_day: 0, visibility: 'all', external_source: 'local', created_by: OWNER, ...fields,
});
/** @param {Record<string, any>} [fields] */
const seedTask = (fields = {}) => insert('tasks', {
  title: 'Task', category: 'misc', status: 'open', due_date: '2026-10-15', due_time: '10:00',
  visibility: 'all', created_by: OWNER, ...fields,
});
/** @param {string} type @param {number} id @param {string} at @param {Record<string, any>} [fields] */
const remind = (type, id, at, fields = {}) => insert('reminders', {
  entity_type: type, entity_id: id, remind_at: at, created_by: MEMBER, ...fields,
});
/** @param {string} type @param {number} id */
const times = (type, id) => db.prepare('SELECT remind_at FROM reminders WHERE entity_type = ? AND entity_id = ? ORDER BY created_by, remind_at')
  .all(type, id).map((/** @type {any} */ row) => row.remind_at);
/** @param {number} id @returns {any} */
const state = (id) => ({ ...db.prepare('SELECT remind_at, pushed_at, dismissed FROM reminders WHERE id = ?').get(id) });

const LATER = { start_datetime: '2026-10-15T14:00', end_datetime: '2026-10-15T15:00' };
const NINE = '2026-10-15T09:00:00';
const ONE = '2026-10-15T13:00:00';

for (const [name, fields] of /** @type {[string, object][]} */ ([
  ['a single event', {}],
  ['a synced series', { recurrence_rule: 'FREQ=WEEKLY;COUNT=4', external_source: 'google' }],
  ['a series of the household', { recurrence_rule: 'FREQ=WEEKLY;COUNT=4' }],
])) {
  test(`${name} takes the reminders of every member along once`, async () => {
    const id = seedEvent(fields);
    remind('event', id, NINE, { created_by: OWNER });
    remind('event', id, NINE);
    await send(`/calendar/${id}`, LATER);
    assert.deepEqual(times('event', id), [ONE, ONE]);
  });
}

test('what the dialog writes after the save neither counts twice nor is undone', async () => {
  const id = seedEvent();
  for (const user of [MEMBER, THIRD]) insert('event_assignments', { event_id: id, user_id: user });
  remind('event', id, NINE, { created_by: OWNER });
  remind('event', id, NINE, { created_by: THIRD, assigned_from: OWNER });
  remind('event', id, NINE);
  await send(`/calendar/${id}`, LATER);
  assert.deepEqual(times('event', id), [ONE, ONE, ONE], 'the inherited reminder moves too');
  await send(`/reminders?entity_type=event&entity_id=${id}`, { remind_ats: [ONE] });
  assert.deepEqual(times('event', id), [ONE, ONE, ONE]);

  await send(`/calendar/${id}`, { start_datetime: '2026-10-15T16:00', end_datetime: '2026-10-15T17:00' });
  await send(`/reminders?entity_type=event&entity_id=${id}`, { remind_ats: ['2026-10-15T15:45:00'] });
  assert.deepEqual(times('event', id), ['2026-10-15T15:45:00', '2026-10-15T15:00:00', '2026-10-15T15:45:00']);
});

test('an edit that keeps the start leaves the reminders of an event alone', async () => {
  setZone('Europe/Berlin');
  const id = seedEvent({ start_datetime: '2026-10-15T08:00:00Z', end_datetime: '2026-10-15T09:00:00Z' });
  const reminder = remind('event', id, '2026-10-15T07:00:00', { dismissed: 1 });
  await send(`/calendar/${id}`, { title: 'Other' });
  await send(`/calendar/${id}`, { start_datetime: '2026-10-15T10:00', end_datetime: '2026-10-15T12:00' });
  assert.deepEqual(state(reminder), { remind_at: '2026-10-15T07:00:00', pushed_at: null, dismissed: 1 });
});

test('an all-day event takes its reminders along', async () => {
  const id = seedEvent({ start_datetime: '2026-10-15', end_datetime: '2026-10-15', all_day: 1 });
  remind('event', id, '2026-10-14T09:00:00');
  await send(`/calendar/${id}`, { start_datetime: '2026-10-17', end_datetime: '2026-10-17', all_day: true });
  assert.deepEqual(times('event', id), ['2026-10-16T09:00:00']);
});

test('a moved task takes the reminders of every member along', async () => {
  const id = seedTask();
  remind('task', id, NINE, { created_by: OWNER });
  remind('task', id, NINE);
  await send(`/tasks/${id}`, { title: 'Other', due_date: '2026-10-15', due_time: '10:00' });
  assert.deepEqual(times('task', id), [NINE, NINE], 'the same due time again');
  await send(`/tasks/${id}`, { due_time: '14:00' });
  assert.deepEqual(times('task', id), [ONE, ONE]);
  await send('/reminders', { entity_type: 'task', entity_id: id, remind_at: '2026-10-15T13:45:00' }, 'POST');
  assert.deepEqual(times('task', id), ['2026-10-15T13:45:00', ONE], 'the choice made in the dialog holds');
  await send(`/tasks/${id}`, { due_date: '2026-10-13' });
  assert.deepEqual(times('task', id), ['2026-10-13T13:45:00', '2026-10-13T13:00:00']);
});

test('a due date without a time counts from the end of the day, as in the dialog', async () => {
  const id = seedTask({ due_time: null });
  remind('task', id, '2026-10-15T22:59:59');
  await send(`/tasks/${id}`, { due_date: '2026-10-16' });
  assert.deepEqual(times('task', id), ['2026-10-16T22:59:59']);
  await send(`/tasks/${id}`, { due_time: '18:00' });
  assert.deepEqual(times('task', id), ['2026-10-16T17:00:00']);
  await send(`/tasks/${id}`, { due_time: null });
  assert.deepEqual(times('task', id), ['2026-10-16T22:59:59']);
});

test('a due date set for the first time moves no reminder', async () => {
  const id = seedTask({ due_date: null, due_time: null });
  remind('task', id, NINE);
  await send(`/tasks/${id}`, { due_date: '2026-10-20', due_time: '10:00' });
  assert.deepEqual(times('task', id), [NINE]);
});

test('the lead time of a task holds across a change of the clocks', async () => {
  setZone('Europe/Berlin');
  const id = seedTask({ due_date: '2026-10-20' });
  remind('task', id, '2026-10-20T07:00:00');
  await send(`/tasks/${id}`, { due_date: '2026-10-30' });
  assert.deepEqual(times('task', id), ['2026-10-30T08:00:00']);
});

test('a routine moved by hand takes its reminders along once', async () => {
  const id = seedTask({ is_recurring: 1, recurrence_rule: 'FREQ=DAILY', is_routine: 1, due_date: '2026-10-02' });
  remind('task', id, '2026-10-02T09:00:00');
  await send(`/tasks/${id}`, { due_date: '2026-10-05', due_time: '11:00' });
  assert.deepEqual(times('task', id), ['2026-10-05T10:00:00']);

  // A turn that has passed moves on by itself after the write, on top of the edit.
  db.prepare("UPDATE tasks SET due_date = '2026-09-28' WHERE id = ?").run(id);
  db.prepare("UPDATE reminders SET remind_at = '2026-09-28T10:00:00' WHERE entity_id = ?").run(id);
  const saved = await send(`/tasks/${id}`, { due_time: '15:00' });
  assert.equal(saved.due_date, '2026-10-01');
  assert.deepEqual(times('task', id), ['2026-10-01T14:00:00']);
});

test('the next instance of a recurring task inherits the moved reminder', async () => {
  const id = seedTask({ is_recurring: 1, recurrence_rule: 'FREQ=DAILY' });
  remind('task', id, NINE);
  const saved = await send(`/tasks/${id}`, { due_time: '14:00', status: 'done' });
  assert.equal(saved.next_due_date, '2026-10-16');
  const next = /** @type {any} */ (db.prepare('SELECT id FROM tasks WHERE id != ?').get(id));
  assert.deepEqual(times('task', next.id), ['2026-10-16T13:00:00']);
});

const SENT = '2026-10-01T09:00:05.000Z';
for (const [type, seed, move] of /** @type {[string, () => number, (id: number, day: string, time: string) => Promise<any>][]} */ ([
  ['event', () => seedEvent({ start_datetime: '2026-10-01T10:00', end_datetime: null }),
    (id, day, time) => send(`/calendar/${id}`, { start_datetime: `${day}T${time}` })],
  ['task', () => seedTask({ due_date: '2026-10-01' }),
    (id, day, time) => send(`/tasks/${id}`, { due_date: day, due_time: time })],
])) {
  test(`a settled reminder of a moved ${type} rings again only in the future`, async () => {
    const id = seed();
    const reminder = remind(type, id, '2026-10-01T09:00:00', { pushed_at: SENT, dismissed: 1 });
    insert('notification_deliveries', { reminder_id: reminder, provider: 'webpush', target_key: 'a', status: 'sent' });
    const deliveries = () => db.prepare('SELECT id FROM notification_deliveries WHERE reminder_id = ?').all(reminder).length;

    await move(id, '2026-10-01', '11:00');
    assert.deepEqual(state(reminder), { remind_at: '2026-10-01T10:00:00', pushed_at: SENT, dismissed: 1 });
    assert.equal(deliveries(), 1);

    await move(id, '2026-10-02', '11:00');
    assert.deepEqual(state(reminder), { remind_at: '2026-10-02T10:00:00', pushed_at: null, dismissed: 0 });
    assert.equal(deliveries(), 0);
  });
}
