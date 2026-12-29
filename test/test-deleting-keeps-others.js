/**
 * Test: deleting and reopening keep what belongs to others
 * Purpose: asked at the real server: an occurrence the person does not see stays
 *          when its series is deleted or shortened, a locked subtask keeps its
 *          task, a hidden one becomes a task of its own, and a follow-up somebody edited outlives reopening the one before.
 * Run: npm run test:deleting-keeps-others
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { startTestServer, cookieHeader } from './server-ready.js';

const { baseUrl: BASE } = await startTestServer({
  name: 'deleting-keeps-others',
  env: { SESSION_SECRET: 'test-deleting-keeps-others-secret-32-chars', RATE_LIMIT_MAX_ATTEMPTS: '100' },
});
const db = (await import('../server/db.js')).get();
const { rowVisible } = await import('../server/authorize/index.ts');

async function login(/** @type {string} */ username) {
  const res = await fetch(`${BASE}/api/v1/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username, password: `${username}pass123` }),
  });
  assert.equal(res.status, 200, `login ${username}`);
  const cookie = cookieHeader(res.headers.get('set-cookie'));
  const me = await (await fetch(`${BASE}/api/v1/auth/me`, { headers: { Cookie: cookie } })).json();
  return { Cookie: cookie, 'X-CSRF-Token': me.csrfToken };
}

/** @param {Record<string, string>} auth */
const caller = (auth) => async (/** @type {string} */ method, /** @type {string} */ path, /** @type {object | undefined} */ body = undefined) => {
  const res = await fetch(`${BASE}/api/v1${path}`, {
    method, headers: { 'Content-Type': 'application/json', ...auth }, body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: /** @type {any} */ (await res.json().catch(() => null)) };
};

await fetch(`${BASE}/api/v1/auth/setup`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ username: 'admin', display_name: 'Admin', password: 'adminpass123' }),
});
const admin = caller(await login('admin'));

/** @param {string} username @param {object} [extra] */
async function member(username, extra = {}) {
  const made = await admin('POST', '/auth/users', { username, display_name: username, password: `${username}pass123`, ...extra });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  return { id: Number(made.body.user.id), call: caller(await login(username)) };
}
/** @param {number} id @param {string} type @param {string} key @param {string} access */
const allow = (id, type, key, access) => db.prepare(`
  INSERT INTO access_permissions (subject_type, subject_id, resource_type, resource_key, access) VALUES ('user', ?, ?, ?, ?)
`).run(String(id), type, key, access);

const ANNA = await member('anna');
const BEN = await member('ben');
const KID = await member('kid');

// --------------------------------------------------------------------------
// Occurrences with an audience of their own
// --------------------------------------------------------------------------
/** A weekly series of Anna; its third occurrence is private to her. */
async function seriesWithPrivateOne(/** @type {object} */ extra = {}) {
  const made = await ANNA.call('POST', '/calendar', {
    title: 'Training', start_datetime: '2031-03-03T18:00', end_datetime: '2031-03-03T19:00', recurrence_rule: 'FREQ=WEEKLY', visibility: 'all', ...extra,
  });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const id = made.body.data.id;
  const rows = (await ANNA.call('GET', '/calendar?from=2031-03-01&to=2031-04-30')).body.data.filter((/** @type {any} */ e) => (e.series_id ?? e.id) === id);
  const slots = rows.map((/** @type {any} */ e) => e.recurrence_id);
  const priv = await ANNA.call('PUT', `/calendar/${id}/occurrences/${encodeURIComponent(slots[2])}`, { title: 'Doctor', visibility: 'private' });
  assert.equal(priv.status, 200, JSON.stringify(priv.body));
  const child = db.prepare('SELECT * FROM calendar_events WHERE recurrence_parent_id = ?').get(id);
  assert.equal(child.title, 'Doctor');
  return { id, slots, child };
}
const eventRow = (/** @type {number} */ id) => db.prepare('SELECT * FROM calendar_events WHERE id = ?').get(id);
const titles = async (/** @type {any} */ call) => (await call('GET', '/calendar?from=2031-03-01&to=2031-04-30')).body.data.map((/** @type {any} */ e) => e.title);

for (const how of ['following', 'from the first', 'series']) {
  test(`deleting (${how}) keeps an occurrence the person does not see as an event of its own`, async () => {
    const { id, slots, child } = await seriesWithPrivateOne();
    const reminder = db.prepare("INSERT INTO reminders (entity_type, entity_id, remind_at, created_by) VALUES ('event', ?, '2031-03-17T16:00:00Z', ?)").run(child.id, ANNA.id).lastInsertRowid;
    const path = how === 'series' ? `/calendar/${id}`
      : `/calendar/${id}/occurrences/${encodeURIComponent(slots[how === 'following' ? 1 : 0])}/following`;
    const res = await BEN.call('DELETE', path);
    assert.deepEqual([res.status, res.body], [204, null]);
    const kept = eventRow(child.id);
    assert.deepEqual([kept?.title, kept?.recurrence_parent_id, kept?.visibility, kept?.start_datetime], ['Doctor', null, 'private', child.start_datetime]);
    assert.ok(db.prepare('SELECT 1 FROM reminders WHERE id = ?').get(reminder), 'with its reminder');
    assert.ok((await titles(ANNA.call)).includes('Doctor'));
    assert.ok(!(await titles(BEN.call)).includes('Doctor'));
    assert.equal(Boolean(eventRow(id)), how === 'following');
    await ANNA.call('DELETE', `/calendar/${child.id}`);
    if (how === 'following') await ANNA.call('DELETE', `/calendar/${id}`);
  });
}

test('the kept occurrence takes a copy of the attachment of the series along', async () => {
  const file = { attachment_name: 'plan.pdf', attachment_data: `data:application/pdf;base64,${Buffer.from('%PDF-1.4 plan').toString('base64')}` };
  const { id, child } = await seriesWithPrivateOne(file);
  const source = eventRow(id).attachment_document_id;
  assert.ok(source);
  allow(BEN.id, 'module', 'documents', 'none');
  assert.equal((await BEN.call('DELETE', `/calendar/${id}`)).status, 204);
  db.prepare("DELETE FROM access_permissions WHERE subject_id = ? AND resource_key = 'documents'").run(String(BEN.id));
  const kept = eventRow(child.id);
  assert.ok(kept.attachment_document_id && kept.attachment_document_id !== source);
  const copy = db.prepare('SELECT created_by, visibility FROM family_documents WHERE id = ?').get(kept.attachment_document_id);
  assert.deepEqual([copy.created_by, copy.visibility], [ANNA.id, 'private'], 'as closed as the event it hangs on');
  assert.equal(db.prepare('SELECT visibility FROM family_documents WHERE id = ?').get(source).visibility, 'family');
  await ANNA.call('DELETE', `/calendar/${child.id}`);
});

test('a copy that fails stops the deletion with the answer of the storage', async () => {
  const file = { attachment_name: 'plan.pdf', attachment_data: `data:application/pdf;base64,${Buffer.from('%PDF-1.4 plan').toString('base64')}` };
  const { id, child } = await seriesWithPrivateOne(file);
  db.prepare("UPDATE family_documents SET storage_backend = 'local', storage_key = 'gone/plan.pdf' WHERE id = ?").run(eventRow(id).attachment_document_id);
  const res = await BEN.call('DELETE', `/calendar/${id}`);
  assert.deepEqual([res.status, res.body.storage_code], [502, 'DOCUMENT_STORAGE_READ_FAILED']);
  assert.equal(eventRow(child.id).recurrence_parent_id, id, 'nothing changed');
  assert.equal((await ANNA.call('DELETE', `/calendar/${id}`)).status, 204);
});

test('who sees the occurrence deletes it with the series', async () => {
  const { id, child } = await seriesWithPrivateOne();
  assert.equal((await ANNA.call('DELETE', `/calendar/${id}`)).status, 204);
  assert.equal(eventRow(child.id), undefined);
});

// --------------------------------------------------------------------------
// Tasks
// --------------------------------------------------------------------------
/** @param {any} call @param {object} body */
async function task(call, body) {
  const res = await call('POST', '/tasks', { category: 'household', ...body });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.data;
}
const taskRow = (/** @type {number} */ id) => db.prepare('SELECT * FROM tasks WHERE id = ?').get(id);

test('a task with a locked subtask of somebody else is not deleted, and says so', async () => {
  const parent = await task(KID.call, { title: 'Clean up' });
  const sub = await task(ANNA.call, { title: 'Wash the dishes', parent_task_id: parent.id });
  db.prepare('UPDATE tasks SET locked = 1 WHERE id = ?').run(sub.id);
  const res = await KID.call('DELETE', `/tasks/${parent.id}`);
  assert.deepEqual([res.status, res.body.reason], [403, 'task_locked']);
  assert.ok(taskRow(sub.id) && taskRow(parent.id));
  assert.equal((await ANNA.call('DELETE', `/tasks/${parent.id}`)).status, 200, 'who may delete the subtask may delete the task');
  assert.equal(taskRow(sub.id), undefined);
});

test('a subtask the person does not see stays as a task of its own', async () => {
  const eve = await member('eve');
  const parent = await task(KID.call, { title: 'Party', visibility: 'assignees', assigned_to: [ANNA.id, BEN.id] });
  const sub = await task(ANNA.call, {
    title: 'Buy the present', parent_task_id: parent.id, visibility: 'assignees', assigned_to: [BEN.id, eve.id], tags: ['gift'], points: 5, due_date: '2031-03-03',
  });
  const open = await task(ANNA.call, { title: 'Bake a cake', parent_task_id: parent.id });
  const older = await task(ANNA.call, { title: 'Last year' });
  db.prepare('UPDATE tasks SET recurrence_origin_id = ? WHERE id = ?').run(older.id, sub.id);
  const reminder = db.prepare("INSERT INTO reminders (entity_type, entity_id, remind_at, created_by) VALUES ('task', ?, '2031-03-01T08:00:00Z', ?)").run(sub.id, ANNA.id).lastInsertRowid;
  const readers = () => [ANNA, BEN, KID, eve].filter((who) => rowVisible(db, 'tasks', taskRow(sub.id), who.id)).map((who) => who.id);
  assert.deepEqual(readers(), [ANNA.id, BEN.id], 'before');

  const res = await KID.call('DELETE', `/tasks/${parent.id}`);
  assert.deepEqual([res.status, res.body], [200, { ok: true }], 'the answer says nothing');
  assert.equal(taskRow(open.id), undefined, 'the one the person sees goes along');
  const kept = taskRow(sub.id);
  assert.deepEqual([kept.parent_task_id, kept.recurrence_origin_id, kept.points, kept.assigned_to, kept.locked], [null, null, 5, BEN.id, 0]);
  assert.deepEqual(readers(), [ANNA.id, BEN.id], 'after: nobody new');
  assert.ok(db.prepare('SELECT 1 FROM reminders WHERE id = ?').get(reminder));
  assert.equal(db.prepare('SELECT tag FROM task_tags WHERE task_id = ?').get(sub.id).tag, 'gift');
  const listed = (await ANNA.call('GET', '/tasks')).body.data.map((/** @type {any} */ row) => row.id);
  assert.ok(listed.includes(sub.id), 'in the list of its owner');
  assert.equal((await ANNA.call('PUT', `/tasks/${sub.id}`, { title: 'Wrap the present' })).status, 200, 'and it can be edited');
  assert.equal((await BEN.call('PATCH', `/tasks/${sub.id}/status`, { status: 'done' })).status, 200, 'and ticked off');
});

test('a hidden subtask that is locked does not give itself away by a refusal', async () => {
  const parent = await task(KID.call, { title: 'Party' });
  const sub = await task(ANNA.call, { title: 'Surprise', parent_task_id: parent.id, visibility: 'private', locked: true });
  assert.equal((await KID.call('DELETE', `/tasks/${parent.id}`)).status, 200);
  assert.deepEqual([taskRow(sub.id).parent_task_id, taskRow(sub.id).locked], [null, 1]);
});

test('a detached subtask keeps the lock and the archive of its task', async () => {
  const parent = await task(KID.call, { title: 'Party', locked: true, visibility: 'all' });
  const sub = await task(KID.call, { title: 'Surprise', parent_task_id: parent.id });
  db.prepare("UPDATE tasks SET visibility = 'private', created_by = ? WHERE id = ?").run(ANNA.id, sub.id);
  assert.equal((await KID.call('PATCH', `/tasks/${parent.id}/archive`, { archived: true })).status, 200);
  assert.equal((await KID.call('DELETE', `/tasks/${parent.id}`)).status, 200);
  assert.equal(taskRow(sub.id).locked, 1);
  assert.ok(taskRow(sub.id).archived_at);
});

test('a mirrored subtask that is kept is not deleted on the server', async () => {
  const account = db.prepare("INSERT INTO caldav_accounts (name, caldav_url, username, password) VALUES ('x', 'https://dav.example.test', 'x', 'x')").run().lastInsertRowid;
  const parent = await task(KID.call, { title: 'Party' });
  const sub = await task(ANNA.call, { title: 'Surprise', parent_task_id: parent.id, visibility: 'private' });
  for (const id of [parent.id, sub.id]) {
    db.prepare("UPDATE tasks SET external_source = 'caldav', external_account_id = ?, external_uid = ? WHERE id = ?").run(account, `uid-${id}`, id);
  }
  assert.equal((await KID.call('DELETE', `/tasks/${parent.id}`)).status, 200);
  assert.ok(taskRow(sub.id));
  assert.equal(db.prepare('SELECT 1 FROM caldav_todo_pending_deletions WHERE uid = ?').get(`uid-${sub.id}`), undefined);
});

const WEEKLY = { title: 'Bins', due_date: '2031-03-05', start_date: '2031-03-03', is_recurring: true, recurrence_rule: 'FREQ=WEEKLY', tags: ['out'] };
/** Ticks a new weekly task of Anna off and returns it with its follow-up. */
async function tickedOff(/** @type {object} */ extra = {}) {
  const first = await task(ANNA.call, { ...WEEKLY, assigned_to: [ANNA.id], ...extra });
  assert.equal((await KID.call('PATCH', `/tasks/${first.id}/status`, { status: 'done' })).status, 200);
  const next = db.prepare('SELECT * FROM tasks WHERE recurrence_origin_id = ?').get(first.id);
  assert.ok(next, 'the next one');
  return { first, next };
}
const reopen = async (/** @type {any} */ first) => assert.equal((await KID.call('PATCH', `/tasks/${first.id}/status`, { status: 'open' })).status, 200);

test('reopening a recurring task keeps a next one that somebody worked on', async () => {
  const set = (/** @type {string} */ sql) => (/** @type {number} */ id) => db.prepare(`UPDATE tasks SET ${sql} WHERE id = ?`).run(id);
  const cases = /** @type {[string, (id: number) => unknown][]} */ ([
    ['private', set("visibility = 'private'")], ['locked', set('locked = 1')], ['renamed', set("title = 'Bins and glass'")],
    ['described', set("description = 'Behind the house'")], ['moved', set("due_date = '2031-03-14'")], ['started earlier', set("start_date = '2031-03-09'")],
    ['another rhythm', set("recurrence_rule = 'FREQ=DAILY'")],
    ['somebody else', (id) => db.prepare('UPDATE task_assignments SET user_id = ? WHERE task_id = ?').run(BEN.id, id)],
    ['tagged', (id) => db.prepare("INSERT INTO task_tags (task_id, tag, tag_key) VALUES (?, 'glass', 'glass')").run(id)],
    ['commented', async (id) => assert.equal((await ANNA.call('POST', `/tasks/${id}/comments`, { comment: 'The blue one' })).status, 201)],
  ]);
  for (const [what, work] of cases) {
    const { first, next } = await tickedOff();
    await work(next.id);
    await reopen(first);
    assert.ok(taskRow(next.id), what);
  }
});

test('an untouched next one goes when the task is opened again', async () => {
  for (const extra of [
    {}, { recurrence_from_completion: true }, { due_date: null, start_date: null, recurrence_from_completion: true }, { due_date: '2020-01-01', start_date: null },
    { assigned_to: [ANNA.id, BEN.id] }, { rotation_mode: 'round_robin', rotation_pool: [ANNA.id, BEN.id] }, { visibility: 'all', locked: true, points: 3 },
  ]) {
    const { first, next } = await tickedOff(extra);
    await reopen(first);
    assert.equal(taskRow(next.id), undefined, JSON.stringify(extra));
  }
  // The edit form changes and reopens in one request.
  const { first, next } = await tickedOff();
  const saved = await ANNA.call('PUT', `/tasks/${first.id}`, { ...WEEKLY, title: 'Paper bins', assigned_to: [BEN.id], tags: ['paper'], due_date: '2031-04-01', status: 'open' });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.equal(taskRow(next.id), undefined, 'edit form');
});

test('a next one that leads the series of another app stays when somebody closed it, and goes when only that app changed it', async () => {
  const account = db.prepare("INSERT INTO caldav_accounts (name, caldav_url, username, password) VALUES ('y', 'https://dav2.example.test', 'y', 'y')").run().lastInsertRowid;
  for (const [change, stays] of /** @type {[string, boolean][]} */ ([["visibility = 'private'", true], ["title = 'From the phone', due_date = '2031-05-05'", false]])) {
    const { first, next } = await tickedOff();
    db.prepare(`UPDATE tasks SET external_source = 'caldav', external_account_id = ?, external_uid = ?, external_rrule = 'FREQ=WEEKLY', ${change} WHERE id = ?`)
      .run(account, `phone-${next.id}`, next.id);
    await reopen(first);
    assert.equal(Boolean(taskRow(next.id)), stays, change);
    assert.equal(taskRow(first.id).external_uid, stays ? null : `phone-${next.id}`);
  }
});
