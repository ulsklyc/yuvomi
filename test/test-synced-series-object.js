/**
 * Test: one calendar object holds a whole series (CalDAV and iCloud).
 *
 * A changed occurrence is a row of its own in Yuvomi (`<uid>::<key>`), but
 *      a component of the series object at the provider. Deleting it deleted the
 *      object, and with it the series. Now `DELETE /calendar/{id}` answers 409
 *      and stores nothing, `GET /calendar/{id}` names the series the app offers
 *      instead, and deleting the series takes its changed occurrences along.
 *
 * Real routes and real `sync()` with the tsdav client against
 * test/caldav-fake-server.js. The days lie in 2035.
 *
 * Run: npm run test:synced-series-object
 */

process.env.TZ = 'UTC';
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret';
process.env.DB_PATH = ':memory:';

import test from 'node:test';
import assert from 'node:assert/strict';
import { startFakeDavServer } from './caldav-fake-server.js';

const dbmod = await import('../server/db.js');
const db = dbmod.get();
const caldavSync = await import('../server/services/caldav-sync.js');
const appleCalendar = await import('../server/services/apple-calendar.js');
const outbound = await import('../server/services/calendar-outbound.js');
const { createCalendarApp } = await import('./calendar-app.js');
const { waitForExternalJobs } = await import('../server/utils/restore-state.js');

for (const [name, role] of [['admin', 'admin'], ['kim', 'member']]) {
  db.prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES (?, ?, 'x', ?)").run(name, name, role);
}
const ADMIN = { id: 1, role: 'admin' };
const KIM = { id: 2, role: 'member' };
let actor = ADMIN;

const dav = /** @type {any} */ (await startFakeDavServer());
const app = await createCalendarApp({
  mount: ['calendar'],
  auth: (/** @type {any} */ req, /** @type {any} */ _res, /** @type {() => void} */ next) => {
    req.authUserId = actor.id;
    req.authRole = actor.role;
    req.session = { userId: actor.id, role: actor.role };
    next();
  },
});
const server = app.listen(0, '127.0.0.1');
await new Promise((resolve) => server.on('listening', resolve));
const base = `http://127.0.0.1:${server.address().port}/api/v1/calendar`;
test.after(() => { server.closeAllConnections?.(); server.close(); return dav.close(); });
test.afterEach(async () => { actor = ADMIN; await waitForExternalJobs(); });

/** @returns {Promise<{ status: number, body: any }>} */
async function call(/** @type {string} */ method, /** @type {string} */ path, /** @type {object|undefined} */ body = undefined) {
  const res = await fetch(base + path, {
    method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

const vevent = (/** @type {string} */ uid, /** @type {string[]} */ ...lines) => ['BEGIN:VEVENT', `UID:${uid}`, 'DTSTAMP:20260101T090000Z', ...lines, 'END:VEVENT'];
const object = (/** @type {string[][]} */ ...events) => ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Test//EN', ...events.flat(), 'END:VCALENDAR'].join('\r\n');
const SERIES = vevent('s@t', 'SUMMARY:Serie', 'DTSTART:20350305T090000Z', 'DTEND:20350305T100000Z', 'RRULE:FREQ=WEEKLY;COUNT=5');
const changed = (/** @type {string} */ day, uid = 's@t') => vevent(uid, `RECURRENCE-ID:${day}T090000Z`, 'SUMMARY:Verlegt', `DTSTART:${day}T150000Z`, `DTEND:${day}T160000Z`);
const NEIGHBOUR = object(vevent('n@t', 'SUMMARY:Nachbar', 'DTSTART:20350301T090000Z', 'DTEND:20350301T100000Z'));

const PROVIDERS = [
  { name: 'CalDAV', service: caldavSync, source: 'caldav' },
  { name: 'iCloud', service: appleCalendar, source: 'apple' },
];

/**
 * A connected provider with one calendar; `objects` lie in it before the first sync.
 * @param {typeof PROVIDERS[number]} provider
 * @param {Record<string, string>} [objects]
 */
async function connect({ service, source }, objects = {}) {
  for (const table of [
    'calendar_event_exceptions', 'caldav_upload_attempts', 'calendar_pending_deletions', 'calendar_events',
    'external_calendars', 'caldav_calendar_selection', 'caldav_accounts',
  ]) db.prepare(`DELETE FROM ${table}`).run();
  db.prepare("INSERT INTO sync_config (key, value) VALUES ('household_timezone', 'Europe/Berlin') ON CONFLICT(key) DO UPDATE SET value = excluded.value").run();
  appleCalendar.clearCredentials(db);
  dav.reset();
  const url = dav.addCollection('a');
  dav.putObject(url, 'n.ics', NEIGHBOUR);
  for (const [name, data] of Object.entries(objects)) dav.putObject(url, name, data);
  let accountId = null;
  if (source === 'caldav') {
    accountId = Number(db.prepare("INSERT INTO caldav_accounts (name, caldav_url, username, password) VALUES ('Familie', ?, 'u', 'p')").run(dav.url).lastInsertRowid);
    db.prepare("INSERT INTO caldav_calendar_selection (account_id, calendar_url, calendar_name, calendar_color, enabled) VALUES (?, ?, 'a', '#112233', 1)").run(accountId, url);
  } else {
    appleCalendar.saveCredentials(db, dav.url, 'u', 'p');
  }
  await service.sync();
  return { url, accountId, target: accountId ? { target_caldav_account_id: accountId, target_caldav_calendar_url: url } : {} };
}

const uids = (like = 's@t%') => /** @type {any[]} */ (db.prepare('SELECT external_calendar_id AS uid FROM calendar_events WHERE external_calendar_id LIKE ? ORDER BY 1').all(like)).map((r) => r.uid);
const byUid = (/** @type {string} */ like) => /** @type {any} */ (db.prepare('SELECT * FROM calendar_events WHERE external_calendar_id LIKE ?').get(like));
const pending = () => /** @type {any[]} */ (db.prepare('SELECT * FROM calendar_pending_deletions').all());
const deletes = () => dav.requests.filter((/** @type {{ method: string }} */ r) => r.method === 'DELETE');

for (const provider of PROVIDERS) {
  const { name, service, source } = provider;

  test(`${name}: a changed occurrence is not deleted on its own, the series stays`, async () => {
    const { url } = await connect(provider, { 'series.ics': object(SERIES, changed('20350312')) });
    const before = uids();
    assert.equal(before.length, 2, 'series and changed occurrence are two rows');
    const occurrence = byUid('s@t::%');
    dav.requests.length = 0;

    const res = await call('DELETE', `/${occurrence.id}`);
    assert.equal(res.status, 409);
    assert.equal(res.body.reason, 'calendar_foreign_series_occurrence');
    assert.deepEqual(pending(), [], 'nothing is queued');
    await waitForExternalJobs();
    await service.sync();
    assert.deepEqual(deletes(), [], 'nothing is sent');
    assert.deepEqual(uids(), before);
    assert.ok(dav.objectNames(url).includes('series.ics'));

    const { data } = (await call('GET', `/${occurrence.id}`)).body;
    assert.equal(data.foreign_series_occurrence, true);
    assert.equal(data.foreign_series_id, byUid('s@t').id);
    const series = (await call('GET', `/${byUid('s@t').id}`)).body.data;
    assert.ok(!('foreign_series_occurrence' in series), 'the series itself is not an occurrence');
    const listed = (await call('GET', '/?from=2035-03-01&to=2035-03-31')).body.data.find((/** @type {any} */ e) => e.id === occurrence.id);
    assert.equal(listed.external_calendar_id, occurrence.external_calendar_id, 'the app reads the UID from the list');
  });

  test(`${name}: deleting the series takes its changed occurrences along, also while the deletion waits`, async () => {
    const { url } = await connect(provider, { 'series.ics': object(SERIES, changed('20350312')) });
    dav.refuse({ method: 'DELETE', status: 503 });
    assert.equal((await call('DELETE', `/${byUid('s@t').id}`)).status, 204);
    assert.deepEqual(uids(), [], 'both rows are gone at once');
    await waitForExternalJobs();
    await service.sync();
    assert.equal(pending().length, 1, 'the deletion still waits');
    assert.deepEqual(uids(), [], 'the object that still lies there brings nothing back');
    dav.allowAll();
    await service.sync();
    await service.sync();
    assert.deepEqual([uids(), pending()], [[], []]);
    assert.ok(!dav.objectNames(url).includes('series.ics'));
  });

  test(`${name}: an object with occurrences only is not deleted through one of them`, async () => {
    const { url } = await connect(provider, { 'invite.ics': object(changed('20350312'), changed('20350319')) });
    const first = byUid('s@t::%');
    assert.equal((await call('DELETE', `/${first.id}`)).status, 409);
    assert.equal(uids().length, 2);
    assert.ok(dav.objectNames(url).includes('invite.ics'));
    const { data } = (await call('GET', `/${first.id}`)).body;
    assert.deepEqual([data.foreign_series_occurrence, data.foreign_series_id], [true, null], 'there is no series to offer');
  });

  test(`${name}: the object decides, not the look of the UID`, async () => {
    const alone = object(vevent('s@t::x', 'SUMMARY:Eigenes Objekt', 'DTSTART:20350306T090000Z', 'DTEND:20350306T100000Z'));
    const { url } = await connect(provider, { 'series.ics': object(SERIES), 'alone.ics': alone });
    const event = byUid('s@t::x');
    assert.ok(!('foreign_series_occurrence' in (await call('GET', `/${event.id}`)).body.data));
    assert.equal((await call('DELETE', `/${event.id}`)).status, 204);
    await waitForExternalJobs();
    await service.sync();
    assert.deepEqual([dav.objectNames(url).includes('series.ics'), dav.objectNames(url).includes('alone.ics')], [true, false]);
    assert.deepEqual(uids(), ['s@t']);
  });

  test(`${name}: a deletion queued before the update does not take the series`, async () => {
    const { url, accountId } = await connect(provider, { 'series.ics': object(SERIES, changed('20350312')) });
    const occurrence = byUid('s@t::%');
    db.prepare(`
      INSERT INTO calendar_pending_deletions (source, calendar_external_id, event_external_id, object_url, caldav_account_id)
      VALUES (?, ?, ?, ?, ?)
    `).run(source, url, occurrence.external_calendar_id, occurrence.external_object_url, accountId);
    db.prepare('DELETE FROM calendar_events WHERE id = ?').run(occurrence.id);
    await service.sync();
    await service.sync();
    assert.deepEqual(pending(), []);
    assert.ok(dav.objectNames(url).includes('series.ics'));
    assert.equal(uids().length, 2, 'the occurrence is back');
  });

  test(`${name}: the series is named only to someone who may delete it`, async () => {
    await connect(provider, { 'series.ics': object(SERIES, changed('20350312')) });
    const occurrence = byUid('s@t::%');
    db.prepare("UPDATE calendar_events SET visibility = 'private', created_by = 1 WHERE external_calendar_id = 's@t'").run();
    db.prepare('UPDATE calendar_events SET created_by = 2 WHERE id = ?').run(occurrence.id);
    actor = KIM;
    const { data } = (await call('GET', `/${occurrence.id}`)).body;
    assert.deepEqual([data.foreign_series_occurrence, data.foreign_series_id], [true, null]);
    assert.equal((await call('DELETE', `/${occurrence.id}`)).status, 409);
  });
}

test('a deletion without a way to the provider stays local, also for an occurrence', async () => {
  await connect(PROVIDERS[1], { 'series.ics': object(SERIES, changed('20350312')) });
  appleCalendar.clearCredentials(db);
  const occurrence = byUid('s@t::%');
  assert.equal(outbound.deletionTakesSeries(db, occurrence), null);
  assert.equal((await call('DELETE', `/${occurrence.id}`)).status, 204);
  assert.deepEqual(uids(), ['s@t']);
});

test('Google: a changed occurrence has an id of its own and is deleted alone', () => {
  db.prepare("INSERT INTO sync_config (key, value) VALUES ('google_refresh_token', 'x') ON CONFLICT(key) DO UPDATE SET value = excluded.value").run();
  const insert = db.prepare("INSERT INTO calendar_events (title, start_datetime, created_by, external_source, external_calendar_id, target_google_calendar_id, recurrence_rule) VALUES ('G', '2035-03-05T09:00', 1, 'google', ?, 'primary', ?)");
  insert.run('abc', 'FREQ=WEEKLY');
  insert.run('abc_20350312T080000Z', null);
  assert.equal(outbound.queueEventDeletion(db, byUid('abc_2035%')), true);
  assert.deepEqual(pending().map((r) => r.event_external_id), ['abc_20350312T080000Z']);
});
