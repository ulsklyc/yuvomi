/**
 * Test: task statistics (#1753) - GET /api/v1/tasks/stats
 * Purpose: the three status counts equal what GET /api/v1/tasks answers the
 *          same person under the same filters; completions are counted per day
 *          of the household zone (behind and ahead of UTC, both daylight saving
 *          changes, empty days 0); a private task is in nobody else's numbers;
 *          a member without access to tasks gets 403; the range is bounded.
 *          Real server, real sign-in, so the module gate is the app's own.
 * Run: npm run test:task-completion-writers
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { cookieHeader, startTestServer } from './server-ready.js';

const { baseUrl } = await startTestServer({
  name: 'task-stats',
  // No build needed: this suite asks the API only.
  env: { SESSION_SECRET: 'task-stats-secret-task-stats-secret', YUVOMI_DEV_FRONTEND: 'vite' },
});
const database = (await import('../server/db.js')).get();
const { completionsPerDay } = await import('../server/services/task-stats.js');

const API = `${baseUrl}/api/v1`;
const json = { 'Content-Type': 'application/json' };

/** @param {string} username @param {string} password */
async function signIn(username, password) {
  const res = await fetch(`${API}/auth/login`, { method: 'POST', headers: json, body: JSON.stringify({ username, password }) });
  assert.equal(res.status, 200);
  const cookie = cookieHeader(res.headers.get('set-cookie'));
  const me = await (await fetch(`${API}/auth/me`, { headers: { Cookie: cookie } })).json();
  const headers = { ...json, Cookie: cookie, 'X-CSRF-Token': me.csrfToken };
  return async (/** @type {string} */ method, /** @type {string} */ path, /** @type {object | undefined} */ body = undefined) => {
    const r = await fetch(`${API}${path}`, { method, headers, body: body && JSON.stringify(body) });
    return { status: r.status, body: await r.json() };
  };
}

await fetch(`${API}/auth/setup`, { method: 'POST', headers: json, body: JSON.stringify({ username: 'admin', display_name: 'Admin', password: 'adminpass123' }) });
const admin = await signIn('admin', 'adminpass123');
const created = await admin('POST', '/auth/users', { username: 'kid', display_name: 'Kid', password: 'kidpass1234' });
assert.equal(created.status, 201);
const kidId = created.body.user.id;
const kid = await signIn('kid', 'kidpass1234');

/** @param {any} as @param {Record<string, unknown>} fields */
async function makeTask(as, fields) {
  const res = await as('POST', '/tasks', { visibility: 'all', ...fields });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.data.id;
}

/** What the list shows, counted by status - the answer the statistics must equal. */
async function listCounts(/** @type {any} */ as, /** @type {string} */ query) {
  const res = await as('GET', `/tasks${query}`);
  assert.equal(res.status, 200);
  const counts = { open: 0, in_progress: 0, done: 0 };
  // Routines have their own tab, the list leaves them out in the browser (tasks/data.ts).
  for (const task of res.body.data) if (!task.is_routine) counts[/** @type {'open'} */ (task.status)] += 1;
  return counts;
}

const total = (/** @type {{ count: number }[]} */ days) => days.reduce((n, d) => n + d.count, 0);

test('statistics over HTTP', async (t) => {
  await makeTask(admin, { title: 'open', priority: 'high', tags: ['garden'] });
  await makeTask(admin, { title: 'busy', status: 'in_progress', assigned_to: [kidId] });
  await makeTask(admin, { title: 'done', status: 'done' });
  const parent = await makeTask(admin, { title: 'parent' });
  await makeTask(admin, { title: 'step', parent_task_id: parent, status: 'done' });
  const archived = await makeTask(admin, { title: 'archived', status: 'done' });
  assert.equal((await admin('PATCH', `/tasks/${archived}/archive`, { archived: true })).status, 200);
  await makeTask(admin, { title: 'later', start_date: '2999-01-01' });
  const secret = await makeTask(admin, { title: 'secret', visibility: 'private', status: 'done' });
  await makeTask(admin, { title: 'secret open', visibility: 'private' });

  await t.test('counts equal the list, per person and filter', async () => {
    for (const as of [admin, kid]) {
      for (const query of ['', '?priority=high', `?assigned_to=${kidId}`, '?tag=garden', '?category=misc', '?include_future=1']) {
        const stats = await as('GET', `/tasks/stats${query}`);
        assert.equal(stats.status, 200, JSON.stringify(stats.body));
        assert.deepEqual(stats.body.data.counts, await listCounts(as, query), query);
      }
    }
  });

  await t.test('counts follow the creator filter the list applies in the browser', async () => {
    await makeTask(kid, { title: 'by kid' });
    for (const creator of [kidId, 1]) {
      const res = await admin('GET', '/tasks');
      const expected = { open: 0, in_progress: 0, done: 0 };
      for (const task of res.body.data) if (task.created_by === creator) expected[/** @type {'open'} */ (task.status)] += 1;
      assert.deepEqual((await admin('GET', `/tasks/stats?created_by=${creator}`)).body.data.counts, expected, String(creator));
    }
    assert.equal((await admin('DELETE', `/tasks/${(await admin('GET', '/tasks')).body.data.find((/** @type {any} */ x) => x.title === 'by kid').id}`)).status, 200);
  });

  await t.test('a private task is in no other member\'s numbers', async () => {
    const mine = (await admin('GET', '/tasks/stats')).body.data;
    const theirs = (await kid('GET', '/tasks/stats')).body.data;
    assert.deepEqual(mine.counts, { open: 3, in_progress: 1, done: 2 });
    assert.deepEqual(theirs.counts, { open: 2, in_progress: 1, done: 1 });
    // done + archived + secret are recorded; sub-steps never are.
    assert.equal(total(mine.days), 3);
    assert.equal(total(theirs.days), 2);
    assert.ok(secret);
  });

  await t.test('each completed occurrence of a series counts once', async () => {
    const before = total((await admin('GET', '/tasks/stats')).body.data.days);
    const chore = await makeTask(admin, { title: 'chore', is_recurring: 1, recurrence_rule: 'FREQ=DAILY', due_date: '2026-01-01' });
    assert.equal((await admin('PATCH', `/tasks/${chore}/status`, { status: 'done' })).status, 200);
    const after = (await admin('GET', '/tasks/stats')).body.data;
    assert.equal(total(after.days), before + 1);
    assert.deepEqual(after.counts, await listCounts(admin, ''));
  });

  await t.test('a routine is in no status count, its finished turn is in the days', async () => {
    const before = (await admin('GET', '/tasks/stats')).body.data;
    const routine = await makeTask(admin, { title: 'water plants', is_routine: 1, is_recurring: 1, recurrence_rule: 'FREQ=DAILY' });
    assert.deepEqual((await admin('GET', '/tasks/stats')).body.data.counts, before.counts);
    assert.equal((await admin('PATCH', `/tasks/${routine}/status`, { status: 'done' })).status, 200);
    const after = (await admin('GET', '/tasks/stats')).body.data;
    assert.deepEqual(after.counts, before.counts, 'neither the finished turn nor the next one');
    assert.equal(total(after.days), total(before.days) + 1);
  });

  await t.test('the range is 7, 30 or 90 days', async () => {
    assert.equal((await admin('GET', '/tasks/stats')).body.data.days.length, 30);
    for (const days of [7, 30, 90]) {
      assert.equal((await admin('GET', `/tasks/stats?days=${days}`)).body.data.days.length, days);
    }
    for (const bad of ['0', '8', '100000', '-7', 'abc']) {
      assert.equal((await admin('GET', `/tasks/stats?days=${bad}`)).status, 400, bad);
    }
  });

  await t.test('a member without access to tasks gets 403', async () => {
    assert.equal((await admin('PUT', `/permissions/user/${kidId}`, { modules: { tasks: 'none' } })).status, 200);
    assert.equal((await kid('GET', '/tasks/stats')).status, 403);
  });
});

test('completions land on the day of the household zone', () => {
  database.exec('DELETE FROM tasks');
  const owner = database.prepare("SELECT id FROM users WHERE username = 'admin'").get().id;
  const reader = { userId: owner, wall: false };
  const complete = (/** @type {string} */ at) => {
    const taskId = database.prepare("INSERT INTO tasks (title, status, created_by, visibility) VALUES ('x', 'done', ?, 'all')").run(owner).lastInsertRowid;
    database.prepare('INSERT INTO task_completions (task_id, series_id, user_id, completed_at) VALUES (?, ?, ?, ?)').run(taskId, taskId, owner, at);
  };
  const perDay = (/** @type {string} */ zone, /** @type {string} */ now) => Object.fromEntries(
    completionsPerDay(database, { reader, days: 7, zone, now: new Date(now) }).map((d) => [d.date, d.count]));
  const check = (/** @type {string} */ zone, /** @type {string} */ now, /** @type {string[]} */ stamps, /** @type {Record<string, number>} */ expected) => {
    database.exec('DELETE FROM tasks');
    stamps.forEach(complete);
    const got = perDay(zone, now);
    assert.equal(Object.keys(got).length, 7);
    assert.deepEqual(Object.fromEntries(Object.entries(got).filter(([, n]) => n)), expected, `${zone} ${now}`);
  };

  // Behind UTC: 00:30 in New York is 05:30Z, 23:30 the evening before is 04:30Z.
  check('America/New_York', '2026-01-15T12:00:00Z',
    ['2026-01-15T05:30:00Z', '2026-01-15T04:30:00Z'], { '2026-01-15': 1, '2026-01-14': 1 });
  // Ahead of UTC: 00:30 in Tokyo is 15:30Z the day before.
  check('Asia/Tokyo', '2026-01-15T12:00:00Z',
    ['2026-01-14T15:30:00Z', '2026-01-14T14:30:00Z'], { '2026-01-15': 1, '2026-01-14': 1 });
  // Spring forward, Berlin 29 March 2026: the day starts at 23:00Z and ends at 22:00Z.
  check('Europe/Berlin', '2026-03-30T12:00:00Z',
    ['2026-03-28T22:59:00Z', '2026-03-28T23:00:00Z', '2026-03-29T21:59:00Z', '2026-03-29T22:00:00Z'],
    { '2026-03-28': 1, '2026-03-29': 2, '2026-03-30': 1 });
  // Fall back, Berlin 25 October 2026: the day starts at 22:00Z and ends at 23:00Z.
  check('Europe/Berlin', '2026-10-26T12:00:00Z',
    ['2026-10-24T21:59:00Z', '2026-10-24T22:00:00Z', '2026-10-25T22:59:00Z', '2026-10-25T23:00:00Z'],
    { '2026-10-24': 1, '2026-10-25': 2, '2026-10-26': 1 });
  // The first day of the range counts from its local midnight, nothing earlier.
  check('Asia/Tokyo', '2026-01-15T12:00:00Z',
    ['2026-01-08T15:00:00Z', '2026-01-08T14:59:00Z'], { '2026-01-09': 1 });
});
