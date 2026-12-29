/**
 * Modul: ICS-Import-Test (Discussion #437, Kalender-Migration)
 * Zweck: Einmaliger Import von Terminen aus ICS-Text/Feed als echte,
 *        bearbeitbare lokale Termine (external_source='local', subscription_id=NULL).
 *        Deckt toLocalRRule-Normalisierung, importToLocal-Service und die
 *        POST /calendar/import-Route (inkl. Fehlerfälle) ab.
 * Ausführen: node --test test/test-ics-import.js
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import Database from 'better-sqlite3-multiple-ciphers';

process.env.DB_PATH = ':memory:';
process.env.SESSION_SECRET ||= 'test-secret-ics-import';

const { MIGRATIONS, _setTestDatabase } = await import('../server/db.js');
const { importToLocal, sync, toLocalRRule } = await import('../server/services/ics-subscription.js');
const { expandRecurringEvents, loadEventExceptions } = await import('../server/services/calendar-events.js');
const { createCalendarApp } = await import('./calendar-app.js');

// --------------------------------------------------------
// Test-DB via vollständige Migrationskette
// --------------------------------------------------------
function buildTestDb() {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version INTEGER PRIMARY KEY, description TEXT NOT NULL,
    applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')))`);
  for (const m of MIGRATIONS) {
    if (typeof m.up === 'function') m.up(db); else db.exec(m.up);
    if (typeof m.afterUp === 'function') m.afterUp(db);
    db.prepare('INSERT INTO schema_migrations (version, description) VALUES (?, ?)').run(m.version, m.description);
  }
  return db;
}

const db = buildTestDb();
_setTestDatabase(db);

const uid = db.prepare(`INSERT INTO users (username, display_name, password_hash, role)
  VALUES ('admin', 'Admin', '$2b$12$x', 'admin')`).run().lastInsertRowid;
const otherUid = db.prepare(`INSERT INTO users (username, display_name, password_hash, role)
  VALUES ('bob', 'Bob', '$2b$12$x', 'member')`).run().lastInsertRowid;

const SAMPLE_ICS = [
  'BEGIN:VCALENDAR',
  'VERSION:2.0',
  'PRODID:-//Acme//Test//EN',
  'BEGIN:VEVENT',
  'UID:evt-timed@acme',
  'SUMMARY:Team Standup',
  'DESCRIPTION:Daily sync',
  'LOCATION:Room 1',
  'DTSTART:20260210T090000Z',
  'DTEND:20260210T093000Z',
  'RRULE:FREQ=WEEKLY;BYDAY=MO,WE;INTERVAL=1',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'UID:evt-allday@acme',
  'SUMMARY:Company Holiday',
  'DTSTART;VALUE=DATE:20260501',
  'DTEND;VALUE=DATE:20260502',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'UID:evt-count@acme',
  'SUMMARY:Limited Series',
  'DTSTART:20260301T120000Z',
  'DTEND:20260301T130000Z',
  'RRULE:FREQ=WEEKLY;COUNT=5',
  'END:VEVENT',
  'END:VCALENDAR',
].join('\r\n');

// --------------------------------------------------------
// toLocalRRule (pure)
// --------------------------------------------------------
test('toLocalRRule: strips RRULE: prefix and keeps supported subset', () => {
  assert.equal(toLocalRRule('RRULE:FREQ=WEEKLY;BYDAY=MO,WE;INTERVAL=2'), 'FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE');
});

test('toLocalRRule: preserves COUNT so finite series stay finite (#513)', () => {
  assert.equal(toLocalRRule('RRULE:FREQ=WEEKLY;COUNT=5'), 'FREQ=WEEKLY;COUNT=5');
});

test('toLocalRRule: COUNT wins over UNTIL when both present (RFC 5545, #513)', () => {
  assert.equal(toLocalRRule('FREQ=WEEKLY;COUNT=5;UNTIL=20261231T235959Z'), 'FREQ=WEEKLY;COUNT=5');
});

test('toLocalRRule: rejects non-positive COUNT, falls back to open series', () => {
  assert.equal(toLocalRRule('FREQ=WEEKLY;COUNT=0'), 'FREQ=WEEKLY');
});

test('toLocalRRule: keeps UNTIL', () => {
  assert.equal(toLocalRRule('FREQ=DAILY;UNTIL=20261231T235959Z'), 'FREQ=DAILY;UNTIL=20261231T235959Z');
});

test('toLocalRRule: keeps a monthly ordinal BYDAY, in either spelling (#2876)', () => {
  assert.equal(toLocalRRule('RRULE:FREQ=MONTHLY;BYDAY=2MO'), 'FREQ=MONTHLY;BYDAY=2MO');
  assert.equal(toLocalRRule('FREQ=MONTHLY;INTERVAL=2;BYDAY=+3SU;COUNT=4'), 'FREQ=MONTHLY;INTERVAL=2;BYDAY=3SU;COUNT=4');
  assert.equal(toLocalRRule('FREQ=MONTHLY;BYDAY=FR;BYSETPOS=-1'), 'FREQ=MONTHLY;BYDAY=-1FR');
});

test('toLocalRRule: drops an ordinal BYDAY it cannot express', () => {
  assert.equal(toLocalRRule('FREQ=MONTHLY;BYDAY=5MO'), 'FREQ=MONTHLY');
  assert.equal(toLocalRRule('FREQ=WEEKLY;BYDAY=2MO'), 'FREQ=WEEKLY');
});

test('toLocalRRule: returns null for null / unsupported FREQ', () => {
  assert.equal(toLocalRRule(null), null);
  assert.equal(toLocalRRule('FREQ=HOURLY'), null);
});

test('toLocalRRule result is compatible with the rrule() validator regex', async () => {
  // THE REAL EXPRESSION, NOT A COPY OF IT. A hand-written duplicate lived here
  // and would have gone stale the moment the validator changed - from then on
  // this test would have been checking itself. The same duplicate existed in
  // test-rrule-ui.js and was closed the same way.
  const { RRULE_RE } = await import('../server/api/formats.ts');
  for (const r of [
    'RRULE:FREQ=WEEKLY;BYDAY=MO,WE;INTERVAL=2',
    'FREQ=WEEKLY;COUNT=5',
    'FREQ=DAILY;UNTIL=20261231T235959Z',
    'RRULE:FREQ=MONTHLY;BYMONTHDAY=-1',
    'RRULE:FREQ=MONTHLY;INTERVAL=3;BYMONTHDAY=-1;COUNT=4',
  ]) {
    assert.ok(RRULE_RE.test(toLocalRRule(r)), `not validator-compatible: ${toLocalRRule(r)}`);
  }
});

test('toLocalRRule: every rule it returns passes the rrule() check (#3921)', async () => {
  const { RRULE_RE } = await import('../server/api/formats.ts');
  const parts = [
    ['FREQ=DAILY', 'FREQ=WEEKLY', 'FREQ=MONTHLY', 'FREQ=YEARLY'],
    ['', 'INTERVAL=2', 'INTERVAL=99', 'INTERVAL=100', 'INTERVAL=0'],
    ['', 'BYDAY=FR', 'BYDAY=MO,TU', 'BYDAY=-1FR', 'BYDAY=+2MO', 'BYDAY=4SU', 'BYDAY=-2FR', 'BYDAY=0MO', 'BYDAY=5MO', 'BYDAY=2MO,3TU', 'BYDAY=2MO,FR', 'BYDAY=FR;BYSETPOS=-1'],
    ['', 'BYMONTHDAY=-1', 'BYMONTHDAY=13', 'BYMONTHDAY=1,-1'],
    ['', 'COUNT=0', 'COUNT=3', 'COUNT=9999', 'COUNT=10000', 'COUNT=99999999999999999999999', 'COUNT=0;UNTIL=20261231', 'COUNT=10000;UNTIL=20261231', 'UNTIL=20261231', 'UNTIL=20261231T235959Z', 'UNTIL=20261231T235959'],
  ];
  const sources = parts.reduce((rules, values) => rules.flatMap((rule) => values.map((v) => (v ? `${rule};${v}` : rule))), ['']);
  for (const source of sources) {
    const out = toLocalRRule(source.slice(1));
    assert.ok(RRULE_RE.test(String(out)), `${source.slice(1)} -> ${out}`);
  }
});

test('toLocalRRule: a weekday with a position and the last day of the month limit each other, so both stay (#3921)', () => {
  assert.equal(toLocalRRule('FREQ=MONTHLY;BYDAY=-1FR;BYMONTHDAY=-1'), 'FREQ=MONTHLY;BYDAY=-1FR;BYMONTHDAY=-1');
  assert.equal(toLocalRRule('FREQ=MONTHLY;BYMONTHDAY=-1;BYDAY=-1FR'), 'FREQ=MONTHLY;BYDAY=-1FR;BYMONTHDAY=-1');
  assert.equal(toLocalRRule('freq=monthly;byday=-1fr;bymonthday=-1'), 'FREQ=MONTHLY;BYDAY=-1FR;BYMONTHDAY=-1');
  assert.equal(toLocalRRule('FREQ=MONTHLY;BYDAY=2MO;BYMONTHDAY=-1;COUNT=4'), 'FREQ=MONTHLY;BYDAY=2MO;BYMONTHDAY=-1;COUNT=4');
  assert.equal(toLocalRRule('FREQ=MONTHLY;BYDAY=-1FR;BYMONTHDAY=-1;COUNT=10000'), 'FREQ=MONTHLY;BYDAY=-1FR;BYMONTHDAY=-1;COUNT=9999');
  assert.equal(toLocalRRule('FREQ=MONTHLY;BYDAY=MO;BYMONTHDAY=-1'), 'FREQ=MONTHLY;BYDAY=MO;BYMONTHDAY=-1');
  assert.equal(toLocalRRule('FREQ=MONTHLY;BYDAY=FR;BYSETPOS=-1;BYMONTHDAY=-1'), 'FREQ=MONTHLY;BYDAY=FR;BYMONTHDAY=-1');
  assert.equal(toLocalRRule('FREQ=MONTHLY;BYDAY=2MO,FR;BYMONTHDAY=-1'), 'FREQ=MONTHLY;BYDAY=FR;BYMONTHDAY=-1');
  assert.equal(toLocalRRule('FREQ=MONTHLY;BYDAY=-2FR;BYMONTHDAY=-1'), 'FREQ=MONTHLY;BYMONTHDAY=-1');
  assert.equal(toLocalRRule('FREQ=DAILY;COUNT=9999'), 'FREQ=DAILY;COUNT=9999');
  assert.equal(toLocalRRule('FREQ=DAILY;COUNT=10000'), 'FREQ=DAILY;COUNT=9999');
  assert.equal(toLocalRRule('FREQ=DAILY;COUNT=0;UNTIL=20261231'), 'FREQ=DAILY;UNTIL=20261231');
  assert.equal(toLocalRRule('FREQ=DAILY;COUNT=10000;UNTIL=20261231'), 'FREQ=DAILY;COUNT=9999');
});

test('an imported rule names the dates its source names, also after a cut (#3921)', async () => {
  const { expandRecurringEvents } = await import('../server/services/calendar-events.js');
  const { truncateRuleBefore } = await import('../public/utils/recurrence-scope.ts');
  const { RRULE_RE } = await import('../server/api/formats.ts');
  const rule = String(toLocalRRule('FREQ=MONTHLY;BYDAY=-1FR;BYMONTHDAY=-1'));
  const days = (/** @type {string} */ r) => expandRecurringEvents(
    [{ id: 1, title: 'x', start_datetime: '2026-07-31', end_datetime: null, all_day: 1, recurrence_rule: r, tzid: null }], '2026-07-01', '2027-12-31',
  ).map((/** @type {any} */ e) => String(e.start_datetime).slice(0, 10));
  assert.deepEqual(days(rule), ['2026-07-31', '2027-04-30', '2027-12-31']);
  const cut = String(truncateRuleBefore(rule, '2027-12-31'));
  assert.ok(RRULE_RE.test(cut), cut);
  assert.deepEqual(days(cut), ['2026-07-31', '2027-04-30']);
});

test('toLocalRRule: keeps BYMONTHDAY=-1, drops every other value (#960)', () => {
  // Ohne das Durchreichen kaeme eine importierte Monatsletzten-Serie als blosses
  // FREQ=MONTHLY an und liefe danach auf dem Tag ihres Startdatums.
  assert.equal(toLocalRRule('RRULE:FREQ=MONTHLY;BYMONTHDAY=-1'), 'FREQ=MONTHLY;BYMONTHDAY=-1');
  assert.equal(toLocalRRule('RRULE:FREQ=MONTHLY;INTERVAL=2;BYMONTHDAY=-1;COUNT=3'),
    'FREQ=MONTHLY;INTERVAL=2;BYMONTHDAY=-1;COUNT=3');

  // Alles andere bedient die Engine nicht, also faellt es weg - eine gelesene,
  // aber falsch gerechnete Angabe verschiebt Termine still.
  assert.equal(toLocalRRule('RRULE:FREQ=MONTHLY;BYMONTHDAY=15'), 'FREQ=MONTHLY');
  assert.equal(toLocalRRule('RRULE:FREQ=MONTHLY;BYMONTHDAY=-2'), 'FREQ=MONTHLY');
  assert.equal(toLocalRRule('RRULE:FREQ=MONTHLY;BYMONTHDAY=1,15'), 'FREQ=MONTHLY');
  assert.equal(toLocalRRule('RRULE:FREQ=YEARLY;BYMONTHDAY=-1'), 'FREQ=YEARLY',
    'jaehrlich meint in RFC zwoelf Vorkommen im Jahr, nicht eines');
});

// --------------------------------------------------------
// importToLocal (service, raw ICS text path)
// --------------------------------------------------------
test('importToLocal: inserts events as editable local events', async () => {
  const res = await importToLocal(db, uid, { ics: SAMPLE_ICS });
  assert.equal(res.total, 3);
  assert.equal(res.imported, 3);
  assert.equal(res.skipped, 0);

  const rows = db.prepare(
    `SELECT * FROM calendar_events WHERE created_by = ? ORDER BY external_calendar_id`,
  ).all(uid);
  assert.equal(rows.length, 3);
  for (const row of rows) {
    assert.equal(row.external_source, 'local', 'must be local (editable)');
    assert.equal(row.subscription_id, null, 'must not be bound to a subscription');
    assert.equal(row.user_modified, 0);
  }
});

test('importToLocal: keeps recurrence as a series without RRULE: prefix', () => {
  const timed = db.prepare(`SELECT * FROM calendar_events WHERE external_calendar_id = 'evt-timed@acme'`).get();
  assert.equal(timed.recurrence_rule, 'FREQ=WEEKLY;BYDAY=MO,WE');
  assert.equal(timed.all_day, 0);

  const count = db.prepare(`SELECT * FROM calendar_events WHERE external_calendar_id = 'evt-count@acme'`).get();
  assert.equal(count.recurrence_rule, 'FREQ=WEEKLY;COUNT=5');
});

test('importToLocal: all-day event is stored as date-only all_day', () => {
  const allday = db.prepare(`SELECT * FROM calendar_events WHERE external_calendar_id = 'evt-allday@acme'`).get();
  assert.equal(allday.all_day, 1);
  assert.equal(allday.start_datetime, '2026-05-01');
});

test('importToLocal: re-import of the same feed is deduplicated per user', async () => {
  const res = await importToLocal(db, uid, { ics: SAMPLE_ICS });
  assert.equal(res.total, 3);
  assert.equal(res.imported, 0, 'all duplicates skipped');
  assert.equal(res.skipped, 3);
  const n = db.prepare(`SELECT COUNT(*) c FROM calendar_events WHERE created_by = ?`).get(uid).c;
  assert.equal(n, 3, 'no duplicate rows created');
});

test('importToLocal: another user can import the same feed independently', async () => {
  const res = await importToLocal(db, otherUid, { ics: SAMPLE_ICS });
  assert.equal(res.imported, 3);
  const n = db.prepare(`SELECT COUNT(*) c FROM calendar_events WHERE created_by = ?`).get(otherUid).c;
  assert.equal(n, 3);
});

test('importToLocal: applies fallback color to events without their own color', () => {
  const timed = db.prepare(`SELECT color FROM calendar_events WHERE external_calendar_id = 'evt-timed@acme' AND created_by = ?`).get(uid);
  assert.equal(timed.color, '#007AFF');
});

test('importToLocal: targets the selected local calendar and deduplicates inside that calendar', async () => {
  const targetId = db.prepare(`
    INSERT INTO local_calendars (name, color, is_default, sort_order, created_by)
    VALUES ('Imported work', '#123456', 0, 9, ?)
  `).run(uid).lastInsertRowid;

  const first = await importToLocal(db, uid, { ics: SAMPLE_ICS, localCalendarId: targetId });
  assert.equal(first.imported, 3);
  assert.equal(
    db.prepare(`SELECT COUNT(*) AS c FROM calendar_events WHERE created_by = ? AND local_calendar_id = ?`).get(uid, targetId).c,
    3,
  );

  const duplicate = await importToLocal(db, uid, { ics: SAMPLE_ICS, localCalendarId: targetId });
  assert.equal(duplicate.imported, 0);
  assert.equal(duplicate.skipped, 3);
});

test('importToLocal: throws when neither ics nor url is provided', async () => {
  await assert.rejects(() => importToLocal(db, uid, {}), /required/i);
});

// --------------------------------------------------------
// POST /calendar/import route
// --------------------------------------------------------
let currentUid = uid;
// createCalendarApp (test/calendar-app.js): echter Praefix, defaultEmptyBody und
// der zentrale Fehlerhandler, wie validateRequest() sie braucht (#2810).
const app = await createCalendarApp({
  mount: ['calendar'],
  jsonLimit: '7mb',
  auth: (req, _res, next) => {
    req.authUserId = currentUid;
    req.user = { id: currentUid, role: 'admin' };
    req.session = { userId: currentUid, role: 'admin' };
    next();
  },
});
const server = http.createServer(app);
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;

function request(method, path, body) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const req = http.request(
      { host: '127.0.0.1', port, path, method, headers: { 'Content-Type': 'application/json' } },
      (res) => {
        let buf = '';
        res.on('data', (c) => (buf += c));
        res.on('end', () => resolve({ status: res.statusCode, body: buf ? JSON.parse(buf) : null }));
      },
    );
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

test('POST /import: imports from raw ICS body and returns counts', async () => {
  // Fresh user so counts are deterministic.
  const freshUid = db.prepare(`INSERT INTO users (username, display_name, password_hash, role)
    VALUES ('carol', 'Carol', '$2b$12$x', 'member')`).run().lastInsertRowid;
  currentUid = freshUid;
  const res = await request('POST', '/api/v1/calendar/import', { ics: SAMPLE_ICS });
  assert.equal(res.status, 201);
  assert.equal(res.body.data.imported, 3);
  assert.equal(res.body.data.total, 3);
  currentUid = uid;
});

test('POST /import: imports into the selected local calendar', async () => {
  const freshUid = db.prepare(`INSERT INTO users (username, display_name, password_hash, role)
    VALUES ('dana', 'Dana', '$2b$12$x', 'member')`).run().lastInsertRowid;
  const targetId = db.prepare(`
    INSERT INTO local_calendars (name, color, is_default, sort_order, created_by)
    VALUES ('Dana imports', '#654321', 0, 10, ?)
  `).run(freshUid).lastInsertRowid;
  currentUid = freshUid;
  const res = await request('POST', '/api/v1/calendar/import', { ics: SAMPLE_ICS, local_calendar_id: targetId });
  assert.equal(res.status, 201);
  assert.equal(res.body.data.imported, 3);
  assert.equal(
    db.prepare(`SELECT COUNT(*) AS c FROM calendar_events WHERE created_by = ? AND local_calendar_id = ?`).get(freshUid, targetId).c,
    3,
  );
  currentUid = uid;
});

test('POST /import: 400 when neither ics nor url provided', async () => {
  const res = await request('POST', '/api/v1/calendar/import', {});
  assert.equal(res.status, 400);
});

test('POST /import: 400 on invalid color', async () => {
  const res = await request('POST', '/api/v1/calendar/import', { ics: SAMPLE_ICS, color: 'not-a-color' });
  assert.equal(res.status, 400);
});

test('POST /import: 400 on invalid local calendar', async () => {
  const res = await request('POST', '/api/v1/calendar/import', { ics: SAMPLE_ICS, local_calendar_id: 999999 });
  assert.equal(res.status, 400);
});

// --------------------------------------------------------
// #513: COUNT-begrenzte Serie mit EXDATE bleibt endlich
// (Repro aus dem Issue: Google-Export FREQ=WEEKLY;COUNT=10 + EXDATE 25.11.)
// --------------------------------------------------------
const REPRO_ICS = [
  'BEGIN:VCALENDAR',
  'VERSION:2.0',
  'PRODID:-//Yuvomi COUNT reproduction//EN',
  'BEGIN:VEVENT',
  'DTSTART;TZID=Europe/Vienna:20240930T170000',
  'DTEND;TZID=Europe/Vienna:20240930T180000',
  'RRULE:FREQ=WEEKLY;COUNT=10',
  'EXDATE;TZID=Europe/Vienna:20241125T170000',
  'UID:yuvomi-count-reproduction@example.invalid',
  'SUMMARY:Kinderturnen',
  'END:VEVENT',
  'END:VCALENDAR',
].join('\r\n');

test('#513: COUNT+EXDATE import stays finite (10 instances, 9 visible, none after Dec 2)', async () => {
  const reproUid = db.prepare(`INSERT INTO users (username, display_name, password_hash, role)
    VALUES ('repro', 'Repro', '$2b$12$x', 'member')`).run().lastInsertRowid;

  await importToLocal(db, reproUid, { ics: REPRO_ICS });
  const master = db.prepare(
    `SELECT * FROM calendar_events WHERE created_by = ? AND external_calendar_id = 'yuvomi-count-reproduction@example.invalid'`,
  ).get(reproUid);
  assert.ok(master, 'imported as a single series master');
  assert.equal(master.recurrence_rule, 'FREQ=WEEKLY;COUNT=10', 'COUNT preserved on import');

  // Die Serie behaelt ihre Zone (#2306), die EXDATE 25.11. liegt unter ihrem
  // Originalstart (Format A, #2000): 17:00 Wien im Winter ist 16:00Z.
  assert.equal(master.tzid, 'Europe/Vienna', 'TZID of DTSTART kept on import');
  const exceptions = loadEventExceptions(db, [master.id]);
  assert.deepEqual([...(exceptions.get(master.id) ?? [])], ['2024-11-25T16:00:00Z']);

  // Expansion über ein weites Fenster: genau 9 sichtbare Vorkommen, keins nach 02.12.
  const expanded = expandRecurringEvents([master], '2024-01-01', '2025-12-31', exceptions);
  const dates = expanded.map((e) => e.start_datetime.slice(0, 10));
  assert.deepEqual(dates, [
    '2024-09-30', '2024-10-07', '2024-10-14', '2024-10-21', '2024-10-28',
    '2024-11-04', '2024-11-11', '2024-11-18', '2024-12-02',
  ], 'exactly nine occurrences, 25.11. excluded, none after 02.12.');
  // Nach der Umstellung (27.10.) bleibt es 17:00 Wiener Zeit, nicht 16:00.
  assert.equal(expanded.find((e) => e.start_datetime.startsWith('2024-11-04')).start_datetime, '2024-11-04T16:00:00Z');
});

test('#513: COUNT counts excluded occurrences (EXDATE does not shift the limit)', () => {
  // COUNT=3, mittleres Vorkommen ausgenommen → 2 sichtbar, NICHT 3.
  const ev = { id: 999, start_datetime: '2024-09-30T15:00:00Z', end_datetime: null,
    recurrence_rule: 'FREQ=WEEKLY;COUNT=3', all_day: 0 };
  const exceptions = new Map([[999, new Set(['2024-10-07'])]]);
  const dates = expandRecurringEvents([ev], '2024-01-01', '2025-12-31', exceptions)
    .map((e) => e.start_datetime.slice(0, 10));
  assert.deepEqual(dates, ['2024-09-30', '2024-10-14']);
});

/** @param {string[]} lines */
const oneEvent = (lines) => ['BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VEVENT', ...lines, 'END:VEVENT', 'END:VCALENDAR'].join('\r\n');

test('an end that is no date is imported as no end', async () => {
  /** @type {[string, string[]][]} */
  const cases = [
    ['timed', ['DTSTART:20260101T100000Z', 'DTEND:20269999T999999Z']],
    ['all day', ['DTSTART;VALUE=DATE:20260101', 'DTEND;VALUE=DATE:20269999']],
    ['duration past the calendar', ['DTSTART:20260101T100000Z', 'DURATION:P999999999W']],
    ['all-day duration past the calendar', ['DTSTART;VALUE=DATE:20260101', 'DURATION:P999999999W']],
    ['duration past the calendar, no zone', ['DTSTART:20260101T100000', 'DURATION:P999999999W']],
  ];
  for (const [name, when] of cases) {
    const key = `no-end-${name}@acme`;
    await importToLocal(db, uid, /** @type {any} */ ({ ics: oneEvent([`UID:${key}`, `SUMMARY:${name}`, 'RRULE:FREQ=DAILY', ...when]) }));
    const row = db.prepare('SELECT * FROM calendar_events WHERE external_calendar_id = ?').get(key);
    assert.ok(row, name);
    assert.equal(row.end_datetime, null, name);
    db.prepare('DELETE FROM calendar_events WHERE id = ?').run(row.id);
  }
});

test('stored series with values that are no dates leave the calendar readable', () => {
  const base = { all_day: 0, tzid: null, recurrence_rule: 'FREQ=DAILY' };
  const rows = [
    { ...base, id: 1, start_datetime: '2026-01-01T10:00:00Z', end_datetime: '2026-99-99T99:99:99Z' },
    { ...base, id: 2, start_datetime: '2026-01-01', end_datetime: 'NaN-NaN-NaN', all_day: 1 },
    { ...base, id: 3, start_datetime: '2026-01-01T10:00:00Z', end_datetime: '2026-99-99T99:99:99Z', tzid: 'Europe/Berlin' },
    { ...base, id: 4, start_datetime: '2026-01-01T10:00', end_datetime: 'soon' },
    { ...base, id: 5, start_datetime: '2026-01-01T10:00:00Z', end_datetime: '+275760-09-13T00:00:00Z' },
  ];
  for (const row of rows) {
    for (const resumeAtWindow of [false, true]) {
      const got = expandRecurringEvents([row], '2026-03-01', '2026-03-02', null, /** @type {any} */ ({ resumeAtWindow }));
      assert.deepEqual(got.map((/** @type {any} */ e) => [e.start_datetime.slice(0, 10), e.end_datetime]), [['2026-03-01', null], ['2026-03-02', null]], `row ${row.id}`);
    }
  }
  // All day, up to the last day there is: a later occurrence has no end any more,
  // and the jump to the window does not reach past the calendar either.
  const endless = { ...base, id: 7, start_datetime: '2026-01-01', end_datetime: '+275760-09-13', all_day: 1 };
  for (const resumeAtWindow of [false, true]) {
    /** @type {any[]} */
    const got = expandRecurringEvents([endless], '2026-03-01', '2026-03-02', null, /** @type {any} */ ({ resumeAtWindow }));
    assert.equal(got.find((e) => e.start_datetime === '2026-03-01')?.end_datetime, null, `resumeAtWindow ${resumeAtWindow}`);
  }
  // Begun long ago, the length alone would carry the jump past the first day there is.
  /** @type {any[]} */
  const old = expandRecurringEvents([{ ...endless, start_datetime: '1760-01-01' }], '2026-03-01', '2026-03-02', null, /** @type {any} */ ({ resumeAtWindow: true }));
  assert.equal(old[0]?.start_datetime, '1760-01-01');
  // A step past the calendar ends the series instead of failing the read.
  for (const freq of ['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY']) {
    const far = { ...base, id: 6, start_datetime: '2026-03-01T10:00:00Z', end_datetime: null, recurrence_rule: `FREQ=${freq};INTERVAL=99999999999` };
    assert.equal(expandRecurringEvents([far], '2026-03-01', '2026-03-31').length, 1, freq);
  }
});

test('a readable end keeps its length in every stored form', () => {
  const base = { id: 1, all_day: 0, tzid: null, recurrence_rule: 'FREQ=DAILY' };
  const second = (/** @type {any} */ row) => {
    /** @type {any[]} */
    const got = expandRecurringEvents([{ ...base, ...row }], '2026-01-02', '2026-01-02');
    return got.find((e) => e.start_datetime.startsWith('2026-01-02')).end_datetime;
  };
  assert.equal(second({ start_datetime: '2026-01-01T10:00:00Z', end_datetime: '2026-01-01T11:30:00Z' }), '2026-01-02T11:30:00Z');
  assert.equal(second({ start_datetime: '2026-01-01T10:00', end_datetime: '2026-01-01T11:30' }), '2026-01-02T11:30');
  assert.equal(second({ start_datetime: '2026-01-01', end_datetime: '2026-01-03', all_day: 1 }), '2026-01-04');
  assert.equal(second({ start_datetime: '2026-01-01T10:00:00Z', end_datetime: null }), null);
});

test.after(() => server.close());

test('importToLocal: more entries than one run takes are refused before anything is stored', async () => {
  const count = () => db.prepare('SELECT COUNT(*) AS n FROM calendar_events').get().n;
  const before = count();
  const ics = Array.from({ length: 25_001 }, (_, i) => `BEGIN:VEVENT\nUID:many-${i}\nDTSTART;VALUE=DATE:20260301\nEND:VEVENT\n`).join('');
  await assert.rejects(importToLocal(db, uid, /** @type {any} */ ({ ics })), { code: 'calendar_ics_too_many_events', message: /more than 25000 entries/ });
  assert.equal(count(), before);
});

test('#4098: marker and countdown do not cut an event off from its feed, any other change still does', async (t) => {
  const { shiftDateKey, todayKey } = await import('../server/utils/timezone.js');
  const day = shiftDateKey(todayKey(db), 7).replaceAll('-', '');
  let title = 'Choir';
  const feed = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/calendar' });
    res.end(['BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VEVENT', 'UID:choir@x', `SUMMARY:${title}`, 'DESCRIPTION:one\\ntwo ', 'LOCATION:Hall 1',
      `DTSTART:${day}T100000Z`, `DTEND:${day}T113000Z`, 'END:VEVENT', 'END:VCALENDAR', ''].join('\r\n'));
  });
  await new Promise((r) => feed.listen(0, '127.0.0.1', () => r(undefined)));
  const allowed = process.env.ICS_SUBSCRIPTION_ALLOW_PRIVATE_NETWORK;
  process.env.ICS_SUBSCRIPTION_ALLOW_PRIVATE_NETWORK = 'true';
  t.after(() => {
    feed.close();
    if (allowed === undefined) delete process.env.ICS_SUBSCRIPTION_ALLOW_PRIVATE_NETWORK;
    else process.env.ICS_SUBSCRIPTION_ALLOW_PRIVATE_NETWORK = allowed;
  });
  const { port: feedPort } = /** @type {import('node:net').AddressInfo} */ (feed.address());
  const sub = Number(db.prepare("INSERT INTO ics_subscriptions (name, url, color, shared, created_by) VALUES ('choir', ?, '#34C759', 1, ?)").run(`http://127.0.0.1:${feedPort}/c.ics`, uid).lastInsertRowid);
  const row = () => /** @type {any} */ (db.prepare('SELECT * FROM calendar_events WHERE subscription_id = ?').get(sub));
  await sync(sub);
  const { id, start_datetime: start, end_datetime: end } = row();
  // What the form sends when nobody touched the times (#1958), with the text of a <textarea>.
  const form = () => ({ title: row().title, description: 'one\ntwo', all_day: false, location: 'Hall 1', color: null, icon: 'calendar', assigned_to: [], visibility: 'all', countdown: false, is_marker: false, recurrence_rule: null });
  const save = async (/** @type {object} */ body) => assert.equal((await request('PUT', `/api/v1/calendar/${id}`, body)).status, 200);

  for (const [name, body, flags] of /** @type {const} */ ([
    ['the form', () => ({ ...form(), is_marker: true, countdown: true }), [1, 1]],
    ['an API client', () => ({ is_marker: true }), [1, 1]],
    ['the form with the times it shows', () => ({ ...form(), start_datetime: start, end_datetime: end, is_marker: true }), [1, 0]],
  ])) {
    await save(body());
    assert.equal(row().user_modified, 0, name);
    title = `Choir ${name}`;
    await sync(sub);
    assert.deepEqual([row().title, row().is_marker, row().countdown], [title, ...flags], `${name}: the feed still arrives, the marker stays`);
  }

  // Who comes first is kept without an edit: the primary assignee (API contract, `assigned_to`).
  db.prepare('DELETE FROM event_assignments WHERE event_id = ?').run(id);
  for (const user of [uid, otherUid]) db.prepare('INSERT INTO event_assignments (event_id, user_id) VALUES (?, ?)').run(id, user);
  await save({ assigned_to: [otherUid, uid] });
  assert.deepEqual([row().assigned_to, row().user_modified], [otherUid, 0]);

  // Each of these is an edit: the row belongs to Yuvomi from then on.
  for (const body of [{ title: 'Mine' }, { description: 'three' }, { location: 'Hall 2' }, { start_datetime: start.replace('T10', 'T09') }, { end_datetime: end.replace('T11', 'T12') }, { all_day: true },
    { color: '#FF3B30' }, { icon: 'star' }, { visibility: 'private' }, { assigned_to: [otherUid] }]) {
    db.prepare('UPDATE calendar_events SET user_modified = 0 WHERE id = ?').run(id);
    await save({ ...body, is_marker: true });
    assert.equal(row().user_modified, 1, JSON.stringify(body));
  }
});
