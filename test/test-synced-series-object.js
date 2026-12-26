/**
 * Test: one calendar object holds a whole series (CalDAV and iCloud).
 *
 * Two bugs met here, both on the way out:
 *
 *   1. A changed occurrence is a row of its own in Yuvomi (`<uid>::<key>`), but
 *      a component of the series object at the provider. Deleting it deleted the
 *      object, and with it the series. Now `DELETE /calendar/{id}` answers 409
 *      and stores nothing, `GET /calendar/{id}` names the series the app offers
 *      instead, and deleting the series takes its changed occurrences along.
 *   2. The first upload of an own series wrote the rule without the excluded
 *      days, so a day deleted in Yuvomi was back at the provider. The EXDATE has
 *      to be in the form of the DTSTART, otherwise it matches nothing.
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

  test(`${name}: an occurrence this person may not delete waits for the provider`, async () => {
    const { url } = await connect(provider, { 'series.ics': object(SERIES, changed('20350312'), changed('20350319')) });
    const [hidden, open] = db.prepare("SELECT id FROM calendar_events WHERE external_calendar_id LIKE 's@t::%' ORDER BY 1").all().map((/** @type {any} */ r) => r.id);
    db.prepare("UPDATE calendar_events SET visibility = 'private', created_by = 1 WHERE id = ?").run(hidden);
    db.prepare("UPDATE calendar_events SET created_by = 2 WHERE id = ? OR external_calendar_id = 's@t'").run(open);
    dav.refuse({ method: 'DELETE', status: 503 });
    actor = KIM;
    assert.equal((await call('DELETE', `/${byUid('s@t').id}`)).status, 204);
    await waitForExternalJobs();
    await service.sync();
    const left = () => db.prepare("SELECT id FROM calendar_events WHERE external_calendar_id LIKE 's@t%'").all().map((/** @type {any} */ r) => r.id);
    assert.deepEqual(left(), [hidden], 'the hidden one stays while the object lies there');
    dav.allowAll();
    await service.sync();
    await service.sync();
    assert.ok(!dav.objectNames(url).includes('series.ics'));
    assert.deepEqual(left(), [], 'gone at the provider, gone here');
  });

  test(`${name}: a series whose own UID carries the separator can be deleted, its occurrence cannot`, async () => {
    const uid = 'vendor::meeting';
    const { url } = await connect(provider, { 'series.ics': object(vevent(uid, 'SUMMARY:Serie', 'DTSTART:20350305T090000Z', 'DTEND:20350305T100000Z', 'RRULE:FREQ=WEEKLY;COUNT=5'), changed('20350312', uid)) });
    assert.equal(uids('vendor%').length, 2);
    assert.equal((await call('DELETE', `/${byUid('vendor::meeting::%').id}`)).status, 409);
    assert.ok(!('foreign_series_occurrence' in (await call('GET', `/${byUid(uid).id}`)).body.data));
    assert.equal((await call('DELETE', `/${byUid(uid).id}`)).status, 204);
    await waitForExternalJobs();
    await service.sync();
    assert.deepEqual(uids('vendor%'), []);
    assert.ok(!dav.objectNames(url).includes('series.ics'));
  });

  test(`${name}: a series without an address in another calendar does not hold a deletion back`, async () => {
    const alone = object(vevent('s@t::x', 'SUMMARY:Eigenes Objekt', 'DTSTART:20350306T090000Z', 'DTEND:20350306T100000Z'));
    const { url, accountId } = await connect(provider, { 'alone.ics': alone });
    const other = db.prepare("INSERT INTO external_calendars (source, external_id, name, color) VALUES (?, 'https://other.test/cal/', 'b', '#112233')").run(source).lastInsertRowid;
    db.prepare(`
      INSERT INTO calendar_events (title, start_datetime, created_by, external_source, external_calendar_id, recurrence_rule, calendar_ref_id, caldav_account_id)
      VALUES ('Serie', '2035-03-05T09:00:00Z', 1, ?, 's@t', 'FREQ=WEEKLY', ?, ?)
    `).run(source, other, accountId);
    assert.equal((await call('DELETE', `/${byUid('s@t::x').id}`)).status, 204);
    await waitForExternalJobs();
    await service.sync();
    assert.ok(!dav.objectNames(url).includes('alone.ics'), 'the deletion went out');
    assert.deepEqual(pending(), []);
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

  // ── Excluded days in the upload ──────────────────────────────────────────

  const UPLOADS = [
    { label: 'timed, household zone', body: { start_datetime: '2035-03-05T09:00', end_datetime: '2035-03-05T10:00', recurrence_rule: 'FREQ=WEEKLY;COUNT=5' },
      exclude: '2035-03-26', dtstart: 'DTSTART;TZID=Europe/Berlin:20350305T090000', exdate: 'EXDATE;TZID=Europe/Berlin:20350326T090000' },
    { label: 'all day', body: { start_datetime: '2035-03-05', end_datetime: '2035-03-05', all_day: true, recurrence_rule: 'FREQ=WEEKLY;COUNT=5' },
      exclude: '2035-03-12', dtstart: 'DTSTART;VALUE=DATE:20350305', exdate: 'EXDATE;VALUE=DATE:20350312' },
    { label: 'own zone, across the clock change', body: { start_datetime: '2035-03-06T00:30:00Z', end_datetime: '2035-03-06T01:30:00Z', recurrence_rule: 'FREQ=WEEKLY;COUNT=5' }, tzid: 'America/New_York',
      exclude: '2035-03-12', dtstart: 'DTSTART;TZID=America/New_York:20350305T193000', exdate: 'EXDATE;TZID=America/New_York:20350312T193000' },
    { label: 'start moved onto the rule', body: { start_datetime: '2035-01-15T09:00', end_datetime: '2035-01-15T10:00', recurrence_rule: 'FREQ=MONTHLY;BYMONTHDAY=-1;COUNT=4' },
      exclude: '2035-02-28', dtstart: 'DTSTART;TZID=Europe/Berlin:20350131T090000', exdate: 'EXDATE;TZID=Europe/Berlin:20350228T090000' },
  ];

  for (const { label, body, tzid, exclude, dtstart, exdate } of UPLOADS) {
    test(`${name}: an excluded day goes out with the series (${label})`, async () => {
      const { url, target } = await connect(provider);
      // Written without a target first: the route tries an upload right away.
      if (source === 'apple') appleCalendar.clearCredentials(db);
      const created = await call('POST', '/', { title: 'Eigene', ...body });
      assert.equal(created.status, 201, JSON.stringify(created.body));
      const id = created.body.data.id;
      if (tzid) db.prepare('UPDATE calendar_events SET tzid = ? WHERE id = ?').run(tzid, id);
      const range = '/?from=2035-01-01&to=2035-06-30';
      const shown = async () => (await call('GET', range)).body.data.filter((/** @type {any} */ e) => e.title === 'Eigene').map((/** @type {any} */ e) => e.start_datetime);
      const all = await shown();
      const key = (await call('GET', range)).body.data
        .find((/** @type {any} */ e) => e.title === 'Eigene' && String(e.recurrence_id).startsWith(exclude)).recurrence_id;
      const excluded = await call('POST', `/${id}/exceptions`, { recurrence_id: key });
      assert.equal(excluded.status, 201, JSON.stringify(excluded.body));
      const here = await shown();
      assert.equal(here.length, all.length - 1);

      await waitForExternalJobs();
      if (source === 'apple') appleCalendar.saveCredentials(db, dav.url, 'u', 'p');
      else db.prepare('UPDATE calendar_events SET target_caldav_account_id = ?, target_caldav_calendar_url = ? WHERE id = ?').run(target.target_caldav_account_id, target.target_caldav_calendar_url, id);
      await service.sync();
      const uploaded = dav.objectNames(url).filter((/** @type {string} */ n) => n !== 'n.ics');
      assert.equal(uploaded.length, 1, 'one object went out');
      const lines = dav.getObject(url, uploaded[0]).data.split('\r\n');
      assert.ok(lines.includes(dtstart), lines.filter((/** @type {string} */ l) => l.startsWith('DTSTART')).join(' '));
      assert.deepEqual(lines.filter((/** @type {string} */ l) => l.startsWith('EXDATE')), [exdate]);

      // What a second reader makes of the object: the same days as here.
      await service.sync();
      assert.equal((await shown()).length, here.length, 'the own echo keeps the day out');
      db.prepare('DELETE FROM calendar_events WHERE id = ?').run(id);
      await service.sync();
      assert.equal((await shown()).length, here.length, 'read afresh, the day is out as well');
    });
  }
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

test('replaced occurrence: the detached event and the series stand once each', async () => {
  const caldav = PROVIDERS[0];
  const { url, target } = await connect(caldav);
  const id = (await call('POST', '/', { title: 'Eigene', start_datetime: '2035-03-05T09:00', end_datetime: '2035-03-05T10:00', recurrence_rule: 'FREQ=WEEKLY;COUNT=3' })).body.data.id;
  const second = (await call('GET', '/?from=2035-03-01&to=2035-03-31')).body.data.filter((/** @type {any} */ e) => e.id === id)[1];
  const moved = await call('PUT', `/${id}/occurrences/${encodeURIComponent(second.recurrence_id)}`, { start_datetime: '2035-03-13T15:00', end_datetime: '2035-03-13T16:00' });
  assert.ok(moved.status < 300, JSON.stringify(moved.body));
  const refused = await call('PUT', `/${id}`, target);
  assert.equal(refused.status, 409, 'a series with a replacement asks before it gets a target');
  const confirmed = await call('PUT', `/${id}`, { ...target, confirmed_orphan_count: 1 });
  assert.equal(confirmed.status, 200, JSON.stringify(confirmed.body));
  await waitForExternalJobs();
  await caldavSync.sync();
  const series = dav.objectNames(url).map((/** @type {string} */ n) => dav.getObject(url, n).data).find((/** @type {string} */ d) => d.includes('RRULE:FREQ=WEEKLY;COUNT=3'));
  assert.match(series, /EXDATE;TZID=Europe\/Berlin:20350312T090000/);
  const shown = (await call('GET', '/?from=2035-03-01&to=2035-03-31')).body.data.filter((/** @type {any} */ e) => e.title === 'Eigene').map((/** @type {any} */ e) => e.start_datetime.slice(0, 10)).sort();
  assert.deepEqual(shown, ['2035-03-05', '2035-03-13', '2035-03-19']);
});
