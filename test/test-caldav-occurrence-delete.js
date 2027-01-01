/**
 * Test: deleting one occurrence, or this and the following ones, of a series in
 * a CalDAV calendar (#1711). Routes, the sync run and the immediate attempt, the
 * real tsdav against test/caldav-fake-server.js.
 *
 * Run: npm run test:caldav-occurrence-delete
 */

process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret';
process.env.DB_PATH = ':memory:';
process.env.TZ = 'UTC';

import test from 'node:test';
import assert from 'node:assert/strict';
import { startFakeDavServer } from './caldav-fake-server.js';

const dbmod = await import('../server/db.js');
const db = dbmod.get();
const caldavSync = await import('../server/services/caldav-sync.js');
const { createCalendarApp } = await import('./calendar-app.js');
const { waitForExternalJobs } = await import('../server/utils/restore-state.js');
const { editSeriesObject } = await import('../server/utils/ics-exclude.js');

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
test.afterEach(async () => { actor = ADMIN; dav.allowAll(); await waitForExternalJobs(); });

/** @returns {Promise<{ status: number, body: any }>} */
async function call(/** @type {string} */ method, /** @type {string} */ path, /** @type {object|undefined} */ body = undefined) {
  const res = await fetch(base + path, {
    method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

const vevent = (/** @type {string[]} */ ...lines) => ['BEGIN:VEVENT', 'UID:s@t', 'DTSTAMP:20260101T090000Z', ...lines, 'END:VEVENT'];
const object = (/** @type {string[][]} */ ...parts) => [
  'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Test//EN', ...parts.flat(), 'END:VCALENDAR', '',
].join('\r\n');

// What another client keeps in the object and this app knows nothing about. The
// long line is folded where no app folds it: it must survive as it stands.
const EXTRAS = [
  'X-APPLE-TRAVEL-ADVISORY-BEHAVIOR:AUTOMATIC',
  'ATTENDEE;CN=Sam:mailto:sam@example.',
  ' invalid',
  'BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:Reminder', 'TRIGGER:-PT15M', 'END:VALARM',
];
const TZ_BLOCK = ['BEGIN:VTIMEZONE', 'TZID:Europe/Berlin', 'X-LIC-LOCATION:Europe/Berlin', 'END:VTIMEZONE'];

// Thursdays 09:00 Berlin from 1 March 2035; the clock changes on 25 March.
const zoned = (rrule = 'RRULE:FREQ=WEEKLY', /** @type {string[]} */ ...more) => vevent(
  'SUMMARY:Serie', 'DTSTART;TZID=Europe/Berlin:20350301T090000', 'DTEND;TZID=Europe/Berlin:20350301T100000',
  rrule, ...more, ...EXTRAS,
);
const moved = (/** @type {string} */ day, summary = 'Verlegt') => vevent(
  `RECURRENCE-ID;TZID=Europe/Berlin:${day}T090000`, `SUMMARY:${summary}`,
  `DTSTART;TZID=Europe/Berlin:${day}T150000`, `DTEND;TZID=Europe/Berlin:${day}T160000`,
);

async function connect(/** @type {string} */ data) {
  await waitForExternalJobs();
  for (const table of [
    'calendar_pending_exclusions', 'calendar_event_exceptions', 'caldav_upload_attempts', 'calendar_pending_deletions',
    'calendar_events', 'external_calendars', 'caldav_calendar_selection', 'caldav_accounts',
  ]) {
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE name = ?").get(table)) db.prepare(`DELETE FROM ${table}`).run();
  }
  db.prepare("INSERT INTO sync_config (key, value) VALUES ('household_timezone', 'Europe/Berlin') ON CONFLICT(key) DO UPDATE SET value = excluded.value").run();
  dav.reset();
  dav.allowAll();
  const url = dav.addCollection('a');
  dav.putObject(url, 's.ics', data);
  const accountId = Number(db.prepare("INSERT INTO caldav_accounts (name, caldav_url, username, password) VALUES ('Familie', ?, 'u', 'p')").run(dav.url).lastInsertRowid);
  db.prepare("INSERT INTO caldav_calendar_selection (account_id, calendar_url, calendar_name, calendar_color, enabled) VALUES (?, ?, 'a', '#112233', 1)").run(accountId, url);
  await caldavSync.sync();
  return { url, accountId };
}

const series = () => /** @type {any} */ (db.prepare("SELECT * FROM calendar_events WHERE external_calendar_id = 's@t'").get());
const childRows = () => /** @type {any[]} */ (db.prepare("SELECT * FROM calendar_events WHERE external_calendar_id LIKE 's@t::%' ORDER BY external_calendar_id").all());
const stored = (/** @type {string} */ url) => dav.getObject(url, 's.ics')?.data;
const waiting = () => /** @type {any[]} */ (db.prepare('SELECT * FROM calendar_pending_exclusions').all());
const puts = () => dav.requests.filter((/** @type {any} */ r) => r.method === 'PUT');
const listed = async () => (await call('GET', '/?from=2035-03-01&to=2035-04-30')).body.data
  .filter((/** @type {any} */ e) => String(e.external_calendar_id).startsWith('s@t'));
const days = async () => (await listed()).map((/** @type {any} */ e) => e.start_datetime.slice(0, 10)).sort();
const occurrenceOn = async (/** @type {string} */ day) => (await listed()).find((/** @type {any} */ e) => e.start_datetime.startsWith(day));
const removeOccurrence = async (/** @type {string} */ day, following = false) => {
  const row = await occurrenceOn(day);
  assert.ok(row, `an occurrence on ${day}`);
  return call('DELETE', `/${series().id}/occurrences/${encodeURIComponent(row.recurrence_id)}${following ? '/following' : ''}`);
};

// Everything a write may touch: the counters of the master.
const COUNTERS = /^(SEQUENCE|DTSTAMP):/;
/** The lines of `after` that are not in `before` and the other way round, raw. */
function lineDiff(/** @type {string} */ before, /** @type {string} */ after) {
  const rest = before.split('\r\n');
  const added = [];
  for (const line of after.split('\r\n')) {
    const at = rest.indexOf(line);
    if (at >= 0) rest.splice(at, 1);
    else added.push(line);
  }
  return { added: added.filter((l) => !COUNTERS.test(l)), removed: rest.filter((l) => !COUNTERS.test(l)) };
}

test('a series in a writable CalDAV calendar says that single occurrences can be deleted', async () => {
  await connect(object(TZ_BLOCK, zoned()));
  assert.equal((await occurrenceOn('2035-03-08')).can_delete_synced_occurrence, true);
  assert.equal((await call('GET', `/${series().id}`)).body.data.can_delete_synced_occurrence, true);
});

test('this occurrence: one EXDATE in the form of DTSTART, everything else byte for byte', async () => {
  const before = object(TZ_BLOCK, zoned('RRULE:FREQ=WEEKLY;COUNT=8', 'EXDATE;TZID=Europe/Berlin:20350315T090000'));
  const { url } = await connect(before);
  // After the clock change: the wall clock stays, the instant moved by an hour.
  const res = await removeOccurrence('2035-03-29');
  assert.equal(res.status, 204);
  await waitForExternalJobs();
  assert.deepEqual(lineDiff(before, stored(url)), { added: ['EXDATE;TZID=Europe/Berlin:20350329T090000'], removed: [] });
  assert.deepEqual(waiting(), []);
  await caldavSync.sync();
  assert.ok(!(await days()).includes('2035-03-29'));
  assert.ok((await days()).includes('2035-04-05'));
});

const FORMS = [
  { name: 'UTC', start: 'DTSTART:20350301T090000Z', end: 'DTEND:20350301T100000Z', exdate: 'EXDATE:20350315T090000Z', until: 'UNTIL=20350308T090000Z' },
  { name: 'floating', start: 'DTSTART:20350301T090000', end: 'DTEND:20350301T100000', exdate: 'EXDATE:20350315T090000', until: 'UNTIL=20350308T090000' },
  { name: 'all-day', start: 'DTSTART;VALUE=DATE:20350301', end: 'DTEND;VALUE=DATE:20350302', exdate: 'EXDATE;VALUE=DATE:20350315', until: 'UNTIL=20350308' },
];
for (const form of FORMS) {
  const series_ = object(vevent('SUMMARY:Serie', form.start, form.end, 'RRULE:FREQ=WEEKLY;COUNT=6', ...EXTRAS));

  test(`${form.name}: this occurrence is excluded in the same form`, async () => {
    const { url } = await connect(series_);
    assert.equal((await removeOccurrence('2035-03-15')).status, 204);
    await waitForExternalJobs();
    assert.deepEqual(lineDiff(series_, stored(url)), { added: [form.exdate], removed: [] });
  });

  test(`${form.name}: this and following ends the rule at the occurrence before, without COUNT`, async () => {
    const { url } = await connect(series_);
    assert.equal((await removeOccurrence('2035-03-15', true)).status, 204);
    assert.deepEqual(await days(), ['2035-03-01', '2035-03-08']);
    await waitForExternalJobs();
    assert.deepEqual(lineDiff(series_, stored(url)), {
      added: [`RRULE:FREQ=WEEKLY;${form.until}`], removed: ['RRULE:FREQ=WEEKLY;COUNT=6'],
    });
    await caldavSync.sync();
    assert.deepEqual(await days(), ['2035-03-01', '2035-03-08']);
  });
}

test('this and following with a TZID: UNTIL is the UTC time of the last occurrence that stays', async () => {
  const before = object(TZ_BLOCK, zoned());
  const { url } = await connect(before);
  // The last one kept is 29 March, 09:00 Berlin summer time.
  await removeOccurrence('2035-04-05', true);
  await waitForExternalJobs();
  assert.deepEqual(lineDiff(before, stored(url)), { added: ['RRULE:FREQ=WEEKLY;UNTIL=20350329T070000Z'], removed: ['RRULE:FREQ=WEEKLY'] });
  await caldavSync.sync();
  assert.deepEqual(await days(), ['2035-03-01', '2035-03-08', '2035-03-15', '2035-03-22', '2035-03-29']);
});

test('this occurrence, changed on its own: its component goes and the slot is excluded', async () => {
  const before = object(TZ_BLOCK, zoned(), moved('20350315'), moved('20350322', 'Bleibt'));
  const { url } = await connect(before);
  const [child] = childRows();
  const res = await call('DELETE', `/${series().id}/occurrences/${child.external_calendar_id.split('::')[1]}`);
  assert.equal(res.status, 204);
  assert.equal(childRows().length, 1, 'the deleted row is gone at once');
  await waitForExternalJobs();
  assert.equal(stored(url).includes('SUMMARY:Verlegt'), false);
  assert.ok(stored(url).includes(moved('20350322', 'Bleibt').join('\r\n')));
  assert.ok(stored(url).includes('EXDATE;TZID=Europe/Berlin:20350315T090000'));
  await caldavSync.sync();
  assert.equal(childRows().length, 1);
  assert.ok(!(await days()).includes('2035-03-15'));
});

test('this and following: changed occurrences after the cut go, the earlier ones stay', async () => {
  const { url } = await connect(object(TZ_BLOCK, zoned(), moved('20350308', 'Bleibt'), moved('20350329')));
  await removeOccurrence('2035-03-22', true);
  assert.deepEqual(childRows().map((r) => r.title), ['Bleibt']);
  await waitForExternalJobs();
  assert.equal(stored(url).includes('SUMMARY:Verlegt'), false);
  assert.ok(stored(url).includes(moved('20350308', 'Bleibt').join('\r\n')));
  await caldavSync.sync();
  assert.deepEqual(await days(), ['2035-03-01', '2035-03-08', '2035-03-15']);
});

test('this and following on the first occurrence deletes the whole object', async () => {
  const { url } = await connect(object(TZ_BLOCK, zoned()));
  assert.equal((await removeOccurrence('2035-03-01', true)).status, 204);
  await waitForExternalJobs();
  assert.equal(stored(url), undefined);
  assert.equal(series(), undefined);
});

for (const following of [false, true]) {
  const label = following ? 'this and following' : 'this occurrence';
  const expected = following ? ['2035-03-01', '2035-03-08'] : ['2035-03-01', '2035-03-08', '2035-03-22', '2035-03-29', '2035-04-05'];
  const SOURCE = object(TZ_BLOCK, zoned('RRULE:FREQ=WEEKLY;COUNT=6'), moved('20350329', 'Spaeter'));

  test(`${label}: a refused write keeps the exclusion, says so, and is sent later`, async () => {
    const { url } = await connect(SOURCE);
    dav.refuse({ method: 'PUT', status: 403 });
    assert.equal((await removeOccurrence('2035-03-15', following)).status, 204);
    await waitForExternalJobs();
    for (let run = 0; run < 6; run++) await caldavSync.sync();
    assert.equal(stored(url), SOURCE, 'nothing reached the server');
    assert.equal(waiting().length, 1);
    const shown = (await days()).filter((/** @type {string} */ d) => !following || d < '2035-03-15');
    assert.deepEqual(shown, expected, 'the occurrence does not come back');
    assert.deepEqual(await days(), expected);
    assert.equal((await call('GET', `/${series().id}`)).body.data.synced_deletion_pending, true);

    dav.allowAll();
    await caldavSync.sync();
    assert.deepEqual(waiting(), []);
    assert.ok(stored(url).includes(following ? 'UNTIL=20350308T080000Z' : 'EXDATE;TZID=Europe/Berlin:20350315T090000'));
    await caldavSync.sync();
    assert.deepEqual(await days(), expected);
    assert.equal((await call('GET', `/${series().id}`)).body.data.synced_deletion_pending, undefined);
  });
}

test('412: the object changed in between, the next attempt patches the new one', async () => {
  const before = object(TZ_BLOCK, zoned());
  const { url } = await connect(before);
  dav.refuse({ method: 'PUT', status: 412, once: true });
  await removeOccurrence('2035-03-15');
  await waitForExternalJobs();
  assert.equal(stored(url), before);
  const edited = before.replace('SUMMARY:Serie', 'SUMMARY:Serie neu\r\nLOCATION:Halle');
  dav.putObject(url, 's.ics', edited);
  await caldavSync.sync();
  assert.deepEqual(lineDiff(edited, stored(url)), { added: ['EXDATE;TZID=Europe/Berlin:20350315T090000'], removed: [] });
  assert.equal(series().title, 'Serie neu');
  assert.ok(!(await days()).includes('2035-03-15'));
});

test('a local edit of the series that is waiting goes out together with the exclusion', async () => {
  const { url } = await connect(object(TZ_BLOCK, zoned()));
  dav.refuse({ method: 'PUT', status: 503 });
  await removeOccurrence('2035-03-15', true);
  await waitForExternalJobs();
  db.prepare("UPDATE calendar_events SET title = 'Neu', outbound_dirty = 1 WHERE id = ?").run(series().id);
  dav.allowAll();
  await caldavSync.sync();
  assert.ok(stored(url).includes('SUMMARY:Neu'));
  assert.match(stored(url), /RRULE:FREQ=WEEKLY;UNTIL=203503\d\dT\d{6}Z/);
  await caldavSync.sync();
  assert.deepEqual(await days(), ['2035-03-01', '2035-03-08']);
});

test('a read-only calendar, a removed account and a rule the app cannot count keep the old dialog', async () => {
  const cases = [
    () => db.prepare('UPDATE caldav_calendar_selection SET writable = 0').run(),
    () => db.prepare('DELETE FROM caldav_accounts').run(),
    () => db.prepare("UPDATE calendar_events SET recurrence_rule = 'RRULE:FREQ=MONTHLY;BYMONTHDAY=1,15'").run(),
  ];
  for (const breakIt of cases) {
    const { url } = await connect(object(TZ_BLOCK, zoned()));
    const row = await occurrenceOn('2035-03-15');
    breakIt();
    assert.notEqual((await call('GET', `/${series().id}`)).body.data.can_delete_synced_occurrence, true);
    for (const tail of ['', '/following']) {
      const res = await call('DELETE', `/${series().id}/occurrences/${encodeURIComponent(row.recurrence_id)}${tail}`);
      assert.equal(res.status, 400);
      assert.equal(res.body.reason, 'ineligible_series');
    }
    assert.deepEqual(waiting(), []);
    await waitForExternalJobs();
    assert.equal(stored(url), object(TZ_BLOCK, zoned()));
  }
});

test('a member without the right to change events of others, or who cannot see it, deletes nothing', async () => {
  const { url } = await connect(object(TZ_BLOCK, zoned()));
  const row = await occurrenceOn('2035-03-15');
  const path = `/${series().id}/occurrences/${encodeURIComponent(row.recurrence_id)}`;
  db.prepare("INSERT INTO access_permissions (subject_type, subject_id, resource_type, resource_key, access) VALUES ('user', ?, 'capability', 'calendar_edit_others', 'none')").run(String(KIM.id));
  actor = KIM;
  for (const tail of ['', '/following']) assert.equal((await call('DELETE', path + tail)).status, 403);
  db.prepare("UPDATE calendar_events SET visibility = 'private' WHERE id = ?").run(series().id);
  for (const tail of ['', '/following']) assert.equal((await call('DELETE', path + tail)).status, 404);
  db.prepare('DELETE FROM access_permissions').run();
  assert.deepEqual(waiting(), []);
  await waitForExternalJobs();
  assert.equal(puts().length, 0);
  assert.equal(stored(url), object(TZ_BLOCK, zoned()));
});

test('a time change still waiting goes out first, the EXDATE takes the new time', async () => {
  const { url } = await connect(object(TZ_BLOCK, zoned()));
  dav.refuse({ method: 'PUT', status: 503 });
  await removeOccurrence('2035-03-15');
  await waitForExternalJobs();
  db.prepare("UPDATE calendar_events SET start_datetime = '2035-03-01T10:00:00Z', end_datetime = '2035-03-01T11:00:00Z', outbound_dirty = 1 WHERE id = ?").run(series().id);
  dav.allowAll();
  await caldavSync.sync();
  assert.ok(stored(url).includes('DTSTART;TZID=Europe/Berlin:20350301T110000'));
  assert.ok(stored(url).includes('EXDATE;TZID=Europe/Berlin:20350315T110000'));
});

// 23:30 in Los Angeles is the next day in UTC and in the household.
const LA = (/** @type {string} */ rrule) => vevent(
  'SUMMARY:Spaet', 'DTSTART;TZID=America/Los_Angeles:20350301T233000', 'DTEND;TZID=America/Los_Angeles:20350301T235000', rrule,
);
const laMoved = (/** @type {string} */ day) => vevent(
  `RECURRENCE-ID;TZID=America/Los_Angeles:${day}T233000`, `SUMMARY:Verlegt ${day}`,
  `DTSTART;TZID=America/Los_Angeles:${day}T200000`, `DTEND;TZID=America/Los_Angeles:${day}T210000`,
);

test('a late series in another zone: the day is the one on the clock of DTSTART', async () => {
  const before = object(LA('RRULE:FREQ=WEEKLY'), laMoved('20350322'), laMoved('20350405'));
  const { url } = await connect(before);
  const nth = async (/** @type {string} */ key) => (await listed()).find((/** @type {any} */ e) => e.recurrence_id === key);
  assert.ok(await nth('2035-03-16T06:30:00Z'));
  await call('DELETE', `/${series().id}/occurrences/${encodeURIComponent('2035-03-16T06:30:00Z')}`);
  await call('DELETE', `/${series().id}/occurrences/${encodeURIComponent('2035-03-30T06:30:00Z')}/following`);
  await waitForExternalJobs();
  await caldavSync.sync();
  assert.ok(stored(url).includes('EXDATE;TZID=America/Los_Angeles:20350315T233000'));
  // The last one kept is 22 March, which was moved; UNTIL counts its original slot.
  assert.match(stored(url), /RRULE:FREQ=WEEKLY;UNTIL=20350323T063000Z/);
  assert.ok(stored(url).includes('Verlegt 20350322'));
  assert.ok(!stored(url).includes('Verlegt 20350405'));
  assert.deepEqual(childRows().map((r) => r.title), ['Verlegt 20350322']);
});

test('a monthly rule on the nth weekday and one on the day of DTSTART are counted', async () => {
  for (const [rrule, second, third, until] of [
    ['RRULE:FREQ=MONTHLY;BYDAY=1TH', '2035-04-05', '2035-05-03', 'UNTIL=20350405T090000Z'],
    ['RRULE:FREQ=MONTHLY;BYMONTHDAY=1', '2035-04-01', '2035-05-01', 'UNTIL=20350401T090000Z'],
  ]) {
    const data = object(vevent('SUMMARY:Serie', 'DTSTART:20350301T090000Z', 'DTEND:20350301T100000Z', rrule));
    const { url } = await connect(data);
    const all = (await call('GET', '/?from=2035-03-01&to=2035-05-31')).body.data;
    const row = all.find((/** @type {any} */ e) => e.start_datetime.startsWith(third));
    assert.ok(row, `${rrule} on ${third} (second ${second})`);
    assert.equal(row.can_delete_synced_occurrence, true);
    await call('DELETE', `/${series().id}/occurrences/${encodeURIComponent(row.recurrence_id)}/following`);
    await waitForExternalJobs();
    assert.ok(stored(url).includes(`${rrule};${until}`), stored(url));
  }
});

test('two deletions before the server answers both reach it', async () => {
  const before = object(TZ_BLOCK, zoned());
  const { url } = await connect(before);
  const first = await occurrenceOn('2035-03-08');
  const second = await occurrenceOn('2035-03-15');
  await Promise.all([first, second].map((row) => call('DELETE', `/${series().id}/occurrences/${encodeURIComponent(row.recurrence_id)}`)));
  await waitForExternalJobs();
  await caldavSync.sync();
  assert.deepEqual(lineDiff(before, stored(url)).added.sort(), [
    'EXDATE;TZID=Europe/Berlin:20350308T090000', 'EXDATE;TZID=Europe/Berlin:20350315T090000',
  ]);
  assert.deepEqual(waiting(), []);
});

test('a series written here and uploaded, not yet read back', async () => {
  const { url, accountId } = await connect(object(TZ_BLOCK, zoned()));
  const created = await call('POST', '/', {
    title: 'Eigen', start_datetime: '2035-03-02T09:00', end_datetime: '2035-03-02T10:00', recurrence_rule: 'FREQ=WEEKLY;COUNT=8',
    target_caldav_account_id: accountId, target_caldav_calendar_url: url,
  });
  assert.equal(created.status, 201);
  await waitForExternalJobs();
  const own = () => /** @type {any} */ (db.prepare('SELECT * FROM calendar_events WHERE id = ?').get(created.body.data.id));
  assert.equal(own().external_source, 'caldav');
  const object_ = () => dav.getObject(url, dav.objectNames(url).find((/** @type {string} */ n) => n !== 's.ics')).data;
  const rows = async () => (await call('GET', '/?from=2035-03-01&to=2035-04-30')).body.data.filter((/** @type {any} */ e) => e.id === own().id);
  const pick = async (/** @type {string} */ day) => (await rows()).find((/** @type {any} */ e) => e.start_datetime.startsWith(day)).recurrence_id;
  await call('DELETE', `/${own().id}/occurrences/${encodeURIComponent(await pick('2035-03-30'))}`);
  await call('DELETE', `/${own().id}/occurrences/${encodeURIComponent(await pick('2035-04-13'))}/following`);
  await waitForExternalJobs();
  assert.match(object_(), /EXDATE;TZID=Europe\/Berlin:20350330T090000\r\n/);
  assert.match(object_(), /RRULE:FREQ=WEEKLY;UNTIL=20350406T070000Z\r\n/);
});

/** A deletion that waits for the server and has not been reported yet. */
async function waitingDeletion(following = true) {
  const connected = await connect(object(TZ_BLOCK, zoned()));
  dav.refuse({ method: 'PUT', status: 503 });
  await removeOccurrence('2035-03-22', following);
  await waitForExternalJobs();
  db.prepare('UPDATE calendar_pending_exclusions SET failed = 0').run();
  return connected;
}

test('removing the account keeps the deletion and says it did not get through', async () => {
  const { accountId } = await waitingDeletion();
  caldavSync.deleteAccount(db, accountId);
  assert.deepEqual(waiting().map((x) => x.failed), [1]);
  assert.equal((await call('GET', `/${series().id}`)).body.data.synced_deletion_pending, true);
});

test('a calendar that is no longer selected: the deletion waits and says so', async () => {
  const { url } = await waitingDeletion();
  dav.allowAll();
  db.prepare('UPDATE caldav_calendar_selection SET enabled = 0').run();
  await caldavSync.sync();
  assert.deepEqual(waiting().map((x) => x.failed), [1]);
  assert.equal(stored(url), object(TZ_BLOCK, zoned()));
});

test('a move of the series that is refused leaves the deletion noted as not sent', async () => {
  await waitingDeletion(false);
  const other = dav.addCollection('b');
  db.prepare("INSERT INTO caldav_calendar_selection (account_id, calendar_url, calendar_name, calendar_color, enabled) SELECT id, ?, 'b', '#445566', 1 FROM caldav_accounts").run(other);
  db.prepare('UPDATE calendar_events SET outbound_move_to = ? WHERE id = ?').run(other, series().id);
  dav.allowAll();
  dav.refuse({ method: 'PUT', status: 403 });
  await caldavSync.sync();
  assert.deepEqual(waiting().map((x) => x.failed), [1]);
});

test('a series shortened further on the server is not lengthened again by a waiting cut', async () => {
  const { url } = await waitingDeletion();
  dav.putObject(url, 's.ics', object(TZ_BLOCK, zoned('RRULE:FREQ=WEEKLY;UNTIL=20350308T080000Z')));
  await caldavSync.sync();
  assert.deepEqual(await days(), ['2035-03-01', '2035-03-08']);
});

test('the patcher keeps line endings and folding, and adds what a master without SEQUENCE lacks', () => {
  const lines = ['BEGIN:VCALENDAR', 'BEGIN:VEVENT', 'UID:s@t', 'DTSTART:20350301T090000Z', 'RRULE:FREQ=WEEK',
    ' LY;COUNT=4', 'X-LONG:a', '\tb', 'BEGIN:VALARM', 'UID:s@t', 'END:VALARM', 'END:VEVENT', 'END:VCALENDAR', ''];
  for (const eol of ['\r\n', '\n']) {
    const after = editSeriesObject(lines.join(eol), 's@t', { addExdates: ['EXDATE:20350308T090000Z'] });
    const expected = [...lines.slice(0, 8), 'EXDATE:20350308T090000Z', 'SEQUENCE:1', ...lines.slice(8)];
    assert.equal(after, expected.join(eol));
  }
});

test('the patcher returns the same string when nothing changes or there is no master', () => {
  const text = object(zoned());
  assert.equal(editSeriesObject(text, 's@t', { rrule: 'FREQ=WEEKLY' }), text);
  assert.equal(editSeriesObject(text, 'other', { addExdates: ['EXDATE:20350308T090000Z'] }), text);
});

for (const following of [false, true]) {
  test(`an unreachable server, ${following ? 'this and following' : 'this occurrence'}: deleted here, reported, sent once it answers`, async () => {
    const before = object(TZ_BLOCK, zoned('RRULE:FREQ=WEEKLY;COUNT=4'));
    const { url } = await connect(before);
    dav.refuse({ drop: true });
    assert.equal((await removeOccurrence('2035-03-15', following)).status, 204);
    await waitForExternalJobs();
    assert.equal((await call('GET', `/${series().id}`)).body.data.synced_deletion_pending, true, 'after the immediate attempt');
    db.prepare('UPDATE calendar_pending_exclusions SET failed = 0').run();
    await caldavSync.sync();
    assert.equal((await call('GET', `/${series().id}`)).body.data.synced_deletion_pending, true, 'after a sync run');
    const expected = following ? ['2035-03-01', '2035-03-08'] : ['2035-03-01', '2035-03-08', '2035-03-22'];
    assert.deepEqual(await days(), expected);
    assert.equal(stored(url), before);
    dav.allowAll();
    await caldavSync.sync();
    assert.deepEqual(waiting(), []);
    await caldavSync.sync();
    assert.deepEqual(await days(), expected);
  });

  test(`an answer lost after the server stored it, ${following ? 'this and following' : 'this occurrence'}: nothing is written twice`, async () => {
    const { url } = await connect(object(TZ_BLOCK, zoned('RRULE:FREQ=WEEKLY;COUNT=4')));
    dav.refuse({ method: 'PUT', commit: true, drop: true, once: true });
    assert.equal((await removeOccurrence('2035-03-15', following)).status, 204);
    await waitForExternalJobs();
    const after = stored(url);
    assert.match(after, following ? /UNTIL=20350308T080000Z/ : /EXDATE;TZID=Europe\/Berlin:20350315T090000/);
    const sent = puts().length;
    await caldavSync.sync();
    await caldavSync.sync();
    assert.equal(stored(url), after);
    assert.equal(puts().length, sent, 'no second PUT');
    assert.deepEqual(waiting(), []);
  });
}

test('a rule another client made uncountable in the meantime is not cut', async () => {
  const { url } = await waitingDeletion();
  const other = object(TZ_BLOCK, zoned('RRULE:FREQ=MONTHLY;BYMONTHDAY=1,15'));
  dav.putObject(url, 's.ics', other);
  dav.allowAll();
  await caldavSync.sync();
  assert.equal(stored(url), other);
  assert.deepEqual(waiting().map((x) => x.failed), [1]);
});

for (const following of [false, true]) {
  test(`another zone, a changed occurrence is deleted through its row (${following ? 'this and following' : 'this occurrence'})`, async () => {
    const { url } = await connect(object(LA('RRULE:FREQ=WEEKLY;COUNT=5'), laMoved('20350315')));
    const [child] = childRows();
    dav.refuse({ method: 'PUT', status: 503 });
    const res = await call('DELETE', `/${series().id}/occurrences/${child.external_calendar_id.split('::')[1]}${following ? '/following' : ''}`);
    assert.equal(res.status, 204);
    assert.deepEqual(childRows(), [], 'the row goes at once');
    await waitForExternalJobs();
    await caldavSync.sync();
    assert.deepEqual(childRows(), [], 'and does not come back while it waits');
    dav.allowAll();
    await caldavSync.sync();
    await caldavSync.sync();
    assert.deepEqual(childRows(), []);
    assert.ok(!stored(url).includes('Verlegt'));
    assert.ok(stored(url).includes(following ? 'UNTIL=20350309T073000Z' : 'EXDATE;TZID=America/Los_Angeles:20350315T233000'), stored(url));
  });
}
