/**
 * Test: change numbers of tasks and calendar (#2994), GET /dashboard/versions
 * Purpose: an open wall display or page learns within one poll that another
 *        device changed something. Runs through the real server
 *        (test/server-ready.js): session auth, module gates, token scopes and
 *        the display gates are part of the answer.
 * Run: node --test test/test-live-changes.js
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

// @ts-expect-error express ships no types
import express from 'express';

import { startTestServer, cookieHeader } from './server-ready.js';

const { baseUrl: BASE } = await startTestServer({
  name: 'live-changes',
  env: { SESSION_SECRET: 'test-live-changes-secret-minimum-32-chars' },
});
const { default: dbmod } = await import('../server/db.js').then((m) => ({ default: m }));
const db = dbmod.get();

await fetch(`${BASE}/api/v1/auth/setup`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ username: 'admin', display_name: 'Admin', password: 'adminpass123' }),
});

/** @param {string} username @param {string} password */
async function login(username, password) {
  const res = await fetch(`${BASE}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
  assert.equal(res.status, 200, `login ${username}`);
  const cookie = cookieHeader(res.headers.get('set-cookie'));
  const me = await (await fetch(`${BASE}/api/v1/auth/me`, { headers: { Cookie: cookie } })).json();
  return { cookie, csrfToken: me.csrfToken };
}

const admin = await login('admin', 'adminpass123');

// The API answers 300 requests a minute per address, and this file asks more.
let requests = 0;

/** @param {{ cookie: string, csrfToken: string }} session */
function as(session) {
  const common = { 'Content-Type': 'application/json', Cookie: session.cookie, 'X-CSRF-Token': session.csrfToken };
  return async (/** @type {string} */ method, /** @type {string} */ path, /** @type {unknown} */ body = undefined) => {
    const headers = { ...common, 'X-Forwarded-For': `10.0.${Math.floor(requests++ / 250)}.1` };
    const res = await fetch(`${BASE}/api/v1${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, headers: res.headers, body: await res.json().catch(() => null) };
  };
}
const call = as(admin);

async function versions(send = call) {
  const r = await send('GET', '/dashboard/versions');
  assert.equal(r.status, 200);
  return Object.fromEntries(r.body.data.map((/** @type {{ area: string, version: number }} */ row) => [row.area, row.version]));
}

/** Runs `write` and returns which areas moved (1) or not (0): how far says nothing. */
async function moved(/** @type {() => unknown} */ write) {
  const before = await versions();
  await write();
  const after = await versions();
  return {
    tasks: Math.sign(after.tasks - before.tasks),
    calendar: Math.sign(after.calendar - before.calendar),
    rewards: Math.sign(after.rewards - before.rewards),
  };
}

const run = (/** @type {string} */ sql, /** @type {unknown[]} */ ...args) => db.prepare(sql).run(...args);
const insert = (/** @type {string} */ sql) => Number(/** @type {{ id: number }} */ (db.prepare(`${sql} RETURNING id`).get()).id);
const newTask = () => insert("INSERT INTO tasks (title, created_by) VALUES ('Feed the cat', 1)");
const newEvent = () => insert("INSERT INTO calendar_events (title, start_datetime, created_by) VALUES ('Dentist', '2030-01-02T10:00', 1)");

test('the versions route answers one number per area', async () => {
  const now = await versions();
  assert.deepEqual(Object.keys(now).sort(), ['calendar', 'rewards', 'tasks']);
});

test('a task that is added, ticked off or deleted moves the tasks number', async () => {
  let id = 0;
  assert.ok((await moved(() => { id = newTask(); })).tasks > 0, 'insert');
  assert.ok((await moved(() => call('PATCH', `/tasks/${id}/status`, { status: 'done' }))).tasks > 0, 'tick off');
  assert.ok((await moved(() => run('DELETE FROM tasks WHERE id = ?', id))).tasks > 0, 'delete');
});

test('who is assigned, a completion and a tag move the tasks number', async () => {
  const id = newTask();
  const each = {
    'assignment added': () => run('INSERT INTO task_assignments (task_id, user_id) VALUES (?, 1)', id),
    'assignment removed': () => run('DELETE FROM task_assignments WHERE task_id = ?', id),
    'completion added': () => run("INSERT INTO task_completions (task_id, series_id, user_id, completed_at) VALUES (?, ?, 1, '2030-01-01T10:00:00Z')", id, id),
    'completion changed': () => run("UPDATE task_completions SET completed_at = '2030-01-01T11:00:00Z' WHERE task_id = ?", id),
    'completion removed': () => run('DELETE FROM task_completions WHERE task_id = ?', id),
    'tag added': () => run("INSERT INTO task_tags (task_id, tag, tag_key) VALUES (?, 'Pets', 'pets')", id),
    'tag removed': () => run('DELETE FROM task_tags WHERE task_id = ?', id),
  };
  for (const [name, write] of Object.entries(each)) {
    const by = await moved(write);
    assert.ok(by.tasks > 0, name);
    assert.equal(by.calendar, 0, `${name} leaves the calendar alone`);
  }
});

test('a reward booking moves the rewards number', async () => {
  const id = newTask();
  const each = {
    'reward booked': () => run("INSERT INTO reward_ledger (user_id, delta, type, task_id) VALUES (1, 5, 'earn', ?)", id),
    'reward changed': () => run('UPDATE reward_ledger SET delta = 6 WHERE task_id = ?', id),
    'reward removed': () => run('DELETE FROM reward_ledger WHERE task_id = ?', id),
  };
  for (const [name, write] of Object.entries(each)) {
    assert.deepEqual(await moved(write), { tasks: 0, calendar: 0, rewards: 1 }, name);
  }
});

test('an event, its people and its skipped days move the calendar number', async () => {
  let id = 0;
  const each = {
    'event added': () => { id = newEvent(); },
    'event moved': () => run("UPDATE calendar_events SET start_datetime = '2030-01-03T10:00' WHERE id = ?", id),
    'assignment added': () => run('INSERT INTO event_assignments (event_id, user_id) VALUES (?, 1)', id),
    'assignment removed': () => run('DELETE FROM event_assignments WHERE event_id = ?', id),
    'day skipped': () => run("INSERT INTO calendar_event_exceptions (event_id, exception_date) VALUES (?, '2030-01-09')", id),
    'skip changed': () => run("UPDATE calendar_event_exceptions SET exception_date = '2030-01-16' WHERE event_id = ?", id),
    'skip removed': () => run('DELETE FROM calendar_event_exceptions WHERE event_id = ?', id),
    'event deleted': () => run('DELETE FROM calendar_events WHERE id = ?', id),
  };
  for (const [name, write] of Object.entries(each)) {
    const by = await moved(write);
    assert.ok(by.calendar > 0, name);
    assert.equal(by.tasks, 0, `${name} leaves the tasks alone`);
  }
});

// What a CalDAV/ICS run and the outbound push write that no screen shows.
const BOOKKEEPING = {
  tasks: ['updated_at', 'outbound_dirty', 'outbound_attempts', 'seen_on_server'],
  calendar_events: ['updated_at', 'external_object_url', 'outbound_dirty', 'outbound_attempts',
    'outbound_snapshot', 'seen_on_server', 'feed_original'],
};

test('a sync run that writes a row back unchanged, or only its own bookkeeping, moves nothing', async () => {
  const task = newTask();
  const event = newEvent();
  const by = await moved(() => {
    run('UPDATE tasks SET title = title, status = status WHERE id = ?', task);
    run('UPDATE tasks SET outbound_dirty = 1, outbound_attempts = 2 WHERE id = ?', task);
    run('UPDATE calendar_events SET title = title, start_datetime = start_datetime WHERE id = ?', event);
    run("UPDATE calendar_events SET outbound_dirty = 1, external_object_url = 'x' WHERE id = ?", event);
  });
  assert.deepEqual(by, { tasks: 0, calendar: 0, rewards: 0 });
});

test('a task that got its address on the server moves the number: it now names its reminder list (#3800)', async () => {
  const task = newTask();
  const by = await moved(() => run("UPDATE tasks SET external_object_url = 'https://dav.example/garden/1.ics' WHERE id = ?", task));
  assert.deepEqual(by, { tasks: 1, calendar: 0, rewards: 0 });
});

test('a calendar move that is queued or given up moves the number: the event is shown under the target (#3939)', async () => {
  const event = newEvent();
  for (const target of ['https://dav.example/garden/', null]) {
    const by = await moved(() => run('UPDATE calendar_events SET outbound_move_to = ?, outbound_attempts = 0 WHERE id = ?', target, event));
    assert.deepEqual(by, { tasks: 0, calendar: 1, rewards: 0 }, String(target));
  }
});

test('the name and colour an event takes from its calendar move the number, a sync run without news does not', async () => {
  const own = insert("INSERT INTO local_calendars (name, color, is_default, sort_order) VALUES ('Garden', '#112233', 0, 9)");
  const synced = insert("INSERT INTO external_calendars (source, external_id, name, color) VALUES ('caldav', 'https://dav.example/work/', 'Work', '#445566')");
  run("INSERT INTO calendar_events (title, start_datetime, created_by, external_source, calendar_ref_id) VALUES ('Shift', '2030-01-02T10:00', 1, 'caldav', ?)", synced);
  const upsert = (/** @type {string} */ color) => run(`INSERT INTO external_calendars (source, external_id, name, color)
    VALUES ('caldav', 'https://dav.example/work/', 'Work', ?)
    ON CONFLICT(source, external_id) DO UPDATE SET name = excluded.name, color = excluded.color`, color);
  const moves = {
    'own calendar renamed': () => run("UPDATE local_calendars SET name = 'Yard' WHERE id = ?", own),
    'own calendar recoloured': () => run("UPDATE local_calendars SET color = '#000000' WHERE id = ?", own),
    'own calendar removed': () => run('DELETE FROM local_calendars WHERE id = ?', own),
    'synced calendar recoloured': () => upsert('#778899'),
  };
  for (const [name, write] of Object.entries(moves)) assert.deepEqual(await moved(write), { tasks: 0, calendar: 1, rewards: 0 }, name);
  assert.deepEqual(await moved(() => upsert('#778899')), { tasks: 0, calendar: 0, rewards: 0 }, 'the same again');
});

test('writing back what is already there moves nothing, and a rolled back write neither', async () => {
  const { withTx } = await import('../server/db/tx.ts');
  const [task, event] = [newTask(), newEvent()];
  run('INSERT INTO task_assignments (task_id, user_id) VALUES (?, 1)', task);
  run('INSERT INTO event_assignments (event_id, user_id) VALUES (?, 1)', event);
  const still = { tasks: 0, calendar: 0, rewards: 0 };
  assert.deepEqual(await moved(() => {
    run('INSERT OR IGNORE INTO task_assignments (task_id, user_id) VALUES (?, 1)', task);
    run('INSERT OR IGNORE INTO event_assignments (event_id, user_id) VALUES (?, 1)', event);
  }), still, 'the same people again');
  assert.deepEqual(await moved(() => assert.throws(() => withTx(db, () => {
    run("UPDATE tasks SET title = 'Never' WHERE id = ?", task);
    throw new Error('no');
  }))), still, 'rolled back');
});

test('saving a task unchanged with the same assignee and tags moves nothing', async () => {
  const created = await call('POST', '/tasks', { title: 'Water plants', assigned_to: [1], tags: ['garden'] });
  assert.equal(created.status, 201);
  const id = created.body.data.id;
  const payload = { title: 'Water plants', assigned_to: [1], tags: ['garden'] };
  const put = async (/** @type {Record<string, unknown>} */ body) => {
    const res = await call('PUT', `/tasks/${id}`, body);
    assert.equal(res.status, 200);
    return res;
  };
  const still = { tasks: 0, calendar: 0, rewards: 0 };

  assert.deepEqual(await moved(() => put(payload)), still, 'unchanged PUT');
  assert.equal(
    (await moved(() => put({ ...payload, tags: ['Garden'] }))).tasks,
    1,
    'tag casing change still writes'
  );
  assert.deepEqual(
    await moved(() => put({ ...payload, tags: ['Garden'] })),
    still,
    'unchanged PUT after tag rename'
  );
});

test('every column of a watched row table is either watched or listed as bookkeeping', () => {
  // A new column that a screen shows must join the trigger (in a new migration).
  for (const [table, skipped] of Object.entries({ ...BOOKKEEPING, reward_redemptions: ['updated_at', 'catalog_id'], task_rotation_pool: /** @type {string[]} */ ([]),
    reward_catalog: ['created_by', 'created_at', 'updated_at'], reward_participants: ['created_at', 'updated_at'] })) {
    const { sql } = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = ?").get(`trg_live_${table}_au`);
    for (const { name } of db.prepare(`PRAGMA table_info(${table})`).all()) {
      assert.equal(sql.includes(`NEW.${name} IS NOT OLD.${name}`), !skipped.includes(name), `${table}.${name}`);
    }
  }
});

// --------------------------------------------------------------------------
// Who may ask
// --------------------------------------------------------------------------
test('without a session the versions are refused', async () => {
  assert.equal((await fetch(`${BASE}/api/v1/dashboard/versions`)).status, 401);
});

test('a member without the tasks module is not told that tasks moved', async () => {
  const created = await call('POST', '/auth/users', { username: 'kid', display_name: 'Kid', password: 'kidpass12345' });
  assert.equal(created.status, 201);
  assert.equal((await call('PUT', `/permissions/user/${created.body.user.id}`, { modules: { tasks: 'none' } })).status, 200);
  assert.deepEqual(Object.keys(await versions(as(await login('kid', 'kidpass12345')))), ['calendar', 'rewards']);
});

test('a paired wall display reads the areas, and gets a receipt for its own tick', async () => {
  const display = await call('POST', '/displays', { display_name: 'Kitchen' });
  const issued = await call('POST', `/displays/${display.body.data.id}/pairing-code`, {});
  const paired = await fetch(`${BASE}/api/v1/displays/pair`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code: issued.body.data.code }),
  });
  const credential = String(paired.headers.get('set-cookie')).match(/yuvomi\.display=[^;]+/)?.[0]
    ?? String(paired.headers.get('set-cookie')).split(';')[0];
  const res = await fetch(`${BASE}/api/v1/dashboard/versions`, { headers: { Cookie: credential } });
  assert.equal(res.status, 200);
  assert.deepEqual((await res.json()).data.map((/** @type {{ area: string }} */ row) => row.area), ['calendar', 'rewards', 'tasks']);

  // The app's start: a safe request hands out the session and its CSRF token.
  const start = await fetch(`${BASE}/api/v1/preferences`, { headers: { Cookie: credential } });
  const cookie = `${credential}; ${cookieHeader(start.headers.get('set-cookie'))}`;
  const lea = await call('POST', '/auth/users', { username: 'lea', display_name: 'Lea', password: 'leapass12345' });
  const member = lea.body.user.id;
  const tick = await fetch(`${BASE}/api/v1/tasks/${newTask()}/status`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Cookie: cookie, 'X-CSRF-Token': String(start.headers.get('x-csrf-token')) },
    body: JSON.stringify({ status: 'done', done_by_user_id: member }),
  });
  assert.equal(tick.status, 200);
  assert.match(tick.headers.get('x-live-receipt') ?? '', /^tasks:\d+:\d+$/);
});

// --------------------------------------------------------------------------
// What a number may reveal: only the rows its reader sees
// --------------------------------------------------------------------------
test('what a member may not see never moves their numbers', async () => {
  const made = await call('POST', '/auth/users', { username: 'max', display_name: 'Max', password: 'maxpass12345' });
  const max = made.body.user.id;
  const asMax = as(await login('max', 'maxpass12345'));
  /** Which of Max's and the admin's numbers moved. */
  const who = async (/** @type {() => unknown} */ write) => {
    const [a, m] = [await versions(), await versions(asMax)];
    await write();
    const [a2, m2] = [await versions(), await versions(asMax)];
    const diff = (/** @type {any} */ x, /** @type {any} */ y) => Object.keys(y).filter((key) => y[key] !== x[key]);
    return { admin: diff(a, a2), max: diff(m, m2) };
  };
  const mine = (/** @type {string} */ area) => ({ admin: [area], max: [] });
  const both = (/** @type {string} */ area) => ({ admin: [area], max: [area] });

  let task = 0;
  assert.deepEqual(await who(() => { task = insert("INSERT INTO tasks (title, created_by, visibility) VALUES ('Gift', 1, 'private')"); }), mine('tasks'), 'private task added');
  assert.deepEqual(await who(() => run("UPDATE tasks SET status = 'done' WHERE id = ?", task)), mine('tasks'), 'private task ticked');
  assert.deepEqual(await who(() => run("INSERT INTO task_tags (task_id, tag, tag_key) VALUES (?, 'a', 'a')", task)), mine('tasks'), 'tag on it');
  assert.deepEqual(await who(() => run('INSERT INTO task_assignments (task_id, user_id) VALUES (?, ?)', task, max)), mine('tasks'), 'assigned, still private');
  assert.deepEqual(await who(() => run("UPDATE tasks SET visibility = 'assignees' WHERE id = ?", task)), both('tasks'), 'now shown to the assignee');
  assert.deepEqual(await who(() => run('DELETE FROM task_assignments WHERE task_id = ?', task)), both('tasks'), 'the one taken off learns it is gone');
  assert.deepEqual(await who(() => run("UPDATE tasks SET title = 'Gift 2' WHERE id = ?", task)), mine('tasks'), 'hidden again');
  // A subtask is never more visible than its parent.
  assert.deepEqual(await who(() => run("INSERT INTO tasks (title, created_by, parent_task_id) VALUES ('wrap', 1, ?)", task)), mine('tasks'), 'subtask of a private task');
  assert.deepEqual(await who(() => run('DELETE FROM tasks WHERE id = ?', task)), mine('tasks'), 'deleted with its subtask');

  let event = 0;
  assert.deepEqual(await who(() => { event = insert("INSERT INTO calendar_events (title, start_datetime, created_by, visibility) VALUES ('Surprise', '2030-02-02T10:00', 1, 'private')"); }), mine('calendar'), 'private event');
  assert.deepEqual(await who(() => run("INSERT INTO calendar_event_exceptions (event_id, exception_date) VALUES (?, '2030-02-09')", event)), mine('calendar'), 'skipped day');
  assert.deepEqual(await who(() => run('DELETE FROM calendar_events WHERE id = ?', event)), mine('calendar'), 'private event deleted');

  const synced = insert("INSERT INTO external_calendars (source, external_id, name) VALUES ('google', 'mine@example.invalid', 'Mine')");
  const rename = (/** @type {string} */ name) => () => run('UPDATE external_calendars SET name = ? WHERE id = ?', name, synced);
  assert.deepEqual(await who(rename('Mine 1')), { admin: [], max: [] }, 'a synced calendar without events');
  run("INSERT INTO calendar_events (title, start_datetime, created_by, visibility, external_source, calendar_ref_id) VALUES ('Doctor', '2030-02-05T10:00', 1, 'private', 'google', ?)", synced);
  assert.deepEqual(await who(rename('Mine 2')), mine('calendar'), 'a synced calendar with private events only');
  run("INSERT INTO calendar_events (title, start_datetime, created_by, external_source, target_google_calendar_id) VALUES ('Party', '2030-02-06T10:00', 1, 'local', 'mine@example.invalid')");
  assert.deepEqual(await who(rename('Mine 3')), both('calendar'), 'and with an event for everyone that is still to be sent there');

  const sub = insert("INSERT INTO ics_subscriptions (name, url, created_by, shared) VALUES ('Work', 'https://example.invalid/a.ics', 1, 0)");
  const feedEvent = () => run("INSERT INTO calendar_events (title, start_datetime, created_by, external_source, subscription_id) VALUES ('Shift', '2030-02-03T10:00', 1, 'ics', ?)", sub);
  assert.deepEqual(await who(feedEvent), mine('calendar'), 'event of an unshared feed');
  const assignedShift = insert(`INSERT INTO calendar_events (title, start_datetime, created_by, external_source, subscription_id, visibility)
    VALUES ('Shift', '2030-02-04T10:00', 1, 'ics', ${sub}, 'assignees')`);
  assert.deepEqual(await who(() => run('INSERT INTO event_assignments (event_id, user_id) VALUES (?, ?)', assignedShift, max)),
    mine('calendar'), 'assigned to an event of an unshared feed: it stays hidden, so nothing moves');
  assert.deepEqual(await who(() => run('UPDATE ics_subscriptions SET shared = 1 WHERE id = ?', sub)), both('calendar'), 'feed shared');
  assert.deepEqual(await who(() => run('UPDATE ics_subscriptions SET shared = 0 WHERE id = ?', sub)), both('calendar'), 'feed taken back');
  assert.deepEqual(await who(() => run('DELETE FROM ics_subscriptions WHERE id = ?', sub)), mine('calendar'), 'unshared feed removed');

  // Money of the allowance is between the child and the admins.
  assert.deepEqual(await who(() => run("INSERT INTO reward_ledger (user_id, delta, type, unit, currency) VALUES (1, 100, 'bonus', 'money', 'EUR')")), mine('rewards'));
});

test('the triggers and the row rule name the same readers, for every kind of row', async () => {
  // Migration 307 carries a copy of the rule. Both ways are asked about the same row: whose number
  // moved, and who may read it. A row the copy knows and the rule does not would tell somebody of a
  // write they cannot see; the other way round their screen stays old.
  const { readerRowVisible, readerVisibleWhere, rowReader } = await import('../server/authorize/index.ts');
  const account = (/** @type {string} */ name) => insert(`INSERT INTO users (username, display_name, password_hash) VALUES ('m-${name}', '${name}', 'x')`);
  const [owner, helper, other, former, wall] = ['owner', 'helper', 'other', 'former', 'wall'].map(account);
  run("UPDATE users SET deactivated_at = '2030-01-01T00:00:00Z' WHERE id = ?", former);
  run('INSERT INTO display_accounts (user_id, created_by) VALUES (?, 1)', wall);
  const readers = [1, owner, helper, other, former, wall];
  const levels = ['all', 'assignees', 'private'];
  // The app never offers a display as an assignee, but such rows exist: it reads as the wall all the same.
  const people = [[], [helper], [former, helper], [helper, wall]];
  const readerOf = (/** @type {number} */ user) => rowReader({ authUserId: user, authMethod: user === wall ? 'display' : 'session' });

  const { liveVersions } = await import('../server/services/live-versions.ts');
  const numbers = (/** @type {string} */ area) => new Map(readers.map((id) => [id, liveVersions(db, /** @type {any} */ ({ authUserId: id })).find((row) => row.area === area)?.version]));
  /** The readers whose number of `area` moved. */
  const told = (/** @type {string} */ area, /** @type {() => unknown} */ write) => {
    const before = numbers(area);
    write();
    const after = numbers(area);
    return readers.filter((id) => (after.get(id) ?? 0) !== (before.get(id) ?? 0));
  };
  const load = (/** @type {string} */ table, /** @type {number} */ id) => db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id);
  let rows = 0;
  /** Changed, then deleted: the same readers learn of both. */
  const compare = (/** @type {string} */ area, /** @type {string} */ table, /** @type {number} */ id, /** @type {number[]} */ expected, /** @type {string} */ name) => {
    assert.deepEqual(told(area, () => run(`UPDATE ${table} SET title = title || '.' WHERE id = ?`, id)), expected, `${name}, changed`);
    assert.deepEqual(told(area, () => run(`DELETE FROM ${table} WHERE id = ?`, id)), expected, `${name}, deleted`);
    rows += 1;
  };

  const addTask = (/** @type {string} */ visibility, /** @type {number[]} */ assigned, /** @type {number | null} */ parent = null, creator = owner) => {
    const id = insert(`INSERT INTO tasks (title, created_by, visibility, parent_task_id) VALUES ('t', ${creator}, '${visibility}', ${parent})`);
    for (const user of assigned) run('INSERT INTO task_assignments (task_id, user_id) VALUES (?, ?)', id, user);
    return id;
  };
  const compareTask = (/** @type {number} */ id, /** @type {string} */ name) => {
    const row = load('tasks', id);
    const expected = readers.filter((user) => readerRowVisible(db, readerOf(user), 'tasks', row));
    compare('tasks', 'tasks', id, expected, name);
  };
  for (const visibility of levels) {
    for (const assigned of people) {
      const name = `${visibility} task, assigned to ${assigned.length}`;
      compareTask(addTask(visibility, assigned), name);
      for (const own of levels) {
        // Somebody else's sub-step: its creator does not see it past the parent.
        const parent = addTask(visibility, assigned);
        compareTask(addTask(own, [other], parent, helper), `${own} sub-step of a ${name}`);
      }
    }
  }

  const feed = (/** @type {number} */ shared) => insert(`INSERT INTO ics_subscriptions (name, url, created_by, shared) VALUES ('f', 'https://example.invalid/${shared}.ics', ${other}, ${shared})`);
  const calendar = insert(`INSERT INTO local_calendars (name, color, created_by, default_visibility) VALUES ('Own', '#123456', ${owner}, 'private')`);
  const origins = {
    'an event': "'local', NULL, NULL",
    'an event of a shared feed': `'ics', ${feed(1)}, NULL`,
    'an event of an unshared feed': `'ics', ${feed(0)}, NULL`,
    'an event of a calendar that starts private': `'local', NULL, ${calendar}`,
  };
  const feedRule = (/** @type {number} */ user, /** @type {number} */ id) => !!db.prepare(`SELECT 1 FROM calendar_events e WHERE e.id = @id AND ${readerVisibleWhere(readerOf(user), 'ics_subscriptions', 'e', '@me')}`).get({ id, me: user });
  for (const [origin, values] of Object.entries(origins)) {
    for (const visibility of levels) {
      for (const assigned of people) {
        const id = insert(`INSERT INTO calendar_events (title, start_datetime, created_by, visibility, external_source, subscription_id, local_calendar_id)
          VALUES ('e', '2030-04-01T10:00', ${owner}, '${visibility}', ${values})`);
        for (const user of assigned) run('INSERT INTO event_assignments (event_id, user_id) VALUES (?, ?)', id, user);
        const row = load('calendar_events', id);
        const expected = readers.filter((user) => readerRowVisible(db, readerOf(user), 'events', row) && feedRule(user, id));
        compare('calendar', 'calendar_events', id, expected, `${origin}, ${visibility}, assigned to ${assigned.length}`);
      }
    }
  }
  assert.equal(rows, 12 * 4 + 4 * 12);

  // Money is never read by a display, not even its own (moneyVisibleSql()).
  for (const [unit, expected] of /** @type {[string, number[]][]} */ ([['money', [1]], ['points', readers]])) {
    assert.deepEqual(told('rewards', () => run("INSERT INTO reward_ledger (user_id, delta, type, unit, currency) VALUES (?, 5, 'bonus', ?, ?)", wall, unit, unit === 'money' ? 'EUR' : null)), expected, `${unit} booked for a display`);
  }
});

test('every watched table tells the readers of its reading query, before and after the write, and nobody else', async () => {
  const { readerRowVisible, readerVisibleWhere, rowReader, taskReader } = await import('../server/authorize/index.ts');
  const { liveVersions } = await import('../server/services/live-versions.ts');
  const { completionFeed } = await import('../server/services/task-completions.js');
  const { default: rewardsRouter } = await import('../server/routes/rewards.js');
  const { calendarSources } = await import('../server/services/calendar-selection.js');
  const { moneyParams, moneyReader, moneyVisibleSql } = await import('../server/services/reward-money.js');
  const [owner, helper, other, wall] = ['owner', 'helper', 'other', 'wall'].map((name) => insert(`INSERT INTO users (username, display_name, password_hash) VALUES ('w-${name}', '${name}', 'x')`));
  run('INSERT INTO display_accounts (user_id, created_by) VALUES (?, 1)', wall);
  const accounts = [1, owner, helper, other, wall];
  const request = (/** @type {number} */ user) => /** @type {any} */ ({ authUserId: user, authRole: user === 1 ? 'admin' : 'member', authMethod: user === wall ? 'display' : 'session' });
  const numbers = (/** @type {string} */ area) => accounts.map((user) => liveVersions(db, /** @type {any} */ ({ authUserId: user })).find((row) => row.area === area)?.version);
  /** @type {string[]} */
  const wrong = [];
  /** @type {Set<string>} */
  const tables = new Set();
  const step = (/** @type {string} */ table, /** @type {string} */ area, /** @type {(user: number) => boolean} */ reads, /** @type {string} */ name, /** @type {() => unknown} */ write) => {
    tables.add(table);
    const [before, saw] = [numbers(area), accounts.map(reads)];
    write();
    compare(table, name, [before, saw], [numbers(area), accounts.map(reads)]);
  };
  const compare = (/** @type {string} */ table, /** @type {string} */ name, /** @type {[unknown[], boolean[]]} */ [before, saw], /** @type {[unknown[], boolean[]]} */ [after, see]) => {
    const told = accounts.filter((_, i) => after[i] !== before[i]);
    const expected = accounts.filter((_, i) => saw[i] || see[i]);
    if (told.join() !== expected.join()) wrong.push(`${table}, ${name}: told ${told}, expected ${expected}`);
  };

  const feedOf = (/** @type {number} */ shared) => insert(`INSERT INTO ics_subscriptions (name, url, created_by, shared) VALUES ('w', 'https://example.invalid/w${shared}.ics', ${other}, ${shared})`);
  const feeds = [null, feedOf(0), feedOf(1)];
  // What GET /tasks/completions lists, and GET /rewards/ledger through the route itself (#3969).
  const completionListed = (/** @type {number} */ taskId) => (/** @type {number} */ user) =>
    completionFeed(db, { reader: taskReader(request(user)), limit: 200 }).entries.some((/** @type {{ task_id: number }} */ entry) => entry.task_id === taskId);
  const reads = {
    tasks: (/** @type {number} */ id) => (/** @type {number} */ user) => {
      const row = db.prepare('SELECT * FROM tasks WHERE id = ?').get(id);
      return !!row && readerRowVisible(db, rowReader(request(user)), 'tasks', row);
    },
    calendar: (/** @type {number} */ id) => (/** @type {number} */ user) => {
      const reader = rowReader(request(user));
      return !!db.prepare(`SELECT 1 FROM calendar_events e WHERE e.id = @id AND ${readerVisibleWhere(reader, 'events', 'e', '@me')}
        AND ${readerVisibleWhere(reader, 'ics_subscriptions', 'e', '@me')}`).get({ id, me: user });
    },
  };
  const rowsOf = {
    tasks: [null, 'all', 'assignees', 'private'].map((parent) => ({ parent })),
    calendar: feeds.map((feed) => ({ feed })),
  };
  for (const visibility of ['all', 'assignees', 'private']) for (const assigned of [[], [helper], [helper, wall]]) {
    for (const area of /** @type {('tasks' | 'calendar')[]} */ (['tasks', 'calendar'])) for (const origin of /** @type {any[]} */ (rowsOf[area])) {
      const tasks = area === 'tasks';
      const [table, link, key] = tasks ? ['tasks', 'task_assignments', 'task_id'] : ['calendar_events', 'event_assignments', 'event_id'];
      const parent = origin.parent ? insert(`INSERT INTO tasks (title, created_by, visibility) VALUES ('p', ${other}, '${origin.parent}')`) : null;
      if (parent) run('INSERT INTO task_assignments (task_id, user_id) VALUES (?, ?)', parent, helper);
      const id = tasks
        ? insert(`INSERT INTO tasks (title, created_by, visibility, parent_task_id) VALUES ('t', ${owner}, '${visibility}', ${parent})`)
        : insert(`INSERT INTO calendar_events (title, start_datetime, created_by, visibility, external_source, subscription_id) VALUES ('e', '2030-04-03T10:00', ${owner}, '${visibility}', '${origin.feed ? 'ics' : 'local'}', ${origin.feed})`);
      for (const user of assigned) run(`INSERT INTO ${link} (${key}, user_id) VALUES (?, ?)`, id, user);
      const name = `${visibility}, assigned ${assigned.length}, ${JSON.stringify(origin)}`;
      const go = (/** @type {string} */ of, /** @type {string} */ what, /** @type {string} */ sql, /** @type {any[]} */ ...args) => step(of, area, reads[area](id), `${name}: ${what}`, () => run(sql, ...args));

      const completion = (/** @type {string} */ what, /** @type {string} */ sql, /** @type {any[]} */ ...args) => step('task_completions', area, completionListed(id), `${name}: ${what}`, () => run(sql, ...args));

      if (tasks) {
        go('task_tags', 'added', "INSERT INTO task_tags (task_id, tag, tag_key) VALUES (?, 'A', 'a')", id);
        go('task_tags', 'changed', "UPDATE task_tags SET tag = 'B' WHERE task_id = ?", id);
        go('task_tags', 'removed', 'DELETE FROM task_tags WHERE task_id = ?', id);
        completion('added', "INSERT INTO task_completions (task_id, series_id, user_id, completed_at) VALUES (?, ?, 1, '2030-01-02T10:00:00Z')", id, id);
        completion('changed', "UPDATE task_completions SET completed_at = '2030-01-03T10:00:00Z' WHERE task_id = ?", id);
        completion('removed', 'DELETE FROM task_completions WHERE task_id = ?', id);
        go('task_rotation_pool', 'added', 'INSERT INTO task_rotation_pool (task_id, user_id, position) VALUES (?, ?, 0)', id, helper);
        go('task_rotation_pool', 'changed', 'UPDATE task_rotation_pool SET position = 1 WHERE task_id = ?', id);
        go('task_rotation_pool', 'removed', 'DELETE FROM task_rotation_pool WHERE task_id = ?', id);
      } else {
        go('calendar_event_exceptions', 'added', "INSERT INTO calendar_event_exceptions (event_id, exception_date) VALUES (?, '2030-05-01')", id);
        go('calendar_event_exceptions', 'changed', "UPDATE calendar_event_exceptions SET exception_date = '2030-05-02' WHERE event_id = ?", id);
        go('calendar_event_exceptions', 'removed', 'DELETE FROM calendar_event_exceptions WHERE event_id = ?', id);
      }
      go(link, 'added', `INSERT INTO ${link} (${key}, user_id) VALUES (?, ?)`, id, other);
      go(link, 'handed on', `UPDATE ${link} SET user_id = 1 WHERE ${key} = ? AND user_id = ?`, id, other);
      go(link, 'removed', `DELETE FROM ${link} WHERE ${key} = ? AND user_id = 1`, id);
      for (const next of ['private', 'assignees', 'all', visibility]) {
        if (db.prepare(`SELECT visibility FROM ${table} WHERE id = ?`).get(id).visibility !== next) go(table, `now ${next}`, `UPDATE ${table} SET visibility = ? WHERE id = ?`, next, id);
      }
      for (const creator of [other, wall, owner]) go(table, `creator ${creator}`, `UPDATE ${table} SET created_by = ? WHERE id = ?`, creator, id);
      if (parent) go(table, 'on its own', 'UPDATE tasks SET parent_task_id = NULL WHERE id = ?', id);
      go(table, 'deleted', `DELETE FROM ${table} WHERE id = ?`, id);
    }
  }

  // The catalogue of the calendars names a feed to whoever may see it.
  for (const shared of [0, 1]) {
    const feed = /** @type {number} */ (feeds[shared + 1]);
    const listed = (/** @type {number} */ user) => calendarSources(db, user, { reader: rowReader(request(user)) }).some((source) => source.key === `sub:${feed}`);
    step('ics_subscriptions', 'calendar', listed, 'renamed', () => run("UPDATE ics_subscriptions SET name = 'x' WHERE id = ?", feed));
    step('ics_subscriptions', 'calendar', listed, 'shared or taken back', () => run('UPDATE ics_subscriptions SET shared = 1 - shared WHERE id = ?', feed));
    step('ics_subscriptions', 'calendar', listed, 'deleted', () => run('DELETE FROM ics_subscriptions WHERE id = ?', feed));
  }
  const own = insert(`INSERT INTO local_calendars (name, color, created_by) VALUES ('W', '#123456', ${owner})`);
  const ownListed = (/** @type {number} */ user) => calendarSources(db, user, { reader: rowReader(request(user)) }).some((source) => source.key === `local:${own}`);
  step('local_calendars', 'calendar', ownListed, 'renamed', () => run("UPDATE local_calendars SET name = 'X' WHERE id = ?", own));
  step('local_calendars', 'calendar', ownListed, 'deleted', () => run('DELETE FROM local_calendars WHERE id = ?', own));

  // Points are asked of GET /rewards/ledger itself, as each account; money follows moneyVisibleSql().
  const app = express();
  app.use((/** @type {any} */ req, /** @type {any} */ _res, /** @type {() => void} */ next) => { Object.assign(req, request(Number(req.headers['x-as']))); next(); });
  app.use('/api/v1/rewards', rewardsRouter);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  try {
    for (const unit of ['points', 'money']) for (const user of [helper, wall, 1]) {
      let entry = 0;
      const listed = async (/** @type {number} */ account) => {
        if (unit === 'points') {
          const res = await fetch(`http://127.0.0.1:${server.address().port}/api/v1/rewards/ledger?limit=500`, { headers: { 'X-As': String(account) } });
          assert.equal(res.status, 200);
          return (await res.json()).data.some((/** @type {{ id: number }} */ row) => row.id === entry);
        }
        const reader = moneyReader(request(account));
        return !!db.prepare(`SELECT 1 FROM reward_ledger l WHERE l.id = @entry AND ${moneyVisibleSql(reader, 'l.user_id')}`).get({ entry, ...moneyParams(reader) });
      };
      const look = async () => /** @type {[unknown[], boolean[]]} */ ([numbers('rewards'), await Promise.all(accounts.map(listed))]);
      const each = {
        booked: () => { entry = insert(`INSERT INTO reward_ledger (user_id, delta, type, unit, currency) VALUES (${user}, 5, 'bonus', '${unit}', ${unit === 'money' ? "'EUR'" : 'NULL'})`); },
        changed: () => run('UPDATE reward_ledger SET delta = 6 WHERE id = ?', entry),
        'handed on': () => run('UPDATE reward_ledger SET user_id = ? WHERE id = ?', other, entry),
        removed: () => run('DELETE FROM reward_ledger WHERE id = ?', entry),
      };
      tables.add('reward_ledger');
      for (const [what, write] of Object.entries(each)) {
        const before = await look();
        write();
        const after = await look();
        assert.ok(before[1].includes(true) || after[1].includes(true), `${unit} ${what}: reach, somebody reads the row`);
        compare('reward_ledger', `${unit} ${what}`, before, after);
      }
    }

    // The catalogue and who takes part, as GET /rewards answers each account (#3982).
    const ask = async (/** @type {number} */ account, /** @type {string} */ path) => {
      const res = await fetch(`http://127.0.0.1:${server.address().port}/api/v1/rewards/${path}`, { headers: { 'X-As': String(account) } });
      assert.equal(res.status, 200);
      return (await res.json()).data;
    };
    let item = 0;
    const offered = async (/** @type {number} */ account) => (await ask(account, 'catalog?all=1')).some((/** @type {{ id: number }} */ row) => row.id === item);
    const enrolled = async (/** @type {number} */ account) => (await ask(account, 'overview')).balances.some((/** @type {{ id: number }} */ row) => row.id === helper);
    const add = (/** @type {number} */ active) => () => { item = insert(`INSERT INTO reward_catalog (name, cost, is_active) VALUES ('Cinema', 5, ${active})`); };
    const change = (/** @type {string} */ set) => () => run(`UPDATE reward_catalog SET ${set} WHERE id = ?`, item);
    const drop = () => run('DELETE FROM reward_catalog WHERE id = ?', item);
    const takesPart = (/** @type {number} */ on) => () => run('INSERT INTO reward_participants (user_id, enabled) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET enabled = excluded.enabled', helper, on);
    /** @type {[string, (account: number) => Promise<boolean>, string, () => unknown, number[]][]} */
    const steps = [
      ['reward_catalog', offered, 'offered', add(1), accounts],
      ['reward_catalog', offered, 'dearer', change('cost = 6'), accounts],
      ['reward_catalog', offered, 'given a picture', () => run('UPDATE reward_catalog SET picture_id = ? WHERE id = ?', insert("INSERT INTO reward_pictures (data) VALUES ('p')"), item), accounts],
      ['reward_catalog', offered, 'taken off', change('is_active = 0'), accounts],
      ['reward_catalog', offered, 'renamed while off', change("name = 'Theatre'"), [1]],
      ['reward_catalog', offered, 'offered again', change('is_active = 1'), accounts],
      ['reward_catalog', offered, 'removed', drop, accounts],
      ['reward_catalog', offered, 'added while off', add(0), [1]],
      ['reward_catalog', offered, 'removed while off', drop, [1]],
      ['reward_catalog', offered, 'one that was redeemed, added while off', add(0), [1]],
      ['reward_catalog', offered, 'removed, though once redeemed', drop, [1]],
      ['reward_participants', enrolled, 'not enrolled, kept', takesPart(0), []],
      ['reward_participants', enrolled, 'enrolled', takesPart(1), accounts],
      ['reward_participants', enrolled, 'a goal', () => run('UPDATE reward_participants SET goal_catalog_id = ? WHERE user_id = ?', item, helper), accounts],
      ['reward_participants', enrolled, 'switched off', takesPart(0), accounts],
      ['reward_participants', enrolled, 'enrolled again', takesPart(1), accounts],
      ['reward_participants', enrolled, 'removed', () => run('DELETE FROM reward_participants WHERE user_id = ?', helper), accounts],
    ];
    // The request keeps its name and icon; who sees no reward that is off hears nothing of it going.
    const redeemed = () => run("INSERT INTO reward_redemptions (user_id, catalog_id, reward_name, cost, status) VALUES (?, ?, 'r', 5, 'fulfilled')", helper, item);
    for (const [table, listed, what, write, expected] of steps) {
      if (what === 'removed, though once redeemed') redeemed();
      if (what === 'a goal') add(1)();
      tables.add(table);
      const look = async () => /** @type {[unknown[], boolean[]]} */ ([numbers('rewards'), await Promise.all(accounts.map(listed))]);
      const before = await look();
      write();
      const after = await look();
      assert.deepEqual(accounts.filter((_, at) => before[1][at] || after[1][at]), expected, `${table} ${what}: who reads the row`);
      compare(table, what, before, after);
    }
  } finally { server.close(); }

  // A waiting reward is counted for everyone (GET /rewards/overview), money as moneyVisibleSql() says.
  for (const kind of ['reward', 'withdrawal', 'deposit']) for (const user of [helper, wall, 1]) {
    let entry = 0;
    const listed = (/** @type {number} */ account) => {
      const reader = moneyReader(request(account));
      return !!db.prepare(`SELECT 1 FROM reward_redemptions r WHERE r.id = @entry AND (r.kind = 'reward' OR ${moneyVisibleSql(reader, 'r.user_id')})`).get({ entry, ...moneyParams(reader) });
    };
    const go = (/** @type {string} */ what, /** @type {() => unknown} */ write) => step('reward_redemptions', 'rewards', listed, `${kind} of ${user} ${what}`, write);
    go('asked for', () => { entry = insert(`INSERT INTO reward_redemptions (user_id, reward_name, cost, kind, currency) VALUES (${user}, 'r', 5, '${kind}', ${kind === 'reward' ? 'NULL' : "'EUR'"})`); });
    go('decided', () => run("UPDATE reward_redemptions SET status = 'fulfilled' WHERE id = ?", entry));
    go('given a picture', () => run('UPDATE reward_redemptions SET picture_id = ? WHERE id = ?', insert("INSERT INTO reward_pictures (data) VALUES ('p')"), entry));
    go('handed on', () => run('UPDATE reward_redemptions SET user_id = ? WHERE id = ?', other, entry));
    go('removed', () => run('DELETE FROM reward_redemptions WHERE id = ?', entry));
  }

  // The name, colour and picture of a member stand on every area, for everyone.
  for (const area of ['tasks', 'calendar', 'rewards']) {
    step('users', area, () => true, `${area}: renamed`, () => run('UPDATE users SET display_name = ? WHERE id = ?', `for ${area}`, owner));
  }
  assert.deepEqual(wrong.slice(0, 12), [], `${wrong.length} steps`);

  // external_calendars has its own case below.
  const watched = db.prepare("SELECT DISTINCT tbl_name FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'trg_live_%'").all().map((/** @type {any} */ row) => row.tbl_name);
  assert.deepEqual([...tables, 'external_calendars'].sort(), watched.sort());
});

test('a synced calendar tells whoever sees an event under it, as the reading queries resolve it', async () => {
  const { readerRowVisible, rowReader } = await import('../server/authorize/index.ts');
  const { SOURCE_CALENDAR_JOIN } = await import('../server/services/calendar-events.js');
  const { liveVersions } = await import('../server/services/live-versions.ts');
  const [owner, helper, wall] = ['owner', 'helper', 'wall'].map((name) => insert(`INSERT INTO users (username, display_name, password_hash) VALUES ('c-${name}', '${name}', 'x')`));
  run('INSERT INTO display_accounts (user_id, created_by) VALUES (?, 1)', wall);
  const readers = [owner, helper, wall];
  const readerOf = (/** @type {number} */ user) => rowReader({ authUserId: user, authMethod: user === wall ? 'display' : 'session' });
  const number = (/** @type {number} */ user) => liveVersions(db, /** @type {any} */ ({ authUserId: user })).find((row) => row.area === 'calendar')?.version;

  // The same id at two providers: only the provider tells the calendars apart.
  const calendar = (/** @type {string} */ source, /** @type {string} */ external) => insert(`INSERT INTO external_calendars (source, external_id, name, color) VALUES ('${source}', '${external}', 'n', '#123456')`);
  const calendars = [calendar('google', 'r-one'), calendar('google', 'r-two'), calendar('caldav', 'r-one'), calendar('caldav', 'r-two')];
  const event = insert(`INSERT INTO calendar_events (title, start_datetime, created_by, visibility) VALUES ('e', '2030-04-02T10:00', ${owner}, 'assignees')`);
  for (const user of [helper, wall]) run('INSERT INTO event_assignments (event_id, user_id) VALUES (?, ?)', event, user);

  // `src` gives an event its source, `ec` the name and colour it takes over (calendar_ref_id).
  const shownUnder = db.prepare(`SELECT src.id AS source, e.calendar_ref_id AS taken FROM calendar_events e ${SOURCE_CALENDAR_JOIN} WHERE e.id = ?`);
  const readersOf = (/** @type {number} */ id) => {
    const { source, taken } = shownUnder.get(event);
    if (source !== id && taken !== id) return [];
    const row = db.prepare('SELECT * FROM calendar_events WHERE id = ?').get(event);
    return readers.filter((user) => readerRowVisible(db, readerOf(user), 'events', row));
  };
  /** @type {string[]} */
  const wrong = [];
  let rows = 0;
  const check = (/** @type {string} */ name, /** @type {number} */ id, /** @type {() => unknown} */ write) => {
    const [before, saw] = [readers.map(number), readersOf(id)];
    write();
    const [after, see] = [readers.map(number), readersOf(id)];
    const told = readers.filter((_, i) => after[i] !== before[i]);
    const expected = readers.filter((user) => saw.includes(user) || see.includes(user));
    if (told.join() !== expected.join()) wrong.push(`${name}: told ${told}, expected ${expected}`);
    rows += 1;
  };
  for (const source of ['local', 'google', 'caldav']) for (const ref of [null, calendars[1], calendars[2]])
    for (const move of [null, 'r-one', 'r-gone']) for (const google of [null, 'r-one', 'r-two']) for (const caldav of [null, 'r-one', 'r-two']) {
      run(`UPDATE calendar_events SET external_source = ?, calendar_ref_id = ?, outbound_move_to = ?, target_google_calendar_id = ?, target_caldav_calendar_url = ? WHERE id = ?`,
        source, ref, move, google, caldav, event);
      const state = `${source} ref ${ref && calendars.indexOf(ref)} move ${move} google ${google} caldav ${caldav}`;
      for (const [i, id] of calendars.entries()) {
        check(`${state}, renamed ${i}`, id, () => run("UPDATE external_calendars SET name = name || '.' WHERE id = ?", id));
      }
      const [first] = calendars;
      check(`${state}, other id`, first, () => run("UPDATE external_calendars SET external_id = 'r-other' WHERE id = ?", first));
      check(`${state}, own id again`, first, () => run("UPDATE external_calendars SET external_id = 'r-one' WHERE id = ?", first));
      if (ref !== null || move !== null || google !== 'r-one') continue;
      // Gone and back: the same id, so that both readings ask about the same calendar.
      check(`${state}, removed`, first, () => run('DELETE FROM external_calendars WHERE id = ?', first));
      check(`${state}, connected`, first, () => run("INSERT INTO external_calendars (id, source, external_id, name) VALUES (?, 'google', 'r-one', 'n')", first));
    }
  assert.deepEqual(wrong.slice(0, 12), [], `${wrong.length} of ${rows}`);
  assert.equal(rows, 3 * 81 * 6 + 3 * 3 * 2);
});

// --------------------------------------------------------------------------
// The receipt of an own write
// --------------------------------------------------------------------------
test('a write answers what it moved itself, a read answers nothing', async () => {
  const id = newTask();
  const before = await versions();
  const tick = await call('PATCH', `/tasks/${id}/status`, { status: 'done' });
  const after = await versions();
  assert.equal(tick.headers.get('x-live-receipt'), `tasks:${before.tasks}:${after.tasks}`);

  const event = await call('POST', '/calendar', { title: 'Party', start_datetime: '2030-03-01T18:00', end_datetime: '2030-03-01T20:00' });
  assert.equal(event.status, 201);
  assert.match(String(event.headers.get('x-live-receipt')), new RegExp(`^calendar:${after.calendar}:\\d+$`));

  assert.equal((await call('GET', '/tasks')).headers.get('x-live-receipt'), null);
});

test('when the numbers cannot be counted, the write itself still goes through', async () => {
  const id = newTask();
  // What a full disk or a locked file does to the counting: it fails, before the write and after it.
  db.exec("CREATE TRIGGER no_settling BEFORE DELETE ON live_change_touched BEGIN SELECT RAISE(ABORT, 'no counting'); END");
  try {
    const both = await call('PATCH', `/tasks/${id}/status`, { status: 'done' });
    assert.equal(both.status, 200, 'cannot be counted before the write');
    assert.equal(both.headers.get('x-live-receipt'), null);
    run('DROP TRIGGER no_settling');
    await versions();
    db.exec("CREATE TRIGGER no_settling BEFORE DELETE ON live_change_touched BEGIN SELECT RAISE(ABORT, 'no counting'); END");
    const after = await call('PATCH', `/tasks/${id}/status`, { status: 'open' });
    assert.equal(after.status, 200, 'cannot be counted after the write');
    assert.equal(after.headers.get('x-live-receipt'), null);
    assert.equal(db.prepare('SELECT status FROM tasks WHERE id = ?').get(id).status, 'open');
  } finally {
    db.exec('DROP TRIGGER IF EXISTS no_settling');
  }
  const told = await versions();
  assert.deepEqual(await versions(), told, 'the notes were kept and counted once');
});

test('a handler that waits before it answers gets no receipt: another write may lie in between', async () => {
  const { liveReceipt } = await import('../server/middleware/live-receipt.ts');
  const app = express();
  app.use((/** @type {any} */ req, /** @type {unknown} */ _res, /** @type {() => void} */ next) => { req.authUserId = 1; next(); });
  app.use(liveReceipt);
  app.post('/now', (/** @type {unknown} */ _req, /** @type {any} */ res) => { newTask(); res.json({}); });
  app.post('/later', async (/** @type {unknown} */ _req, /** @type {any} */ res) => {
    await new Promise((resolve) => setImmediate(resolve));
    newTask();
    res.json({});
  });
  const server = app.listen(0, '127.0.0.1');
  try {
    await new Promise((resolve) => server.once('listening', resolve));
    const at = `http://127.0.0.1:${server.address().port}`;
    assert.match(String((await fetch(`${at}/now`, { method: 'POST' })).headers.get('x-live-receipt')), /^tasks:\d+:\d+$/);
    assert.equal((await fetch(`${at}/later`, { method: 'POST' })).headers.get('x-live-receipt'), null);
  } finally {
    server.close();
  }
});

test('visibility and people changed in one step: the state in between moves nobody\'s number', async () => {
  const { liveVersions } = await import('../server/services/live-versions.ts');
  const [bob, carol] = ['bob', 'carol'].map((name) => insert(`INSERT INTO users (username, display_name, password_hash) VALUES ('s-${name}', '${name}', 'x')`));
  const names = new Map([[bob, 'bob'], [carol, 'carol']]);
  const number = (/** @type {number} */ user, /** @type {string} */ area) => liveVersions(db, /** @type {any} */ ({ authUserId: user })).find((row) => row.area === area)?.version;
  const kinds = [
    { area: 'tasks', path: '/tasks', link: 'task_assignments (task_id', body: { title: 'Gift' },
      add: (/** @type {string} */ v, /** @type {number} */ who) => insert(`INSERT INTO tasks (title, created_by, visibility, assigned_to) VALUES ('Gift', 1, '${v}', ${who})`) },
    { area: 'calendar', path: '/calendar', link: 'event_assignments (event_id', body: { title: 'Surprise', start_datetime: '2030-03-01T10:00', end_datetime: '2030-03-01T11:00' },
      add: (/** @type {string} */ v, /** @type {number} */ who) => insert(`INSERT INTO calendar_events (title, start_datetime, end_datetime, created_by, visibility, assigned_to) VALUES ('Surprise', '2030-03-01T10:00', '2030-03-01T11:00', 1, '${v}', ${who})`) },
  ];
  const states = ['private', 'assignees', 'all'].flatMap((visibility) => [bob, carol].map((who) => ({ visibility, who })));
  const sees = (/** @type {{ visibility: string, who: number }} */ state, /** @type {number} */ user) => state.visibility === 'all' || (state.visibility === 'assignees' && state.who === user);
  const label = (/** @type {{ visibility: string, who: number }} */ state) => `${state.visibility}/${names.get(state.who)}`;
  /** @type {string[]} */
  const wrong = [];
  for (const { area, path, link, body, add } of kinds) {
    for (const from of states) for (const to of states) {
      if (from === to) continue;
      const id = add(from.visibility, from.who);
      run(`INSERT INTO ${link}, user_id) VALUES (?, ?)`, id, from.who);
      const before = [bob, carol].map((user) => number(user, area));
      const put = await call('PUT', `${path}/${id}`, { ...body, visibility: to.visibility, assigned_to: [to.who] });
      assert.equal(put.status, 200, JSON.stringify(put.body));
      assert.equal(put.body.data.visibility, to.visibility);
      [bob, carol].forEach((user, i) => {
        const moved = number(user, area) !== before[i];
        if (moved !== (sees(from, user) || sees(to, user))) wrong.push(`${area} ${label(from)} -> ${label(to)}: ${names.get(user)} ${moved ? 'moved' : 'did not move'}`);
      });
    }
  }
  assert.deepEqual(wrong, []);
});

test('whatever the order of the writes in a transaction, only the readers before and after are told', async () => {
  const { withTx } = await import('../server/db/tx.ts');
  const { rowVisible } = await import('../server/authorize/index.ts');
  const { liveVersions } = await import('../server/services/live-versions.ts');
  const [owner, bob, carol] = ['owner', 'bob', 'carol'].map((name) => insert(`INSERT INTO users (username, display_name, password_hash) VALUES ('o-${name}', '${name}', 'x')`));
  const readers = [owner, bob, carol];
  const numbers = () => readers.map((id) => liveVersions(db, /** @type {any} */ ({ authUserId: id })).map((row) => row.version).join());
  const seenBy = (/** @type {string} */ kind, /** @type {string} */ table, /** @type {number[]} */ ids) => readers.map((id) => ids.some((row) => rowVisible(db, /** @type {'tasks' | 'events'} */ (kind), db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(row), id)));
  for (const { kind, table, link, key, columns, values } of [
    { kind: 'tasks', table: 'tasks', link: 'task_assignments', key: 'task_id', columns: '', values: '' },
    { kind: 'events', table: 'calendar_events', link: 'event_assignments', key: 'event_id', columns: ', start_datetime', values: ", '2030-05-01T10:00'" },
  ]) {
    for (const from of ['private', 'assignees']) for (const to of ['private', 'assignees']) for (const first of ['visibility', 'people', 'sub-step']) {
      if (first === 'sub-step' && kind !== 'tasks') continue;
      const id = insert(`INSERT INTO ${table} (title, created_by, visibility${columns}) VALUES ('x', ${owner}, '${from}'${values})`);
      run(`INSERT INTO ${link} (${key}, user_id) VALUES (?, ?)`, id, bob);
      const sub = first === 'sub-step' ? [insert(`INSERT INTO tasks (title, created_by, parent_task_id) VALUES ('y', ${owner}, ${id})`)] : [];
      const steps = [
        () => run(`UPDATE ${table} SET visibility = ? WHERE id = ?`, to, id),
        // A sub-step written while its task is half changed.
        () => sub.forEach((one) => run("UPDATE tasks SET title = 'z' WHERE id = ?", one)),
        () => run(`DELETE FROM ${link} WHERE ${key} = ?`, id),
        () => run(`INSERT INTO ${link} (${key}, user_id) VALUES (?, ?)`, id, carol),
      ];
      if (first === 'people') steps.push(/** @type {any} */ (steps.shift()));
      const [before, saw] = [numbers(), seenBy(kind, table, [id, ...sub])];
      withTx(db, () => { for (const step of steps) step(); });
      const [after, see] = [numbers(), seenBy(kind, table, [id, ...sub])];
      assert.deepEqual(after.map((n, i) => n !== before[i]), saw.map((was, i) => was || see[i]), `${kind}, ${from} to ${to}, ${first} first`);
    }
    // Named first and taken off again: nobody outside may read it at either end.
    const id = insert(`INSERT INTO ${table} (title, created_by, visibility${columns}) VALUES ('x', ${owner}, 'assignees'${values})`);
    const before = numbers();
    withTx(db, () => {
      run(`INSERT INTO ${link} (${key}, user_id) VALUES (?, ?)`, id, carol);
      run(`UPDATE ${table} SET visibility = 'private' WHERE id = ?`, id);
    });
    assert.deepEqual(numbers().map((n, i) => n !== before[i]), [true, false, false], `${kind}, named and closed in one step`);
  }
});

// --------------------------------------------------------------------------
// Members, rotation order, requests and rewards (migration 311)
// --------------------------------------------------------------------------
const ALL = { tasks: 1, calendar: 1, rewards: 1 };
const STILL = { tasks: 0, calendar: 0, rewards: 0 };

test('a new name, colour or picture of a member moves every area, through the real routes (#3940)', async () => {
  const mira = await call('POST', '/auth/users', { username: 'mira', display_name: 'Mira', password: 'mirapass12345' });
  assert.equal(mira.status, 201);
  const own = as(await login('mira', 'mirapass12345'));
  const picture = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  for (const body of [{ display_name: 'Mira B' }, { avatar_color: '#112233' }, { avatar_data: picture }]) {
    const save = async () => assert.equal((await own('PATCH', '/auth/me/profile', body)).status, 200);
    assert.deepEqual(await moved(save), ALL, Object.keys(body)[0]);
    assert.deepEqual(await moved(save), STILL, `${Object.keys(body)[0]}, saved again unchanged`);
  }
});

test('signing in, a new password, another role or a feed address of a member moves nothing (#3940)', async () => {
  const noa = await call('POST', '/auth/users', { username: 'noa', display_name: 'Noa', password: 'noapass12345' });
  const id = noa.body.user.id;
  assert.deepEqual(await moved(() => login('noa', 'noapass12345')), STILL, 'signing in');
  const own = as(await login('noa', 'noapass12345'));
  assert.deepEqual(await moved(async () => {
    assert.equal((await own('PATCH', '/auth/me/password', { current_password: 'noapass12345', new_password: 'noapass67890' })).status, 200);
  }), STILL, 'a new password');
  for (const role of ['admin', 'member']) {
    assert.deepEqual(await moved(async () => {
      assert.equal((await call('PATCH', `/auth/users/${id}`, { username: 'noa', display_name: 'Noa', system_admin: role === 'admin' })).status, 200);
      assert.equal(db.prepare('SELECT role FROM users WHERE id = ?').get(id).role, role);
    }), STILL, `role ${role}`);
  }
  assert.deepEqual(await moved(() => run("UPDATE users SET calendar_feed_token = 'x' WHERE id = ?", id)), STILL, 'a feed address');
  // Nothing but these four columns counts, whatever joins the table later.
  const { sql } = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = 'trg_live_users_au'").get();
  assert.deepEqual([...sql.matchAll(/NEW\.(\w+) IS NOT OLD/g)].map((m) => m[1]), ['display_name', 'avatar_color', 'avatar_key', 'deactivated_at']);
});

test('a new rotation order alone moves the tasks, saving the same order again does not (#3944)', async () => {
  const { setRotation } = await import('../server/services/task-rotation.js');
  const [a, b] = ['pool-a', 'pool-b'].map((name) => insert(`INSERT INTO users (username, display_name, password_hash) VALUES ('${name}', '${name}', 'x')`));
  const task = newTask();
  const save = (/** @type {any[]} */ pool) => () => setRotation(db, task, { mode: 'round_robin', pool });
  save([a, b])();
  const tasksOnly = { ...STILL, tasks: 1 };
  assert.deepEqual(await moved(save([b, a])), tasksOnly, 'the other way round');
  assert.deepEqual(db.prepare('SELECT user_id FROM task_rotation_pool WHERE task_id = ? ORDER BY position').pluck().all(task), [b, a]);
  assert.deepEqual(await moved(save([b, a])), STILL, 'the same order again');
  assert.deepEqual(await moved(save([{ user_id: b, position: 0 }, { user_id: a, position: 1 }])), STILL, 'the same rows, as a follow-up task carries them');
  assert.deepEqual(await moved(save([{ user_id: b, position: 0 }, { user_id: a, position: 2 }])), tasksOnly, 'a gap in the positions');
  assert.deepEqual(await moved(save([b])), tasksOnly, 'one left out');
  assert.deepEqual(db.prepare('SELECT user_id, position FROM task_rotation_pool WHERE task_id = ?').all(task), [{ user_id: b, position: 0 }]);
  assert.deepEqual(await moved(save([])), tasksOnly, 'emptied');
});

test('through the route: a member who leaves is no longer named next, and the open pages are told (#3944)', async () => {
  const [a, b, c] = await Promise.all(['rota', 'rotb', 'rotc'].map(async (name) => (await call('POST', '/auth/users', { username: name, display_name: name, password: `${name}pass12345` })).body.user.id));
  const made = await call('POST', '/tasks', { title: 'Bins', due_date: '2030-01-07', is_recurring: true, recurrence_rule: 'FREQ=WEEKLY', assigned_to: [a], rotation_mode: 'round_robin', rotation_pool: [a, b, c] });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const next = async () => (await call('GET', `/tasks/${made.body.data.id}`)).body.data.rotation_next_user;
  assert.equal(await next(), b);
  // An account leaves a trace here, so the route deactivates it instead of deleting it.
  run('INSERT INTO tasks (title, created_by) VALUES (?, ?)', 'Trace', b);
  assert.deepEqual(await moved(async () => assert.equal((await call('DELETE', `/auth/users/${b}`)).status, 200)), ALL);
  assert.ok(db.prepare('SELECT deactivated_at FROM users WHERE id = ?').get(b)?.deactivated_at);
  assert.equal(await next(), c);
});

test('through the routes: a reward and who takes part move the rewards of everyone, a save of the same does not (#3982)', async () => {
  const rewardsOnly = { ...STILL, rewards: 1 };
  const kim = (await call('POST', '/auth/users', { username: 'kim', display_name: 'Kim', password: 'kimpass12345' })).body.user.id;
  let id = 0;
  assert.deepEqual(await moved(async () => { id = (await call('POST', '/rewards/catalog', { name: 'Ice cream', cost: 20 })).body.data.id; }), rewardsOnly, 'a new reward');
  const patch = (/** @type {object} */ body) => async () => assert.equal((await call('PATCH', `/rewards/catalog/${id}`, body)).status, 200);
  assert.deepEqual(await moved(patch({ cost: 25 })), rewardsOnly, 'another price');
  assert.deepEqual(await moved(patch({ cost: 25 })), STILL, 'the same price again');
  const enrol = (/** @type {boolean} */ enabled) => async () => assert.equal((await call('PUT', `/rewards/participants/${kim}`, { enabled })).status, 200);
  assert.deepEqual(await moved(enrol(true)), rewardsOnly, 'takes part');
  assert.deepEqual(await moved(enrol(true)), STILL, 'takes part already');
  assert.deepEqual(await moved(async () => assert.equal((await call('PUT', `/rewards/participants/${kim}/goal`, { catalog_id: id })).status, 200)), rewardsOnly, 'a goal');
  assert.ok((await moved(async () => assert.equal((await call('DELETE', `/rewards/catalog/${id}`)).status, 200))).rewards > 0, 'gone');
  assert.equal(db.prepare('SELECT goal_catalog_id FROM reward_participants WHERE user_id = ?').get(kim).goal_catalog_id, null, 'and with it the goal');
});

test('a second run of migration 311 leaves the same triggers', async () => {
  const { default: migration } = await import('../server/migrations/0311.ts');
  const triggers = () => db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'trigger' ORDER BY name").all();
  const before = triggers();
  assert.ok(before.some((/** @type {{ name: string }} */ row) => row.name === 'trg_live_users_au'));
  migration.up(db);
  // Migration 336 added this one comparison to two of them, which 311 cannot know.
  const picture = ' OR NEW.picture_id IS NOT OLD.picture_id';
  const later = before.filter((/** @type {{ sql: string }} */ row) => row.sql.includes(picture)).map((/** @type {{ name: string }} */ row) => row.name);
  assert.deepEqual(later, ['trg_live_reward_catalog_au', 'trg_live_reward_redemptions_au']);
  assert.deepEqual(triggers(), before.map((/** @type {{ name: string, sql: string }} */ row) => ({ ...row, sql: row.sql.replace(picture, '') })));
});
