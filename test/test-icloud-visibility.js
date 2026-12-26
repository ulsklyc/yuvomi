/**
 * Module: Visibility and the older iCloud connection
 * Purpose: Only events the whole household sees go up to iCloud, from the first run on and on every
 *          way there (run, immediate attempt, adoption of an earlier upload, a change while the
 *          upload is on its way). An event that is already there can be taken out of iCloud when it
 *          becomes private: it stays in Yuvomi, connected until iCloud has let go of it, and no
 *          later run reads the missing copy as a deletion. Real services, real tsdav client, real HTTP against test/caldav-fake-server.js.
 * Run: npm run test:icloud-visibility
 */
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret';
process.env.DB_PATH = ':memory:';

import assert from 'node:assert/strict';
import test, { after, beforeEach } from 'node:test';
import { startFakeDavServer } from './caldav-fake-server.js';
import { createCalendarApp } from './calendar-app.js';

const dbmod = await import('../server/db.js');
const db = dbmod.get();
const apple = await import('../server/services/apple-calendar.js');
const { createCalDAVClient } = await import('../server/utils/caldav-client.js');
const { ownUid } = await import('../server/utils/own-uid.js');

for (const [name, role] of [['admin', 'admin'], ['ben', 'member'], ['cleo', 'member']]) {
  db.prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES (?, ?, 'x', ?)").run(name, name, role);
}

const dav = /** @type {any} */ (await startFakeDavServer());
let actor = { id: 1, role: 'admin' };
const app = await createCalendarApp({
  mount: ['calendar'],
  auth: (req, _res, next) => {
    req.user = { id: actor.id, role: actor.role };
    req.authUserId = actor.id;
    req.authRole = actor.role;
    req.session = { userId: actor.id, role: actor.role };
    next();
  },
});
const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
after(async () => { await dav.close(); server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); });

/** @param {number} id @param {Record<string, unknown>} body @returns {Promise<{ status: number, body: any }>} */
async function put(id, body) {
  const res = await fetch(`http://127.0.0.1:${server.address().port}/api/v1/calendar/${id}`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}

let url = '';
beforeEach(() => {
  for (const table of ['caldav_upload_attempts', 'calendar_pending_deletions', 'calendar_events', 'external_calendars']) db.prepare(`DELETE FROM ${table}`).run();
  apple.clearCredentials(db);
  dav.reset();
  actor = { id: 1, role: 'admin' };
  url = dav.addCollection('icloud', { name: 'iCloud', components: ['VEVENT'] });
  // A neighbour, so that the calendar is never empty: an empty listing deletes nothing anyway.
  dav.putObject(url, 'neighbour.ics', vevent('neighbour@test', 'Neighbour'));
  apple.saveCredentials(db, dav.url, 'u', 'p');
});

/** @param {string} uid @param {string} summary @param {string[]} [extra] @param {string[]} [more] */
function vevent(uid, summary, extra = [], /** @type {string[]} */ more = []) {
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Example//EN', 'BEGIN:VEVENT', `UID:${uid}`, 'DTSTAMP:20350101T000000Z',
    'DTSTART:20350310T090000Z', 'DTEND:20350310T100000Z', `SUMMARY:${summary}`, ...extra, 'END:VEVENT', ...more, 'END:VCALENDAR'].join('\r\n');
}
const create = (/** @type {string} */ title, visibility = 'all') => Number(db.prepare(`
  INSERT INTO calendar_events (title, start_datetime, end_datetime, all_day, created_by, external_source, visibility)
  VALUES (?, '2035-03-10T09:00', '2035-03-10T10:00', 0, 1, 'local', ?)`).run(title, visibility).lastInsertRowid);
const row = (/** @type {number} */ id) => /** @type {any} */ (db.prepare('SELECT * FROM calendar_events WHERE id = ?').get(id));
const rows = () => /** @type {any[]} */ (db.prepare("SELECT id, title, external_source, visibility FROM calendar_events WHERE title <> 'Neighbour' ORDER BY id").all());
const pending = () => /** @type {any} */ (db.prepare('SELECT COUNT(*) AS c FROM calendar_pending_deletions').get()).c;
/** The titles that lie in iCloud, the neighbour aside. */
const inCloud = () => dav.objectNames(url).flatMap((/** @type {string} */ name) => [...dav.getObject(url, name).data.matchAll(/^SUMMARY:(.*?)\r?$/gm)].map((m) => m[1]))
  .filter((/** @type {string} */ title) => title !== 'Neighbour').sort();
/** The immediate attempt after an answer has ended. */
async function settled() {
  for (let i = 0; i < 200 && pending(); i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
}

// ── What goes up ────────────────────────────────────────────────────────────
for (const [way, go] of /** @type {[string, () => Promise<unknown>][]} */ ([['the run', () => apple.sync()], ['the immediate attempt', () => apple.flushOutbound()]])) {
  test(`${way} uploads what everyone sees, and nothing else`, async () => {
    const shared = create('Shared');
    const own = create('Private', 'private');
    const some = create('Assignees', 'assignees');
    await go();
    assert.deepEqual(inCloud(), ['Shared']);
    assert.equal(row(shared).external_source, 'apple');
    for (const id of [own, some]) assert.equal(row(id).external_source, 'local');
  });
}

test('A connection set only by name and password in the environment keeps the rule from its first run on', async () => {
  apple.clearCredentials(db);
  process.env.APPLE_USERNAME = 'u';
  process.env.APPLE_APP_SPECIFIC_PASSWORD = 'p';
  try {
    create('Shared');
    create('Private', 'private');
    /** @type {any} */
    let asked = null;
    const { createCalDAVClient } = await import('../server/utils/caldav-client.js');
    await apple.sync({ makeClient: (/** @type {any} */ creds) => { asked = creds; return createCalDAVClient({ caldav_url: dav.url, username: 'u', password: 'p' }); } });
    assert.equal(asked.url, 'https://caldav.icloud.com', 'no address was set');
    assert.deepEqual(inCloud(), ['Shared']);
  } finally {
    delete process.env.APPLE_USERNAME;
    delete process.env.APPLE_APP_SPECIFIC_PASSWORD;
  }
});

test('Made private while its upload is on the way: it stays local and its copy goes again', async () => {
  const id = create('Changing');
  const { createCalDAVClient } = await import('../server/utils/caldav-client.js');
  await apple.sync({
    makeClient: async () => {
      const client = /** @type {any} */ (await createCalDAVClient({ caldav_url: dav.url, username: 'u', password: 'p' }));
      return { ...client, createCalendarObject: async (/** @type {any} */ args) => {
        const answer = await client.createCalendarObject(args);
        db.prepare("UPDATE calendar_events SET visibility = 'private' WHERE id = ?").run(id);
        return answer;
      } };
    },
  });
  assert.equal(row(id).external_source, 'local');
  await apple.sync();
  assert.deepEqual(inCloud(), []);
  assert.deepEqual(rows().map((/** @type {any} */ r) => [r.id, r.external_source, r.visibility]), [[id, 'local', 'private']]);
});

test('A copy in iCloud under the name of a private event does not take the event over', async () => {
  const id = create('Private', 'private');
  const uid = ownUid('event', id, db);
  dav.putObject(url, `${uid}.ics`, vevent(uid, 'Bait'));
  await apple.sync();
  assert.equal(row(id).external_source, 'local');
  assert.equal(row(id).title, 'Private');
  assert.deepEqual(inCloud(), ['Bait']);
});

// ── Taking an event out of iCloud ───────────────────────────────────────────
test('Without the wish a private event stays connected', async () => {
  const id = create('Doctor');
  await apple.sync();
  assert.equal((await put(id, { visibility: 'private' })).status, 200);
  await apple.sync();
  assert.deepEqual(inCloud(), ['Doctor']);
  assert.equal(row(id).external_source, 'apple');
});

test('Taken out: gone from iCloud, still here, and local after every later run', async () => {
  const id = create('Doctor');
  await apple.sync();
  await apple.sync();
  assert.equal(row(id).seen_on_server, 1, 'a run has seen it, so a missing copy would count as deleted');
  const answer = await put(id, { visibility: 'private', remove_from_icloud: true });
  assert.equal(answer.status, 200);
  assert.deepEqual([answer.body.data.external_source, answer.body.data.icloud_removal_pending], ['apple', true], 'not before iCloud has let go of it');
  await settled();
  assert.deepEqual(inCloud(), [], 'the immediate attempt removes it');
  assert.equal(pending(), 0, 'booked together with the row');
  assert.equal(dav.seen('DELETE').length, 1);
  const after = (await put(id, { title: 'Doctor' })).body.data;
  assert.deepEqual([after.external_source, 'icloud_removal_pending' in after], ['local', false]);
  for (let i = 0; i < 3; i += 1) await apple.sync();
  assert.deepEqual(rows().map((/** @type {any} */ r) => [r.id, r.title, r.external_source, r.visibility]), [[id, 'Doctor', 'local', 'private']]);
  const now = row(id);
  assert.deepEqual([now.external_calendar_id, now.external_object_url, now.calendar_ref_id, now.outbound_dirty], [null, null, null, 0]);
  assert.deepEqual(inCloud(), []);
});

test('iCloud refuses for a while: the event does not come back as a second one, and the removal is made up for', async () => {
  const id = create('Doctor');
  await apple.sync();
  dav.refuse({ method: 'DELETE', status: 503 });
  assert.equal((await put(id, { visibility: 'assignees', remove_from_icloud: true })).status, 200);
  await apple.sync();
  assert.deepEqual(rows().map((/** @type {any} */ r) => r.id), [id]);
  assert.equal(pending(), 1);
  dav.allowAll();
  await apple.sync();
  assert.deepEqual(inCloud(), []);
  assert.deepEqual(rows().map((/** @type {any} */ r) => [r.id, r.external_source]), [[id, 'local']]);
});

for (const [name, fail, heal] of /** @type {[string, () => void, () => void][]} */ ([
  ['iCloud cannot be reached', () => dav.refuse({ drop: true }), () => dav.allowAll()],
  ['iCloud refuses the sign-in (401)', () => dav.refuse({ method: 'DELETE', status: 401 }), () => dav.allowAll()],
  ['iCloud refuses the state (412)', () => dav.refuse({ method: 'DELETE', status: 412 }), () => dav.allowAll()],
])) {
  test(`${name}: nothing is lost, nothing is doubled, and the removal is tried again`, async () => {
    const id = create('Doctor');
    await apple.sync();
    await apple.sync();
    fail();
    assert.equal((await put(id, { visibility: 'private', remove_from_icloud: true })).status, 200);
    for (let i = 0; i < 2; i += 1) await apple.sync().catch(() => {});
    assert.deepEqual([pending(), inCloud()], [1, ['Doctor']], 'still waiting');
    assert.deepEqual(rows().map((/** @type {any} */ r) => [r.id, r.title, r.external_source, r.visibility]), [[id, 'Doctor', 'apple', 'private']]);
    heal();
    await apple.sync();
    await apple.sync();
    assert.deepEqual([pending(), inCloud()], [0, []]);
    assert.deepEqual(rows().map((/** @type {any} */ r) => [r.id, r.external_source]), [[id, 'local']]);
  });
}

test('Only who may edit the event may take it out of iCloud', async () => {
  const id = create('Doctor');
  await apple.sync();
  const before = row(id);
  actor = { id: 2, role: 'member' };
  db.prepare("INSERT INTO access_permissions (subject_type, subject_id, resource_type, resource_key, access) VALUES ('user', '2', 'capability', 'calendar_edit_others', 'none')").run();
  const answer = await put(id, { visibility: 'private', remove_from_icloud: true });
  db.prepare('DELETE FROM access_permissions').run();
  assert.equal(answer.status, 403);
  assert.deepEqual(row(id), before);
  assert.deepEqual([pending(), inCloud()], [0, ['Doctor']]);
});

test('Shared again later, it goes up again, once', async () => {
  const id = create('Doctor');
  await apple.sync();
  await put(id, { visibility: 'private', remove_from_icloud: true });
  await settled();
  await put(id, { visibility: 'all' });
  await apple.sync();
  await apple.sync();
  assert.deepEqual(inCloud(), ['Doctor']);
  assert.equal(dav.seen('PUT').length, 2, 'once at first, once now');
  assert.deepEqual(rows().map((/** @type {any} */ r) => [r.id, r.external_source]), [[id, 'apple']]);
});

test('A series from iCloud keeps its changed occurrences, and they become as private as the series', async () => {
  dav.putObject(url, 'series.ics', vevent('series@test', 'Therapy', ['RRULE:FREQ=WEEKLY;COUNT=5'], [
    'BEGIN:VEVENT', 'UID:series@test', 'DTSTAMP:20350101T000000Z', 'RECURRENCE-ID:20350317T090000Z',
    'DTSTART:20350317T150000Z', 'DTEND:20350317T160000Z', 'SUMMARY:Therapy later', 'END:VEVENT']));
  await apple.sync();
  const [series, moved] = rows();
  assert.equal(rows().length, 2);
  const answer = await put(series.id, { visibility: 'assignees', assigned_to: [2], remove_from_icloud: true });
  assert.equal(answer.status, 200);
  await settled();
  for (let i = 0; i < 2; i += 1) await apple.sync();
  assert.deepEqual(rows(), [
    { ...series, external_source: 'local', visibility: 'assignees' },
    { ...moved, external_source: 'local', visibility: 'assignees' },
  ]);
  assert.deepEqual(db.prepare('SELECT user_id FROM event_assignments WHERE event_id = ?').all(moved.id).map((/** @type {any} */ r) => r.user_id), [2],
    'an occurrence without people of its own gets those of the series, or nobody would see it');
  assert.equal(/** @type {any} */ (db.prepare('SELECT COUNT(*) AS c FROM calendar_event_exceptions WHERE event_id = ?').get(series.id)).c, 1);
  assert.deepEqual(inCloud(), []);
});

test('While iCloud refuses, neither the series nor its changed occurrences come back as copies', async () => {
  dav.putObject(url, 'series.ics', vevent('series@test', 'Therapy', ['RRULE:FREQ=WEEKLY;COUNT=5'], [
    'BEGIN:VEVENT', 'UID:series@test', 'DTSTAMP:20350101T000000Z', 'RECURRENCE-ID:20350317T090000Z',
    'DTSTART:20350317T150000Z', 'DTEND:20350317T160000Z', 'SUMMARY:Therapy later', 'END:VEVENT']));
  await apple.sync();
  const ids = rows().map((/** @type {any} */ r) => r.id);
  dav.refuse({ method: 'DELETE', status: 503 });
  assert.equal((await put(ids[0], { visibility: 'private', remove_from_icloud: true })).status, 200);
  await apple.sync();
  assert.deepEqual(rows().map((/** @type {any} */ r) => r.id), ids);
  dav.allowAll();
  await apple.sync();
  await apple.sync();
  assert.deepEqual(rows().map((/** @type {any} */ r) => [r.id, r.external_source]), ids.map((id) => [id, 'local']));
  assert.deepEqual([inCloud(), pending()], [[], 0]);
});

test('One changed occurrence cannot be taken out alone: it shares its object with the series', async () => {
  dav.putObject(url, 'series.ics', vevent('series@test', 'Therapy', ['RRULE:FREQ=WEEKLY;COUNT=5'], [
    'BEGIN:VEVENT', 'UID:series@test', 'DTSTAMP:20350101T000000Z', 'RECURRENCE-ID:20350317T090000Z',
    'DTSTART:20350317T150000Z', 'DTEND:20350317T160000Z', 'SUMMARY:Therapy later', 'END:VEVENT']));
  await apple.sync();
  const moved = rows()[1];
  const answer = await put(moved.id, { title: 'New', visibility: 'private', remove_from_icloud: true });
  assert.deepEqual([answer.status, answer.body.reason], [409, 'calendar_icloud_part_of_series']);
  assert.deepEqual(rows()[1], moved, 'nothing was saved');
  assert.deepEqual(inCloud(), ['Therapy', 'Therapy later']);
});

test('Refused as long as everyone sees the event, and without a connection', async () => {
  const id = create('Doctor');
  await apple.sync();
  for (const body of [{ remove_from_icloud: true }, { visibility: 'all', remove_from_icloud: true }]) {
    const answer = await put(id, body);
    assert.deepEqual([answer.status, answer.body.reason], [400, 'calendar_icloud_removal_needs_visibility']);
  }
  apple.clearCredentials(db);
  const answer = await put(id, { visibility: 'private', remove_from_icloud: true });
  assert.deepEqual([answer.status, answer.body.reason], [409, 'calendar_icloud_not_connected']);
  assert.deepEqual([row(id).external_source, row(id).visibility], ['apple', 'all']);
});

test('A sync target stored earlier does not carry the event elsewhere, one named in the request does', async () => {
  const account = Number(db.prepare("INSERT INTO caldav_accounts (name, caldav_url, username, password) VALUES ('Own', ?, 'u', 'p')").run(dav.url).lastInsertRowid);
  db.prepare("INSERT INTO caldav_calendar_selection (account_id, calendar_url, calendar_name, enabled) VALUES (?, ?, 'Own', 1)").run(account, url);
  try {
    for (const named of [false, true]) {
      const id = create(`Doctor ${named}`);
      await apple.sync();
      db.prepare('UPDATE calendar_events SET target_caldav_account_id = ?, target_caldav_calendar_url = ? WHERE id = ?').run(account, url, id);
      const target = named ? { target_caldav_account_id: account, target_caldav_calendar_url: url } : {};
      assert.equal((await put(id, { visibility: 'private', remove_from_icloud: true, ...target })).status, 200);
      assert.equal(row(id).target_caldav_account_id, named ? account : null);
      await settled();
    }
  } finally {
    await new Promise((resolve) => setTimeout(resolve, 100));
    db.prepare('DELETE FROM caldav_calendar_selection').run();
    db.prepare('DELETE FROM calendar_events').run();
    db.prepare('DELETE FROM caldav_accounts').run();
  }
});

// ── While iCloud has not let go of it ───────────────────────────────────────
const at = (/** @type {string} */ day, /** @type {string} */ summary) => ['BEGIN:VEVENT', 'UID:series@test', 'DTSTAMP:20350101T000000Z', `RECURRENCE-ID:203503${day}T090000Z`,
  `DTSTART:203503${day}T150000Z`, `DTEND:203503${day}T160000Z`, `SUMMARY:${summary}`, 'END:VEVENT'];
const seen = () => db.prepare("SELECT id, title, external_source, visibility, created_by FROM calendar_events WHERE title <> 'Neighbour' ORDER BY id").all()
  .map((/** @type {any} */ r) => [r.title, r.external_source, r.visibility, r.created_by]);
/** What the changed occurrence of an own series looks like after the phone moved it. */
function changeOnPhone(/** @type {number} */ id, /** @type {string} */ summary) {
  const [name, uid] = [row(id).external_object_url.split('/').pop(), row(id).external_calendar_id];
  const data = dav.getObject(url, decodeURIComponent(name)).data;
  dav.putObject(url, decodeURIComponent(name), data.replace('END:VCALENDAR', [...at('17', summary), 'END:VCALENDAR'].join('\r\n')).replaceAll('UID:series@test', `UID:${uid}`));
}
/** An own weekly series, made by `owner`, in iCloud, with one occurrence changed on the phone. */
async function ownSeries(owner = 1) {
  const id = create('Therapy');
  db.prepare("UPDATE calendar_events SET recurrence_rule = 'FREQ=WEEKLY;COUNT=5', created_by = ?, start_datetime = '2035-03-10T09:00:00Z', end_datetime = '2035-03-10T10:00:00Z' WHERE id = ?").run(owner, id);
  await apple.sync();
  changeOnPhone(id, 'Therapy later');
  await apple.sync();
  assert.deepEqual(rows().map((/** @type {any} */ r) => r.title), ['Therapy', 'Therapy later']);
  return id;
}
/** What the settings read. */
const refused = async () => (await (await fetch(`http://127.0.0.1:${server.address().port}/api/v1/calendar/apple/status`)).json()).refusedRemovals;
/** The immediate attempt has ended: nothing holds the lock of the connection. */
const idle = () => apple.flushOutbound();

for (const status of [412, 503]) {
  test(`Everyone sees the series again while iCloud refuses with ${status}: it stays where it is, with every occurrence`, async () => {
    const id = await ownSeries();
    const ids = rows().map((/** @type {any} */ r) => r.id);
    dav.refuse({ method: 'DELETE', status });
    await put(id, { visibility: 'private', remove_from_icloud: true });
    await idle();
    assert.deepEqual(seen().map((/** @type {any} */ r) => r[2]), ['private', 'private']);
    assert.equal(pending(), 1, 'one entry for the whole object');
    await put(id, { visibility: 'all' });
    assert.equal(pending(), 0);
    dav.allowAll();
    for (let i = 0; i < 3; i += 1) await apple.sync();
    assert.deepEqual(rows().map((/** @type {any} */ r) => [r.id, r.external_source, r.visibility]), ids.map((i) => [i, 'apple', 'all']));
    assert.deepEqual(inCloud(), ['Therapy', 'Therapy later']);
    assert.equal(dav.seen('PUT').length, 1, 'nothing went up a second time');
  });
}

for (const [visibility, people] of /** @type {[string, number[]][]} */ ([['private', []], ['assignees', [3]]])) {
  test(`The changed occurrences belong to whom the series belongs: ${visibility}, made by a member`, async () => {
    const id = await ownSeries(2);
    const occurrence = rows()[1].id;
    assert.equal(row(occurrence).created_by, 1, 'the import gave it to the first account');
    db.prepare('INSERT INTO event_assignments (event_id, user_id) VALUES (?, 1)').run(occurrence);
    actor = { id: 2, role: 'member' };
    assert.equal((await put(id, { visibility, assigned_to: people, remove_from_icloud: true })).status, 200);
    const of = (/** @type {number} */ event) => db.prepare('SELECT user_id FROM event_assignments WHERE event_id = ?').all(event).map((/** @type {any} */ r) => r.user_id);
    const same = () => assert.deepEqual([row(occurrence).visibility, row(occurrence).created_by, of(occurrence)], [visibility, 2, people]);
    same();
    await settled();
    await apple.sync();
    same();
    assert.deepEqual(seen().map((/** @type {any} */ r) => r[1]), ['local', 'local']);
    assert.equal((await put(occurrence, { title: 'Mine' })).status, 200, 'Ben reaches it');
    actor = { id: 1, role: 'admin' };
    assert.equal((await put(occurrence, { title: 'Not mine' })).status, 404, 'the first account does not');
  });
}

for (const [status, runs] of [[400, 1], [412, 6], [423, 6]]) {
  test(`iCloud keeps refusing with ${status}: the event stays connected and private, without a copy, and the status says so`, async () => {
    const id = create('Doctor');
    await apple.sync();
    await apple.sync();
    dav.refuse({ method: 'DELETE', status });
    await put(id, { visibility: 'private', remove_from_icloud: true });
    await idle();
    if (status === 400) assert.equal(dav.seen('DELETE').length, 1, 'refused for good: asked once');
    for (let i = 0; i < runs + 2; i += 1) await apple.sync();
    assert.deepEqual(seen(), [['Doctor', 'apple', 'private', 1]]);
    const asked = dav.seen('DELETE').length;
    await apple.sync();
    assert.equal(dav.seen('DELETE').length, asked, 'given up');
    assert.equal(await refused(), 1, 'also after a clean run');
    actor = { id: 2, role: 'member' };
    assert.equal(await refused(), undefined, 'the admin is told, nobody else');
    actor = { id: 1, role: 'admin' };
    const again = await put(id, { title: 'Doctor' });
    assert.deepEqual(['icloud_removal_pending' in again.body.data, again.body.data.icloud_removal_refused], [false, true]);
    dav.allowAll();
    await put(id, { visibility: 'private', remove_from_icloud: true });
    await settled();
    await apple.sync();
    assert.deepEqual([seen(), inCloud(), await refused()], [[['Doctor', 'local', 'private', 1]], [], undefined]);
  });
}

test('A change from the phone that no run has fetched yet is fetched first, then the entry is deleted', async () => {
  const id = create('Doctor');
  await apple.sync();
  const [name] = dav.objectNames(url).filter((/** @type {string} */ n) => n !== 'neighbour.ics');
  dav.putObject(url, name, dav.getObject(url, name).data.replace('SUMMARY:Doctor', 'SUMMARY:Doctor at ten'));
  await put(id, { visibility: 'private', remove_from_icloud: true });
  await settled();
  assert.deepEqual([seen(), inCloud()], [[['Doctor at ten', 'local', 'private', 1]], []]);
  assert.ok(dav.seen('DELETE').every((/** @type {any} */ r) => r.headers['if-match']), 'only ever the state that is known');
});

test('Changed on the phone between the fetch and the deletion: fetched again, nothing is lost', async () => {
  const id = create('Doctor');
  await apple.sync();
  const [name] = dav.objectNames(url).filter((/** @type {string} */ n) => n !== 'neighbour.ics');
  let changed = false;
  dav.refuse({ method: 'DELETE', status: 412, once: true, when: () => {
    if (!changed) dav.putObject(url, name, dav.getObject(url, name).data.replace('SUMMARY:Doctor', 'SUMMARY:Doctor at ten'));
    changed = true;
    return true;
  } });
  await put(id, { visibility: 'private', remove_from_icloud: true });
  await settled();
  assert.deepEqual([seen(), inCloud()], [[['Doctor at ten', 'local', 'private', 1]], []]);
});

test('An occurrence the phone changes while the removal waits is as private as its series', async () => {
  const id = create('Therapy');
  db.prepare("UPDATE calendar_events SET recurrence_rule = 'FREQ=WEEKLY;COUNT=5', created_by = 2 WHERE id = ?").run(id);
  await apple.sync();
  const calendar = row(id).calendar_ref_id;
  db.prepare('INSERT INTO external_calendar_assignees (calendar_id, user_id) VALUES (?, 3)').run(calendar);
  dav.refuse({ method: 'DELETE', status: 503 });
  actor = { id: 2, role: 'member' };
  await put(id, { visibility: 'assignees', remove_from_icloud: true });
  await idle();
  changeOnPhone(id, 'Therapy later');
  await apple.sync();
  assert.deepEqual(seen(), [['Therapy', 'apple', 'assignees', 2], ['Therapy later', 'apple', 'assignees', 2]]);
  assert.equal(/** @type {any} */ (db.prepare('SELECT COUNT(*) AS c FROM event_assignments').get()).c, 0, 'the default person of the calendar does not see it either');
  dav.allowAll();
  await apple.sync();
  await apple.sync();
  assert.deepEqual(seen().map((/** @type {any} */ r) => r.slice(1, 3)), [['local', 'assignees'], ['local', 'assignees']]);
  assert.deepEqual(inCloud(), []);
});

for (const strict of [false, true]) {
  test(`The deletion arrives, its answer does not${strict ? ' (a missing entry answers 412)' : ''}: the next run keeps the event`, async () => {
    const id = await ownSeries();
    const ids = rows().map((/** @type {any} */ r) => r.id);
    dav.missingMatchAs412(strict);
    dav.refuse({ method: 'DELETE', commit: true, drop: true, once: true });
    await put(id, { visibility: 'private', remove_from_icloud: true });
    await idle();
    assert.deepEqual([inCloud(), pending()], [[], 1]);
    await apple.sync();
    assert.deepEqual(rows().map((/** @type {any} */ r) => [r.id, r.external_source, r.visibility]), ids.map((i) => [i, 'local', 'private']));
    assert.equal(pending(), 0);
  });
}

for (const strict of [false, true]) {
  test(`Gone in iCloud between the fetch and the deletion${strict ? ' (answered with 412)' : ''}: the event stays, and the next run settles it`, async () => {
    const id = create('Doctor');
    await apple.sync();
    dav.refuse({ method: 'DELETE', status: 503 });
    await put(id, { visibility: 'private', remove_from_icloud: true });
    await idle();
    dav.allowAll();
    dav.missingMatchAs412(strict);
    const { createCalDAVClient } = await import('../server/utils/caldav-client.js');
    await apple.sync({
      makeClient: async () => {
        const client = /** @type {any} */ (await createCalDAVClient({ caldav_url: dav.url, username: 'u', password: 'p' }));
        return { ...client, deleteCalendarObject: async (/** @type {any} */ args) => {
          dav.removeObject(url, new URL(args.calendarObject.url).pathname.split('/').pop());
          return client.deleteCalendarObject(args);
        } };
      },
    });
    assert.deepEqual([seen(), pending()], [[['Doctor', 'apple', 'private', 1]], 1], 'it could have moved to another calendar');
    await apple.sync();
    assert.deepEqual([seen(), pending()], [[['Doctor', 'local', 'private', 1]], 0]);
  });
}

test('The deletion arrives without an answer, then everyone sees the event again: it is kept and goes up anew', async () => {
  const id = create('Doctor');
  await apple.sync();
  await apple.sync();
  dav.refuse({ method: 'DELETE', commit: true, drop: true, once: true });
  await put(id, { visibility: 'private', remove_from_icloud: true });
  await idle();
  await put(id, { visibility: 'all' });
  for (let i = 0; i < 2; i += 1) await apple.sync();
  assert.deepEqual([seen(), inCloud()], [[['Doctor', 'apple', 'all', 1]], ['Doctor']]);
});

test('Everyone sees the event again while its deletion is on the way: it is kept and goes up anew', async () => {
  const id = create('Doctor');
  await apple.sync();
  const { createCalDAVClient } = await import('../server/utils/caldav-client.js');
  dav.refuse({ method: 'DELETE', status: 503 });
  await put(id, { visibility: 'private', remove_from_icloud: true });
  await idle();
  dav.allowAll();
  await apple.sync({
    makeClient: async () => {
      const client = /** @type {any} */ (await createCalDAVClient({ caldav_url: dav.url, username: 'u', password: 'p' }));
      return { ...client, deleteCalendarObject: async (/** @type {any} */ args) => {
        const answer = await client.deleteCalendarObject(args);
        await put(id, { visibility: 'all' });
        return answer;
      } };
    },
  });
  await apple.sync();
  assert.deepEqual([seen(), inCloud(), pending()], [[['Doctor', 'apple', 'all', 1]], ['Doctor'], 0]);
});

test('Changes made here while it waits do not go to iCloud, and they stay', async () => {
  const id = create('Doctor');
  await apple.sync();
  dav.refuse({ method: 'DELETE', status: 423 });
  await put(id, { visibility: 'private', remove_from_icloud: true });
  await idle();
  await put(id, { title: 'Secret' });
  await apple.sync();
  assert.deepEqual([inCloud(), seen()], [['Doctor'], [['Secret', 'apple', 'private', 1]]]);
  assert.equal(dav.seen('PUT').length, 1, 'only the first upload');
  dav.allowAll();
  await apple.sync();
  assert.deepEqual([inCloud(), seen()], [[], [['Secret', 'local', 'private', 1]]]);
});

test('Moved to another calendar on the phone while it waits: it is deleted there', async () => {
  const id = create('Doctor');
  await apple.sync();
  const other = dav.addCollection('work', { name: 'Work', components: ['VEVENT'] });
  dav.refuse({ method: 'DELETE', status: 503 });
  await put(id, { visibility: 'private', remove_from_icloud: true });
  await idle();
  dav.allowAll();
  const [name] = dav.objectNames(url).filter((/** @type {string} */ n) => n !== 'neighbour.ics');
  dav.putObject(other, name, dav.getObject(url, name).data);
  dav.removeObject(url, name);
  await idle();
  assert.deepEqual([pending(), row(id).external_source], [1, 'apple'], 'missing at its address is no proof that it is gone');
  await apple.sync();
  await apple.sync();
  assert.deepEqual([dav.objectNames(other), seen(), pending()], [[], [['Doctor', 'local', 'private', 1]], 0]);
});

test('Deleted here while it waits: gone on both sides', async () => {
  const id = create('Doctor');
  await apple.sync();
  dav.refuse({ method: 'DELETE', status: 503 });
  await put(id, { visibility: 'private', remove_from_icloud: true });
  await idle();
  assert.equal((await fetch(`http://127.0.0.1:${server.address().port}/api/v1/calendar/${id}`, { method: 'DELETE' })).status, 204);
  await idle();
  dav.allowAll();
  await apple.sync();
  await apple.sync();
  assert.deepEqual([rows(), inCloud(), pending()], [[], [], 0]);
});

test('Two entries whose names only look like a series and its occurrence are two events', async () => {
  dav.putObject(url, 'one.ics', vevent('abc', 'One'));
  dav.putObject(url, 'two.ics', vevent('abc::x', 'Two'));
  await apple.sync();
  const [one, two] = rows();
  assert.equal((await put(one.id, { visibility: 'private', remove_from_icloud: true })).status, 200);
  await settled();
  await apple.sync();
  assert.deepEqual(rows(), [{ ...one, external_source: 'local', visibility: 'private' }, two]);
  assert.deepEqual(inCloud(), ['Two']);
  assert.equal((await put(two.id, { visibility: 'private', remove_from_icloud: true })).status, 200, 'and the other one can go as well');
  await settled();
  assert.deepEqual(inCloud(), []);
});

test('A series and an entry whose name only looks like one of its days are two events', async () => {
  dav.putObject(url, 'a.ics', vevent('vendor', 'Series', ['RRULE:FREQ=WEEKLY;COUNT=5']));
  dav.putObject(url, 'b.ics', vevent('vendor::meeting', 'Party'));
  await apple.sync();
  const [series, party] = rows();
  assert.equal((await put(series.id, { visibility: 'private', remove_from_icloud: true })).status, 200);
  await settled();
  await apple.sync();
  assert.deepEqual([rows()[1], inCloud()], [party, ['Party']]);
});

test('An occurrence someone made private here stays private when everyone sees the series again', async () => {
  const id = await ownSeries();
  const occurrence = rows()[1].id;
  await put(occurrence, { visibility: 'private' });
  dav.refuse({ method: 'DELETE', status: 503 });
  await put(id, { visibility: 'private', remove_from_icloud: true });
  await idle();
  await put(id, { visibility: 'all' });
  assert.deepEqual(rows().map((/** @type {any} */ r) => r.visibility), ['all', 'private']);
});

for (const visibility of ['private', 'assignees']) {
  test(`An occurrence someone else limited to ${visibility} stays theirs when the series leaves`, async () => {
    const id = await ownSeries(2);
    const occurrence = rows()[1].id;
    assert.equal((await put(occurrence, { visibility, assigned_to: visibility === 'assignees' ? [3] : [] })).status, 200);
    actor = { id: 2, role: 'member' };
    assert.equal((await put(id, { visibility: 'private', remove_from_icloud: true })).status, 200);
    await settled();
    assert.deepEqual([row(occurrence).external_source, row(occurrence).visibility, row(occurrence).created_by], ['local', visibility, 1]);
    assert.equal((await put(occurrence, { title: 'Read' })).status, 404, 'the owner of the series does not gain it');
  });
}

test('A sync target stored at a changed occurrence does not carry it elsewhere either', async () => {
  const id = await ownSeries();
  const occurrence = rows()[1].id;
  db.prepare("UPDATE calendar_events SET target_google_calendar_id = 'old@example.org' WHERE id = ?").run(occurrence);
  await put(id, { visibility: 'private', remove_from_icloud: true });
  await settled();
  assert.deepEqual([row(occurrence).external_source, row(occurrence).target_google_calendar_id], ['local', null]);
});

for (const visibility of ['all', null]) test(`After iCloud refused the removal, changes made here still do not go there, until ${visibility ? 'everyone sees the event' : 'someone gives the removal up'}`, async () => {
  const id = create('Doctor');
  await apple.sync();
  dav.refuse({ method: 'DELETE', status: 423 });
  await put(id, { visibility: 'private', remove_from_icloud: true });
  await idle();
  await put(id, { title: 'Secret' });
  for (let i = 0; i < 7; i += 1) await apple.sync();
  assert.equal(await refused(), 1);
  await put(id, { description: 'More' });
  await idle();
  await apple.sync();
  assert.deepEqual([inCloud(), dav.seen('PUT').length, row(id).title], [['Doctor'], 1, 'Secret']);
  await put(id, visibility ? { visibility } : { remove_from_icloud: false });
  await idle();
  await apple.sync();
  assert.deepEqual([inCloud(), await refused()], [['Secret'], undefined]);
  assert.equal('icloud_removal_refused' in (await put(id, { title: 'Secret' })).body.data, false);
});

test('A removal that still waits is not given up by a client that sends false', async () => {
  const id = create('Doctor');
  await apple.sync();
  dav.refuse({ method: 'DELETE', status: 503 });
  await put(id, { visibility: 'private', remove_from_icloud: true });
  await idle();
  const answer = await put(id, { remove_from_icloud: false });
  assert.deepEqual([answer.body.data.icloud_removal_pending, pending()], [true, 1]);
});

// ── Tidying up and other connections ────────────────────────────────────────
const { deleteMirroredEvents } = await import('../server/services/calendar-prune.js');
for (const [way, clear] of /** @type {[string, () => void][]} */ ([
  ['the mirrored events', () => { apple.clearMirroredEvents(db); }],
  ['the connection together with its events', () => {
    apple.clearCredentials(db, { deleteEvents: true });
    apple.saveCredentials(db, dav.url, 'u', 'p');
  }],
  ['the events of one calendar', () => { deleteMirroredEvents(db, [url]); }],
])) {
  for (const givenUp of [false, true]) {
    test(`Clearing ${way} here leaves iCloud alone, also with a ${givenUp ? 'refused' : 'waiting'} removal`, async () => {
      const id = await ownSeries();
      const deleted = create('Deleted before');
      await apple.sync();
      dav.refuse({ method: 'DELETE', status: givenUp ? 400 : 503 });
      await put(id, { visibility: 'private', remove_from_icloud: true });
      await idle();
      await fetch(`http://127.0.0.1:${server.address().port}/api/v1/calendar/${deleted}`, { method: 'DELETE' });
      if (!givenUp) await idle();
      clear();
      dav.allowAll();
      for (let i = 0; i < 2; i += 1) await apple.sync();
      assert.deepEqual(inCloud(), ['Therapy', 'Therapy later'], 'only what was really deleted here goes');
      assert.equal(pending(), 0);
    });
  }
}

/** The answers of the settings, as an admin gives them. */
const settings = async (/** @type {string} */ method, /** @type {string} */ path, /** @type {object | undefined} */ body = undefined) => (await fetch(`http://127.0.0.1:${server.address().port}/api/v1/calendar/apple/${path}`, {
  method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body),
})).status;
const connect = (/** @type {string} */ username, password = 'p') => settings('POST', 'connect', { url: dav.url, username, password });
/** What the event says about its removal, without a change. */
async function said(/** @type {number} */ id) {
  const { data } = await (await fetch(`http://127.0.0.1:${server.address().port}/api/v1/calendar/${id}`)).json();
  return [!!data.icloud_removal_pending, !!data.icloud_removal_refused];
}
/** Private and to be removed, iCloud refuses, and then a title only for the household. */
async function secretWaiting(/** @type {number} */ status) {
  const id = create('Doctor');
  await apple.sync();
  await apple.sync();
  dav.refuse({ method: 'DELETE', status });
  await put(id, { visibility: 'private', remove_from_icloud: true });
  await idle();
  await put(id, { title: 'Secret' });
  await idle();
  assert.deepEqual([inCloud(), await said(id)], [['Doctor'], status === 400 ? [false, true] : [true, false]]);
  return id;
}
/** @param {Record<string, string>} vars @param {() => Promise<void>} run */
async function withEnv(vars, run) {
  const before = Object.fromEntries(Object.keys(vars).map((name) => [name, process.env[name]]));
  Object.assign(process.env, vars);
  try { await run(); } finally {
    for (const [name, value] of Object.entries(before)) if (value === undefined) delete process.env[name]; else process.env[name] = value;
  }
}

for (const status of [503, 400]) {
  const kind = status === 400 ? 'refused' : 'waiting';
  for (const [way, away, back] of /** @type {[string, () => Promise<unknown>, () => Promise<unknown>][]} */ ([
    ['Disconnecting', () => settings('DELETE', 'disconnect'), () => connect('U ', 'new')],
    ['A wrong password', async () => {
      dav.refuse({ status: 401 });
      assert.notEqual(await connect('u', 'wrong'), 200);
    }, async () => { dav.allowAll(); await connect('u'); }],
    ['A name that iCloud does not let in, also in a run', async () => {
      dav.refuse({ status: 401 });
      apple.saveCredentials(db, dav.url, 'typo', 'p');
      await assert.rejects(apple.sync());
      await idle();
      apple.clearCredentials(db);
    }, async () => { dav.allowAll(); await connect('u'); }],
  ])) {
    test(`${way} keeps a ${kind} removal for the same account, and nothing private goes up`, async () => {
      const id = await secretWaiting(status);
      await away();
      assert.deepEqual([await said(id), await refused(), pending()], [[false, false], undefined, 1], 'nobody works on it, so nothing is said');
      dav.refuse({ method: 'DELETE', status });
      await back();
      if (!way.startsWith('Disc')) dav.refuse({ method: 'DELETE', status });
      assert.deepEqual(await said(id), status === 400 ? [false, true] : [true, false]);
      await idle();
      await apple.sync();
      assert.deepEqual([inCloud(), row(id).title, dav.seen('PUT').length], [['Doctor'], 'Secret', 1]);
      dav.allowAll();
      await put(id, { remove_from_icloud: true });
      await settled();
      assert.deepEqual([inCloud(), seen()], [[], [['Secret', 'local', 'private', 1]]]);
    });
  }

  for (const [way, change] of /** @type {[string, (run: () => Promise<void>) => Promise<void>][]} */ ([
    ['in the settings', async (run) => { assert.equal(await connect('someone-else'), 200); await run(); }],
    ['in the environment', async (run) => {
      apple.clearCredentials(db);
      await withEnv({ APPLE_CALDAV_URL: dav.url, APPLE_USERNAME: 'someone-else', APPLE_APP_SPECIFIC_PASSWORD: 'p' }, run);
    }],
  ])) {
    for (const [pass, work] of /** @type {[string, () => Promise<unknown>][]} */ ([['run', () => apple.sync()], ['immediate attempt', () => idle()]])) {
      test(`Another account ${way} gives a ${kind} removal up in the next ${pass}, without a request for it, and nothing private goes up`, async () => {
        const id = await secretWaiting(status);
        dav.allowAll();
        const asked = dav.seen('DELETE').length;
        const [name] = dav.objectNames(url).filter((/** @type {string} */ n) => n !== 'neighbour.ics');
        dav.removeObject(url, name);
        // The immediate attempt only starts when something is waiting for it.
        create('Something to upload');
        await change(async () => {
          assert.deepEqual(await said(id), [false, false], 'it was meant for the other one');
          await work();
          assert.deepEqual([pending(), dav.seen('DELETE').length, await said(id)], [1, asked, [false, true]]);
          await put(id, { title: 'Secret' });
          await apple.sync();
          await apple.sync();
        });
        assert.deepEqual([row(id).title, row(id).visibility], ['Secret', 'private']);
        assert.equal(inCloud().includes('Secret'), false);
      });
    }
  }
}

for (const status of [503, 400]) {
  test(`The same account under another name: a ${status === 400 ? 'refused' : 'waiting'} removal is given up, and what was written since does not go up`, async () => {
    const id = await secretWaiting(status);
    dav.allowAll();
    const asked = dav.seen('PUT').length;
    assert.equal(await connect('someone-else'), 200);
    await idle();
    await apple.sync();
    await put(id, { title: 'More secret' });
    await idle();
    await apple.sync();
    assert.deepEqual([inCloud(), dav.seen('PUT').length, await said(id)], [['Doctor'], asked, [false, true]]);
    await connect('u');
    await apple.sync();
    assert.deepEqual([inCloud(), row(id).title], [['Doctor'], 'More secret'], 'nor after the first name is back');
    await put(id, { remove_from_icloud: true });
    await settled();
    assert.deepEqual([inCloud(), seen()], [[], [['More secret', 'local', 'private', 1]]]);
  });
}

test('A removal asked for while iCloud is out of reach belongs to the account of that moment', async () => {
  const id = create('Doctor');
  await apple.sync();
  await apple.sync();
  dav.refuse({ drop: true });
  await put(id, { visibility: 'private', remove_from_icloud: true });
  await idle();
  dav.allowAll();
  const asked = dav.seen('DELETE').length;
  assert.equal(await connect('someone-else'), 200);
  assert.deepEqual(await said(id), [false, false]);
  await apple.sync();
  assert.deepEqual([pending(), dav.seen('DELETE').length, inCloud(), await said(id)], [1, asked, ['Doctor'], [false, true]]);
});

for (const status of [503, 400]) {
  test(`A removal asked for under a name iCloud does not let in ends none of the account before (${status})`, async () => {
    const [first, second] = [create('First'), create('Second')];
    await apple.sync();
    await apple.sync();
    dav.refuse({ method: 'DELETE', status });
    await put(first, { visibility: 'private', remove_from_icloud: true });
    await idle();
    await put(first, { title: 'Secret one' });
    dav.allowAll();
    dav.refuse({ status: 401 });
    apple.saveCredentials(db, dav.url, 'typo', 'p');
    await put(second, { visibility: 'private', remove_from_icloud: true });
    await put(second, { title: 'Secret two' });
    assert.deepEqual([await said(first), await said(second), pending()], [[false, false], [true, false], 2]);
    await idle();
    apple.clearCredentials(db);
    assert.deepEqual([await said(first), await said(second)], [[false, false], [false, false]], 'nobody works on either');
    dav.allowAll();
    dav.refuse({ method: 'DELETE', status });
    await connect('u');
    await idle();
    await apple.sync();
    assert.deepEqual([inCloud(), pending()], [['First', 'Second'], 2], 'both go on with the account that holds them');
  });
}

test('The same event asked for again under a mistyped name still belongs to the account that comes back', async () => {
  const id = await secretWaiting(503);
  dav.allowAll();
  dav.refuse({ status: 401 });
  apple.saveCredentials(db, dav.url, 'typo', 'p');
  await put(id, { remove_from_icloud: true });
  await idle();
  dav.allowAll();
  dav.refuse({ method: 'DELETE', status: 503 });
  await connect('u');
  await apple.sync();
  assert.deepEqual([inCloud(), pending(), await said(id)], [['Doctor'], 1, [true, false]]);
});

test('A removal asked for under a new account goes on there, and the earlier one is given up', async () => {
  const [first, second] = [create('First'), create('Second')];
  await apple.sync();
  await apple.sync();
  dav.refuse({ method: 'DELETE', status: 503 });
  await put(first, { visibility: 'private', remove_from_icloud: true });
  await idle();
  apple.saveCredentials(db, dav.url, 'someone-else', 'p');
  await put(second, { visibility: 'private', remove_from_icloud: true });
  await idle();
  assert.deepEqual([await said(first), await said(second), pending()], [[false, true], [true, false], 2]);
});

for (const [pass, work] of /** @type {[string, (makeClient: any) => Promise<unknown>][]} */ ([
  ['run', (makeClient) => apple.sync({ makeClient })],
  ['immediate attempt', (makeClient) => apple.flushOutbound({ makeClient })],
])) {
  test(`The account changes back while a ${pass} signs in: the one that is no longer set ends nothing`, async () => {
    const id = await secretWaiting(503);
    apple.saveCredentials(db, dav.url, 'someone-else', 'p');
    const requests = () => ['PUT', 'DELETE'].map((method) => dav.seen(method).length);
    const before = requests();
    await Promise.resolve(work(async (/** @type {any} */ creds) => {
      const client = await createCalDAVClient({ caldav_url: creds.url, username: creds.username, password: creds.password });
      apple.saveCredentials(db, dav.url, 'u', 'p');
      return client;
    })).catch(() => {});
    assert.deepEqual([requests(), pending(), await said(id)], [before, 1, [true, false]]);
    await apple.sync();
    assert.deepEqual(inCloud(), ['Doctor']);
  });
}

test('Disconnected, the event may still be opened for everyone or deleted here', async () => {
  const [open, gone] = [create('Open'), create('Gone')];
  await apple.sync();
  dav.refuse({ method: 'DELETE', status: 503 });
  for (const id of [open, gone]) await put(id, { visibility: 'private', remove_from_icloud: true });
  await idle();
  await settings('DELETE', 'disconnect');
  await put(open, { visibility: 'all' });
  assert.equal(pending(), 1);
  await fetch(`http://127.0.0.1:${server.address().port}/api/v1/calendar/${gone}`, { method: 'DELETE' });
  dav.allowAll();
  await connect('u');
  await apple.sync();
  await apple.sync();
  assert.deepEqual([inCloud(), seen(), pending()], [['Open'], [['Open', 'apple', 'all', 1]], 0]);
});

test('The account is remembered only as long as a removal needs it', async () => {
  const kept = () => db.prepare("SELECT value FROM sync_config WHERE key LIKE 'apple_removals%'").all().length;
  const id = await secretWaiting(503);
  await settings('DELETE', 'disconnect');
  assert.equal(kept(), 1);
  await connect('u');
  await settings('DELETE', 'disconnect?deleteEvents=true');
  assert.deepEqual([kept(), pending(), db.prepare('SELECT COUNT(*) AS c FROM calendar_events WHERE id = ?').get(id)], [0, 0, { c: 0 }]);
});

// ── A series changed on both sides ──────────────────────────────────────────
for (const [what, change] of /** @type {[string, Record<string, unknown>][]} */ ([
  ['title', { title: 'Mine' }],
  ['time', { title: 'Mine', start_datetime: '2035-03-10T11:00:00Z', end_datetime: '2035-03-10T12:00:00Z' }],
])) {
  test(`One day moved and one deleted on the phone, a new ${what} here in the same save: neither day comes back`, async () => {
    const id = create('Therapy');
    db.prepare("UPDATE calendar_events SET recurrence_rule = 'FREQ=WEEKLY;COUNT=5', start_datetime = '2035-03-10T09:00:00Z', end_datetime = '2035-03-10T10:00:00Z' WHERE id = ?").run(id);
    await apple.sync();
    changeOnPhone(id, 'Therapy later');
    const name = decodeURIComponent(row(id).external_object_url.split('/').pop());
    dav.putObject(url, name, dav.getObject(url, name).data.replace(/(RRULE:FREQ=WEEKLY[^\r\n]*)/, '$1\r\nEXDATE:20350324T090000Z'));
    assert.equal((await put(id, { ...change, visibility: 'private', remove_from_icloud: true })).status, 200);
    await settled();
    await apple.sync();
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/v1/calendar?from=2035-03-01&to=2035-04-30`);
    const days = (await res.json()).data.filter((/** @type {any} */ e) => e.title !== 'Neighbour').map((/** @type {any} */ e) => `${e.start_datetime.slice(0, 10)} ${e.title}`).sort();
    assert.deepEqual(days, ['2035-03-10 Mine', '2035-03-17 Therapy later', '2035-03-31 Mine', '2035-04-07 Mine']);
    assert.deepEqual(inCloud(), []);
  });
}

test('An occurrence the admin made private stays theirs when the series is narrowed and opened again, without any removal', async () => {
  const id = await ownSeries(2);
  const occurrence = rows()[1].id;
  await put(occurrence, { visibility: 'private' });
  actor = { id: 2, role: 'member' };
  await put(id, { visibility: 'private' });
  await put(id, { visibility: 'all' });
  assert.deepEqual([row(occurrence).created_by, row(occurrence).visibility], [1, 'private']);
});

// ── Together with deleting (test/test-synced-series-object.js) ──────────────
const calendar = async (/** @type {string} */ method, /** @type {string} */ path) => {
  const res = await fetch(`http://127.0.0.1:${server.address().port}/api/v1/calendar/${path}`, { method });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
};
/** A series of the phone with one changed occurrence. @returns {Promise<any[]>} series and occurrence */
async function phoneSeries(/** @type {string} */ uid) {
  dav.putObject(url, 'phone.ics', vevent(uid, 'Therapy', ['RRULE:FREQ=WEEKLY;COUNT=5'], ['BEGIN:VEVENT', `UID:${uid}`, 'DTSTAMP:20350101T000000Z',
    'RECURRENCE-ID:20350317T090000Z', 'DTSTART:20350317T150000Z', 'DTEND:20350317T160000Z', 'SUMMARY:Therapy later', 'END:VEVENT']));
  await apple.sync();
  const found = db.prepare("SELECT * FROM calendar_events WHERE external_calendar_id = ? OR external_calendar_id LIKE ? ORDER BY length(external_calendar_id)").all(uid, `${uid}::%`);
  assert.equal(found.length, 2);
  return found;
}

for (const uid of ['phone@test', 'vendor::meeting']) {
  test(`Series ${uid}: neither removal nor deletion takes it through one occurrence, and it leaves with that one`, async () => {
    const [series, occurrence] = await phoneSeries(uid);
    dav.refuse({ method: 'DELETE', status: 503 });
    const alone = async () => {
      const removal = await put(occurrence.id, { visibility: 'private', remove_from_icloud: true });
      const deletion = await calendar('DELETE', String(occurrence.id));
      return [removal.status, removal.body.reason, deletion.status, deletion.body?.reason];
    };
    const no = [409, 'calendar_icloud_part_of_series', 409, 'calendar_foreign_series_occurrence'];
    assert.deepEqual(await alone(), no);
    assert.equal(pending(), 0);
    assert.equal((await put(series.id, { visibility: 'private', remove_from_icloud: true })).status, 200);
    await idle();
    assert.deepEqual(await alone(), no, 'the object still holds both while the removal waits');
    assert.deepEqual([pending(), await said(series.id)], [1, [true, false]], 'and the removal is not touched');
    dav.allowAll();
    await apple.sync();
    assert.deepEqual([inCloud(), row(series.id).external_source, row(occurrence.id).external_source], [[], 'local', 'local']);
    const { data } = (await calendar('GET', String(occurrence.id))).body;
    assert.equal('foreign_series_occurrence' in data, false, 'an event of its own now');
    assert.equal((await calendar('DELETE', String(occurrence.id))).status, 204);
    assert.deepEqual([pending(), row(series.id).title], [0, 'Therapy']);
  });

  test(`Series ${uid}: deleted here while its removal waits or was refused, both rows and the object go`, async () => {
    for (const status of [503, 400]) {
      const [series] = await phoneSeries(uid);
      dav.refuse({ method: 'DELETE', status });
      await put(series.id, { visibility: 'private', remove_from_icloud: true });
      await idle();
      // A deletion iCloud refuses for good is given up like any other; here it takes this one.
      if (status === 400) dav.allowAll();
      assert.equal((await calendar('DELETE', String(series.id))).status, 204);
      await idle();
      assert.deepEqual(rows(), []);
      dav.allowAll();
      await apple.sync();
      await apple.sync();
      assert.deepEqual([rows(), inCloud(), pending()], [[], [], 0]);
    }
  });
}

test('A series without an address in another calendar does not hold a removal back', async () => {
  dav.putObject(url, 'alone.ics', vevent('phone@test::x', 'Alone'));
  await apple.sync();
  const [alone] = rows();
  const other = db.prepare("INSERT INTO external_calendars (source, external_id, name, color) VALUES ('apple', 'https://other.test/cal/', 'b', '#112233')").run().lastInsertRowid;
  db.prepare(`INSERT INTO calendar_events (title, start_datetime, created_by, external_source, external_calendar_id, recurrence_rule, calendar_ref_id)
    VALUES ('Series', '2035-03-05T09:00:00Z', 1, 'apple', 'phone@test', 'FREQ=WEEKLY', ?)`).run(other);
  assert.equal((await put(alone.id, { visibility: 'private', remove_from_icloud: true })).status, 200);
  await settled();
  assert.deepEqual([inCloud(), row(alone.id).external_source], [[], 'local']);
});

test('Taken out and shared again: the series goes up without its deleted and replaced days', async () => {
  const [series, occurrence] = await phoneSeries('phone@test');
  dav.putObject(url, 'phone.ics', dav.getObject(url, 'phone.ics').data.replace('RRULE:FREQ=WEEKLY;COUNT=5', '$&\r\nEXDATE:20350324T090000Z'));
  await apple.sync();
  const shown = async () => (await calendar('GET', '?from=2035-03-01&to=2035-04-30')).body.data
    .filter((/** @type {any} */ e) => e.title !== 'Neighbour').map((/** @type {any} */ e) => `${e.start_datetime} ${e.title}`).sort();
  const days = await shown();
  assert.equal(days.length, 4);
  await put(series.id, { visibility: 'private', remove_from_icloud: true });
  await settled();
  assert.deepEqual([inCloud(), await shown()], [[], days]);

  assert.equal((await put(series.id, { visibility: 'all' })).status, 200);
  await idle();
  await apple.sync();
  assert.deepEqual(inCloud(), ['Therapy'], 'the occurrence is still private and stays here');
  const [name] = dav.objectNames(url).filter((/** @type {string} */ n) => n !== 'neighbour.ics');
  const lines = dav.getObject(url, name).data.split(/\r?\n/);
  const [zone, start] = /^DTSTART(.*):(.*)$/.exec(lines.find((/** @type {string} */ l) => l.startsWith('DTSTART') && l.includes('20350310')))?.slice(1) ?? [];
  assert.deepEqual(lines.filter((/** @type {string} */ l) => l.startsWith('EXDATE')).sort(),
    ['20350317', '20350324'].map((day) => `EXDATE${zone}:${start.replace('20350310', day)}`));

  assert.equal((await put(occurrence.id, { visibility: 'all' })).status, 200);
  await idle();
  await apple.sync();
  assert.deepEqual([inCloud(), await shown()], [['Therapy', 'Therapy later'], days], 'shared as well, it is an event of its own');
  db.prepare("DELETE FROM calendar_events WHERE title <> 'Neighbour'").run();
  await apple.sync();
  assert.deepEqual(await shown(), days, 'read afresh, every day stands once');
});

// ── One UID in two calendars ────────────────────────────────────────────────
const TWICE = 'twice@test';
const everyone = () => rows().filter((/** @type {any} */ r) => r.visibility === 'all').map((/** @type {any} */ r) => r.title);
const oneMore = () => dav.addCollection('work', { name: 'Work', components: ['VEVENT'] });
/** The event lies in both calendars; Yuvomi has one row for it. @returns {Promise<{ id: number, other: string }>} */
async function twice(/** @type {string[]} */ extra = []) {
  const other = oneMore();
  for (const [place, name] of [[url, 'one.ics'], [other, 'two.ics']]) dav.putObject(place, name, vevent(TWICE, 'Doctor', extra));
  await apple.sync();
  assert.equal(rows().length, 1);
  return { id: rows()[0].id, other };
}

for (const [when, status] of /** @type {[string, number][]} */ ([['with iCloud answering', 0], ['while the removal waits for iCloud', 503]])) {
  test(`The same event in two calendars ${when}: it is not taken out, and stays private and connected`, async () => {
    const { id, other } = await twice();
    if (status) dav.refuse({ method: 'DELETE', status });
    assert.equal((await put(id, { visibility: 'private', remove_from_icloud: true })).status, 200);
    await idle();
    dav.allowAll();
    for (let i = 0; i < 3; i += 1) await apple.sync();
    assert.deepEqual(everyone(), []);
    assert.deepEqual(rows().map((/** @type {any} */ r) => [r.id, r.external_source, r.visibility]), [[id, 'apple', 'private']]);
    assert.deepEqual([dav.objectNames(url).includes('one.ics'), dav.objectNames(other)], [true, ['two.ics']]);
    assert.deepEqual(await said(id), [false, true], 'the form says that it is still there');
    await put(id, { title: 'Secret' });
    await apple.sync();
    assert.ok(!dav.getObject(url, 'one.ics').data.includes('Secret') && !dav.getObject(other, 'two.ics').data.includes('Secret'));

    // Only one is left: asked for again, it goes.
    dav.removeObject(url, 'one.ics');
    await apple.sync();
    await put(id, { remove_from_icloud: true });
    await idle();
    await apple.sync();
    assert.deepEqual([rows().map((/** @type {any} */ r) => [r.id, r.external_source, r.visibility]), dav.objectNames(other)], [[[id, 'local', 'private']], []]);
  });
}

test('The second copy comes while the removal waits: it is not taken out either', async () => {
  dav.putObject(url, 'one.ics', vevent(TWICE, 'Doctor'));
  const other = oneMore();
  await apple.sync();
  const [{ id }] = rows();
  dav.refuse({ method: 'DELETE', status: 503 });
  await put(id, { visibility: 'private', remove_from_icloud: true });
  await idle();
  dav.putObject(other, 'two.ics', vevent(TWICE, 'Doctor'));
  dav.allowAll();
  await apple.sync();
  await apple.sync();
  assert.deepEqual(rows().map((/** @type {any} */ r) => [r.id, r.external_source, r.visibility]), [[id, 'apple', 'private']]);
  assert.equal(dav.objectNames(other).length, 1);
});

for (const first of ['the invitation', 'the series']) {
  test(`Only a changed occurrence lies twice, ${first} read first: its series is not taken out either`, async () => {
    const other = oneMore();
    await phoneSeries('phone@test');
    // An invitation to that one day in one calendar, the series in the other.
    const whole = dav.getObject(url, 'phone.ics').data;
    dav.removeObject(url, 'phone.ics');
    const [inviteAt, seriesAt] = first === 'the invitation' ? [url, other] : [other, url];
    dav.putObject(inviteAt, 'invite.ics', whole.replace(/BEGIN:VEVENT[\s\S]*?END:VEVENT\r\n/, ''));
    dav.putObject(seriesAt, 'phone.ics', whole);
    await apple.sync();
    const [series] = rows();
    await put(series.id, { visibility: 'private', remove_from_icloud: true });
    await idle();
    await apple.sync();
    await apple.sync();
    assert.deepEqual([everyone(), rows().length, dav.objectNames(seriesAt).includes('phone.ics')], [[], 2, true]);
  });
}

test('A day that lies twice follows its series also when the same save ends the repetition', async () => {
  const other = oneMore();
  await phoneSeries('phone@test');
  const whole = dav.getObject(url, 'phone.ics').data;
  dav.putObject(other, 'invite.ics', whole.replace(/BEGIN:VEVENT[\s\S]*?END:VEVENT\r\n/, ''));
  await apple.sync();
  const [series] = rows();
  assert.equal((await put(series.id, { visibility: 'private', recurrence_rule: null, remove_from_icloud: true })).status, 200);
  await idle();
  await apple.sync();
  await apple.sync();
  assert.deepEqual([everyone(), rows().length, dav.objectNames(url).includes('phone.ics')], [[], 2, true]);
});

test('A refused removal whose object is missing from one answer keeps its row, and nothing comes back for everyone', async () => {
  const id = await secretWaiting(400);
  const [name] = dav.objectNames(url).filter((/** @type {string} */ n) => n !== 'neighbour.ics');
  const { data } = dav.getObject(url, name);
  const asked = dav.seen('DELETE').length;
  dav.removeObject(url, name);
  await apple.sync();
  assert.deepEqual([row(id).external_source, await said(id)], ['apple', [false, true]]);
  dav.putObject(url, name, data);
  await apple.sync();
  assert.deepEqual([everyone(), row(id).title, inCloud(), dav.seen('DELETE').length], [[], 'Secret', ['Doctor'], asked]);

  // Really gone: asked for again, the event is local.
  dav.removeObject(url, name);
  dav.allowAll();
  await put(id, { remove_from_icloud: true });
  await settled();
  await apple.sync();
  assert.deepEqual([row(id).external_source, row(id).visibility, pending()], ['local', 'private', 0]);
});

test('Before a run has read every calendar the removal waits for it', async () => {
  const { id } = await twice();
  apple.clearCredentials(db);
  apple.saveCredentials(db, dav.url, 'u', 'p');
  await put(id, { visibility: 'private', remove_from_icloud: true });
  await idle();
  assert.deepEqual([dav.seen('DELETE').length, await said(id)], [0, [true, false]]);
  await apple.sync();
  assert.deepEqual([dav.seen('DELETE').length, await said(id), everyone()], [0, [false, true], []]);
});

test('A copy that came while nothing was connected is looked for before the removal goes on', async () => {
  dav.putObject(url, 'one.ics', vevent(TWICE, 'Doctor'));
  const other = oneMore();
  await apple.sync();
  const [{ id }] = rows();
  dav.refuse({ method: 'DELETE', status: 503 });
  await put(id, { visibility: 'private', remove_from_icloud: true });
  await idle();
  await settings('DELETE', 'disconnect');
  dav.putObject(other, 'two.ics', vevent(TWICE, 'Doctor'));
  dav.allowAll();
  apple.saveCredentials(db, dav.url, 'u', 'p');
  await idle();
  await apple.sync();
  await apple.sync();
  assert.deepEqual([everyone(), row(id).external_source, dav.objectNames(url).includes('one.ics')], [[], 'apple', true]);
});

test('A calendar that cannot be read does not make its copy forgotten', async () => {
  const { id } = await twice();
  const reads = dav.seen('REPORT').length;
  dav.refuse({ method: 'REPORT', path: new URL(url).pathname, status: 500 });
  await apple.sync();
  assert.ok(dav.seen('REPORT').length > reads);
  await put(id, { visibility: 'private', remove_from_icloud: true });
  await idle();
  dav.allowAll();
  await apple.sync();
  await apple.sync();
  assert.deepEqual([everyone(), row(id).external_source], [[], 'apple']);
});

test('A removal that follows its event leaves an ordinary deletion of the same UID alone', async () => {
  const other = oneMore();
  dav.putObject(url, 'one.ics', vevent(TWICE, 'Doctor'));
  await apple.sync();
  const [{ id }] = rows();
  dav.refuse({ method: 'DELETE', status: 503 });
  await put(id, { visibility: 'private', remove_from_icloud: true });
  await idle();
  const rest = `${other}old.ics`;
  db.prepare("INSERT INTO calendar_pending_deletions (source, calendar_external_id, event_external_id, object_url) VALUES ('apple', ?, ?, ?)").run(other, TWICE, rest);
  dav.putObject(other, 'two.ics', vevent(TWICE, 'Doctor'));
  dav.removeObject(url, 'one.ics');
  await apple.sync();
  assert.deepEqual(db.prepare('SELECT object_url FROM calendar_pending_deletions WHERE object_url = ?').all(rest).length, 1, 'still queued');
  assert.deepEqual([await said(id), rows().length, everyone()], [[true, false], 1, []]);
});

// ── Nothing half done ───────────────────────────────────────────────────────
for (const pass of ['run', 'immediate attempt']) {
  test(`Asked to leave while another event goes up (${pass}): its new text does not`, async () => {
    const [first, second] = [create('First'), create('Second')];
    await apple.sync();
    await apple.sync();
    db.prepare("UPDATE calendar_events SET title = title || ' new', outbound_dirty = 1 WHERE id IN (?, ?)").run(first, second);
    dav.refuse({ method: 'DELETE', status: 503 });
    /** @type {any} */
    let answer = null;
    const makeClient = async () => {
      const client = /** @type {any} */ (await createCalDAVClient({ caldav_url: dav.url, username: 'u', password: 'p' }));
      return { ...client, updateCalendarObject: async (/** @type {any} */ args) => {
        const done = await client.updateCalendarObject(args);
        answer ??= await put(second, { title: 'Secret', visibility: 'private', remove_from_icloud: true });
        return done;
      } };
    };
    await (pass === 'run' ? apple.sync({ makeClient }) : apple.flushOutbound({ makeClient }));
    assert.equal(answer.status, 200);
    assert.deepEqual(inCloud(), ['First new', 'Second']);
    await idle();
  });
}

/** Lets one write of the database fail. @param {string} on @param {() => Promise<unknown>} run */
async function failing(on, run) {
  db.exec(`CREATE TEMP TRIGGER broken BEFORE UPDATE OF ${on} BEGIN SELECT RAISE(ABORT, 'broken'); END`);
  try { await run(); } finally { db.exec('DROP TRIGGER broken'); }
}

test('A new occurrence of a private series that cannot be stored whole is not stored at all', async () => {
  dav.putObject(url, 'phone.ics', vevent('phone@test', 'Therapy', ['RRULE:FREQ=WEEKLY;COUNT=5']));
  await apple.sync();
  const [{ id }] = rows();
  await put(id, { visibility: 'private' });
  dav.putObject(url, 'phone.ics', vevent('phone@test', 'Therapy', ['RRULE:FREQ=WEEKLY;COUNT=5'], ['BEGIN:VEVENT', 'UID:phone@test', 'DTSTAMP:20350101T000000Z',
    'RECURRENCE-ID:20350317T090000Z', 'DTSTART:20350317T150000Z', 'DTEND:20350317T160000Z', 'SUMMARY:Therapy later', 'END:VEVENT']));
  await failing('visibility ON main.calendar_events', () => apple.sync());
  assert.deepEqual(everyone(), []);
  await apple.sync();
  assert.deepEqual(rows().map((/** @type {any} */ r) => [r.title, r.visibility]), [['Therapy', 'private'], ['Therapy later', 'private']]);
});

test('A removal and its rows follow the event together or not at all', async () => {
  const other = oneMore();
  dav.putObject(url, 'one.ics', vevent(TWICE, 'Doctor'));
  await apple.sync();
  const [{ id }] = rows();
  dav.refuse({ method: 'DELETE', status: 503 });
  await put(id, { visibility: 'private', remove_from_icloud: true });
  await idle();
  const before = row(id).external_object_url;
  dav.removeObject(url, 'one.ics');
  dav.putObject(other, 'two.ics', vevent(TWICE, 'Doctor'));
  await failing('object_url ON main.calendar_pending_deletions', () => apple.sync());
  assert.deepEqual([row(id).external_object_url, await said(id)], [before, [true, false]]);
  dav.allowAll();
  await apple.sync();
  assert.deepEqual([dav.objectNames(other), row(id).external_source], [[], 'local']);
});
