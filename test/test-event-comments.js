/**
 * Test: comments on calendar events (#3799)
 * Purpose: the comment routes of an event hold what the event holds (visibility,
 *          subscription sharing, module access, wall display), a series shares one
 *          thread, and no sync run that only rewrites rows drops a comment.
 * Run: node --test test/test-event-comments.js
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import { after, test } from 'node:test';

process.env.DB_PATH = ':memory:';
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret';
process.env.ICS_SUBSCRIPTION_ALLOW_PRIVATE_NETWORK = 'true';

const dbmod = await import('../server/db.js');
const db = dbmod.get();
const { pushService } = await import('../server/services/push.js');
const { createCalendarApp } = await import('./calendar-app.js');
const { upsertGoogleEvents } = await import('../server/services/google-calendar/sync.js');
const { releaseHeldGoogleComments } = await import('../server/services/event-comments.ts');
const { sync: syncIcs } = await import('../server/services/ics-subscription.js');
const { displayMayWrite } = await import('../server/display-scopes.js');
const { splitGuestMayReach } = await import('../server/split-guest-scope.js');
const { todayKey, shiftDateKey } = await import('../server/utils/timezone.js');

function addUser(/** @type {string} */ name, role = 'member', familyRole = 'child') {
  return Number(db.prepare(`
    INSERT INTO users (username, display_name, password_hash, avatar_color, role, family_role)
    VALUES (?, ?, 'x', '#111111', ?, ?)
  `).run(name.toLowerCase(), name, role, familyRole).lastInsertRowid);
}
const ADA = addUser('Ada', 'admin', 'parent');
const BEN = addUser('Ben');
const CAY = addUser('Cay');

/** @type {any[]} */
const sent = [];
pushService.sendPushToUser = async (_db, userId, payload) => { sent.push({ userId, ...payload }); return 1; };

/** @type {{ id: number, role: string, method?: string }} */
let current = { id: ADA, role: 'admin' };
const app = await createCalendarApp({
  mount: ['calendar'],
  auth: (req, _res, next) => {
    req.authUserId = current.id;
    req.authRole = current.role;
    req.authMethod = current.method;
    req.session = { userId: current.id, role: current.role };
    next();
  },
});
const server = app.listen(0, '127.0.0.1');
await new Promise((resolve) => server.once('listening', () => resolve(undefined)));
after(() => server.close());
const base = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}/api/v1/calendar`;

/** One request as `who`. */
async function call(/** @type {any} */ who, /** @type {string} */ method, /** @type {string} */ path, /** @type {unknown} */ body = undefined) {
  current = { role: who === ADA ? 'admin' : 'member', id: who };
  if (typeof who === 'object') current = who;
  const res = await fetch(`${base}${path}`, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = res.status === 204 ? {} : await res.json();
  return { status: res.status, data: json.data, reason: json.reason };
}
const texts = async (/** @type {any} */ who, /** @type {number} */ id) => (await call(who, 'GET', `/${id}/comments`))
  .data?.map((/** @type {{ comment: string }} */ c) => c.comment);
const say = async (/** @type {number} */ who, /** @type {number} */ id, /** @type {string} */ comment) => {
  const res = await call(who, 'POST', `/${id}/comments`, { comment });
  assert.equal(res.status, 201, JSON.stringify(res));
  return res.data;
};
const stored = (/** @type {string} */ comment) => db.prepare('SELECT * FROM comments WHERE comment = ?').get(comment);

async function newEvent(/** @type {string} */ title, extra = {}) {
  const res = await call(ADA, 'POST', '', { title, start_datetime: '2027-03-01T10:00:00Z', ...extra });
  assert.equal(res.status, 201, JSON.stringify(res));
  return res.data.id;
}

test('a member reads and writes; only the author edits; author or admin deletes', async () => {
  const id = await newEvent('Dentist');
  const first = await say(BEN, id, '  I will take <b>the bus</b>  ');
  assert.equal(first.comment, 'I will take <b>the bus</b>', 'stored as written, never as markup');
  assert.equal(first.author_name, 'Ben');
  assert.equal(first.event_id, id);
  assert.deepEqual(await texts(CAY, id), ['I will take <b>the bus</b>']);

  assert.equal((await call(ADA, 'PATCH', `/${id}/comments/${first.id}`, { comment: 'x' })).status, 403);
  const edited = await call(BEN, 'PATCH', `/${id}/comments/${first.id}`, { comment: 'By train' });
  assert.equal(edited.status, 200);
  assert.ok(edited.data.updated_at);
  assert.equal((await call(CAY, 'DELETE', `/${id}/comments/${first.id}`)).status, 403);
  assert.equal((await call(ADA, 'DELETE', `/${id}/comments/${first.id}`)).status, 200);
  const gone = await call(BEN, 'PATCH', `/${id}/comments/${first.id}`, { comment: 'late' });
  assert.deepEqual([gone.status, gone.reason], [404, 'calendar_comment_not_found']);
  assert.equal((await call(BEN, 'POST', `/${id}/comments`, { comment: '   ' })).status, 400);
});

test('a comment is only reachable through its own event', async () => {
  const mine = await newEvent('Mine');
  const other = await newEvent('Other');
  const secret = await newEvent('Secret', { visibility: 'private' });
  const hidden = await say(ADA, secret, 'private note');
  for (const method of ['PATCH', 'DELETE']) {
    const res = await call(BEN, method, `/${mine}/comments/${hidden.id}`, method === 'PATCH' ? { comment: 'x' } : undefined);
    assert.deepEqual([res.status, res.reason], [404, 'calendar_comment_not_found']);
  }
  assert.deepEqual(await texts(ADA, other), []);
});

test('turned private after comments: a second member gets 404 on every route, and no search hit', async () => {
  const id = await newEvent('Surprise party');
  const own = await say(BEN, id, 'bringing zebracake');
  assert.equal((await call(ADA, 'PUT', `/${id}`, { visibility: 'private' })).status, 200);
  for (const [method, path, body] of /** @type {[string, string, object?][]} */ ([
    ['GET', `/${id}/comments`], ['POST', `/${id}/comments`, { comment: 'x' }],
    ['PATCH', `/${id}/comments/${own.id}`, { comment: 'x' }], ['DELETE', `/${id}/comments/${own.id}`],
  ])) {
    const res = await call(BEN, method, path, body);
    assert.deepEqual([res.status, res.reason], [404, 'calendar_event_not_found'], `${method} ${path}`);
  }
  assert.deepEqual(await texts(ADA, id), ['bringing zebracake']);
  const found = await call(ADA, 'GET', '/search?q=zebracake');
  assert.deepEqual(found.data, [], 'the event search does not read comment text');
  current = { id: ADA, role: 'admin' };
  const list = JSON.stringify((await call(ADA, 'GET', '?from=2027-03-01&to=2027-03-01')).data);
  assert.doesNotMatch(list, /zebracake/);
});

test('a subscription no longer shared hides its comments', async () => {
  const sub = Number(db.prepare(
    "INSERT INTO ics_subscriptions (name, url, shared, created_by) VALUES ('s', 'https://x.invalid/a.ics', 1, ?)"
  ).run(ADA).lastInsertRowid);
  const id = Number(db.prepare(`
    INSERT INTO calendar_events (title, start_datetime, external_source, external_calendar_id, subscription_id, created_by)
    VALUES ('Holiday', '2027-03-02', 'ics', 'h@x', ?, ?)
  `).run(sub, ADA).lastInsertRowid);
  await say(BEN, id, 'we are away');
  db.prepare('UPDATE ics_subscriptions SET shared = 0 WHERE id = ?').run(sub);
  assert.equal((await call(BEN, 'GET', `/${id}/comments`)).status, 404);
  assert.deepEqual(await texts(ADA, id), ['we are away']);
});

test('a mention pushes only to someone who sees the event, once per name', async () => {
  sent.length = 0;
  const open = await newEvent('Match');
  const comment = await say(ADA, open, 'see you @Ben and @Ada');
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(sent.map((p) => [p.userId, p.title, p.url]), [[BEN, 'Match', `/calendar?open=${open}`]]);
  await call(ADA, 'PATCH', `/${open}/comments/${comment.id}`, { comment: 'see you @Ben and @Cay' });
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(sent.map((p) => p.userId), [BEN, CAY]);

  sent.length = 0;
  const secret = await newEvent('Secret gift', { visibility: 'private' });
  await say(ADA, secret, '@Ben not a word');
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(sent, []);

  db.prepare("INSERT INTO access_permissions (subject_type, subject_id, resource_type, resource_key, access) VALUES ('user', ?, 'module', 'calendar', 'none')").run(String(CAY));
  await say(ADA, open, '@Cay again');
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(sent, [], 'no calendar, no push');
  db.prepare('DELETE FROM access_permissions WHERE subject_id = ?').run(String(CAY));
});

test('the gates in front of the routes let neither a display nor an expense guest write', () => {
  assert.equal(displayMayWrite('POST', '/calendar/1/comments'), false);
  assert.equal(splitGuestMayReach('GET', '/calendar/1/comments'), false);
  assert.equal(splitGuestMayReach('POST', '/calendar/1/comments'), false);
});

test('a wall display reads only what the household sees', async () => {
  const open = await newEvent('Open day');
  const narrow = await newEvent('For Ben', { visibility: 'assignees', assigned_to: [BEN] });
  await say(ADA, open, 'hello wall');
  await say(ADA, narrow, 'not the wall');
  const wall = { id: BEN, role: 'member', method: 'display' };
  assert.deepEqual(await texts(wall, open), ['hello wall']);
  assert.equal((await call(wall, 'GET', `/${narrow}/comments`)).status, 404);
});

test('a series shares one thread and keeps it through a changed occurrence', async () => {
  const series = await newEvent('Swimming', { recurrence_rule: 'FREQ=WEEKLY' });
  await say(BEN, series, 'bring goggles');
  const slot = async (/** @type {string} */ day) => encodeURIComponent((await call(ADA, 'GET', `?from=${day}&to=${day}`)).data
    .find((/** @type {{ id: number }} */ ev) => ev.id === series).recurrence_id);
  const second = await slot('2027-03-08');
  const changed = await call(ADA, 'PUT', `/${series}/occurrences/${second}`, { title: 'Swimming (other pool)' });
  assert.equal(changed.status, 200, JSON.stringify(changed));
  const child = db.prepare('SELECT id FROM calendar_events WHERE recurrence_parent_id = ?').get(series).id;
  await say(CAY, child, 'other pool is colder');
  assert.equal(stored('other pool is colder').entity_id, series, 'stored on the series');
  assert.deepEqual(await texts(BEN, child), ['bring goggles', 'other pool is colder']);
  assert.equal((await call(ADA, 'DELETE', `/${series}/occurrences/${second}`)).status, 204);
  assert.deepEqual(await texts(BEN, series), ['bring goggles', 'other pool is colder']);

  // "This and following" starts a new series: the thread stays with the earlier one.
  const split = await call(ADA, 'PUT', `/${series}/occurrences/${await slot('2027-03-15')}/following`, {
    title: 'Swimming later', start_datetime: '2027-03-15T11:00:00Z', recurrence_rule: 'FREQ=WEEKLY',
  });
  assert.equal(split.status, 201, JSON.stringify(split));
  const successor = db.prepare("SELECT id FROM calendar_events WHERE title = 'Swimming later'").get().id;
  assert.deepEqual(await texts(BEN, successor), []);
  assert.equal((await texts(BEN, series)).length, 2);
});

test('deleting the event removes its comments, and only its', async () => {
  const gone = await newEvent('Cancelled trip');
  const kept = await newEvent('Kept trip');
  await say(BEN, gone, 'doomed');
  await say(BEN, kept, 'staying');
  assert.equal((await call(ADA, 'DELETE', `/${gone}`)).status, 204);
  assert.equal(stored('doomed'), undefined);
  assert.ok(stored('staying'));
});

// --------------------------------------------------------
// Sync runs
// --------------------------------------------------------
const calRef = (/** @type {string} */ external) => Number(db.prepare(
  "INSERT INTO external_calendars (source, external_id, name, color) VALUES ('google', ?, ?, '#123456')"
).run(external, external).lastInsertRowid);
const googleItem = (/** @type {string} */ id) => ({
  id, status: 'confirmed', summary: 'Board meeting',
  start: { dateTime: '2027-04-01T10:00:00Z' }, end: { dateTime: '2027-04-01T11:00:00Z' },
});
const googleRow = (/** @type {string} */ id) => db.prepare("SELECT id FROM calendar_events WHERE external_source = 'google' AND external_calendar_id = ?").get(id);

test('Google: moved to another calendar, the old one reporting first, the comment stays', async () => {
  const [a, b] = [calRef('cal-a'), calRef('cal-b')];
  upsertGoogleEvents(db, [googleItem('moved1')], a);
  await say(BEN, googleRow('moved1').id, 'agenda attached');
  const start = new Date().toISOString();
  upsertGoogleEvents(db, [{ id: 'moved1', status: 'cancelled' }], a);
  upsertGoogleEvents(db, [googleItem('moved1')], b);
  releaseHeldGoogleComments(db, start);
  assert.deepEqual(await texts(BEN, googleRow('moved1').id), ['agenda attached']);
});

test('Google: a private event that moves does not take its comments to the household', async () => {
  const [a, b] = [calRef('cal-p1'), calRef('cal-p2')];
  upsertGoogleEvents(db, [googleItem('secret1')], a);
  db.prepare("UPDATE calendar_events SET visibility = 'private', created_by = ? WHERE id = ?").run(ADA, googleRow('secret1').id);
  await say(ADA, googleRow('secret1').id, 'for my eyes');
  const start = new Date().toISOString();
  upsertGoogleEvents(db, [{ id: 'secret1', status: 'cancelled' }], a);
  upsertGoogleEvents(db, [googleItem('secret1')], b);
  releaseHeldGoogleComments(db, start);
  assert.deepEqual(await texts(BEN, googleRow('secret1').id), [], 'the row came back visible to everyone');
  assert.equal(stored('for my eyes'), undefined);
});

test('Google: deleted for good, the comment goes with the next run', async () => {
  const a = calRef('cal-c');
  upsertGoogleEvents(db, [googleItem('gone1')], a);
  await say(BEN, googleRow('gone1').id, 'never again');
  const start = new Date().toISOString();
  upsertGoogleEvents(db, [{ id: 'gone1', status: 'cancelled' }], a);
  releaseHeldGoogleComments(db, start);
  releaseHeldGoogleComments(db, new Date(Date.now() + 1000).toISOString());
  assert.equal(stored('never again'), undefined);
});

test('Google: a whole run keeps the comment of a moved event', async () => {
  db.prepare("INSERT OR REPLACE INTO sync_config (key, value) VALUES ('google_access_token', 'a'), ('google_refresh_token', 'r')").run();
  const { sync } = await import('../server/services/google-calendar/sync.js');
  const { __test } = await import('../server/services/google-calendar.js');
  __test.setCalendarEnabled(db, 'run-a', true, { name: 'A' });
  __test.setCalendarEnabled(db, 'run-b', true, { name: 'B' });
  /** @type {Record<string, object[]>} */
  let feed = { 'run-a': [googleItem('run1')], 'run-b': [] };
  const createCalendar = () => /** @type {any} */ ({
    context: { _options: {} },
    colors: { get: async () => ({ data: { event: {} } }) },
    calendarList: { get: async (/** @type {any} */ { calendarId }) => ({ data: { id: calendarId, summary: calendarId, accessRole: 'reader' } }) },
    events: {
      list: async (/** @type {any} */ { calendarId }) => ({ data: { items: feed[calendarId] ?? [], nextSyncToken: 't' } }),
    },
  });
  await sync({ createCalendar });
  await say(BEN, googleRow('run1').id, 'moving rooms');
  feed = { 'run-a': [{ id: 'run1', status: 'cancelled' }], 'run-b': [googleItem('run1')] };
  await sync({ createCalendar });
  assert.deepEqual(await texts(BEN, googleRow('run1').id), ['moving rooms']);

  // Back to A, while a third calendar cannot be read: the run fails, the comment is there.
  __test.setCalendarEnabled(db, 'run-c', true, { name: 'C' });
  const failing = () => {
    const calendar = createCalendar();
    const { list } = calendar.events;
    calendar.events.list = async (/** @type {any} */ params) => {
      if (params.calendarId === 'run-c') throw Object.assign(new Error('gone'), { code: 404 });
      return list(params);
    };
    return calendar;
  };
  feed = { 'run-a': [], 'run-b': [{ id: 'run1', status: 'cancelled' }] };
  await assert.rejects(sync({ createCalendar: failing }));
  assert.equal(googleRow('run1'), undefined);
  feed = { 'run-a': [googleItem('run1')], 'run-b': [] };
  await assert.rejects(sync({ createCalendar: failing }));
  assert.deepEqual(await texts(BEN, googleRow('run1').id), ['moving rooms']);
});

test('ICS: a series shares its thread, keeps it when occurrences change, loses it with the series', async () => {
  const day = (/** @type {number} */ offset) => shiftDateKey(todayKey(db), offset).replaceAll('-', '');
  let feed = '';
  const ics = (/** @type {number} */ start, /** @type {number} */ count) => `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:series@x\r\nSUMMARY:Choir\r\nDTSTART;VALUE=DATE:${day(start)}\r\nRRULE:FREQ=WEEKLY;COUNT=${count}\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n`;
  const feedServer = http.createServer((_req, res) => { res.writeHead(200, { 'Content-Type': 'text/calendar' }); res.end(feed); });
  await new Promise((r) => feedServer.listen(0, '127.0.0.1', () => r(undefined)));
  after(() => feedServer.close());
  const sub = Number(db.prepare("INSERT INTO ics_subscriptions (name, url, shared, created_by) VALUES ('choir', ?, 1, ?)")
    .run(`http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (feedServer.address()).port}/c.ics`, ADA).lastInsertRowid);
  const rows = () => db.prepare('SELECT id FROM calendar_events WHERE subscription_id = ? ORDER BY start_datetime').all(sub).map((/** @type {any} */ r) => r.id);

  feed = ics(7, 3);
  await syncIcs(sub);
  const before = rows();
  assert.equal(before.length, 3);
  await say(BEN, before[0], 'bring the score');
  assert.deepEqual(await texts(CAY, before[2]), ['bring the score']);

  feed = ics(8, 2); // every occurrence gets a new date, so every row is rewritten
  await syncIcs(sub);
  assert.deepEqual(await texts(BEN, rows()[1]), ['bring the score']);
  assert.ok(!before.includes(rows()[0]));

  feed = 'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nEND:VCALENDAR\r\n';
  await syncIcs(sub);
  assert.equal(rows().length, 0);
  assert.equal(stored('bring the score'), undefined);
});

const davRow = (/** @type {string} */ source, /** @type {string} */ uid, /** @type {string | null} */ url, /** @type {{ visibility?: string }} */ extra = {}) => Number(db.prepare(`
  INSERT INTO calendar_events
    (title, start_datetime, external_source, external_calendar_id, external_object_url, visibility, created_by)
  VALUES (?, '2027-03-01T10:00:00Z', ?, ?, ?, ?, ?)
`).run(uid, source, uid, url, extra.visibility ?? 'all', ADA).lastInsertRowid);
const setUrl = (/** @type {number} */ id, /** @type {string | null} */ url) =>
  db.prepare('UPDATE calendar_events SET external_object_url = ? WHERE id = ?').run(url, id);
const dav = 'https://dav.invalid/cal/';

for (const source of ['caldav', 'apple']) {
  test(`${source}: two objects whose UIDs look like a series keep two threads`, async () => {
    const first = davRow(source, `${source}-meeting`, `${dav}${source}-a.ics`);
    const second = davRow(source, `${source}-meeting::2027-03-08`, `${dav}${source}-b.ics`);
    await say(BEN, first, `${source} on the first`);
    await say(CAY, second, `${source} on the second`);
    assert.equal(stored(`${source} on the second`).entity_id, second);
    assert.deepEqual(await texts(BEN, first), [`${source} on the first`]);
    assert.deepEqual(await texts(BEN, second), [`${source} on the second`]);
    assert.equal((await call(ADA, 'DELETE', `/${first}`)).status, 204);
    assert.equal(stored(`${source} on the first`), undefined);
    assert.deepEqual(await texts(BEN, second), [`${source} on the second`]);
  });

  test(`${source}: a series and its changed occurrence in one object share one thread, address or not`, async () => {
    const uid = `${source}-swim`;
    const series = davRow(source, uid, null);
    const changed = davRow(source, `${uid}::2027-03-08`, null);
    const hidden = davRow(source, `${uid}::2027-03-15`, null, { visibility: 'private' });
    await say(BEN, changed, `${source} before upload`);
    await say(ADA, hidden, `${source} private`);
    assert.equal(stored(`${source} before upload`).entity_id, series);
    const both = async () => {
      assert.deepEqual(await texts(CAY, series), [`${source} before upload`]);
      assert.deepEqual(await texts(CAY, changed), [`${source} before upload`]);
      assert.equal((await call(CAY, 'GET', `/${hidden}/comments`)).status, 404);
      assert.deepEqual(await texts(ADA, series), [`${source} before upload`, `${source} private`]);
    };
    await both();
    setUrl(series, `${dav}${uid}.ics`); // one row has its address, the others none yet
    await both();
    setUrl(changed, `${dav}${uid}.ics`);
    setUrl(hidden, `${dav}${uid}.ics`);
    await both();
    // The provider moves the object: every row gets the new address.
    for (const id of [series, changed, hidden]) setUrl(id, `${dav}moved/${uid}.ics`);
    await both();
  });
}

test('the author deactivated keeps the comment; the author deleted takes it', async () => {
  const id = await newEvent('Farewell');
  const dee = addUser('Dee');
  await say(dee, id, 'goodbye all');
  const { removeUser } = await import('../server/services/user-removal.js');
  assert.equal(removeUser(db, dee).outcome, 'deactivated');
  assert.deepEqual(await texts(BEN, id), ['goodbye all']);
  db.prepare('DELETE FROM users WHERE id = ?').run(dee);
  assert.deepEqual(await texts(BEN, id), []);
});
