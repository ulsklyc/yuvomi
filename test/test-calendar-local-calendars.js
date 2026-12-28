process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret';
process.env.DB_PATH = ':memory:';

import test from 'node:test';
import assert from 'node:assert/strict';

const dbmod = await import('../server/db.js');
const { createCalendarApp } = await import('./calendar-app.js');
const { buildCalendarFeed } = await import('../server/services/ics-export.js');
const { findCalendarByFeedToken, ensureDefaultCalendar, resolveLocalCalendarId } = await import('../server/services/local-calendars.js');

const db = dbmod.get();
const ADMIN = { id: 1, role: 'admin' };

db.prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES ('admin','Admin','x','admin')").run();

let actor = ADMIN;
// createCalendarApp (test/calendar-app.js): echter Praefix, defaultEmptyBody und
// der zentrale Fehlerhandler, wie validateRequest() sie braucht (#2810).
const app = await createCalendarApp({
  mount: ['calendar'],
  jsonLimit: '10mb',
  auth: (req, _res, next) => {
    req.authUserId = actor.id;
    req.authRole = actor.role;
    req.sessionModuleAccess = { calendar: actor.access ?? 'write' };
    req.session = { userId: actor.id, role: actor.role };
    next();
  },
});
const server = app.listen(0, '127.0.0.1');
const baseUrl = await new Promise((resolve) => {
  server.on('listening', () => resolve(`http://127.0.0.1:${server.address().port}/api/v1/calendar`));
});

test.after(() => server.close());

async function call(method, route, { body } = {}) {
  const headers = {};
  let payload;
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const res = await fetch(`${baseUrl}${route}`, { method, headers, body: payload });
  const ct = res.headers.get('content-type') || '';
  let json = null;
  if (ct.includes('application/json')) json = await res.json();
  return { status: res.status, body: json };
}

async function createCalendar(name, color) {
  const res = await call('POST', '/calendars', { body: { name, color } });
  assert.equal(res.status, 201);
  return res.body.data;
}

async function createEvent(title, calendarId = undefined) {
  const res = await call('POST', '/', {
    body: {
      title,
      start_datetime: '2035-05-01T09:00',
      end_datetime: '2035-05-01T10:00',
      local_calendar_id: calendarId,
    },
  });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.data;
}

test('local calendars: default exists and calendars can be created', async () => {
  const before = await call('GET', '/calendars');
  assert.equal(before.status, 200);
  assert.ok(before.body.data.some((calendar) => calendar.is_default), 'default calendar exists');

  const original = await createEvent('Single-calendar appearance');
  assert.equal(original.local_calendar_color, null);
  const listUrl = '/?from=2035-05-01&to=2035-05-31';
  const singleList = await call('GET', listUrl);
  assert.equal(singleList.status, 200);
  assert.equal(singleList.body.data.find(event => event.id === original.id).local_calendar_color, null,
    'the list used to paint the calendar does not inherit a colour with one local calendar');
  const work = await createCalendar('Work', '#3366AA');
  const multipleList = await call('GET', listUrl);
  assert.equal(multipleList.status, 200);
  assert.equal(multipleList.body.data.find(event => event.id === original.id).local_calendar_color,
    before.body.data.find(calendar => calendar.is_default).color,
    'adding another calendar enables inherited colours in the list');
  const projected = await call('GET', `/${original.id}`);
  assert.equal(projected.body.data.local_calendar_color, before.body.data.find(c => c.is_default).color);
  assert.equal(work.name, 'Work');
  assert.equal(work.color, '#3366AA');
  assert.equal(work.is_default, false);
});

test('calendar reordering persists ties and gaps, rejects invalid lists without changes, and requires write access', async () => {
  const before = (await call('GET', '/calendars')).body.data;
  const ids = before.map(row => row.id);
  db.prepare('UPDATE local_calendars SET sort_order = 40').run();
  const order = [...ids].reverse();
  try {
    actor = { id: 1, role: 'member', access: 'read' };
    assert.equal((await call('PATCH', '/calendars/reorder', { body: { order } })).status, 403);
    assert.ok(db.prepare('SELECT sort_order FROM local_calendars').all().every(row => row.sort_order === 40));
    actor = { id: 1, role: 'member', access: 'write' };
    assert.equal((await call('PATCH', '/calendars/reorder', { body: { order } })).status, 200);
    const reordered = (await call('GET', '/calendars')).body.data;
    assert.deepEqual(reordered.map(row => row.id), order);
    assert.deepEqual(reordered.map(row => row.sort_order), order.map((_, index) => index));
    for (const invalid of [undefined, [], order.slice(1), order.map(() => order[0]),
      [...order, 999999], order.map((id, index) => index ? id : 999999), order.map(String)]) {
      assert.equal((await call('PATCH', '/calendars/reorder', { body: { order: invalid } })).status, 400);
      assert.deepEqual((await call('GET', '/calendars')).body.data, reordered, 'invalid requests preserve the complete order');
    }
  } finally {
    actor = ADMIN;
    for (const row of before) db.prepare('UPDATE local_calendars SET sort_order = ? WHERE id = ?').run(row.sort_order, row.id);
  }
});

test('the default calendar can be renamed and its stored name is used by the API and feed', async () => {
  const calendar = (await call('GET', '/calendars')).body.data.find(row => row.is_default);
  try {
    const renamed = await call('PUT', `/calendars/${calendar.id}`, { body: { name: 'Family planner' } });
    assert.equal(renamed.status, 200);
    assert.equal(renamed.body.data.name, 'Family planner');
    assert.equal(renamed.body.data.is_default, true);
    const listed = (await call('GET', '/calendars')).body.data.find(row => row.id === calendar.id);
    assert.equal(listed.name, 'Family planner');
    const event = await createEvent('Renamed default appointment');
    assert.equal(event.local_calendar_name, 'Family planner');
    assert.match(buildCalendarFeed(db, calendar.id), /X-WR-CALNAME:Family planner/);
  } finally {
    const restored = await call('PUT', `/calendars/${calendar.id}`, { body: { name: calendar.name } });
    assert.equal(restored.status, 200);
  }
});

test('event create assigns selected calendar and older clients fall back to default', async () => {
  const family = await createCalendar('Family', '#CC3355');
  const event = await createEvent('Family appointment', family.id);
  assert.equal(event.local_calendar_id, family.id);
  assert.equal(event.local_calendar_name, 'Family');
  assert.equal(event.local_calendar_color, '#CC3355');

  const fallback = await createEvent('Default appointment');
  assert.ok(fallback.local_calendar_id > 0, 'missing local_calendar_id falls back');
  const defaultCalendar = (await call('GET', '/calendars')).body.data.find((calendar) => calendar.is_default);
  assert.equal(fallback.local_calendar_id, defaultCalendar.id);
});

test('calendar feed token exports only one local calendar', async () => {
  const privateCalendar = await createCalendar('Private feed', '#22AA66');
  const sharedCalendar = await createCalendar('Shared feed', '#AA6622');
  await createEvent('Only private feed', privateCalendar.id);
  await createEvent('Only shared feed', sharedCalendar.id);

  const tokenRes = await call('POST', `/calendars/${privateCalendar.id}/feed/regenerate`);
  assert.equal(tokenRes.status, 200);
  const token = tokenRes.body.data.token;
  assert.equal(findCalendarByFeedToken(db, token)?.id, privateCalendar.id);

  const ics = buildCalendarFeed(db, privateCalendar.id, new Date('2035-05-02T00:00:00Z'), 'Europe/Brussels');
  assert.match(ics, /X-WR-CALNAME:Private feed/);
  assert.match(ics, /SUMMARY:Only private feed/);
  assert.doesNotMatch(ics, /SUMMARY:Only shared feed/);
});

test('local calendar feeds exclude externally synchronized events', async () => {
  const local = await createCalendar('Local only', '#445566');
  const localEvent = await createEvent('Local event', local.id);
  const insert = db.prepare(`
    INSERT INTO calendar_events
      (title, start_datetime, end_datetime, external_source, external_calendar_id, local_calendar_id, created_by)
    VALUES (?, ?, ?, 'google', ?, ?, ?)
  `);
  assert.throws(() => insert.run('Google event', '2035-05-01T11:00:00Z', '2035-05-01T12:00:00Z', 'google-id', local.id, ADMIN.id), /mutually exclusive/);
  insert.run('Google event', '2035-05-01T11:00:00Z', '2035-05-01T12:00:00Z', 'google-id', null, ADMIN.id);
  const ics = buildCalendarFeed(db, local.id, new Date('2035-05-02T00:00:00Z'), 'Europe/Brussels');
  assert.match(ics, /SUMMARY:Local event/);
  assert.doesNotMatch(ics, /SUMMARY:Google event/);

  // Older databases may carry an invalid assignment from before the write guard.
  // The resolver must exclude it independently of the trigger protecting new rows.
  db.exec('SAVEPOINT legacy_external_calendar');
  try {
    db.exec('DROP TRIGGER trg_event_local_calendar_insert');
    const legacy = insert.run('Legacy Google event', '2035-05-01T11:00:00Z', '2035-05-01T12:00:00Z', 'legacy-google-id', local.id, ADMIN.id).lastInsertRowid;
    assert.equal(resolveLocalCalendarId(db, legacy), null);
    const feed = buildCalendarFeed(db, local.id, new Date('2035-05-02T00:00:00Z'), 'Europe/Brussels');
    assert.match(feed, /SUMMARY:Local event/);
    assert.doesNotMatch(feed, /SUMMARY:Legacy Google event/);
  } finally {
    db.exec('ROLLBACK TO legacy_external_calendar; RELEASE legacy_external_calendar');
  }
});

test('deleting a non-default calendar reassigns events to the default calendar', async () => {
  const temp = await createCalendar('Temporary', '#8844AA');
  const event = await createEvent('Move me', temp.id);
  const del = await call('DELETE', `/calendars/${temp.id}`);
  assert.equal(del.status, 204);

  const defaultCalendar = (await call('GET', '/calendars')).body.data.find((calendar) => calendar.is_default);
  const row = db.prepare('SELECT local_calendar_id FROM calendar_events WHERE id = ?').get(event.id);
  assert.equal(row.local_calendar_id, null);
  assert.equal(resolveLocalCalendarId(db, event.id), defaultCalendar.id);
  assert.equal((await call('GET', `/${event.id}`)).body.data.local_calendar_id, defaultCalendar.id);
});

test('deleting a non-default calendar with an explicit target moves events there (#2570)', async () => {
  const temp = await createCalendar('Temporary', '#8844AA');
  const target = await createCalendar('Target', '#114477');
  const event = await createEvent('Move me on purpose', temp.id);
  const del = await call('DELETE', `/calendars/${temp.id}`, { body: { mode: 'move', target_calendar_id: target.id } });
  assert.equal(del.status, 204);

  const row = db.prepare('SELECT local_calendar_id FROM calendar_events WHERE id = ?').get(event.id);
  assert.equal(row.local_calendar_id, target.id);
  assert.equal(resolveLocalCalendarId(db, event.id), target.id);
});

test('deleting a non-default calendar refuses a target the same as the calendar itself (#2570)', async () => {
  const temp = await createCalendar('Self target', '#8844AA');
  const del = await call('DELETE', `/calendars/${temp.id}`, { body: { mode: 'move', target_calendar_id: temp.id } });
  assert.equal(del.status, 400);
  assert.equal(del.body.reason, 'calendar_move_target_same');
  assert.ok(await call('GET', '/calendars').then((r) => r.body.data.some((/** @type {{ id: number }} */ c) => c.id === temp.id)), 'calendar is not deleted');
});

test('deleting a non-default calendar refuses a target that does not exist (#2570)', async () => {
  const temp = await createCalendar('Bad target', '#8844AA');
  const del = await call('DELETE', `/calendars/${temp.id}`, { body: { mode: 'move', target_calendar_id: 999999 } });
  assert.equal(del.status, 400);
  assert.equal(del.body.reason, 'calendar_selected_calendar_not_found');
});

test('the schema refuses a move target that is no calendar id, and an unknown field (#3133)', async () => {
  const temp = await createCalendar('Schema target', '#8844AA');
  for (const target_calendar_id of [0, -3]) {
    const del = await call('DELETE', `/calendars/${temp.id}`, { body: { mode: 'move', target_calendar_id } });
    assert.equal(del.status, 400);
    assert.equal(del.body.reason, 'validation', `target ${target_calendar_id}`);
    assert.deepEqual(del.body.fields, [{ path: 'body/target_calendar_id', rule: 'minimum' }]);
  }
  // A misspelled key used to be dropped, and the events went to the default calendar.
  const typo = await call('DELETE', `/calendars/${temp.id}`, { body: { targetCalendarId: 999999 } });
  assert.equal(typo.status, 400);
  assert.equal(typo.body.fields?.[0]?.rule, 'additionalProperties');
  assert.ok(db.prepare('SELECT 1 FROM local_calendars WHERE id = ?').get(temp.id), 'calendar is not deleted');
  assert.equal((await call('DELETE', `/calendars/${temp.id}`, { body: {} })).status, 204);
});

test('deleting a non-default calendar with mode "delete" removes its events, their reminders, and itself (#2570)', async () => {
  const temp = await createCalendar('To be emptied', '#8844AA');
  const kept = await createCalendar('Untouched', '#223344');
  const doomed = await createEvent('Goes away', temp.id);
  const spared = await createEvent('Stays put', kept.id);
  db.prepare(`
    INSERT INTO reminders (entity_type, entity_id, remind_at, created_by)
    VALUES ('event', ?, '2035-05-01T08:00:00Z', 1)
  `).run(doomed.id);

  const del = await call('DELETE', `/calendars/${temp.id}`, { body: { mode: 'delete' } });
  assert.equal(del.status, 204);

  assert.equal(db.prepare('SELECT id FROM calendar_events WHERE id = ?').get(doomed.id), undefined, 'event is gone');
  assert.equal(
    db.prepare("SELECT id FROM reminders WHERE entity_type = 'event' AND entity_id = ?").get(doomed.id),
    undefined,
    'its reminder is gone too',
  );
  assert.ok(db.prepare('SELECT id FROM calendar_events WHERE id = ?').get(spared.id), 'event in another calendar is untouched');
  assert.equal(
    (await call('GET', '/calendars')).body.data.some((/** @type {{ id: number }} */ c) => c.id === temp.id),
    false,
    'the emptied calendar itself is gone',
  );
});

test('deleting an empty calendar with mode "delete" just removes the calendar (#2570)', async () => {
  const empty = await createCalendar('Nothing in here', '#8844AA');
  const del = await call('DELETE', `/calendars/${empty.id}`, { body: { mode: 'delete' } });
  assert.equal(del.status, 204);
  assert.equal((await call('GET', '/calendars')).body.data.some((/** @type {{ id: number }} */ c) => c.id === empty.id), false);
});

const MEMBER = { id: Number(db.prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES ('member','Member','x','member')").run().lastInsertRowid), role: 'member' };

test('member write access manages calendars; feeds and linked deletion require admin', async () => {
  actor = MEMBER;
  try {
    const calendar = await createCalendar('Member calendar', '#112233');
    assert.equal((await call('PUT', `/calendars/${calendar.id}`, { body: { name: 'Renamed', sort_order: 5 } })).status, 200);
    assert.equal((await call('POST', `/calendars/${calendar.id}/feed/regenerate`)).status, 403);
    assert.equal((await call('DELETE', `/calendars/${calendar.id}/feed`)).status, 403);
    actor = { ...MEMBER, access: 'read' };
    assert.equal((await call('POST', '/calendars', { body: { name: 'Denied' } })).status, 403);
    assert.equal((await call('PUT', `/calendars/${calendar.id}`, { body: { name: 'Denied', sort_order: 9 } })).status, 403);
    assert.equal((await call('DELETE', `/calendars/${calendar.id}`)).status, 403);
    actor = ADMIN;
    assert.equal((await call('POST', `/calendars/${calendar.id}/feed/regenerate`)).status, 200);
    actor = MEMBER;
    const refusal = await call('DELETE', `/calendars/${calendar.id}`);
    assert.equal(refusal.status, 403);
    assert.deepEqual(refusal.body, { error: 'Admin access required.', code: 403, reason: 'calendar_feed_admin_only' });
    const listed = (await call('GET', '/calendars')).body.data.find(row => row.id === calendar.id);
    assert.equal(listed.feed_token, null);
    actor = ADMIN;
    assert.equal((await call('DELETE', `/calendars/${calendar.id}/feed`)).status, 200);
    actor = MEMBER;
    assert.equal((await call('DELETE', `/calendars/${calendar.id}`)).status, 204);
  } finally { actor = ADMIN; }
});

test('mode "delete" only removes events the caller may delete one by one; the rest move to the default calendar (#2570, P1)', async () => {
  const shared = await createCalendar('Shared with a private event', '#8844AA');
  const foreignPrivate = await createEvent('Admin private', shared.id);
  db.prepare("UPDATE calendar_events SET visibility = 'private' WHERE id = ?").run(foreignPrivate.id);
  db.prepare(`
    INSERT INTO reminders (entity_type, entity_id, remind_at, created_by)
    VALUES ('event', ?, '2035-05-01T08:00:00Z', ?)
  `).run(foreignPrivate.id, ADMIN.id);
  actor = MEMBER;
  try {
    const own = await createEvent('Member own', shared.id);
    const del = await call('DELETE', `/calendars/${shared.id}`, { body: { mode: 'delete' } });
    assert.equal(del.status, 204);
    assert.equal(db.prepare('SELECT id FROM calendar_events WHERE id = ?').get(own.id), undefined, 'the member\'s own event is gone');
  } finally { actor = ADMIN; }
  const survivor = db.prepare('SELECT id, local_calendar_id FROM calendar_events WHERE id = ?').get(foreignPrivate.id);
  assert.ok(survivor, 'another member\'s private event survives a bulk delete by someone who cannot see it');
  assert.equal(survivor.local_calendar_id, null, 'it moves to the default calendar like the move mode');
  assert.ok(
    db.prepare("SELECT id FROM reminders WHERE entity_type = 'event' AND entity_id = ?").get(foreignPrivate.id),
    'its reminder survives with it',
  );
});

test('mode "delete" judges an occurrence override by its series, like the single-event delete (#2570, P1)', async () => {
  const shared = await createCalendar('Foreign series', '#8844AA');
  const master = await createEvent('Admin series', shared.id);
  db.prepare("UPDATE calendar_events SET recurrence_rule = 'FREQ=WEEKLY', visibility = 'private' WHERE id = ?").run(master.id);
  const override = Number(db.prepare(`
    INSERT INTO calendar_events (title, start_datetime, end_datetime, created_by, assigned_to, external_source,
      visibility, recurrence_parent_id, recurrence_id, local_calendar_id)
    VALUES ('Member occurrence', '2035-05-08T09:00', '2035-05-08T10:00', ?, ?, 'local', 'all', ?, '2035-05-08T09:00', ?)
  `).run(ADMIN.id, MEMBER.id, master.id, shared.id).lastInsertRowid);
  actor = MEMBER;
  try {
    const del = await call('DELETE', `/calendars/${shared.id}`, { body: { mode: 'delete' } });
    assert.equal(del.status, 204);
  } finally { actor = ADMIN; }
  assert.ok(db.prepare('SELECT id FROM calendar_events WHERE id = ?').get(master.id), 'the foreign series survives');
  assert.ok(
    db.prepare('SELECT id FROM calendar_events WHERE id = ?').get(override),
    'its override survives with it, even though the member is assigned to that occurrence',
  );
});

test('calendar counts respect the viewer; household feeds have no private audience', async () => {
  const calendar = await createCalendar('Visibility', '#112233');
  for (const visibility of ['all', 'private', 'assignees']) {
    const event = await createEvent(`Visibility ${visibility}`, calendar.id);
    db.prepare('UPDATE calendar_events SET visibility = ? WHERE id = ?').run(visibility, event.id);
    if (visibility === 'assignees') db.prepare('INSERT INTO event_assignments (event_id, user_id) VALUES (?, ?)').run(event.id, MEMBER.id);
  }
  actor = MEMBER;
  try {
    assert.equal((await call('GET', '/calendars')).body.data.find(row => row.id === calendar.id).event_count, 2);
  } finally { actor = ADMIN; }
  assert.equal((await call('GET', '/calendars')).body.data.find(row => row.id === calendar.id).event_count, 3);
  const feed = buildCalendarFeed(db, calendar.id, new Date('2035-05-02T00:00:00Z'));
  assert.match(feed, /SUMMARY:Visibility all/);
  assert.doesNotMatch(feed, /SUMMARY:Visibility (private|assignees)/);
});

test('household calendar feeds do not borrow their creator or admin preferences', async () => {
  const calendar = await createCalendar('Household preference', '#112233');
  const event = await createEvent('Household appointment', calendar.id);
  db.prepare('INSERT INTO event_assignments (event_id, user_id) VALUES (?, ?)').run(event.id, MEMBER.id);
  const before = buildCalendarFeed(db, calendar.id, new Date('2035-05-02T00:00:00Z'));
  const preference = db.prepare('SELECT calendar_feed_show_assignees FROM users WHERE id = ?').get(ADMIN.id);
  try {
    db.prepare('UPDATE users SET calendar_feed_show_assignees = 1 WHERE id = ?').run(ADMIN.id);
    assert.equal(buildCalendarFeed(db, calendar.id, new Date('2035-05-02T00:00:00Z')), before);
    db.prepare('UPDATE local_calendars SET created_by = NULL WHERE id = ?').run(calendar.id);
    assert.equal(buildCalendarFeed(db, calendar.id, new Date('2035-05-02T00:00:00Z')), before);
  } finally {
    db.prepare('UPDATE users SET calendar_feed_show_assignees = ? WHERE id = ?').run(preference.calendar_feed_show_assignees, ADMIN.id);
  }
});

test('default repair never assigns rows and generated events have no local calendar', async () => {
  const authored = await createEvent('Authored default');
  const birthday = await createEvent('Generated birthday');
  const nameDay = await createEvent('Generated name day');
  const visit = await createEvent('Generated visit');
  db.prepare('INSERT INTO birthdays (name, birth_date, calendar_event_id, name_day_calendar_event_id, created_by) VALUES (?, ?, ?, ?, ?)')
    .run('Person', '2000-05-01', birthday.id, nameDay.id, ADMIN.id);
  db.prepare('INSERT INTO housekeeping_work_sessions (check_in, created_by, calendar_event_id) VALUES (?, ?, ?)')
    .run('2035-05-01T09:00', ADMIN.id, visit.id);
  const external = db.prepare("INSERT INTO calendar_events (title,start_datetime,external_source,created_by) VALUES ('External default','2035-05-01T09:00','google',?)").run(ADMIN.id).lastInsertRowid;
  db.prepare('DELETE FROM local_calendars WHERE is_default = 1').run();
  const before = db.prepare('SELECT * FROM calendar_events ORDER BY id').all();
  const fallback = ensureDefaultCalendar(db);
  assert.equal(fallback.created_by, null);
  assert.deepEqual(db.prepare('SELECT * FROM calendar_events ORDER BY id').all(), before);
  assert.equal(resolveLocalCalendarId(db, authored.id), fallback.id);
  assert.equal(db.prepare('SELECT local_calendar_id FROM calendar_events WHERE id = ?').get(authored.id).local_calendar_id, null);
  for (const id of [birthday.id, nameDay.id, visit.id, external]) {
    assert.equal(resolveLocalCalendarId(db, id), null);
    assert.equal((await call('PUT', `/${id}`, { body: { local_calendar_id: fallback.id } })).status, 400);
  }
  const feed = buildCalendarFeed(db, fallback.id, new Date('2035-05-02T00:00:00Z'));
  assert.match(feed, /SUMMARY:Authored default/);
  assert.doesNotMatch(feed, /SUMMARY:(Generated|External default)/);
  assert.equal((await call('PUT', `/calendars/${fallback.id}`, { body: { name: 'Our calendar' } })).status, 200);
  assert.equal((await call('GET', `/${authored.id}`)).body.data.local_calendar_name, 'Our calendar');
  assert.match(buildCalendarFeed(db, fallback.id), /X-WR-CALNAME:Our calendar/);
});

test('migration 245 leaves every existing event untouched', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const { MIGRATIONS } = dbmod;
  const database = new DatabaseSync(':memory:');
  try {
    database.exec(`CREATE TABLE users (id INTEGER PRIMARY KEY);
      CREATE TABLE calendar_events (id INTEGER PRIMARY KEY, title TEXT, external_source TEXT,
        target_google_calendar_id TEXT, target_caldav_account_id INTEGER, updated_at TEXT);
      INSERT INTO calendar_events VALUES (1, 'Authored', 'local', NULL, NULL, 'original'),
        (2, 'External', 'google', NULL, NULL, 'original');`);
    const before = database.prepare('SELECT * FROM calendar_events ORDER BY id').all();
    database.exec(MIGRATIONS.find(row => row.version === 245).up);
    const after = database.prepare('SELECT id,title,external_source,target_google_calendar_id,target_caldav_account_id,updated_at FROM calendar_events ORDER BY id').all();
    assert.deepEqual(after, before);
    assert.equal(database.prepare('SELECT COUNT(*) AS n FROM calendar_events WHERE local_calendar_id IS NOT NULL').get().n, 0);
    assert.equal(database.prepare('SELECT created_by FROM local_calendars WHERE is_default = 1').get().created_by, null);
  } finally { database.close(); }
});

test('calendar membership moves at series level and following creates a separate calendar series', async () => {
  const a = await createCalendar('Series A', '#112233');
  const b = await createCalendar('Series B', '#445566');
  const c = await createCalendar('Series C', '#778899');
  const created = await call('POST', '/', { body: { title: 'Series membership', start_datetime: '2035-05-01T09:00', end_datetime: '2035-05-01T10:00', recurrence_rule: 'FREQ=DAILY;COUNT=10', local_calendar_id: a.id } });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const id = created.body.data.id;
  const occurrence = await call('PUT', `/${id}/occurrences/2035-05-04`, { body: { title: 'Linked replacement' } });
  assert.equal(occurrence.status, 200, JSON.stringify(occurrence.body));
  assert.equal((await call('PUT', `/${id}/occurrences/2035-05-04`, { body: { local_calendar_id: b.id } })).status, 400);
  const moved = await call('PUT', `/${id}`, { body: { local_calendar_id: b.id } });
  assert.equal(moved.status, 200, JSON.stringify(moved.body));
  let child = db.prepare('SELECT * FROM calendar_events WHERE recurrence_parent_id = ?').get(id);
  assert.equal(child.local_calendar_id, b.id);
  assert.equal((await call('GET', `/${child.id}`)).body.data.local_calendar_id, b.id);
  assert.equal(db.prepare('SELECT outbound_dirty FROM calendar_events WHERE id = ?').get(id).outbound_dirty, 0);
  const following = await call('PUT', `/${id}/occurrences/2035-05-03/following`, { body: { local_calendar_id: c.id } });
  assert.equal(following.status, 201, JSON.stringify(following.body));
  child = db.prepare('SELECT * FROM calendar_events WHERE title = ? AND recurrence_parent_id IS NOT NULL').get('Linked replacement');
  assert.equal(child.local_calendar_id, c.id);
  assert.notEqual(child.recurrence_parent_id, id);
  assert.equal(db.prepare('SELECT local_calendar_id FROM calendar_events WHERE id = ?').get(child.recurrence_parent_id).local_calendar_id, c.id);
  assert.equal(resolveLocalCalendarId(db, id), b.id);
});

test('sync targets exclude local calendars before and after outbound sync; Outlook remains a mirror', async () => {
  const local = await createCalendar('Sync separation', '#112233');
  // Only an enabled calendar is accepted as a target.
  db.prepare("INSERT OR IGNORE INTO google_calendar_selection (calendar_id, name, enabled) VALUES ('target@example.test', 'Target', 1)").run();
  const body = { title: 'Target event', start_datetime: '2035-05-01T09:00', target_google_calendar_id: 'target@example.test' };
  assert.equal((await call('POST', '/', { body: { ...body, local_calendar_id: local.id } })).status, 400);
  const created = await call('POST', '/', { body });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.equal(created.body.data.local_calendar_id, null);
  const id = created.body.data.id;
  assert.equal(resolveLocalCalendarId(db, id), null);
  const localEvent = await createEvent('Moving to sync', local.id);
  assert.equal((await call('PUT', `/${localEvent.id}`, { body: { target_google_calendar_id: 'target@example.test', local_calendar_id: local.id } })).status, 400);
  const moved = await call('PUT', `/${localEvent.id}`, { body: { target_google_calendar_id: 'target@example.test' } });
  assert.equal(moved.status, 200, JSON.stringify(moved.body));
  assert.equal(db.prepare('SELECT local_calendar_id FROM calendar_events WHERE id = ?').get(localEvent.id).local_calendar_id, null);
  const plain = await createEvent('Trigger protection', local.id);
  assert.throws(() => db.prepare("UPDATE calendar_events SET external_source = 'google' WHERE id = ?").run(plain.id), /mutually exclusive/);
  db.prepare("UPDATE calendar_events SET external_source = 'google', local_calendar_id = NULL WHERE id = ?").run(plain.id);
  assert.equal(resolveLocalCalendarId(db, plain.id), null);
  const outlook = await createEvent('Outlook mirror', local.id);
  db.prepare("UPDATE calendar_events SET target_outlook_account_id = 999, target_outlook_calendar_id = 'outlook' WHERE id = ?").run(outlook.id);
  assert.equal(resolveLocalCalendarId(db, outlook.id), local.id);
});


test('successful Apple and CalDAV uploads clear local-calendar membership', async () => {
  const { markEventUploaded } = await import('../server/services/calendar-outbound.js');
  const calendar = await createCalendar('Uploaded events', '#336699');
  // Since #1860 a CalDAV upload names its account; Apple has none.
  const accountId = db.prepare(
    "INSERT INTO caldav_accounts (name, caldav_url, username, password) VALUES ('Upload', 'https://calendar.test/caldav/', 'u', 'p')"
  ).run().lastInsertRowid;
  for (const source of ['apple', 'caldav']) {
    const event = await createEvent(`Upload to ${source}`, calendar.id);
    assert.equal(markEventUploaded(db, event.id, {
      source, uid: `upload-${source}`, objectUrl: `https://calendar.test/${source}/event.ics`, calRefId: null,
      accountId: source === 'caldav' ? accountId : null,
    }), true);
    const row = db.prepare('SELECT external_source, local_calendar_id FROM calendar_events WHERE id = ?').get(event.id);
    assert.equal(row.external_source, source);
    assert.equal(row.local_calendar_id, null);
    assert.equal(resolveLocalCalendarId(db, event.id), null);
  }
});

test('linked default-calendar occurrences keep resolved membership in API projections', async () => {
  const created = await call('POST', '/', { body: { title: 'Implicit default series', start_datetime: '2035-05-01T09:00', recurrence_rule: 'FREQ=DAILY;COUNT=5' } });
  assert.equal(created.status, 201);
  const id = created.body.data.id;
  const edited = await call('PUT', `/${id}/occurrences/2035-05-02`, { body: { title: 'Implicit default child' } });
  assert.equal(edited.status, 200, JSON.stringify(edited.body));
  const child = db.prepare('SELECT id,local_calendar_id FROM calendar_events WHERE recurrence_parent_id = ?').get(id);
  assert.equal(child.local_calendar_id, null);
  const calendar = ensureDefaultCalendar(db);
  assert.equal(edited.body.data.local_calendar_id, calendar.id);
  assert.equal((await call('GET', `/${child.id}`)).body.data.local_calendar_id, calendar.id);
});

test('the default calendar cannot be deleted through the API', async () => {
  const calendar = ensureDefaultCalendar(db);
  const result = await call('DELETE', `/calendars/${calendar.id}`);
  assert.equal(result.status, 400);
  assert.ok(db.prepare('SELECT id FROM local_calendars WHERE id = ?').get(calendar.id));
});

test('legacy iCloud auto-upload includes the stored default calendar but excludes other local calendars', async () => {
  const { __test: apple } = await import('../server/services/apple-calendar.js');
  const defaultCalendar = ensureDefaultCalendar(db);
  const local = await createCalendar('Stay local', '#3366AA');
  const defaultEvent = await createEvent('Default still uploads to iCloud', defaultCalendar.id);
  const event = await createEvent('Local instead of iCloud', local.id);
  assert.equal(db.prepare('SELECT local_calendar_id FROM calendar_events WHERE id = ?').get(defaultEvent.id).local_calendar_id,
    defaultCalendar.id, 'the route stores the explicitly selected default calendar');
  const outboundIds = apple.collectLocalOutboundEvents(db).map(row => row.id);
  assert.ok(outboundIds.includes(defaultEvent.id), 'default-calendar events keep uploading with multiple calendars');
  assert.equal(outboundIds.includes(event.id), false, 'events in another local calendar stay local');

  const older = await createEvent('Older implicit default');
  assert.equal(db.prepare('SELECT local_calendar_id FROM calendar_events WHERE id = ?').get(older.id).local_calendar_id, null);
  assert.ok(apple.collectLocalOutboundEvents(db).some(row => row.id === older.id));
  const edited = await call('PUT', `/${older.id}`, { body: { local_calendar_id: defaultCalendar.id } });
  assert.equal(edited.status, 200, JSON.stringify(edited.body));
  assert.equal(db.prepare('SELECT local_calendar_id FROM calendar_events WHERE id = ?').get(older.id).local_calendar_id, defaultCalendar.id);
  assert.ok(apple.collectLocalOutboundEvents(db).some(row => row.id === older.id),
    'saving an older event with the default calendar does not stop its upload');
});

test('production HTTP calendar feed excludes private events and events from other calendars', { timeout: 20000 }, async () => {
  const { spawn } = await import('node:child_process');
  const script = `
    const { server } = await import('./server/index.js');
    const { get } = await import('./server/db.js');
    const { ensureDefaultCalendar, regenerateCalendarFeedToken } = await import('./server/services/local-calendars.js');
    if (!server.listening) await new Promise(resolve => server.once('listening', resolve));
    const db = get();
    const user = db.prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES ('feed-test', 'Feed test', 'x', 'admin')").run().lastInsertRowid;
    const calendar = ensureDefaultCalendar(db);
    const other = db.prepare("INSERT INTO local_calendars (name) VALUES ('Other feed')").run().lastInsertRowid;
    const insert = db.prepare('INSERT INTO calendar_events (title, start_datetime, created_by, visibility, local_calendar_id) VALUES (?, ?, ?, ?, ?)');
    insert.run('Public feed event', '2035-05-01T09:00:00Z', user, 'all', calendar.id);
    insert.run('Private feed event', '2035-05-01T09:00:00Z', user, 'private', calendar.id);
    insert.run('Other calendar event', '2035-05-01T09:00:00Z', user, 'all', other);
    const token = regenerateCalendarFeedToken(db, calendar.id);
    process.send({ port: server.address().port, token });
  `;
  const child = spawn(process.execPath, ['--experimental-sqlite', '--input-type=module', '-e', script], {
    cwd: new URL('..', import.meta.url),
    env: { ...process.env, DB_PATH: ':memory:', DB_ENCRYPTION_KEY: '', PORT: '0', BIND_ADDRESS: '127.0.0.1', NODE_ENV: 'test' },
    stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
  });
  let errors = '';
  child.stderr.on('data', chunk => { errors += chunk.toString(); });
  try {
    const details = await new Promise((resolve, reject) => {
      // This allowance covers a second server process starting on slower CI workers;
      // investigate this startup deadline first if the HTTP feed test becomes flaky.
      const timer = setTimeout(() => reject(new Error('Feed server did not start: ' + errors)), 15000);
      child.once('message', message => { clearTimeout(timer); resolve(message); });
      child.once('error', err => { clearTimeout(timer); reject(err); });
      child.once('exit', code => { clearTimeout(timer); reject(new Error('Feed server exited ' + code + ': ' + errors)); });
    });
    const response = await fetch(`http://127.0.0.1:${details.port}/feed/calendar/${details.token}.ics`);
    assert.equal(response.status, 200);
    const ics = await response.text();
    assert.match(ics, /SUMMARY:Public feed event/);
    assert.doesNotMatch(ics, /Private feed event|Other calendar event/);
  } finally {
    if (child.exitCode === null) {
      const exited = new Promise(resolve => child.once('exit', resolve));
      child.kill(); await exited;
    }
  }
});

test('import rejects a calendar removed before insertion instead of reporting duplicates', async () => {
  const { importToLocal } = await import('../server/services/ics-subscription.js');
  const calendar = await createCalendar('Removed import destination', '#112233');
  assert.equal((await call('DELETE', `/calendars/${calendar.id}`)).status, 204);
  await assert.rejects(importToLocal(db, ADMIN.id, {
    localCalendarId: calendar.id,
    ics: 'BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:removed-destination\r\nDTSTART:20350501T100000Z\r\nSUMMARY:Import race\r\nEND:VEVENT\r\nEND:VCALENDAR',
  }), TypeError);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM calendar_events WHERE external_calendar_id = 'removed-destination'").get().n, 0);
});

test('the default calendar reports the iCloud upload exactly while the legacy Apple connection would run it', async () => {
  const appleCalendar = await import('../server/services/apple-calendar.js');
  const previousEnv = {};
  for (const key of ['APPLE_CALDAV_URL', 'APPLE_USERNAME', 'APPLE_APP_SPECIFIC_PASSWORD']) {
    previousEnv[key] = process.env[key];
    delete process.env[key];
  }
  const uploads = [];
  const makeClient = async () => ({
    fetchCalendars: async () => [{ url: 'https://caldav.icloud.test/home/', displayName: 'Home', calendarColor: '#FF0000' }],
    fetchCalendarObjects: async () => [],
    createCalendarObject: async ({ filename }) => { uploads.push(filename); return {}; },
  });
  const signal = async () => {
    const res = await call('GET', '/calendars');
    assert.equal(res.status, 200);
    return res.body.data;
  };
  const sourceOf = (id) => db.prepare('SELECT external_source, local_calendar_id FROM calendar_events WHERE id = ?').get(id);
  try {
    db.prepare("DELETE FROM sync_config WHERE key LIKE 'apple_%'").run();
    const other = await createCalendar('Deleted with iCloud on', '#225588');
    const event = await createEvent('Falls into the default calendar', other.id);

    // Without the connection: no calendar reports an upload, and the run stops before it.
    for (const row of await signal()) assert.equal(row.uploads_to_icloud, false, `${row.name} without a connection`);
    await assert.rejects(appleCalendar.sync({ makeClient }), /No credentials/);
    assert.equal(uploads.length, 0);

    // With it: the default calendar reports the upload, every other calendar does not.
    appleCalendar.saveCredentials(db, 'https://caldav.icloud.test/', 'placeholder-user', 'placeholder-pass');
    for (const row of await signal()) assert.equal(row.uploads_to_icloud, row.is_default, `${row.name} with the connection`);
    assert.equal((await signal()).filter(row => row.uploads_to_icloud).length, 1);

    // The consequence the confirmation names: the event of a deleted calendar uploads on the next run.
    await appleCalendar.sync({ makeClient });
    assert.equal(sourceOf(event.id).external_source, 'local', 'an event in another local calendar stays local');
    assert.equal((await call('DELETE', `/calendars/${other.id}`)).status, 204);
    assert.equal(sourceOf(event.id).local_calendar_id, null);
    uploads.length = 0;
    await appleCalendar.sync({ makeClient });
    assert.equal(sourceOf(event.id).external_source, 'apple', 'after the deletion it uploads to iCloud');
    assert.equal(uploads.length, 1);

    // Disconnected again: the signal follows.
    appleCalendar.clearCredentials(db);
    for (const row of await signal()) assert.equal(row.uploads_to_icloud, false, `${row.name} after disconnecting`);
  } finally {
    db.prepare("DELETE FROM sync_config WHERE key LIKE 'apple_%'").run();
    for (const [key, value] of Object.entries(previousEnv)) if (value !== undefined) process.env[key] = value;
  }
});

// #1926: the legacy iCloud upload lists an event, sends it, and books the answer. Between the
// listing and the booking lies a network request, and the app keeps running. These tests drive the
// real sync run; the stand-in is the CalDAV client alone, and the move in flight goes through the
// real write route.
async function withAppleConnection(run) {
  const appleCalendar = await import('../server/services/apple-calendar.js');
  const { eventUidFor } = await import('../server/services/calendar-outbound.js');
  const CAL_URL = 'https://caldav.icloud.test/1926/home/';
  const previousEnv = {};
  for (const key of ['APPLE_CALDAV_URL', 'APPLE_USERNAME', 'APPLE_APP_SPECIFIC_PASSWORD']) {
    previousEnv[key] = process.env[key];
    delete process.env[key];
  }
  // What iCloud holds: object URL -> ICS. The next run reads it back.
  const server = new Map();
  const uploads = [];
  const removals = [];
  let inFlight = null;
  const makeClient = async () => ({
    fetchCalendars: async () => [{ url: CAL_URL, displayName: 'Home', calendarColor: '#FF0000' }],
    fetchCalendarObjects: async () => [...server].map(([url, data]) => ({ url, data, etag: '"1"' })),
    createCalendarObject: async ({ calendar, filename, iCalString }) => {
      uploads.push(filename);
      server.set(`${calendar.url}${filename}`, iCalString);
      if (inFlight) await inFlight(filename);
      return {};
    },
    deleteCalendarObject: async ({ calendarObject }) => {
      removals.push(calendarObject.url);
      server.delete(calendarObject.url);
      return {};
    },
    updateCalendarObject: async () => ({}),
  });
  try {
    db.prepare("DELETE FROM sync_config WHERE key LIKE 'apple_%'").run();
    // Rows of earlier tests would upload as well; only the events of this test are meant.
    db.prepare("DELETE FROM calendar_events WHERE external_source IN ('local', 'apple')").run();
    db.prepare("DELETE FROM calendar_pending_deletions WHERE source = 'apple'").run();
    appleCalendar.saveCredentials(db, 'https://caldav.icloud.test/', 'placeholder-user', 'placeholder-pass');
    await run({
      CAL_URL, server, uploads, removals,
      fileOf: (id) => `${eventUidFor(db, id)}.ics`,
      uidOf: (id) => eventUidFor(db, id),
      sync: async (duringUpload = null) => {
        inFlight = duringUpload;
        try { await appleCalendar.sync({ makeClient }); } finally { inFlight = null; }
      },
      rowOf: (id) => db.prepare(`
        SELECT external_source, external_calendar_id, external_object_url, local_calendar_id
        FROM calendar_events WHERE id = ?
      `).get(id),
      queued: () => db.prepare(`
        SELECT calendar_external_id, event_external_id, object_url
        FROM calendar_pending_deletions WHERE source = 'apple'
      `).all(),
      notes: (id) => db.prepare(
        "SELECT COUNT(*) AS n FROM caldav_upload_attempts WHERE source = 'apple' AND kind = 'event' AND row_id = ?"
      ).get(id).n,
    });
  } finally {
    appleCalendar.clearCredentials(db);
    db.prepare("DELETE FROM sync_config WHERE key LIKE 'apple_%'").run();
    for (const [key, value] of Object.entries(previousEnv)) if (value !== undefined) process.env[key] = value;
  }
}

test('an event moved to another local calendar while its iCloud upload is in flight stays local and keeps its calendar', async () => {
  await withAppleConnection(async ({ CAL_URL, server, uploads, removals, fileOf, uidOf, sync, rowOf, queued, notes }) => {
    const { __test: apple } = await import('../server/services/apple-calendar.js');
    const defaultCalendar = ensureDefaultCalendar(db);
    const local = await createCalendar('Stays local in flight', '#447799');
    const event = await createEvent('Moved while uploading', defaultCalendar.id);
    assert.ok(apple.collectLocalOutboundEvents(db, event.id).length === 1, 'listed for the upload');

    let moved = 0;
    await sync(async (filename) => {
      if (filename !== fileOf(event.id)) return;
      const res = await call('PUT', `/${event.id}`, { body: { local_calendar_id: local.id } });
      assert.equal(res.status, 200, JSON.stringify(res.body));
      moved++;
    });
    assert.equal(moved, 1, 'the event was moved during its own upload');
    assert.equal(apple.collectLocalOutboundEvents(db, event.id).length, 0, 'the listing no longer names it');

    const objectUrl = `${CAL_URL}${fileOf(event.id)}`;
    assert.deepEqual({ ...rowOf(event.id) }, {
      external_source: 'local', external_calendar_id: null, external_object_url: null, local_calendar_id: local.id,
    }, 'the row is not booked as uploaded and keeps the calendar it was moved to');
    assert.equal(resolveLocalCalendarId(db, event.id), local.id);
    assert.deepEqual(queued().map(row => ({ ...row })), [{
      calendar_external_id: CAL_URL, event_external_id: uidOf(event.id), object_url: objectUrl,
    }], 'the uploaded copy is queued for deletion');
    assert.equal(notes(event.id), 0, 'the answer arrived and was handled: the note of the upload is gone');
    assert.ok(server.has(objectUrl), 'until the next run the copy is still at the provider');

    // The next run removes the copy, does not read it back as a new event and does not upload again.
    uploads.length = 0;
    await sync();
    assert.deepEqual(removals, [objectUrl], 'the copy is deleted at the provider');
    assert.equal(server.size, 0);
    assert.equal(queued().length, 0);
    assert.deepEqual(uploads, []);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM calendar_events WHERE external_calendar_id = ?').get(uidOf(event.id)).n, 0,
      'the copy did not come back as a mirrored event');
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM calendar_events WHERE title = 'Moved while uploading'").get().n, 1);
    assert.equal(rowOf(event.id).local_calendar_id, local.id);
    assert.equal(rowOf(event.id).external_source, 'local');

    // Moved back, it waits again and uploads like any other event of the default calendar.
    assert.equal((await call('PUT', `/${event.id}`, { body: { local_calendar_id: defaultCalendar.id } })).status, 200);
    await sync();
    assert.deepEqual(uploads, [fileOf(event.id)]);
    assert.equal(rowOf(event.id).external_source, 'apple');
    assert.equal(queued().length, 0, 'nothing waits to delete the copy that is wanted now');
  });
});

test('an event that still belongs to the default calendar when its iCloud upload returns is booked', async () => {
  await withAppleConnection(async ({ CAL_URL, uploads, fileOf, uidOf, sync, rowOf, queued }) => {
    const defaultCalendar = ensureDefaultCalendar(db);
    await createCalendar('Unrelated local calendar', '#775544');
    const stored = await createEvent('Stored default uploads', defaultCalendar.id);
    const implicit = await createEvent('Implicit default uploads');
    const chosen = await createEvent('Default chosen in flight');
    const edited = await createEvent('Edited in flight', defaultCalendar.id);
    assert.equal(db.prepare('SELECT local_calendar_id FROM calendar_events WHERE id = ?').get(implicit.id).local_calendar_id, null);

    await sync(async (filename) => {
      // Storing the default calendar explicitly is no reason to step back, and neither is an edit.
      if (filename === fileOf(chosen.id)) {
        assert.equal((await call('PUT', `/${chosen.id}`, { body: { local_calendar_id: defaultCalendar.id } })).status, 200);
      }
      if (filename === fileOf(edited.id)) {
        assert.equal((await call('PUT', `/${edited.id}`, { body: { title: 'Edited in flight, later' } })).status, 200);
      }
    });

    assert.deepEqual([...uploads].sort(), [stored, implicit, chosen, edited].map(e => fileOf(e.id)).sort());
    for (const event of [stored, implicit, chosen, edited]) {
      assert.deepEqual({ ...rowOf(event.id) }, {
        external_source: 'apple', external_calendar_id: uidOf(event.id),
        external_object_url: `${CAL_URL}${fileOf(event.id)}`, local_calendar_id: null,
      }, `${event.title} is booked as uploaded`);
    }
    assert.equal(db.prepare('SELECT outbound_dirty FROM calendar_events WHERE id = ?').get(edited.id).outbound_dirty, 1,
      'the edit made in flight still goes out afterwards');
    assert.equal(queued().length, 0);
  });
});

// The booking asks the whole listing, not only its calendar half (#1926). The listing leaves out a
// series that has a single-occurrence override: `NOT EXISTS (SELECT 1 FROM calendar_events child
// WHERE child.recurrence_parent_id = e.id)` in `collectLocalOutboundEvents()`, the only source of
// the upload loop. So a series that gets its first override while its upload is in flight must not
// be booked either: it was never meant to go up in that shape, and its copy is removed again.
test('a series that gets a single-occurrence override while its iCloud upload is in flight stays local', async () => {
  await withAppleConnection(async ({ CAL_URL, server, uploads, removals, fileOf, uidOf, sync, rowOf, queued, notes }) => {
    const { __test: apple } = await import('../server/services/apple-calendar.js');
    const series = async (title) => {
      const res = await call('POST', '/', {
        body: { title, start_datetime: '2035-05-01T09:00', end_datetime: '2035-05-01T10:00', recurrence_rule: 'FREQ=DAILY;COUNT=5' },
      });
      assert.equal(res.status, 201, JSON.stringify(res.body));
      return res.body.data;
    };
    const childrenOf = (id) => db.prepare('SELECT COUNT(*) AS n FROM calendar_events WHERE recurrence_parent_id = ?').get(id).n;
    const overridden = await series('Series overridden while uploading');
    const plain = await series('Series without an override');
    assert.equal(apple.collectLocalOutboundEvents(db, overridden.id).length, 1, 'a series without an override is listed');

    let changed = 0;
    await sync(async (filename) => {
      if (filename !== fileOf(overridden.id)) return;
      const res = await call('PUT', `/${overridden.id}/occurrences/2035-05-02`, { body: { title: 'Moved occurrence' } });
      assert.equal(res.status, 200, JSON.stringify(res.body));
      changed++;
    });
    assert.equal(changed, 1, 'the override was written during the upload of its own series');
    assert.equal(childrenOf(overridden.id), 1, 'the override is a row of its own');
    assert.equal(apple.collectLocalOutboundEvents(db, overridden.id).length, 0, 'the listing no longer names the series');

    const objectUrl = `${CAL_URL}${fileOf(overridden.id)}`;
    assert.deepEqual({ ...rowOf(overridden.id) }, {
      external_source: 'local', external_calendar_id: null, external_object_url: null, local_calendar_id: null,
    }, 'the series is not booked as uploaded');
    assert.deepEqual(queued().map(row => ({ ...row })), [{
      calendar_external_id: CAL_URL, event_external_id: uidOf(overridden.id), object_url: objectUrl,
    }], 'the uploaded copy is queued for deletion');
    assert.equal(notes(overridden.id), 0, 'the note of the upload is settled');
    assert.ok(server.has(objectUrl), 'until the next run the copy is still at the provider');
    // The override alone is the reason: the series next to it went up in the same run.
    assert.deepEqual({ ...rowOf(plain.id) }, {
      external_source: 'apple', external_calendar_id: uidOf(plain.id),
      external_object_url: `${CAL_URL}${fileOf(plain.id)}`, local_calendar_id: null,
    }, 'a series that kept its shape is booked as before');

    // The next run removes the copy, does not read it back and does not send the series again.
    uploads.length = 0;
    await sync();
    assert.deepEqual(removals, [objectUrl], 'the copy is deleted at the provider');
    assert.ok(!server.has(objectUrl));
    assert.equal(queued().length, 0);
    assert.deepEqual(uploads, [], 'a series with an override is not uploaded');
    assert.equal(rowOf(overridden.id).external_source, 'local');
    assert.equal(childrenOf(overridden.id), 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM calendar_events WHERE external_calendar_id = ?').get(uidOf(overridden.id)).n, 0,
      'the copy did not come back as a mirrored event');
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM calendar_events WHERE title = 'Series overridden while uploading'").get().n, 1);
  });
});

test('the booking of a CalDAV upload asks its target only, and a local calendar cannot hold a targeted event', async () => {
  const outbound = await import('../server/services/calendar-outbound.js');
  const CAL = 'https://calendar.test/1926/cal/';
  const accountId = db.prepare(
    "INSERT INTO caldav_accounts (name, caldav_url, username, password) VALUES ('In flight', 'https://calendar.test/1926/', 'u', 'p')"
  ).run().lastInsertRowid;
  const local = await createCalendar('No home for targeted events', '#228866');
  const targeted = (title) => {
    const id = db.prepare(`
      INSERT INTO calendar_events (title, start_datetime, end_datetime, created_by, target_caldav_account_id, target_caldav_calendar_url)
      VALUES (?, '2035-05-01T09:00', '2035-05-01T10:00', 1, ?, ?)
    `).run(title, accountId, CAL).lastInsertRowid;
    return db.prepare('SELECT * FROM calendar_events WHERE id = ?').get(id);
  };
  const what = (row) => ({
    source: 'caldav', uid: outbound.eventUidFor(db, row.id), objectUrl: `${CAL}${outbound.eventUidFor(db, row.id)}.ics`,
    calRefId: null, calendarUrl: CAL, accountId,
  });
  const rowOf = (id) => db.prepare('SELECT external_source, local_calendar_id, target_caldav_account_id FROM calendar_events WHERE id = ?').get(id);

  // With its target in place the row cannot enter a local calendar: the route refuses, the trigger too.
  const kept = targeted('Keeps its CalDAV target');
  assert.equal((await call('PUT', `/${kept.id}`, { body: { local_calendar_id: local.id } })).status, 400);
  assert.throws(() => db.prepare('UPDATE calendar_events SET local_calendar_id = ? WHERE id = ?').run(local.id, kept.id), /mutually exclusive/);
  assert.equal(outbound.bookEventUpload(db, kept, what(kept)), 'mirrored');
  assert.equal(rowOf(kept.id).external_source, 'caldav');

  // The only way into a local calendar drops the target first - and that alone releases the upload.
  const moved = targeted('Leaves CalDAV for a local calendar');
  assert.equal((await call('PUT', `/${moved.id}`, {
    body: { target_caldav_account_id: null, target_caldav_calendar_url: null },
  })).status, 200);
  assert.equal((await call('PUT', `/${moved.id}`, { body: { local_calendar_id: local.id } })).status, 200);
  assert.equal(outbound.bookEventUpload(db, moved, what(moved)), 'released');
  assert.deepEqual({ ...rowOf(moved.id) }, { external_source: 'local', local_calendar_id: local.id, target_caldav_account_id: null });
  assert.equal(db.prepare(
    "SELECT COUNT(*) AS n FROM calendar_pending_deletions WHERE source = 'caldav' AND event_external_id = ?"
  ).get(outbound.eventUidFor(db, moved.id)).n, 1);
});

// The Google upload has the same gap between listing and booking (#1926). A targeted event cannot
// enter a local calendar; the way there drops the target first, and the booking has to notice that.
async function withGoogleUpload(run) {
  const google = await import('../server/services/google-calendar.js');
  const TARGET = 'family-1926';
  const inserts = [];
  const removals = [];
  let inFlight = null;
  const calendar = {
    calendarList: {
      get: async ({ calendarId }) => ({
        data: { accessRole: 'owner', timeZone: 'UTC', summary: calendarId, backgroundColor: '#4285F4' },
      }),
    },
    colors: { get: async () => ({ data: { event: {} } }) },
    events: {
      list: async () => ({ data: { items: [], nextSyncToken: 'token-1926' } }),
      insert: async (params) => {
        inserts.push(params.requestBody.summary);
        const id = `created-1926-${inserts.length}`;
        if (inFlight) await inFlight(params.requestBody.summary);
        return { data: { id } };
      },
      patch: async () => ({}),
      delete: async (params) => { removals.push(params); return {}; },
    },
  };
  db.prepare("DELETE FROM calendar_events WHERE external_source = 'local' AND target_google_calendar_id IS NOT NULL").run();
  db.prepare("DELETE FROM calendar_pending_deletions WHERE source = 'google'").run();
  google.__test.setCalendarEnabled(db, TARGET, true, { name: 'Family' });
  try {
    await run({
      TARGET, inserts, removals,
      targeted: async (title) => {
        const res = await call('POST', '/', {
          body: { title, start_datetime: '2035-07-10T14:00', end_datetime: '2035-07-10T15:00', target_google_calendar_id: TARGET },
        });
        assert.equal(res.status, 201, JSON.stringify(res.body));
        return res.body.data;
      },
      sync: async (duringUpload = null) => {
        inFlight = duringUpload;
        try { await google.sync({ createCalendar: () => calendar }); } finally { inFlight = null; }
      },
      rowOf: (id) => db.prepare(`
        SELECT external_source, external_calendar_id, target_google_calendar_id, local_calendar_id
        FROM calendar_events WHERE id = ?
      `).get(id),
      queued: () => db.prepare(`
        SELECT calendar_external_id, event_external_id FROM calendar_pending_deletions WHERE source = 'google'
      `).all().map(row => ({ ...row })),
    });
  } finally {
    google.__test.setCalendarEnabled(db, TARGET, false);
  }
}

test('an event that gave up its Google target for a local calendar while its upload is in flight stays local', async () => {
  await withGoogleUpload(async ({ TARGET, inserts, removals, targeted, sync, rowOf, queued }) => {
    const local = await createCalendar('Local instead of Google', '#664422');
    const event = await targeted('Leaves Google in flight');
    const stays = await targeted('Stays with Google');

    await sync(async (title) => {
      if (title !== 'Leaves Google in flight') return;
      assert.equal((await call('PUT', `/${event.id}`, { body: { target_google_calendar_id: null } })).status, 200);
      assert.equal((await call('PUT', `/${event.id}`, { body: { local_calendar_id: local.id } })).status, 200);
    });

    assert.deepEqual([...inserts].sort(), ['Leaves Google in flight', 'Stays with Google']);
    const created = `created-1926-${inserts.indexOf('Leaves Google in flight') + 1}`;
    assert.deepEqual({ ...rowOf(event.id) }, {
      external_source: 'local', external_calendar_id: null, target_google_calendar_id: null, local_calendar_id: local.id,
    }, 'the row is not booked and keeps the calendar it was moved to');
    assert.deepEqual(queued(), [{ calendar_external_id: TARGET, event_external_id: created }],
      'the entry created at Google is queued for deletion');
    const kept = rowOf(stays.id);
    assert.equal(kept.external_source, 'google', 'an event that still targets the calendar is booked as before');
    assert.equal(kept.external_calendar_id, `created-1926-${inserts.indexOf('Stays with Google') + 1}`);

    inserts.length = 0;
    await sync();
    assert.deepEqual(removals.map(({ calendarId, eventId }) => ({ calendarId, eventId })), [{ calendarId: TARGET, eventId: created }],
      'the next run deletes the entry at Google');
    assert.deepEqual(queued(), []);
    assert.deepEqual(inserts, [], 'and uploads nothing again');
    assert.equal(rowOf(event.id).local_calendar_id, local.id);
  });
});

test('an event deleted while its Google upload is in flight leaves no entry behind at Google', async () => {
  await withGoogleUpload(async ({ TARGET, inserts, targeted, sync, rowOf, queued }) => {
    const event = await targeted('Deleted while uploading to Google');
    await sync(async () => {
      assert.equal((await call('DELETE', `/${event.id}`)).status, 204);
    });
    assert.equal(rowOf(event.id), undefined);
    assert.deepEqual(inserts, ['Deleted while uploading to Google']);
    assert.deepEqual(queued(), [{ calendar_external_id: TARGET, event_external_id: 'created-1926-1' }]);
  });
});

// #1909, Kalender-Verwaltung: der Server benennt jeden Fall, den ein Nutzer im
// Dialog erreicht, mit einem `reason`; der Text in `error` ist englisch und
// bleibt fuer API-Clients stehen.
test('the calendar manager cases carry a reason and an English error text (#1909)', async () => {
  const GERMAN = /[äöüß]|Kalender|Gib |Reihenfolge|Farbe/;
  const missing = 999999;
  for (const [method, route, body] of [
    ['PUT', `/calendars/${missing}`, { name: 'Gone' }],
    ['DELETE', `/calendars/${missing}`, undefined],
    ['POST', `/calendars/${missing}/feed/regenerate`, undefined],
    ['DELETE', `/calendars/${missing}/feed`, undefined],
  ]) {
    const res = await call(method, route, { body });
    assert.equal(res.status, 404, `${method} ${route}`);
    assert.equal(res.body.reason, 'calendar_calendar_not_found', `${method} ${route}`);
    assert.equal(res.body.code, 404);
    assert.equal(typeof res.body.error, 'string');
    assert.doesNotMatch(res.body.error, GERMAN, `${method} ${route}: ${res.body.error}`);
  }

  const calendar = await createCalendar('Reasons', '#123456');
  try {
    for (const name of ['', '   ', 'x'.repeat(81)]) {
      for (const [method, route] of [['POST', '/calendars'], ['PUT', `/calendars/${calendar.id}`]]) {
        const res = await call(method, route, { body: { name, color: '#123456' } });
        assert.equal(res.status, 400, `${method} "${name.slice(0, 5)}"`);
        assert.equal(res.body.reason, 'calendar_name_invalid', `${method} "${name.slice(0, 5)}"`);
        assert.deepEqual(res.body.params, { limit: 80 });
        assert.doesNotMatch(res.body.error, GERMAN, res.body.error);
      }
    }
    // Eine Farbe, die nur ein Aufrufer an der Oberflaeche vorbei schickt: kein Fall.
    // Seit #2810 die 400 des Schemas (`pattern`), `reason: validation`.
    const color = await call('PUT', `/calendars/${calendar.id}`, { body: { color: 'blue' } });
    assert.equal(color.status, 400);
    assert.equal(color.body.reason, 'validation');
    assert.doesNotMatch(color.body.error, GERMAN, color.body.error);

    // Die Liste hat sich inzwischen geaendert (ein Kalender kam dazu oder ging).
    const ids = (await call('GET', '/calendars')).body.data.map(row => row.id);
    for (const stale of [ids.slice(1), [...ids, missing], ids.map((id, index) => (index ? id : missing))]) {
      const res = await call('PATCH', '/calendars/reorder', { body: { order: stale } });
      assert.equal(res.status, 400);
      assert.equal(res.body.reason, 'calendar_order_changed', JSON.stringify(stale));
      assert.doesNotMatch(res.body.error, GERMAN, res.body.error);
    }
    // Was nur ein Aufrufer schickt (keine Liste, doppelte, Texte): kein Fall;
    // seit #2810 die 400 des Schemas, `reason: validation`.
    for (const invalid of [undefined, ids.map(() => ids[0]), ids.map(String)]) {
      const res = await call('PATCH', '/calendars/reorder', { body: { order: invalid } });
      assert.equal(res.status, 400);
      assert.equal(res.body.reason, 'validation', JSON.stringify(invalid));
      assert.doesNotMatch(res.body.error, GERMAN, res.body.error);
    }

    // Ein Mitglied loescht einen Kalender, den ein Admin als Abo-Link teilt.
    assert.equal((await call('POST', `/calendars/${calendar.id}/feed/regenerate`)).status, 200);
    actor = MEMBER;
    const refusal = await call('DELETE', `/calendars/${calendar.id}`);
    assert.equal(refusal.status, 403);
    assert.equal(refusal.body.reason, 'calendar_feed_admin_only');
    assert.equal(refusal.body.error, 'Admin access required.', 'der Text fuer API-Clients bleibt');
  } finally {
    actor = ADMIN;
    await call('DELETE', `/calendars/${calendar.id}`);
  }
});

// --------------------------------------------------------
// #2303: die Farbe eines importierten Kalenders
// --------------------------------------------------------

/** Die Anzeigefarbe wie im Frontend (shared/event-color.ts), ohne Personen. */
function shownColor(event) {
  return event.color || event.cal_color || event.local_calendar_color || null;
}

async function listedImport(uid) {
  const list = await call('GET', '/?from=2036-03-01&to=2036-03-31');
  assert.equal(list.status, 200);
  const row = list.body.data.find((event) => event.external_calendar_id === uid);
  assert.ok(row, `importierter Termin ${uid} fehlt in der Liste`);
  return row;
}

function importIcs(uid) {
  return `BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:${uid}\r\nDTSTART:20360310T100000Z\r\nDTEND:20360310T110000Z\r\nSUMMARY:Import ${uid}\r\nEND:VEVENT\r\nEND:VCALENDAR`;
}

test('ein in einen neuen Kalender importierter Termin folgt der Kalenderfarbe (#2303)', async () => {
  const { importToLocal } = await import('../server/services/ics-subscription.js');
  // Der Weg der Einstellungen: neuer Kalender in der Farbe des Formulars,
  // dann der Import mit derselben Farbe.
  const calendar = await createCalendar('Schulferien', '#2E7D32');
  try {
    await importToLocal(db, ADMIN.id, { ics: importIcs('ferien-2303'), color: '#2E7D32', localCalendarId: calendar.id });
    assert.equal(shownColor(await listedImport('ferien-2303')), '#2E7D32');

    assert.equal((await call('PUT', `/calendars/${calendar.id}`, { body: { color: '#C62828' } })).status, 200);
    assert.equal(shownColor(await listedImport('ferien-2303')), '#C62828',
      'nach "Kalender verwalten" zeigt der Termin die neue Kalenderfarbe');
  } finally {
    await call('DELETE', `/calendars/${calendar.id}`);
  }
});

test('ein frueher importierter Termin mit kopierter Kalenderfarbe zieht beim Umfaerben nach (#2303)', async () => {
  // Bestandsdaten: bis zum Fix schrieb der Import die Formularfarbe in jede
  // Zeile. Ohne Migration repariert das Umfaerben genau diese Zeilen.
  const calendar = await createCalendar('Muellabfuhr', '#6A1B9A');
  try {
    const insert = db.prepare(`
      INSERT INTO calendar_events (title, start_datetime, end_datetime, color, external_calendar_id,
        external_source, created_by, local_calendar_id, series_authored, color_modified)
      VALUES (?, '2036-03-12T08:00', '2036-03-12T09:00', ?, ?, 'local', ?, ?, 1, ?)
    `);
    insert.run('kopiert', '#6a1b9a', 'kopiert-2303', ADMIN.id, calendar.id, 0);
    insert.run('eigene Farbe', '#FF8F00', 'eigen-2303', ADMIN.id, calendar.id, 0);
    insert.run('umgefaerbt', '#6A1B9A', 'umgefaerbt-2303', ADMIN.id, calendar.id, 1);
    // Von Hand angelegt, ausdruecklich in der Kalenderfarbe: keine UID, kein Import.
    insert.run('von Hand', '#6A1B9A', null, ADMIN.id, calendar.id, 0);

    assert.equal((await call('PUT', `/calendars/${calendar.id}`, { body: { color: '#00838F' } })).status, 200);

    assert.equal(shownColor(await listedImport('kopiert-2303')), '#00838F', 'die kopierte Farbe folgt dem Kalender');
    assert.equal(shownColor(await listedImport('eigen-2303')), '#FF8F00', 'eine abweichende Terminfarbe bleibt');
    assert.equal(shownColor(await listedImport('umgefaerbt-2303')), '#6A1B9A', 'eine von Hand gesetzte Terminfarbe bleibt');
    assert.equal(db.prepare("SELECT color FROM calendar_events WHERE title = 'von Hand' AND local_calendar_id = ?").get(calendar.id).color,
      '#6A1B9A', 'ein von Hand angelegter Termin behaelt seine Farbe');
  } finally {
    await call('DELETE', `/calendars/${calendar.id}`);
  }
});

test('ein Import mit eigener Farbe behaelt sie, auch wenn der Kalender umgefaerbt wird (#2303)', async () => {
  const { importToLocal } = await import('../server/services/ics-subscription.js');
  const calendar = await createCalendar('Vereinstermine', '#1565C0');
  try {
    await importToLocal(db, ADMIN.id, { ics: importIcs('verein-2303'), color: '#F9A825', localCalendarId: calendar.id });
    assert.equal((await call('PUT', `/calendars/${calendar.id}`, { body: { color: '#4E342E' } })).status, 200);
    assert.equal(shownColor(await listedImport('verein-2303')), '#F9A825');
  } finally {
    await call('DELETE', `/calendars/${calendar.id}`);
  }
});

test('eine COLOR aus der ICS-Datei bleibt, auch wenn sie der Kalenderfarbe gleicht (#2303, Review)', async () => {
  const { importToLocal } = await import('../server/services/ics-subscription.js');
  const calendar = await createCalendar('Chor', '#AD1457');
  try {
    const ics = 'BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:chor-2303\r\nDTSTART:20360311T180000Z\r\nDTEND:20360311T190000Z\r\nCOLOR:#AD1457\r\nSUMMARY:Probe\r\nEND:VEVENT\r\nEND:VCALENDAR';
    await importToLocal(db, ADMIN.id, { ics, color: '#AD1457', localCalendarId: calendar.id });
    assert.equal((await call('PUT', `/calendars/${calendar.id}`, { body: { color: '#283593' } })).status, 200);
    assert.equal(shownColor(await listedImport('chor-2303')), '#AD1457',
      'die Farbe stand in der Datei - sie gehoert dem Termin, nicht dem Kalender');
  } finally {
    await call('DELETE', `/calendars/${calendar.id}`);
  }
});

test('faellt der Haushalt auf einen Kalender zurueck, behalten geerbte Importe ihre Farbe (#2303, Review)', async () => {
  const { importToLocal } = await import('../server/services/ics-subscription.js');
  // Nur dieser Test bestimmt die Zahl der Kalender: alles ausser dem Standard weg.
  for (const row of (await call('GET', '/calendars')).body.data) {
    if (!row.is_default) await call('DELETE', `/calendars/${row.id}`);
  }
  const standard = (await call('GET', '/calendars')).body.data.find((row) => row.is_default);
  const second = await createCalendar('Zweiter', '#558B2F');
  await importToLocal(db, ADMIN.id, { ics: importIcs('erbe-2303'), color: standard.color, localCalendarId: standard.id });
  assert.equal(shownColor(await listedImport('erbe-2303')), standard.color.toUpperCase());

  assert.equal((await call('DELETE', `/calendars/${second.id}`)).status, 204);
  assert.equal(shownColor(await listedImport('erbe-2303')), standard.color.toUpperCase(),
    'mit einem Kalender zeigt der Lesepfad keine Kalenderfarbe - der Termin darf nicht grau werden');
});

test('eine im Formular abweichend gewaehlte Farbe ueberlebt jedes Umfaerben (#2303, Review)', async () => {
  const { importToLocal } = await import('../server/services/ics-subscription.js');
  const calendar = await createCalendar('Sportverein', '#1565C0');
  try {
    await importToLocal(db, ADMIN.id, { ics: importIcs('sport-2303'), color: '#F9A825', localCalendarId: calendar.id });
    // Erst auf genau die gewaehlte Farbe, dann weiter: die Wahl ist keine Kopie.
    assert.equal((await call('PUT', `/calendars/${calendar.id}`, { body: { color: '#F9A825' } })).status, 200);
    assert.equal((await call('PUT', `/calendars/${calendar.id}`, { body: { color: '#4E342E' } })).status, 200);
    assert.equal(shownColor(await listedImport('sport-2303')), '#F9A825');
  } finally {
    await call('DELETE', `/calendars/${calendar.id}`);
  }
});

test('der Schritt zurueck auf einen Kalender ueberdeckt die Farbe einer zugewiesenen Person nicht (#2303, Review)', async () => {
  const { importToLocal } = await import('../server/services/ics-subscription.js');
  for (const row of (await call('GET', '/calendars')).body.data) {
    if (!row.is_default) await call('DELETE', `/calendars/${row.id}`);
  }
  const standard = (await call('GET', '/calendars')).body.data.find((row) => row.is_default);
  const second = await createCalendar('Noch einer', '#00695C');
  await importToLocal(db, ADMIN.id, {
    ics: importIcs('person-2303'), color: standard.color, localCalendarId: standard.id, assigneeIds: [ADMIN.id],
  });
  assert.equal((await call('DELETE', `/calendars/${second.id}`)).status, 204);
  // Die Rangfolge (shared/event-color.ts): eigene Farbe vor Person vor Kalender.
  // Eine zurueckgeschriebene Eigenfarbe nahme der Person ihren Platz.
  assert.equal(db.prepare("SELECT color FROM calendar_events WHERE external_calendar_id = 'person-2303'").get().color, null);
});

test('following refuses a local_calendar_id that does not match the schema', async () => {
  const created = await call('POST', '/', { body: { title: 'Schema series', start_datetime: '2035-05-01T09:00', end_datetime: '2035-05-01T10:00', recurrence_rule: 'FREQ=DAILY;COUNT=10' } });
  const route = `/${created.body.data.id}/occurrences/2035-05-03/following`;

  for (const value of [0, -3, 'abc']) {
    const res = await call('PUT', route, { body: { local_calendar_id: value } });
    assert.equal(res.status, 400, JSON.stringify(res.body));
    assert.equal(res.body.reason, 'validation', JSON.stringify(res.body));
    assert.ok(res.body.fields, JSON.stringify(res.body));
  }

  const gone = await call('PUT', route, { body: { local_calendar_id: 999999 } });
  assert.equal(gone.status, 400);
  assert.equal(gone.body.reason, 'calendar_selected_calendar_not_found');
});

test('following: leaving local_calendar_id out keeps the calendar, null moves the new series to the default one', async () => {
  const standard = (await call('GET', '/calendars')).body.data.find((/** @type {any} */ row) => row.is_default);
  const other = (await call('POST', '/calendars', { body: { name: 'Following null', color: '#123456' } })).body.data;
  /** @param {object} body */
  const split = async (body) => {
    const created = await call('POST', '/', { body: { title: 'Null series', start_datetime: '2035-06-01T09:00', end_datetime: '2035-06-01T10:00', recurrence_rule: 'FREQ=DAILY;COUNT=10', local_calendar_id: other.id } });
    const res = await call('PUT', `/${created.body.data.id}/occurrences/2035-06-03/following`, { body });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    return res.body.data.local_calendar_id;
  };
  assert.equal(await split({ title: 'Kept' }), other.id);
  assert.equal(await split({ title: 'Moved', local_calendar_id: null }), standard.id);
});

// --------------------------------------------------------------------------
// #3793: people and a visibility for new events
// --------------------------------------------------------------------------

const addUser = (/** @type {string} */ name) => Number(db.prepare(
  "INSERT INTO users (username, display_name, password_hash, role) VALUES (?, ?, 'x', 'member')").run(name.toLowerCase(), name).lastInsertRowid);
const listed = async (/** @type {number} */ id) => {
  const { default_assignee_user_ids, default_visibility } = (await call('GET', '/calendars')).body.data.find((/** @type {any} */ c) => c.id === id);
  return { default_assignee_user_ids, default_visibility };
};

test('a calendar carries people and a visibility for new events (#3793)', async () => {
  const ben = addUser('Preset Ben');
  const mia = addUser('Preset Mia');
  const plain = await createCalendar('Without presets', '#112233');
  assert.deepEqual(await listed(plain.id), { default_assignee_user_ids: [], default_visibility: 'all' }, 'a calendar starts without presets');

  const created = await call('POST', '/calendars', { body: { name: 'Parents', default_assignee_user_ids: [mia, ben], default_visibility: 'assignees' } });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const { id } = created.body.data;
  const presets = { default_assignee_user_ids: [mia, ben], default_visibility: 'assignees' };
  assert.deepEqual([created.body.data.default_assignee_user_ids, created.body.data.default_visibility], [[mia, ben], 'assignees'], 'the answer names them in the order chosen');
  assert.deepEqual(await listed(id), presets);

  assert.equal((await call('PUT', `/calendars/${id}`, { body: { name: 'Mum and dad' } })).status, 200);
  assert.deepEqual(await listed(id), presets, 'a change of the name leaves them alone');
  const people = await call('PUT', `/calendars/${id}`, { body: { default_assignee_user_ids: [ben] } });
  assert.deepEqual([people.status, people.body.data.default_assignee_user_ids, people.body.data.default_visibility], [200, [ben], 'assignees']);
  await call('PUT', `/calendars/${id}`, { body: { default_assignee_user_ids: [], default_visibility: 'all' } });
  assert.deepEqual(await listed(id), { default_assignee_user_ids: [], default_visibility: 'all' });
});

test('presets a calendar cannot take are refused and change nothing (#3793)', async () => {
  const eva = addUser('Preset Eva');
  const { id } = (await call('POST', '/calendars', { body: { name: 'Checked', default_assignee_user_ids: [eva], default_visibility: 'private' } })).body.data;
  const before = db.prepare('SELECT COUNT(*) AS n FROM local_calendars').get().n;
  for (const [body, reason] of /** @type {[object, string | undefined][]} */ ([
    [{ default_assignee_user_ids: [999999] }, 'calendar_assignee_unknown'],
    [{ default_assignee_user_ids: 'eva' }, undefined],
    [{ default_visibility: 'nobody' }, undefined],
    [{ default_visibility: null }, undefined],
  ])) {
    for (const [method, route, rest] of /** @type {[string, string, object][]} */ ([['PUT', `/calendars/${id}`, { name: 'Renamed' }], ['POST', '/calendars', { name: 'New' }]])) {
      const res = await call(method, route, { body: { ...rest, ...body } });
      assert.equal(res.status, 400, `${method} ${JSON.stringify(body)}`);
      if (reason) assert.equal(res.body.reason, reason);
    }
  }
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM local_calendars').get().n, before, 'no half-created calendar');
  assert.equal(db.prepare('SELECT name FROM local_calendars WHERE id = ?').get(id).name, 'Checked');
  assert.deepEqual(await listed(id), { default_assignee_user_ids: [eva], default_visibility: 'private' });
  actor = /** @type {any} */ ({ id: 1, role: 'member', access: 'read' });
  try {
    assert.equal((await call('PUT', `/calendars/${id}`, { body: { default_visibility: 'all' } })).status, 403);
  } finally { actor = ADMIN; }
});

test('people and visibility of a calendar are saved together or not at all (#3793)', async () => {
  const [old, next] = [addUser('Preset Old'), addUser('Preset Next')];
  const { id } = (await call('POST', '/calendars', { body: { name: 'Together', default_assignee_user_ids: [old], default_visibility: 'private' } })).body.data;
  db.exec("CREATE TRIGGER preset_update_fails BEFORE UPDATE ON local_calendars BEGIN SELECT RAISE(ABORT, 'disk'); END");
  try {
    const res = await call('PUT', `/calendars/${id}`, { body: { default_assignee_user_ids: [next], default_visibility: 'all' } });
    assert.equal(res.status, 500);
  } finally { db.exec('DROP TRIGGER preset_update_fails'); }
  assert.deepEqual(await listed(id), { default_assignee_user_ids: [old], default_visibility: 'private' });
});

test('a removed account leaves the presets of a calendar, a deleted calendar takes them along (#3793)', async () => {
  const { removeUser } = await import('../server/services/user-removal.js');
  const [leaves, stays] = [addUser('Preset Leaves'), addUser('Preset Stays')];
  const { id } = (await call('POST', '/calendars', { body: { name: 'Shared', default_assignee_user_ids: [leaves, stays] } })).body.data;
  removeUser(db, leaves);
  assert.deepEqual((await listed(id)).default_assignee_user_ids, [stays]);
  assert.equal((await call('DELETE', `/calendars/${id}`)).status, 204);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM local_calendar_assignees WHERE calendar_id = ?').get(id).n, 0);
});

test('the presets fill the form, the route adds nothing on its own (#3793)', async () => {
  const kim = addUser('Preset Kim');
  const existing = await createCalendar('Later preset', '#445566');
  const before = await createEvent('Before the presets', existing.id);
  await call('PUT', `/calendars/${existing.id}`, { body: { default_assignee_user_ids: [kim], default_visibility: 'assignees' } });
  const after = await createEvent('Sent without people', existing.id);
  for (const event of [before, after]) {
    const { body } = await call('GET', `/${event.id}`);
    assert.deepEqual([body.data.assigned_users, body.data.visibility], [[], 'all'], body.data.title);
  }
});
