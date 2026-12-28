/**
 * Test: task templates (#1278) - a task with its sub-steps saved under a name,
 *       and new tasks made from it. Runs against the real server
 *       (test/server-ready.js), so the module gate of server/index.js, the CSRF
 *       check and the sessions are the ones a browser meets.
 * Run: npm run test:task-templates
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';

import { startTestServer, cookieHeader } from './server-ready.js';

const { baseUrl: BASE } = await startTestServer({
  name: 'task-templates',
  env: { SESSION_SECRET: 'test-task-templates-secret-min-32-chars', RATE_LIMIT_MAX_ATTEMPTS: '1000' },
});
const db = (await import('../server/db.js')).get();

const PASSWORD = 'password-for-tests-1';

/** @param {string} username */
async function signIn(username) {
  const res = await fetch(`${BASE}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password: PASSWORD }),
  });
  assert.equal(res.status, 200, `login ${username}`);
  const cookie = cookieHeader(res.headers.get('set-cookie'));
  const me = await (await fetch(`${BASE}/api/v1/auth/me`, { headers: { Cookie: cookie } })).json();
  /** @param {string} method @param {string} path @param {unknown} [body] */
  const call = async (method, path, body) => {
    const reply = await fetch(`${BASE}/api/v1${path}`, {
      method,
      headers: { Cookie: cookie, 'X-CSRF-Token': me.csrfToken, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await reply.text();
    return { status: reply.status, data: text ? JSON.parse(text).data : null, body: text ? JSON.parse(text) : null };
  };
  call.id = me.user.id;
  return call;
}

const setup = await fetch(`${BASE}/api/v1/auth/setup`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ username: 'anna', display_name: 'Anna', password: PASSWORD }),
});
assert.ok(setup.ok, 'setup');
const anna = await signIn('anna');

/** @param {string} username */
async function addMember(username) {
  const res = await anna('POST', '/auth/users', {
    username, display_name: username, password: PASSWORD, role: 'member', family_role: 'other',
  });
  assert.equal(res.status, 201, `add ${username}: ${JSON.stringify(res.body)}`);
  return signIn(username);
}
const ben = await addMember('ben');

/** @typedef {Awaited<ReturnType<typeof signIn>>} Caller */

/**
 * A task with sub-steps, made the way the app makes one.
 * @param {Caller} as @param {Record<string, unknown>} fields @param {string[]} steps
 */
async function taskWithSteps(as, fields, steps) {
  const task = (await as('POST', '/tasks', fields)).data;
  const made = [];
  for (const title of steps) {
    made.push((await as('POST', '/tasks', { title, parent_task_id: task.id })).data);
  }
  return { ...task, steps: made };
}

/** @param {Caller} as */
const listed = async (as) => (await as('GET', '/tasks/templates')).data;
/** @param {Caller} as @param {string} name */
const named = async (as, name) => (await listed(as)).find((/** @type {any} */ t) => t.name === name);

/* #3928: the app sends the personal default list with the new task, and the server takes
 * it through the same check and the same outbound step as POST /tasks. The "CalDAV
 * server" here only counts what reaches it and refuses. Placed before the first test()
 * so no top-level await follows it (#3217). */
let davRequests = 0;
const dav = createServer((req, res) => { davRequests += 1; res.writeHead(401).end(); });
await new Promise((resolve) => dav.listen(0, '127.0.0.1', () => resolve(undefined)));
dav.unref();
const DAV = `http://127.0.0.1:${/** @type {any} */ (dav.address()).port}/`;
const account = db.prepare("INSERT INTO caldav_accounts (name, caldav_url, username, password) VALUES ('Home', ?, 'u', 'p')")
  .run(DAV).lastInsertRowid;
for (const [list, enabled, writable] of [['chores', 1, 1], ['off', 0, 1], ['shared', 1, 0]]) {
  db.prepare(`INSERT INTO caldav_reminder_selection (account_id, list_url, list_name, enabled, target_module, writable)
    VALUES (?, ?, ?, ?, 'tasks', ?)`).run(account, `${DAV}${list}/`, list, enabled, writable);
}
const target = (/** @type {string} */ list) => `caldav:${account}|${DAV}${list}/`;
/** @param {number} id */
const targetsOf = (id) => db.prepare('SELECT target_caldav_list_url AS url FROM tasks WHERE id = ? OR parent_task_id = ? ORDER BY id')
  .all(id, id).map((/** @type {any} */ r) => r.url);
/** What one write sends to the list server, once it has had time to. */
async function davRequestsOf(/** @type {() => Promise<unknown>} */ write) {
  await new Promise((resolve) => setTimeout(resolve, 300));
  davRequests = 0;
  await write();
  await new Promise((resolve) => setTimeout(resolve, 700));
  return davRequests;
}

test('a task saved as a template keeps its title and its sub-steps in order', async () => {
  const trip = await taskWithSteps(anna, { title: 'Pack for the trip' }, ['Passports', 'Chargers', 'Swimsuits']);

  const saved = await anna('POST', '/tasks/templates', { task_id: trip.id, name: 'Holiday' });

  assert.equal(saved.status, 201, JSON.stringify(saved.body));
  const template = await named(ben, 'Holiday');
  assert.equal(template.title, 'Pack for the trip');
  assert.deepEqual(template.steps, ['Passports', 'Chargers', 'Swimsuits']);
  assert.equal(template.visibility, 'all');
});

/** @param {Caller} as @param {number} id */
const read = async (as, id) => (await as('GET', `/tasks/${id}`)).data;
/** @param {Caller} as @param {{ id: number }} task @param {string} name */
const save = async (as, task, name) => (await as('POST', '/tasks/templates', { task_id: task.id, name })).data;
/** @param {Caller} as @param {{ id: number }} template @param {object} [body] */
const use = (as, template, body = {}) => as('POST', `/tasks/templates/${template.id}/tasks`, body);

test('a task made from a template starts open, in order, with nothing of the old run on it', async () => {
  const source = await taskWithSteps(anna, {
    title: 'Camping', due_date: '2026-07-01', assigned_to: [ben.id], priority: 'high', points: 7,
  }, ['Tent', 'Stove', 'Lamp']);
  const template = await save(anna, source, 'Camping kit');
  assert.equal((await anna('PATCH', `/tasks/${source.steps[0].id}/status`, { status: 'done' })).status, 200);
  assert.equal((await anna('PATCH', `/tasks/${source.id}/status`, { status: 'done' })).status, 200);

  const made = await use(ben, template);

  assert.equal(made.status, 201, JSON.stringify(made.body));
  const task = await read(ben, made.data.id);
  assert.notEqual(task.id, source.id);
  assert.equal(task.title, 'Camping');
  assert.deepEqual(task.subtasks.map((/** @type {any} */ s) => s.title), ['Tent', 'Stove', 'Lamp']);
  for (const row of [task, ...task.subtasks]) {
    assert.equal(row.status, 'open');
    assert.equal(row.due_date, null);
    assert.equal(row.assigned_to, null);
    assert.equal(row.points, 0);
    assert.equal(row.priority, 'none');
    assert.equal(row.created_by, ben.id);
  }
});

test('the source task and the template can each be deleted without touching the other', async () => {
  const source = await taskWithSteps(anna, { title: 'Ski trip' }, ['Skis', 'Goggles']);
  const template = await save(anna, source, 'Ski');

  assert.equal((await anna('DELETE', `/tasks/${source.id}`)).status, 200);
  assert.deepEqual((await named(anna, 'Ski')).steps, ['Skis', 'Goggles']);
  const made = (await use(anna, template)).data;

  assert.equal((await anna('DELETE', `/tasks/templates/${template.id}`)).status, 204);
  assert.equal(await named(anna, 'Ski'), undefined);
  assert.deepEqual((await read(anna, made.id)).subtasks.map((/** @type {any} */ s) => s.title), ['Skis', 'Goggles']);
  assert.equal((await use(anna, template)).body.reason, 'task_template_not_found');
});

test('a task and its sub-steps are created together or not at all', async () => {
  const template = await save(anna, await taskWithSteps(anna, { title: 'Atomic' }, ['one', 'two', 'boom']), 'Atomic');
  db.exec(`CREATE TEMP TRIGGER fail_on_boom BEFORE INSERT ON tasks WHEN NEW.title = 'boom'
    BEGIN SELECT RAISE(ABORT, 'forced'); END`);
  const count = () => db.prepare('SELECT COUNT(*) AS n FROM tasks').get().n;
  const before = count();

  const failed = await use(anna, template);

  db.exec('DROP TRIGGER fail_on_boom');
  assert.equal(failed.status, 500);
  assert.equal(count(), before);
});

test('a template takes a new name', async () => {
  const template = await save(anna, await taskWithSteps(anna, { title: 'Renaming' }, []), 'Old name');

  const renamed = await ben('PUT', `/tasks/templates/${template.id}`, { name: '  New name ' });

  assert.equal(renamed.status, 200, JSON.stringify(renamed.body));
  assert.equal(renamed.data.name, 'New name');
  assert.equal(await named(anna, 'Old name'), undefined);
  assert.equal((await ben('PUT', `/tasks/templates/${template.id}`, { name: '   ' })).status, 400);
});

for (const visibility of ['private', 'assignees']) {
  test(`saved from a ${visibility} task: nobody but the saver gets at it, and what it makes is private`, async () => {
    const source = await taskWithSteps(anna, { title: 'Surprise party', visibility }, ['Order the cake']);
    const template = await save(anna, source, `Secret ${visibility}`);

    assert.equal(template.visibility, 'private');
    assert.equal(await named(ben, `Secret ${visibility}`), undefined);
    for (const reply of [
      await use(ben, template),
      await ben('PUT', `/tasks/templates/${template.id}`, { name: 'Mine now' }),
      await ben('DELETE', `/tasks/templates/${template.id}`),
    ]) {
      assert.equal(reply.status, 404);
      assert.equal(reply.body.reason, 'task_template_not_found');
    }
    const made = (await use(anna, template, { visibility: 'all' })).data;
    assert.equal((await read(anna, made.id)).visibility, 'private');
    assert.equal((await ben('GET', `/tasks/${made.id}`)).status, 404);
  });
}

test('one private sub-step under an open task keeps the whole template with the saver', async () => {
  const source = await taskWithSteps(anna, { title: 'Birthday' }, ['Balloons']);
  await anna('POST', '/tasks', { title: 'The present is a bike', parent_task_id: source.id, visibility: 'private' });

  const template = await save(anna, source, 'Birthday prep');

  assert.equal(template.visibility, 'private');
  assert.deepEqual(template.steps, ['Balloons', 'The present is a bike']);
  assert.equal(await named(ben, 'Birthday prep'), undefined);
});

test("another member's private sub-step is not copied", async () => {
  const source = await taskWithSteps(anna, { title: 'Garden' }, ['Mow']);
  await anna('POST', '/tasks', { title: 'Only for Anna', parent_task_id: source.id, visibility: 'private' });

  const template = await save(ben, source, 'Garden round');

  assert.deepEqual(template.steps, ['Mow']);
});

test("a task the caller cannot see cannot be saved, and a sub-step is no template", async () => {
  const hidden = await taskWithSteps(anna, { title: 'Diary', visibility: 'private' }, ['Page one']);
  const theirs = await ben('POST', '/tasks/templates', { task_id: hidden.id, name: 'Stolen' });
  assert.equal(theirs.status, 404);
  assert.equal(theirs.body.reason, 'tasks_task_not_found');

  const step = await anna('POST', '/tasks/templates', { task_id: hidden.steps[0].id, name: 'Step' });
  assert.equal(step.status, 400);
});

test('name and size limits are refused, at the limit is accepted', async () => {
  const task = await taskWithSteps(anna, { title: 'Big list' }, []);
  const addSteps = (/** @type {number} */ parent, /** @type {number} */ n, title = 'item') => {
    const insert = db.prepare('INSERT INTO tasks (title, created_by, parent_task_id) VALUES (?, ?, ?)');
    for (let i = 0; i < n; i += 1) insert.run(title, anna.id, parent);
  };
  const post = (/** @type {number} */ id, /** @type {string} */ name) => anna('POST', '/tasks/templates', { task_id: id, name });

  addSteps(task.id, 100);
  assert.equal((await post(task.id, 'x'.repeat(200))).status, 201);
  assert.equal((await post(task.id, 'x'.repeat(201))).status, 400);
  assert.equal((await post(task.id, '  ')).status, 400);
  addSteps(task.id, 1);
  const tooMany = await post(task.id, 'Too many');
  assert.equal(tooMany.status, 400);
  assert.equal(tooMany.body.reason, 'task_template_too_large');

  // Longer than the app's own routes take; a CalDAV list can deliver it.
  const long = await taskWithSteps(anna, { title: 'Imported' }, []);
  addSteps(long.id, 1, 'y'.repeat(201));
  assert.equal((await post(long.id, 'Long step')).body.reason, 'task_template_too_large');
  assert.equal(await named(anna, 'Too many'), undefined);
});

for (const { access, username, mayList } of [
  { access: 'read', username: 'rita', mayList: true },
  { access: 'none', username: 'noah', mayList: false },
]) {
  test(`a member with tasks access "${access}" is refused every write`, async () => {
    const member = await addMember(username);
    const source = await taskWithSteps(anna, { title: `For ${username}` }, ['a']);
    const template = await save(anna, source, `For ${username}`);
    const set = await anna('PUT', `/permissions/user/${member.id}`, { modules: { tasks: access }, widgets: {} });
    assert.equal(set.status, 200, JSON.stringify(set.body));

    assert.equal((await member('GET', '/tasks/templates')).status, mayList ? 200 : 403);
    for (const { method, path, body } of [
      { method: 'POST', path: '/tasks/templates', body: { task_id: source.id, name: 'no' } },
      { method: 'PUT', path: `/tasks/templates/${template.id}`, body: { name: 'no' } },
      { method: 'DELETE', path: `/tasks/templates/${template.id}` },
      { method: 'POST', path: `/tasks/templates/${template.id}/tasks`, body: {} },
    ]) {
      assert.equal((await member(method, path, body)).status, 403, `${method} ${path}`);
    }
    assert.equal((await named(anna, `For ${username}`)).id, template.id);
  });
}

test('removing the account that saved a household template leaves it to the household', async () => {
  const carla = await addMember('carla');
  // The template is all that carla leaves behind: the task was Anna's.
  const template = await save(carla, await taskWithSteps(anna, { title: 'Spring clean' }, ['Windows']), 'Spring');

  const removed = await anna('DELETE', `/auth/users/${carla.id}`);

  assert.ok(removed.status < 300, JSON.stringify(removed.body));
  assert.deepEqual((await named(ben, 'Spring')).steps, ['Windows']);
  assert.equal((await use(ben, template)).status, 201);
});

test('a household that deleted the default category still gets a category it has', async () => {
  const template = await save(anna, await taskWithSteps(anna, { title: 'No misc' }, ['step']), 'No misc');
  db.prepare("UPDATE tasks SET category = 'household' WHERE category = 'misc'").run();
  assert.equal((await anna('DELETE', '/tasks/categories/misc')).status, 204);

  const task = await read(anna, (await use(anna, template)).data.id);

  const keys = (await anna('GET', '/tasks/meta/options')).body.categories.map((/** @type {any} */ c) => c.key);
  for (const row of [task, ...task.subtasks]) assert.ok(keys.includes(row.category), row.category);
});

test('a task from a template goes to the list sent with it, the sub-steps stay without one', async () => {
  const template = await save(anna, await taskWithSteps(anna, { title: 'Listed' }, ['a', 'b']), 'Listed');
  /** @type {any} */
  let made;

  const sent = await davRequestsOf(async () => { made = await use(anna, template, { sync_target: target('chores') }); });

  assert.equal(made.status, 201, JSON.stringify(made.body));
  assert.deepEqual(targetsOf(made.data.id), [`${DAV}chores/`, null, null]);
  const viaForm = await davRequestsOf(() => anna('POST', '/tasks', { title: 'From the form', sync_target: target('chores') }));
  assert.ok(viaForm > 0, 'the outbound attempt reaches the list server');
  assert.equal(sent, viaForm, 'one outbound attempt, as for a task from the form');
});

test('a template use without a list stays local, as older clients send it', async () => {
  const template = await save(anna, await taskWithSteps(anna, { title: 'Unlisted' }, ['a']), 'Unlisted');
  for (const body of [{}, { sync_target: '' }, { sync_target: null }]) {
    const made = await use(anna, template, body);
    assert.equal(made.status, 201, JSON.stringify(made.body));
    assert.deepEqual(targetsOf(made.data.id), [null, null]);
  }
});

test('a list the form could not pick is refused, and no task is made', async () => {
  const template = await save(anna, await taskWithSteps(anna, { title: 'Refused' }, []), 'Refused');
  const count = () => db.prepare('SELECT COUNT(*) AS n FROM tasks').get().n;
  const before = count();
  for (const sync_target of [target('off'), target('shared'), target('gone'), `caldav:999|${DAV}chores/`, 'google:x']) {
    const reply = await use(anna, template, { sync_target });
    assert.equal(reply.status, 400, `${sync_target}: ${JSON.stringify(reply.body)}`);
  }
  assert.equal(count(), before);
});

test('a private template takes the list too and stays private', async () => {
  const template = await save(anna, await taskWithSteps(anna, { title: 'Quiet', visibility: 'private' }, []), 'Quiet');

  const made = (await use(anna, template, { sync_target: target('chores'), visibility: 'all' })).data;

  assert.deepEqual(targetsOf(made.id), [`${DAV}chores/`]);
  assert.equal((await ben('GET', `/tasks/${made.id}`)).status, 404);
});
