/**
 * Test: what a member of the household sees and changes of the others
 * Purpose: one rule per place, asked at the real server (gates, rights and routes
 *          together): member lists, birthdays, inventory catalogs, subscriptions,
 *          occurrences with an audience of their own, the archive of a locked task,
 *          and the numbers that count private tasks. What a deletion keeps is in
 *          test:deleting-keeps-others.
 * Run: npm run test:household-visibility
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { startTestServer, cookieHeader } from './server-ready.js';

const { baseUrl: BASE } = await startTestServer({
  name: 'household-visibility',
  env: { SESSION_SECRET: 'test-household-visibility-secret-32-chars', RATE_LIMIT_MAX_ATTEMPTS: '100' },
});
const db = (await import('../server/db.js')).get();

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
const caller = (auth) => async (/** @type {string} */ method, /** @type {string} */ path, /** @type {any} */ body = undefined) => {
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

const ANNA = await member('anna', { phone: '+49 30 1234', email: 'anna@example.test', birth_date: '1985-04-03' });
const BEN = await member('ben', { phone: '+49 30 5678', email: 'ben@example.test', birth_date: '1984-05-06' });
const KID = await member('kid');
for (const key of ['calendar_edit_others', 'inventory_edit_others']) allow(KID.id, 'capability', key, 'none');

// --------------------------------------------------------------------------
// Members
// --------------------------------------------------------------------------
test('phone and email in the member lists follow the contacts, the birth date the calendar', async () => {
  const reader = await member('reader', { phone: '+49 30 9999', email: 'reader@example.test', birth_date: '2010-01-02' });
  const token = await admin('POST', '/auth/api-tokens', { name: 'family only', subject_user_id: ANNA.id, scopes: ['family:read'] });
  const lists = ['/family/members', '/auth/users'];
  const of = async (/** @type {any} */ call, /** @type {string} */ path, /** @type {number} */ id) => {
    const row = (await call('GET', path)).body.data.find((/** @type {any} */ r) => r.id === id);
    return [row.phone, row.email, row.birth_date];
  };
  const anna = ['+49 30 1234', 'anna@example.test', '1985-04-03'];
  const own = ['+49 30 9999', 'reader@example.test', '2010-01-02'];
  for (const path of lists) assert.deepEqual(await of(reader.call, path, ANNA.id), anna, path);

  allow(reader.id, 'module', 'contacts', 'none');
  for (const path of lists) {
    assert.deepEqual(await of(reader.call, path, ANNA.id), [null, null, '1985-04-03'], path);
    assert.deepEqual(await of(reader.call, path, reader.id), own, `${path}: the own data always`);
  }
  allow(reader.id, 'module', 'calendar', 'none');
  for (const path of lists) assert.deepEqual(await of(reader.call, path, ANNA.id), [null, null, null], path);
  assert.deepEqual(await of(admin, '/auth/users', ANNA.id), anna, 'an administrator edits them there');

  assert.equal(token.status, 201, JSON.stringify(token.body));
  const byToken = caller({ Authorization: `Bearer ${token.body.token}` });
  assert.deepEqual(await of(byToken, '/family/members', BEN.id), [null, null, null], 'a token by its scopes');
});

// --------------------------------------------------------------------------
// Entries of others: birthdays and inventory catalogs
// --------------------------------------------------------------------------
test('without the right to entries of others a birthday of theirs stays as it is', async () => {
  const made = await ANNA.call('POST', '/birthdays', { name: 'Grandma', birth_date: '1950-02-03' });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const id = made.body.data.id;
  const put = await KID.call('PUT', `/birthdays/${id}`, { name: 'Changed' });
  assert.deepEqual([put.status, put.body.reason], [403, 'not_owner']);
  assert.equal((await KID.call('DELETE', `/birthdays/${id}`)).status, 403);
  assert.equal(db.prepare('SELECT name FROM birthdays WHERE id = ?').get(id).name, 'Grandma');
  assert.equal((await BEN.call('PUT', `/birthdays/${id}`, { name: 'Granny' })).status, 200, 'with the right as before');
  const own = await KID.call('POST', '/birthdays', { name: 'Friend', birth_date: '2012-02-03' });
  assert.equal((await KID.call('PUT', `/birthdays/${own.body.data.id}`, { name: 'Best friend' })).status, 200);
  assert.equal((await KID.call('DELETE', `/birthdays/${own.body.data.id}`)).status, 204);
});

test('being named in a birthday gives no right to its calendar event (#2233)', async () => {
  const made = await ANNA.call('POST', '/birthdays', { name: 'Aunt Bea', birth_date: '1960-03-04', name_day: '09-20', person_ids: [KID.id] });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const { id, calendar_event_id: birthday, name_day_calendar_event_id: nameDay } = made.body.data;
  const assigned = (/** @type {number} */ event) => db.prepare('SELECT user_id FROM event_assignments WHERE event_id = ?').all(event).map((/** @type {any} */ row) => row.user_id);
  for (const event of [birthday, nameDay]) {
    assert.deepEqual(assigned(event), [KID.id], 'the calendar shows it under the named person');
    assert.equal((await KID.call('PUT', `/calendar/${event}`, { visibility: 'private' })).status, 403);
    assert.equal((await KID.call('DELETE', `/calendar/${event}`)).status, 403);
  }
  assert.equal(db.prepare('SELECT visibility FROM calendar_events WHERE id = ?').get(birthday).visibility, 'all');
  // Its author may, and that copies the first assignee into `assigned_to`: still no right, neither
  // on a local event nor on one that iCloud mirrors, where no sync ever clears the column.
  const read = async () => (await KID.call('GET', `/calendar/${birthday}`)).body.data;
  for (const mirrored of [false, true]) {
    if (mirrored) db.prepare("UPDATE calendar_events SET external_source = 'apple', external_calendar_id = 'x-1' WHERE id = ?").run(birthday);
    assert.equal((await ANNA.call('PUT', `/calendar/${birthday}`, { color: '#112233' })).status, 200, 'its author as before');
    assert.equal((await KID.call('PUT', `/calendar/${birthday}`, { title: 'Mine' })).status, 403, `mirrored: ${mirrored}`);
    assert.equal((await KID.call('DELETE', `/calendar/${birthday}`)).status, 403, `mirrored: ${mirrored}`);
    assert.equal((await read()).named_in_birthday, true, 'the client is told');
  }
  // Taken off again, nothing of it stays behind on the event.
  for (const people of [[BEN.id], []]) {
    db.prepare('UPDATE calendar_events SET assigned_to = ? WHERE id = ?').run(KID.id, birthday);
    db.prepare('INSERT OR IGNORE INTO event_assignments (event_id, user_id) VALUES (?, ?)').run(birthday, KID.id);
    assert.equal((await ANNA.call('PUT', `/birthdays/${id}`, { person_ids: people })).status, 200);
    assert.equal((await KID.call('PUT', `/calendar/${birthday}`, { title: 'Mine' })).status, 403, JSON.stringify(people));
  }
  await ANNA.call('PUT', `/birthdays/${id}`, { person_ids: [KID.id] });
  db.prepare("UPDATE calendar_events SET external_source = 'local', external_calendar_id = NULL WHERE id = ?").run(birthday);

  // The birthday of the account itself stays its own, named or not.
  db.prepare('UPDATE birthdays SET family_user_id = ? WHERE id = ?').run(KID.id, id);
  assert.equal((await read()).named_in_birthday, undefined);
  assert.equal((await KID.call('PUT', `/calendar/${birthday}`, { color: '#445566' })).status, 200);
  // And an event somebody was given by hand stays theirs to change.
  const byHand = await ANNA.call('POST', '/calendar', { title: 'Swimming', start_datetime: '2026-03-04T10:00:00Z', assigned_to: [KID.id] });
  assert.equal((await KID.call('PUT', `/calendar/${byHand.body.data.id}`, { title: 'Swim' })).status, 200);
});

test('a category or place that holds items of others is deleted only with the right to them', async () => {
  const cat = (await KID.call('POST', '/inventory/categories', { name: 'Tools' })).body.data;
  const loc = (await KID.call('POST', '/inventory/locations', { name: 'Cellar' })).body.data;
  const item = await ANNA.call('POST', '/inventory/items', { name: 'Drill', category: cat.key, location_id: loc.id });
  assert.equal(item.status, 201, JSON.stringify(item.body));
  for (const path of [`/inventory/categories/${cat.key}`, `/inventory/locations/${loc.id}`]) {
    const refused = await KID.call('DELETE', path);
    assert.deepEqual([refused.status, refused.body.reason], [403, 'inventory_holds_items_of_others'], path);
  }
  const row = db.prepare('SELECT category, location_id FROM inventory_items WHERE id = ?').get(item.body.data.id);
  assert.deepEqual([row.category, row.location_id], [cat.key, loc.id]);

  const freeCat = (await KID.call('POST', '/inventory/categories', { name: 'Toys' })).body.data;
  const freeLoc = (await KID.call('POST', '/inventory/locations', { name: 'Shelf' })).body.data;
  await KID.call('POST', '/inventory/items', { name: 'Ball', category: freeCat.key, location_id: freeLoc.id });
  assert.equal((await KID.call('DELETE', `/inventory/categories/${freeCat.key}`)).status, 200, 'own items only');
  assert.equal((await KID.call('DELETE', `/inventory/locations/${freeLoc.id}`)).status, 200);
  assert.equal((await BEN.call('DELETE', `/inventory/categories/${cat.key}`)).status, 200, 'with the right as before');
  assert.equal((await BEN.call('DELETE', `/inventory/locations/${loc.id}`)).status, 200);
});

// --------------------------------------------------------------------------
// Calendar subscriptions
// --------------------------------------------------------------------------
test('the address of a subscription belongs to who manages it', async () => {
  const add = (/** @type {string} */ name, /** @type {number} */ shared) => Number(db.prepare(`
    INSERT INTO ics_subscriptions (name, url, color, shared, created_by) VALUES (?, 'https://calendar.example.test/secret.ics', '#112233', ?, ?)
  `).run(name, shared, ANNA.id).lastInsertRowid);
  const shared = add('Shared', 1);
  const own = add('Own', 0);
  const urlOf = async (/** @type {any} */ call, /** @type {number} */ id) => (await call('GET', '/calendar/subscriptions')).body.data.find((/** @type {any} */ s) => s.id === id)?.url;
  assert.equal(await urlOf(KID.call, shared), undefined);
  assert.ok(await urlOf(ANNA.call, shared));

  // A private one does not exist for another member.
  for (const [method, path, body] of /** @type {[string, string, object?][]} */ ([
    ['PATCH', `/calendar/subscriptions/${own}`, {}], ['POST', `/calendar/subscriptions/${own}/sync`], ['DELETE', `/calendar/subscriptions/${own}`],
  ])) {
    const res = await KID.call(method, path, body);
    assert.deepEqual([res.status, res.body?.reason], [404, 'calendar_subscription_not_found'], `${method} ${path}`);
  }
  // An administrator can clean it up by id, but is not told its address.
  const cleared = await admin('PATCH', `/calendar/subscriptions/${own}`, {});
  assert.equal(cleared.status, 200);
  assert.doesNotMatch(JSON.stringify(cleared.body), /secret/);
  // Nor can they share it to read it afterwards: only the owner shares.
  assert.equal((await admin('PATCH', `/calendar/subscriptions/${own}`, { shared: true })).status, 403);
  assert.equal(await urlOf(admin, own), undefined);
  assert.equal((await admin('PATCH', `/calendar/subscriptions/${own}`, { name: 'Renamed', shared: false })).status, 200);
  assert.equal((await KID.call('PATCH', `/calendar/subscriptions/${shared}`, { name: 'X' })).status, 403, 'a shared one is known');
  const byAdmin = await admin('PATCH', `/calendar/subscriptions/${shared}`, { name: 'Ours' });
  assert.deepEqual([byAdmin.status, byAdmin.body.data.url], [200, 'https://calendar.example.test/secret.ics'], 'a shared one is theirs to manage');
  assert.ok(db.prepare('SELECT 1 FROM ics_subscriptions WHERE id = ?').get(own));
  assert.equal((await admin('DELETE', `/calendar/subscriptions/${own}`)).status, 204);
});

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
  return { id, slots };
}
const titles = async (/** @type {any} */ call) => (await call('GET', '/calendar?from=2031-03-01&to=2031-04-30')).body.data.map((/** @type {any} */ e) => e.title);

for (const how of ['series', 'following']) {
  test(`a new assignment or audience of the series (${how}) does not open an occurrence that was closed`, async () => {
    for (const change of ['assigned_to', 'visibility']) {
      const { id, slots } = await seriesWithPrivateOne({ assigned_to: [ANNA.id, BEN.id], visibility: 'assignees' });
      // Closed by its people or by its audience, the other half inherited.
      const child = db.prepare('SELECT * FROM calendar_events WHERE recurrence_parent_id = ?').get(id);
      const fields = change === 'assigned_to' ? ['title', 'visibility'] : ['title', 'assignments'];
      if (change === 'assigned_to') {
        db.prepare("UPDATE calendar_events SET visibility = 'assignees', overridden_fields = ? WHERE id = ?").run(JSON.stringify(fields), child.id);
        db.prepare("UPDATE calendar_events SET visibility = 'all' WHERE id = ?").run(id);
      } else {
        db.prepare("UPDATE calendar_events SET visibility = 'assignees', overridden_fields = ? WHERE id = ?").run(JSON.stringify(fields), child.id);
        db.prepare('DELETE FROM event_assignments WHERE event_id = ? AND user_id = ?').run(child.id, BEN.id);
      }
      const editor = change === 'assigned_to' ? await member(`helper-${how}`) : BEN;
      assert.ok(!(await titles(editor.call)).includes('Doctor'), `${change}: closed before`);
      const body = change === 'assigned_to' ? { assigned_to: [ANNA.id, BEN.id, editor.id] } : { visibility: 'all' };
      const res = how === 'series'
        ? await editor.call('PUT', `/calendar/${id}`, { title: 'Training', start_datetime: '2031-03-03T18:00', end_datetime: '2031-03-03T19:00', recurrence_rule: 'FREQ=WEEKLY', ...body })
        : await editor.call('PUT', `/calendar/${id}/occurrences/${encodeURIComponent(slots[1])}/following`, body);
      assert.ok([200, 201].includes(res.status), JSON.stringify(res.body));
      assert.ok(!(await titles(editor.call)).includes('Doctor'), `${change}: closed after`);
      assert.ok((await titles(ANNA.call)).includes('Doctor'));
      db.prepare('DELETE FROM calendar_events').run();
    }
  });
}

test('an event goes only to a Google or Outlook calendar that is offered', async () => {
  db.prepare("INSERT INTO google_calendar_selection (calendar_id, name, enabled) VALUES ('on@example.test', 'On', 1), ('off@example.test', 'Off', 0)").run();
  const event = { title: 'Dinner', start_datetime: '2031-05-05T18:00', end_datetime: '2031-05-05T19:00' };
  for (const target of ['off@example.test', 'unknown@example.test']) {
    assert.equal((await ANNA.call('POST', '/calendar', { ...event, target_google_calendar_id: target })).status, 400, target);
  }
  const made = await ANNA.call('POST', '/calendar', { ...event, target_google_calendar_id: 'on@example.test' });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const id = made.body.data.id;
  assert.equal((await ANNA.call('PUT', `/calendar/${id}`, { ...event, target_google_calendar_id: 'off@example.test' })).status, 400);
  db.prepare("UPDATE google_calendar_selection SET enabled = 0 WHERE calendar_id = 'on@example.test'").run();
  assert.equal((await ANNA.call('PUT', `/calendar/${id}`, { ...event, title: 'Supper', target_google_calendar_id: 'on@example.test' })).status, 200, 'an unchanged target stays');
  assert.equal((await ANNA.call('POST', '/calendar', { ...event, target_outlook_account_id: 77, target_outlook_calendar_id: 'nowhere' })).status, 400);

  const series = await ANNA.call('POST', '/calendar', { ...event, recurrence_rule: 'FREQ=WEEKLY' });
  const slot = '2031-05-12';
  const rows = (await ANNA.call('GET', '/calendar?from=2031-05-01&to=2031-05-31')).body.data;
  const key = rows.find((/** @type {any} */ e) => String(e.recurrence_id ?? '').startsWith(slot)).recurrence_id;
  assert.equal((await ANNA.call('PUT', `/calendar/${series.body.data.id}/occurrences/${encodeURIComponent(key)}/following`, { target_google_calendar_id: 'off@example.test' })).status, 400);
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

test('archiving over the status asks for the same right as the archive', async () => {
  const locked = await task(ANNA.call, { title: 'Homework', locked: true });
  const res = await KID.call('PATCH', `/tasks/${locked.id}/status`, { status: 'archived' });
  assert.deepEqual([res.status, res.body.reason], [403, 'task_locked']);
  assert.equal(taskRow(locked.id).archived_at, null);
  assert.equal((await KID.call('PATCH', `/tasks/${locked.id}/status`, { status: 'done' })).status, 200, 'ticking off stays open to all');
  assert.equal((await ANNA.call('PATCH', `/tasks/${locked.id}/status`, { status: 'archived' })).status, 200);
});

test('numbers count what the person sees', async () => {
  const cat = (await ANNA.call('POST', '/tasks/categories', { name: 'Secret plans' })).body.data;
  const before = (await KID.call('GET', '/rewards/overview')).body.data.setup.pointedTaskCount;
  await task(ANNA.call, { title: 'Surprise', category: cat.key, visibility: 'private', points: 5 });
  assert.equal((await KID.call('GET', '/rewards/overview')).body.data.setup.pointedTaskCount, before);
  assert.equal((await ANNA.call('GET', '/rewards/overview')).body.data.setup.pointedTaskCount, before + 1);
  const refused = await KID.call('DELETE', `/tasks/categories/${cat.key}`);
  assert.deepEqual([refused.status, refused.body.reason, refused.body.count], [409, 'category_in_use', 0]);
  assert.doesNotMatch(refused.body.error, /\d/);
  assert.equal((await ANNA.call('DELETE', `/tasks/categories/${cat.key}`)).body.count, 1);
});
