/**
 * Test: calendar_events.travel_minutes (Migration v336, #2536)
 * Focus:
 *   1. Existing rows stay intact and default travel_minutes to null; up() is idempotent.
 *   2. Changing travel_minutes alone moves the calendar live-change counter.
 *   3. travel_minutes is read-only: not in MIRRORED_FIELDS, never written by ics-export,
 *      and patchICSEvent preserves X-APPLE-TRAVEL-DURATION / X-APPLE-TRAVEL-START untouched.
 *   4. Inbound sync (iCloud/Apple, CalDAV, ICS subscription) persists, updates, and clears
 *      travel_minutes without altering start_datetime or end_datetime.
 *   5. Event reader projection returns travel_minutes for authorized readers.
 * Run: npm run test:calendar-travel-time
 */
process.env.TZ = process.env.TZ || 'UTC';
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret-travel-time';
process.env.DB_PATH = ':memory:';
process.env.APPLE_CALDAV_URL = 'https://caldav.icloud.example/';
process.env.APPLE_USERNAME = 'apple-user';
process.env.APPLE_APP_SPECIFIC_PASSWORD = 'apple-pass';
process.env.ICS_SUBSCRIPTION_ALLOW_PRIVATE_NETWORK = 'true';

import assert from 'node:assert/strict';
import http from 'node:http';
import { after, beforeEach, test } from 'node:test';
import migration from '../server/migrations/0336.ts';
import { MIRRORED_FIELDS } from '../server/services/calendar-outbound/policy.js';
import { __test as icsExportTest } from '../server/services/ics-export.js';
import { parseICS } from '../server/services/ics-parser.js';
import { patchICSEvent } from '../server/utils/ics-patch.js';
import { migrateTo, openSchemaDb } from './helpers/schema-db.js';

const db = /** @type {any} */ ((await import('../server/db.js')).get());
const { sync: appleSync } = await import('../server/services/apple-calendar.js');
const { sync: caldavSync } = await import('../server/services/caldav-sync.js');
const { sync: icsSync } = await import('../server/services/ics-subscription.js');
const { eventProjectionSql, resolveProjectedEventRows } = await import('../server/services/calendar-event-reader.js');

const CAL = 'https://dav.example/cal-travel/';
let feed = '';
const feedServer = http.createServer((_req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/calendar', Connection: 'close' });
  res.end(feed);
});
await new Promise((resolve) => feedServer.listen(0, '127.0.0.1', () => resolve(undefined)));
const feedUrl = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (feedServer.address()).port}/travel.ics`;
after(() => feedServer.close());

let ownerId = 0;
beforeEach(() => {
  for (const table of ['event_assignments', 'calendar_event_exceptions', 'calendar_events',
    'external_calendars', 'caldav_calendar_selection', 'caldav_accounts',
    'calendar_pending_deletions', 'ics_subscriptions', 'users']) {
    db.prepare(`DELETE FROM ${table}`).run();
  }
  ownerId = Number(db.prepare(`
    INSERT INTO users (username, display_name, password_hash, role, family_role)
    VALUES ('owner', 'Owner', 'x', 'admin', 'parent')
  `).run().lastInsertRowid);
});

/**
 * @param {string} uid
 * @param {{ start: string, end: string, summary?: string, travel?: string | null, travelStart?: string | null }} opts
 */
function buildIcs(uid, { start, end, summary = 'Dentist', travel = null, travelStart = null }) {
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'BEGIN:VEVENT',
    `UID:${uid}`,
    `SUMMARY:${summary}`,
    `DTSTART:${start}`,
    `DTEND:${end}`,
  ];
  if (travel !== null) lines.push(`X-APPLE-TRAVEL-DURATION;VALUE=DURATION:${travel}`);
  if (travelStart !== null) lines.push(`X-APPLE-TRAVEL-START;VALUE=URI:${travelStart}`);
  lines.push('END:VEVENT', 'END:VCALENDAR');
  return lines.join('\r\n');
}

/** @param {{ url: string, etag: string, data: string }[]} objects @returns {any} */
function makeDavClient(objects) {
  return {
    fetchCalendars: async () => [{ url: CAL, displayName: 'Family', calendarColor: '#336699', components: ['VEVENT'] }],
    fetchCalendarObjects: async () => objects,
    createCalendarObject: async () => { throw new Error('unexpected outbound create'); },
    updateCalendarObject: async () => { throw new Error('unexpected outbound update'); },
    deleteCalendarObject: async () => { throw new Error('unexpected outbound delete'); },
  };
}

test('existing calendar events stay intact and default travel_minutes to null', (t) => {
  const schemaDb = openSchemaDb({ upTo: migration.version - 1 });
  t.after(() => schemaDb.close());
  schemaDb.exec(`
    INSERT INTO users (id, username, display_name, password_hash, role) VALUES (1, 'owner', 'Owner', 'x', 'admin');
    INSERT INTO calendar_events (id, title, start_datetime, end_datetime, all_day, visibility, created_by, external_source)
      VALUES (1, 'Meeting', '2026-12-20T10:00', '2026-12-20T11:00', 0, 'all', 1, 'apple');
  `);
  const rows = () => schemaDb.prepare('SELECT * FROM calendar_events ORDER BY id').all().map((r) => ({ ...r }));
  const before = rows();

  migrateTo(schemaDb, migration.version);
  assert.deepEqual(rows(), before.map((r) => ({ ...r, travel_minutes: null })));

  // Re-running up() must be a no-op with identical schema and trigger text.
  const schema = () => schemaDb.prepare('SELECT name, sql FROM sqlite_master ORDER BY name').all().map((r) => ({ ...r }));
  const once = schema();
  migration.up(/** @type {any} */ (schemaDb));
  assert.deepEqual(schema(), once);
});

test('travel_minutes rejects negative and absurd values via CHECK constraint', (t) => {
  const schemaDb = openSchemaDb();
  t.after(() => schemaDb.close());
  schemaDb.exec(`
    INSERT INTO users (id, username, display_name, password_hash, role) VALUES (1, 'owner', 'Owner', 'x', 'admin');
  `);
  assert.throws(() => schemaDb.exec(`
    INSERT INTO calendar_events (title, start_datetime, created_by, travel_minutes)
      VALUES ('Bad neg', '2026-12-20T10:00', 1, -15);
  `));
  assert.throws(() => schemaDb.exec(`
    INSERT INTO calendar_events (title, start_datetime, created_by, travel_minutes)
      VALUES ('Bad huge', '2026-12-20T10:00', 1, 1441);
  `));
});

test('changing travel_minutes alone moves the calendar live-change counter', (t) => {
  const schemaDb = openSchemaDb();
  t.after(() => schemaDb.close());
  schemaDb.exec(`
    INSERT INTO users (id, username, display_name, password_hash, role) VALUES (1, 'owner', 'Owner', 'x', 'admin');
    INSERT INTO calendar_events (id, title, start_datetime, created_by, travel_minutes) VALUES (1, 'Dentist', '2026-12-20T10:00', 1, 30);
  `);
  const number = () => Number(schemaDb.prepare("SELECT COALESCE(SUM(version), 0) AS n FROM live_change_counters WHERE area = 'calendar'").get()?.n);
  schemaDb.exec('DELETE FROM live_change_touched');
  const before = number();
  schemaDb.exec('UPDATE calendar_events SET travel_minutes = 30');
  assert.equal(number(), before, 'same value moves nothing');
  schemaDb.exec('DELETE FROM live_change_touched');
  schemaDb.exec('UPDATE calendar_events SET travel_minutes = 45');
  assert.equal(number(), before + 1);
  schemaDb.exec('DELETE FROM live_change_touched');
  schemaDb.exec('UPDATE calendar_events SET travel_minutes = NULL');
  assert.equal(number(), before + 2);
});

test('travel_minutes is read-only: not mirrored, never exported, and preserved by patchICSEvent', () => {
  assert.equal(MIRRORED_FIELDS.includes('travel_minutes'), false);

  const vevent = icsExportTest.buildVEvent({
    id: 42,
    title: 'Dentist',
    description: null,
    start_datetime: '2026-12-20T10:00:00Z',
    end_datetime: '2026-12-20T11:00:00Z',
    all_day: 0,
    travel_minutes: 30,
    external_source: 'apple',
    visibility: 'all',
    created_by: 1,
  }, '20261220T000000Z', false, /** @type {any} */ ('Europe/Berlin'));
  assert.equal(vevent.join('\r\n').includes('X-APPLE-TRAVEL-DURATION'), false);

  const original = buildIcs('edit-1@apple', {
    start: '20261220T100000Z',
    end: '20261220T110000Z',
    summary: 'Dentist',
    travel: 'PT30M',
    travelStart: 'geo:52.52,13.405',
  });
  const patched = patchICSEvent(original, 'edit-1@apple', {
    SUMMARY: 'Dentist (moved room)',
    LOCATION: 'Floor 2',
  });
  assert.ok(patched);
  assert.ok(patched.includes('SUMMARY:Dentist (moved room)'));
  assert.ok(patched.includes('X-APPLE-TRAVEL-DURATION;VALUE=DURATION:PT30M'));
  assert.ok(patched.includes('X-APPLE-TRAVEL-START;VALUE=URI:geo:52.52,13.405'));
  // A second edit of the result neither drops nor doubles the lines.
  const again = /** @type {string} */ (patchICSEvent(patched, 'edit-1@apple', { SUMMARY: 'Dentist again' }));
  assert.equal(again.match(/X-APPLE-TRAVEL-DURATION/g)?.length, 1);
  assert.equal(again.match(/X-APPLE-TRAVEL-START/g)?.length, 1);
  assert.equal(parseICS(again)[0].travelMinutes, 30);
});

test('iCloud/Apple inbound sync persists, updates, and clears travel_minutes', async () => {
  let ics = buildIcs('apple-1@x', { start: '20261220T100000Z', end: '20261220T110000Z', travel: 'PT30M' });
  const makeClient = async () => makeDavClient([{ url: `${CAL}1.ics`, etag: '"e1"', data: ics }]);
  const row = () => db.prepare("SELECT start_datetime, end_datetime, travel_minutes FROM calendar_events WHERE external_calendar_id = 'apple-1@x'").get();

  await appleSync({ makeClient });
  assert.deepEqual({ ...row() }, { start_datetime: '2026-12-20T10:00:00Z', end_datetime: '2026-12-20T11:00:00Z', travel_minutes: 30 });

  ics = buildIcs('apple-1@x', { start: '20261220T100000Z', end: '2026-12-20T11:00:00Z', travel: 'PT1H15M' });
  await appleSync({ makeClient });
  assert.equal(row().travel_minutes, 75);

  ics = buildIcs('apple-1@x', { start: '20261220T100000Z', end: '2026-12-20T11:00:00Z', travel: null });
  await appleSync({ makeClient });
  assert.equal(row().travel_minutes, null);
});

test('CalDAV inbound sync persists, updates, and clears travel_minutes', async () => {
  const accountId = Number(db.prepare(`
    INSERT INTO caldav_accounts (name, caldav_url, username, password)
    VALUES ('Nextcloud', 'https://dav.example/', 'u', 'p') RETURNING id
  `).get().id);
  db.prepare(`
    INSERT INTO caldav_calendar_selection (account_id, calendar_url, calendar_name, enabled)
    VALUES (?, ?, 'Family', 1)
  `).run(accountId, CAL);

  let ics = buildIcs('caldav-1@x', { start: '20261220T100000Z', end: '20261220T110000Z', travel: 'PT25M' });
  const makeClient = async () => makeDavClient([{ url: `${CAL}1.ics`, etag: '"e1"', data: ics }]);
  const row = () => db.prepare("SELECT start_datetime, end_datetime, travel_minutes FROM calendar_events WHERE external_calendar_id = 'caldav-1@x'").get();

  await caldavSync({ createClient: makeClient });
  assert.deepEqual({ ...row() }, { start_datetime: '2026-12-20T10:00:00Z', end_datetime: '2026-12-20T11:00:00Z', travel_minutes: 25 });

  ics = buildIcs('caldav-1@x', { start: '20261220T100000Z', end: '2026-12-20T11:00:00Z', travel: 'PT40M' });
  await caldavSync({ createClient: makeClient });
  assert.equal(row().travel_minutes, 40);

  ics = buildIcs('caldav-1@x', { start: '20261220T100000Z', end: '2026-12-20T11:00:00Z', travel: null });
  await caldavSync({ createClient: makeClient });
  assert.equal(row().travel_minutes, null);
});

test('a moved occurrence of a synced series keeps its own travel time', async () => {
  const accountId = Number(db.prepare(`
    INSERT INTO caldav_accounts (name, caldav_url, username, password)
    VALUES ('Nextcloud', 'https://dav.example/', 'u', 'p') RETURNING id
  `).get()?.id);
  db.prepare(`
    INSERT INTO caldav_calendar_selection (account_id, calendar_url, calendar_name, enabled)
    VALUES (?, ?, 'Family', 1)
  `).run(accountId, CAL);
  const data = [
    'BEGIN:VCALENDAR', 'VERSION:2.0',
    'BEGIN:VEVENT', 'UID:series@x', 'SUMMARY:Physio', 'DTSTART:20261220T100000Z', 'DTEND:20261220T110000Z',
    'RRULE:FREQ=WEEKLY;COUNT=3', 'X-APPLE-TRAVEL-DURATION;VALUE=DURATION:PT30M', 'END:VEVENT',
    'BEGIN:VEVENT', 'UID:series@x', 'RECURRENCE-ID:20261227T100000Z', 'SUMMARY:Physio',
    'DTSTART:20261228T140000Z', 'DTEND:20261228T150000Z', 'X-APPLE-TRAVEL-DURATION;VALUE=DURATION:PT50M', 'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');
  await caldavSync({ createClient: async () => makeDavClient([{ url: `${CAL}s.ics`, etag: '"e1"', data }]) });
  const rows = db.prepare('SELECT start_datetime, travel_minutes FROM calendar_events ORDER BY start_datetime').all();
  assert.deepEqual(rows.map((/** @type {any} */ r) => [r.start_datetime, r.travel_minutes]),
    [['2026-12-20T10:00:00Z', 30], ['2026-12-28T14:00:00Z', 50]]);
});

test('ICS subscription sync persists, updates, and clears travel_minutes', async () => {
  const subId = Number(db.prepare(`
    INSERT INTO ics_subscriptions (name, url, shared, created_by)
    VALUES ('Apple Feed', ?, 1, ?) RETURNING id
  `).run(feedUrl, ownerId).lastInsertRowid);
  const start = new Date(Date.now() + 2 * 86400_000).toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  const end = new Date(Date.now() + 2 * 86400_000 + 3600_000).toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');

  feed = buildIcs('ics-1@x', { start, end, travel: 'P0DT0H20M0S' });
  const row = () => db.prepare("SELECT travel_minutes FROM calendar_events WHERE subscription_id = ?").get(subId);

  await icsSync(subId);
  assert.equal(row().travel_minutes, 20);

  feed = buildIcs('ics-1@x', { start, end, travel: 'PT50M' });
  await icsSync(subId);
  assert.equal(row().travel_minutes, 50);

  feed = buildIcs('ics-1@x', { start, end, travel: null });
  await icsSync(subId);
  assert.equal(row().travel_minutes, null);
});

test('the migration makes every ICS subscription read its unchanged feed once more', (t) => {
  const schemaDb = openSchemaDb({ upTo: migration.version - 1 });
  t.after(() => schemaDb.close());
  schemaDb.exec(`
    INSERT INTO users (id, username, display_name, password_hash, role) VALUES (1, 'owner', 'Owner', 'x', 'admin');
    INSERT INTO ics_subscriptions (name, url, shared, created_by, etag, last_modified)
      VALUES ('Feed', 'https://feed.example/a.ics', 1, 1, '"abc"', 'Fri, 01 Jan 2027 00:00:00 GMT');
  `);
  migrateTo(schemaDb, migration.version);
  assert.deepEqual({ ...schemaDb.prepare('SELECT etag, last_modified FROM ics_subscriptions').get() },
    { etag: null, last_modified: null });
});

test('event reader projection exposes travel_minutes', () => {
  const id = Number(db.prepare(`
    INSERT INTO calendar_events (title, start_datetime, end_datetime, all_day, visibility, created_by, travel_minutes)
    VALUES ('Airport', '2026-12-20T14:00:00Z', '2026-12-20T15:00:00Z', 0, 'all', ?, 45) RETURNING id
  `).get(ownerId).id);
  const raw = db.prepare(`SELECT ${eventProjectionSql(db)} FROM calendar_events e WHERE e.id = ?`).all(id);
  const projected = resolveProjectedEventRows(db, raw, { lightweight: true });
  assert.equal(projected[0]?.travel_minutes, 45);
});
