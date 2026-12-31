/**
 * Module: Task tap link (#1712)
 * Purpose: the stable link of a task or series: GET /tasks/tap/:id resolves it to
 *          the currently open occurrence, GET /tasks/:id/tap-link builds URL and
 *          QR, reading never writes, the sign-in return path carries only a
 *          number, and the router brings a signed-out person back to the task.
 * Run: npm run test:task-tap-link
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import http from 'node:http';
import test from 'node:test';

process.env.DB_PATH = ':memory:';
process.env.SESSION_SECRET = 'task-tap-link-test-secret';

const { get } = await import('../server/db.js');
const { createTasksApp } = await import('./tasks-app.js');
const db = get();

/** @param {string} prefix */
function seedUser(prefix, role = 'member') {
  return Number(db.prepare(`
    INSERT INTO users (username, display_name, password_hash, avatar_color, role)
    VALUES (?, ?, 'hash', '#007AFF', ?)
  `).run(`${prefix}-${randomUUID()}`, prefix, role).lastInsertRowid);
}
const PARENT = seedUser('parent');
const CHILD = seedUser('child');

let actor = PARENT;
const { default: housekeeping } = await import('../server/routes/housekeeping/index.ts');
const app = await createTasksApp({
  after: [['/api/v1/housekeeping', housekeeping]],
  auth: (req, _res, next) => {
    req.authUserId = actor;
    req.authRole = 'member';
    req.session = { userId: actor, role: 'member' };
    next();
  },
});
const server = http.createServer(app);
await new Promise((r) => server.listen(0, '127.0.0.1', () => r(undefined)));
const base = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}/api/v1/tasks`;
test.after(() => { server.close(); });

/**
 * @param {string} method @param {string} path
 * @param {{ as?: number, body?: Record<string, unknown> }} [options]
 * @returns {Promise<{ status: number, body: any }>}
 */
async function call(method, path, { as = PARENT, body } = {}) {
  actor = as;
  const res = await fetch(`${base}${path}`, {
    method,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

async function create(extra = {}) {
  const r = await call('POST', '/', { body: { title: 'Dishwasher', visibility: 'all', ...extra } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body.data;
}
const daily = (extra = {}) => create({ is_recurring: true, recurrence_rule: 'FREQ=DAILY', due_date: '2030-01-01', ...extra });
const done = (/** @type {number} */ id, as = PARENT) => call('PATCH', `/${id}/status`, { as, body: { status: 'done', done_by_user_id: as } });
const tap = (/** @type {number} */ id, as = PARENT) => call('GET', `/tap/${id}`, { as });
const snapshot = () => JSON.stringify([
  db.prepare('SELECT * FROM tasks ORDER BY id').all(),
  db.prepare('SELECT * FROM task_completions ORDER BY id').all(),
  db.prepare('SELECT * FROM reward_ledger ORDER BY id').all(),
]);

test('a task link resolves to the task and reading writes nothing', async () => {
  const task = await create();
  const before = snapshot();
  const r = await tap(task.id);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.data, { task_id: task.id, state: 'open', done_today: false });
  await call('GET', `/${task.id}/tap-link?origin=http://home.local:3000`);
  assert.equal(snapshot(), before);
});

test('a series link follows the open occurrence, also after the first one is deleted', async () => {
  const first = await daily();
  await done(first.id);
  const second = (await tap(first.id)).body.data;
  assert.notEqual(second.task_id, first.id);
  assert.equal(second.state, 'open');
  assert.equal(second.done_today, true, 'a second tap the same day is told the series was ticked off today');

  await done(second.task_id);
  await call('DELETE', `/${first.id}`);
  await call('DELETE', `/${second.task_id}`);
  const third = (await tap(first.id)).body.data;
  assert.equal(third.state, 'open');
  assert.ok(third.task_id > second.task_id);

  const link = await call('GET', `/${third.task_id}/tap-link?origin=https://home.example`);
  assert.equal(link.body.data.path, `/tasks?tap=${first.id}`, 'every occurrence shows the same link');
  assert.equal(link.body.data.url, `https://home.example/tasks?tap=${first.id}`);
  assert.match(link.body.data.qr, /^data:image\/svg\+xml;base64,/);
});

test('a chain from before the series id is followed through recurrence_origin_id', async () => {
  const first = await daily();
  await done(first.id);
  const second = (await tap(first.id)).body.data.task_id;
  db.prepare('UPDATE tasks SET recurrence_series_id = NULL WHERE id = ?').run(second);
  assert.equal((await tap(first.id)).body.data.task_id, second);
  const link = await call('GET', `/${second}/tap-link?origin=http://x.test`);
  assert.equal(link.body.data.path, `/tasks?tap=${first.id}`);
});

test('a chain from before the series id keeps its link when its first occurrences are deleted', async () => {
  const first = await daily();
  await done(first.id);
  const second = (await tap(first.id)).body.data.task_id;
  await done(second);
  const third = (await tap(first.id)).body.data.task_id;
  db.prepare('UPDATE tasks SET recurrence_series_id = NULL WHERE id IN (?, ?)').run(second, third);

  for (const gone of [first.id, second]) {
    assert.equal((await call('DELETE', `/${gone}`)).status, 200);
    assert.deepEqual([(await tap(first.id)).body.data?.task_id, gone], [third, gone], 'the printed link still finds the open occurrence');
    const link = await call('GET', `/${third}/tap-link?origin=http://x.test`);
    assert.equal(link.body.data.path, `/tasks?tap=${first.id}`, 'and a new print shows the same address');
  }
});

test('the same when another app deletes the first occurrence and the list is synced', async () => {
  const { pruneRemoved } = await import('../server/services/caldav-reminders-sync.js');
  const first = await daily();
  await done(first.id);
  const second = (await tap(first.id)).body.data.task_id;
  db.prepare('UPDATE tasks SET recurrence_series_id = NULL WHERE id = ?').run(second);
  const account = Number(db.prepare("INSERT INTO caldav_accounts (name, caldav_url, username, password) VALUES ('a', 'https://dav.example', 'u', 'p')").run().lastInsertRowid);
  db.prepare("UPDATE tasks SET external_source = 'caldav', external_account_id = ?, external_uid = 'gone', seen_on_server = 1 WHERE id = ?").run(account, first.id);

  assert.equal(pruneRemoved(db, 'tasks', account, ['another']), 1);
  assert.equal((await tap(first.id)).body.data?.task_id, second, 'the printed link still finds the open occurrence');
});

test('the same when the first occurrence goes with a housekeeping visit', async () => {
  const first = await daily();
  await done(first.id);
  const second = (await tap(first.id)).body.data.task_id;
  db.prepare('UPDATE tasks SET recurrence_series_id = NULL WHERE id = ?').run(second);
  const visit = Number(db.prepare(`
    INSERT INTO housekeeping_work_sessions (check_in, daily_rate, extras, created_by, payment_task_id)
    VALUES ('2030-01-01T08:00:00Z', 10, 0, ?, ?)
  `).run(PARENT, first.id).lastInsertRowid);

  const res = await fetch(`${base.replace('/tasks', '/housekeeping')}/visits/${visit}`, { method: 'DELETE' });
  assert.equal(res.status, 200, await res.text());
  assert.equal((await tap(first.id)).body.data?.task_id, second, 'the printed link still finds the open occurrence');
});

test('a series with no open occurrence left says done; an archived task says archived', async () => {
  const series = await create({ is_recurring: true, recurrence_rule: 'FREQ=DAILY;UNTIL=20300101', due_date: '2030-01-01' });
  await done(series.id);
  const ended = (await tap(series.id)).body.data;
  assert.equal(ended.state, 'done');

  const task = await create();
  await call('PATCH', `/${task.id}/archive`, { body: { archived: true } });
  assert.equal((await tap(task.id)).body.data.state, 'archived');
});

test('deleted, never existing, private and subtask are the same 404', async () => {
  const gone = await create();
  await call('DELETE', `/${gone.id}`);
  const secret = await create({ visibility: 'private' });
  const parent = await create();
  const sub = await create({ parent_task_id: parent.id });

  const unknown = await tap(999999, CHILD);
  assert.equal(unknown.status, 404);
  for (const [id, as] of [[gone.id, PARENT], [secret.id, CHILD], [sub.id, PARENT]]) {
    const r = await tap(id, as);
    assert.equal(r.status, 404);
    assert.deepEqual(r.body, unknown.body);
  }
  const link = await call('GET', `/${secret.id}/tap-link?origin=http://x.test`, { as: CHILD });
  assert.equal(link.status, 404);
  assert.deepEqual(link.body, unknown.body);
});

test('a locked task can still be ticked off through its link, and twice does not repeat the series', async () => {
  const series = await daily({ locked: true });
  const open = (await tap(series.id, CHILD)).body.data;
  assert.equal(open.state, 'open');
  assert.equal((await done(open.task_id, CHILD)).status, 200);
  assert.equal((await done(open.task_id, CHILD)).status, 200);
  const rows = db.prepare('SELECT COUNT(*) AS n FROM tasks WHERE recurrence_series_id = ?').get(series.id);
  assert.equal(rows.n, 1);
  assert.equal(db.prepare('SELECT done_by_user_id FROM task_completions WHERE task_id = ?').get(series.id).done_by_user_id, CHILD);
});

test('done_today is only about today', async () => {
  const series = await daily();
  await done(series.id);
  db.prepare("UPDATE task_completions SET completed_at = '2020-01-01T00:00:00Z' WHERE task_id = ?").run(series.id);
  assert.equal((await tap(series.id)).body.data.done_today, false);
});

test('the origin of the link must be a bare http(s) origin', async () => {
  const task = await create();
  for (const origin of ['javascript:alert(1)', 'https://a.example/path', 'https://a b', '']) {
    const r = await call('GET', `/${task.id}/tap-link?origin=${encodeURIComponent(origin)}`);
    assert.equal(r.status, 400, origin);
  }
});

// ---- sign-in return path -------------------------------------------------

const { rememberTapLink, takeTapLink } = await import('../public/utils/tap-link.ts');

function memoryStorage() {
  /** @type {Map<string, string>} */
  const map = new Map();
  return {
    getItem: (/** @type {string} */ k) => map.get(k) ?? null,
    setItem: (/** @type {string} */ k, /** @type {string} */ v) => { map.set(k, v); },
    removeItem: (/** @type {string} */ k) => { map.delete(k); },
  };
}

test('only a tap link is remembered, and it is rebuilt from its number', () => {
  const store = memoryStorage();
  for (const loc of [
    { pathname: '/tasks', search: '?tap=//evil.example' },
    { pathname: '/tasks', search: '?tap=https://evil.example' },
    { pathname: '//evil.example', search: '?tap=1' },
    { pathname: '/tasks', search: '?open=1' },
    { pathname: '/tasks', search: '?next=https://evil.example' },
    { pathname: '/', search: '' },
  ]) {
    rememberTapLink(loc, store, 0);
    assert.equal(takeTapLink(store, 0), null, JSON.stringify(loc));
  }
  rememberTapLink({ pathname: '/tasks', search: '?tap=12&next=https://evil.example' }, store, 0);
  assert.equal(takeTapLink(store, 1000), '/tasks?tap=12');
  assert.equal(takeTapLink(store, 1000), null, 'used once');
});

test('a remembered link expires, and a tampered or broken store goes nowhere', () => {
  const store = memoryStorage();
  rememberTapLink({ pathname: '/tasks', search: '?tap=3' }, store, 0);
  assert.equal(takeTapLink(store, 16 * 60 * 1000), null);
  store.setItem('yuvomi-tap-return', '{"id":"//evil.example","at":0}');
  assert.equal(takeTapLink(store, 0), null);
  store.setItem('yuvomi-tap-return', 'not json');
  assert.equal(takeTapLink(store, 0), null);
  const broken = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); }, removeItem() {} };
  rememberTapLink({ pathname: '/tasks', search: '?tap=3' }, broken, 0);
  assert.equal(takeTapLink(broken, 0), null);
});

const { createNavigateHarness } = await import('./router-navigate-harness.js');

/** @param {any} store @param {() => Promise<void>} fn */
function withSessionStorage(store, fn) {
  const had = globalThis.sessionStorage;
  globalThis.sessionStorage = store;
  return fn().finally(() => { globalThis.sessionStorage = had; });
}

test('router: signed out on a tap link, signing in lands on it again', () => withSessionStorage(memoryStorage(), async () => {
  const { navigate, env, log } = createNavigateHarness({ location: { pathname: '/tasks', search: '?tap=7' } });
  const location = /** @type {{ pathname?: string, search?: string }} */ (env.location);
  await navigate('/tasks', false);
  assert.deepEqual(log.rendered, ['/login']);
  location.pathname = '/login';
  location.search = '';
  await navigate('/', { id: 1 });
  assert.deepEqual(log.rendered, ['/login', '/tasks']);
  assert.deepEqual(log.history.at(-1), ['push', '/tasks?tap=7']);
}));

test('router: a full reload on / after single sign-on returns to the link', () => withSessionStorage(memoryStorage(), async () => {
  rememberTapLink({ pathname: '/tasks', search: '?tap=7' });
  const { navigate, log } = createNavigateHarness({ sessionUser: { id: 1 } });
  await navigate('/', false);
  assert.deepEqual(log.rendered, ['/tasks']);
  assert.deepEqual(log.history.at(-1), ['replace', '/tasks?tap=7']);
}));

test('router: a session that ends on the link returns to it after sign-in', () => withSessionStorage(memoryStorage(), async () => {
  const { navigate, env, log, expire } = createNavigateHarness({ user: { id: 1 }, location: { pathname: '/tasks', search: '?tap=9' } });
  const location = /** @type {{ pathname?: string, search?: string }} */ (env.location);
  await navigate('/tasks?tap=9', false);
  expire();
  await new Promise((r) => setImmediate(r));
  location.pathname = '/login';
  location.search = '';
  await navigate('/', { id: 1 });
  assert.deepEqual(log.history.at(-1), ['push', '/tasks?tap=9']);
}));

test('router: without a remembered link sign-in goes to the overview', () => withSessionStorage(memoryStorage(), async () => {
  const { navigate, log } = createNavigateHarness();
  await navigate('/login', false);
  await navigate('/', { id: 1 });
  assert.deepEqual(log.rendered, ['/login', '/']);
}));
