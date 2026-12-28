/**
 * Test: Umzug zwischen zwei Kalendern nimmt die Standard-Zuweisung mit (#1270)
 *
 * Zweck: Wer einen Termin im fremden Kalender von A nach B verschiebt, schickt
 *        ihn mit UNVERAENDERTER Identitaet zurueck - CalDAV/Apple ueber die
 *        iCal-UID, Google ueber die Event-ID. Der Inbound haengt die Zeile per
 *        UPDATE um, `calendar_ref_id` wandert also mit (die Detailansicht zeigt
 *        danach den richtigen Kalender). Die Zuweisung blieb bei der
 *        Standard-Person von A - und mit ihr die Anzeigefarbe, die einem Termin
 *        ohne eigene Farbe von der PRIMAEREN zugewiesenen Person kommt (#891).
 *
 * Laufweg: der ECHTE Inbound je Anbieter, nicht der Helfer allein -
 *          caldav-sync.js `sync({ createClient })`, apple-calendar.js
 *          `sync({ makeClient })`, google-calendar.js `__test.upsertGoogleEvents`.
 *          Geprueft wird der Stand in der Datenbank, also was die Leseabfrage
 *          der Kalenderansicht daraus macht.
 *
 * Volles Schema aus server/db.js: `setEventAssignments()` fasst
 * `event_assignments`, `reminders` und die Dokumentrechte eines Anhangs an - ein
 * schlankes Testschema haette den halben Schreibweg verschwiegen.
 *
 * Seit #2202 auch: die Ausnahme einer Serie erbt beim ersten Import deren
 * Zuweisung (Block am Ende der Datei).
 *
 * Ausfuehren: npm run test:sync-calendar-move-assignment
 */

process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret';
process.env.DB_PATH = ':memory:';
process.env.APPLE_CALDAV_URL = 'https://caldav.icloud.example/';
process.env.APPLE_USERNAME = 'apple-user';
process.env.APPLE_APP_SPECIFIC_PASSWORD = 'apple-pass';

import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createCalendarApp } from './calendar-app.js';

// Nach dem Setzen von DB_PATH: server/db.js verbindet BEIM IMPORT.
const db = (await import('../server/db.js')).get();
const { sync: caldavSync } = await import('../server/services/caldav-sync.js');
const { sync: appleSync } = await import('../server/services/apple-calendar.js');
const { __test: google } = await import('../server/services/google-calendar.js');
const { reassignDefaultOnCalendarMove } = await import('../server/services/sync-assignment.js');
// Nur fuer die Ausgangslage (Anna hat eine geerbte Erinnerung), nicht als Pruefling.
const { fanOutEventReminders } = await import('../server/services/event-reminder-fanout.js');
// Die UID, unter der ein Termin hochgeht, kommt aus EINER Quelle (own-uid.js)
// und traegt die Kennung der Installation; hier nachgebaut waere sie eine Kopie.
const { eventUidFor } = await import('../server/services/calendar-outbound.js');
const { withoutSwitchedOffModules } = await import('../server/services/reminder-origins.js');
const { getEventsOverlappingDays, getUpcomingEvents } = await import('../server/services/calendar-event-reader.js');

const CAL_A = 'https://dav.example/cal-a/';
const CAL_B = 'https://dav.example/cal-b/';
const GCAL_A = 'a@group.calendar.google.com';
const GCAL_B = 'b@group.calendar.google.com';
const UID = 'move-me@example.org';

/** @type {number} */
let OWNER;
/** @type {number} */
let ANNA;
/** @type {number} */
let BEN;
/** @type {number} */
let CHRIS;

function addUser(username, color) {
  return Number(db.prepare(`
    INSERT INTO users (username, display_name, password_hash, role, avatar_color)
    VALUES (?, ?, 'x', 'member', ?) RETURNING id
  `).get(username, username, color).id);
}

/** Der Kalender, wie ihn die Admin-Seite anlegt: mit Standard-Person (#459). */
function externalCalendar(source, externalId, name, defaultAssignee) {
  const id = Number(db.prepare(`
    INSERT INTO external_calendars (source, external_id, name, color)
    VALUES (?, ?, ?, '#4A90E2') RETURNING id
  `).get(source, externalId, name).id);
  // Die Standard-Personen stehen seit #1897 in der Join-Tabelle (Migration 265).
  if (defaultAssignee != null) {
    db.prepare('INSERT INTO external_calendar_assignees (calendar_id, user_id) VALUES (?, ?)').run(id, defaultAssignee);
  }
  return id;
}

function assignmentsOf(eventId) {
  return db.prepare('SELECT user_id FROM event_assignments WHERE event_id = ? ORDER BY user_id')
    .all(eventId).map((r) => Number(r.user_id));
}

function eventRow() {
  return db.prepare(
    'SELECT id, assigned_to, calendar_ref_id FROM calendar_events WHERE external_calendar_id = ?'
  ).get(UID);
}

function resetTables() {
  for (const t of ['reminders', 'event_assignments', 'calendar_event_exceptions',
    'calendar_events', 'external_calendars', 'caldav_calendar_selection',
    'caldav_accounts', 'google_calendar_selection', 'calendar_pending_deletions', 'users']) {
    db.prepare(`DELETE FROM ${t}`).run();
  }
  OWNER = addUser('owner', '#000000');
  ANNA = addUser('anna', '#FF0000');
  BEN = addUser('ben', '#00FF00');
  CHRIS = addUser('chris', '#0000FF');
}

const VEVENT = (uid) => [
  'BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VEVENT',
  `UID:${uid}`, 'SUMMARY:Zahnarzt',
  'DTSTART:20260401T090000Z', 'DTEND:20260401T100000Z',
  'END:VEVENT', 'END:VCALENDAR',
].join('\r\n');

/**
 * CalDAV-Client, der GENAU EINEN Kalender mit dem Termin liefert. `null` als
 * Kalender heisst: kein Kalender liefert etwas - so laeuft der Outbound-Push
 * ohne einen Inbound-Fund davor.
 */
const caldavClient = (calendarUrl, uid = UID) => async () => ({
  fetchCalendars: async () => [
    { url: CAL_A, displayName: 'Kalender A', components: ['VEVENT'] },
    { url: CAL_B, displayName: 'Kalender B', components: ['VEVENT'] },
  ],
  fetchCalendarObjects: async ({ calendar }) =>
    (calendar.url === calendarUrl ? [{ data: VEVENT(uid), url: `${calendarUrl}${uid}.ics` }] : []),
  createCalendarObject: async () => ({}),
});

const appleClient = (calendarUrl, uid = UID) => async () => ({
  fetchCalendars: async () => [
    { url: CAL_A, displayName: 'Kalender A', calendarColor: '#FF0000' },
    { url: CAL_B, displayName: 'Kalender B', calendarColor: '#00FF00' },
  ],
  fetchCalendarObjects: async ({ calendar }) =>
    (calendar.url === calendarUrl ? [{ data: VEVENT(uid), url: `${calendarUrl}${uid}.ics` }] : []),
  createCalendarObject: async () => ({}),
});

function seedCaldavAccount() {
  db.prepare(`INSERT INTO caldav_accounts (name, caldav_url, username, password)
    VALUES ('OX', 'https://dav.example/', 'u', 'p')`).run();
  const accountId = Number(db.prepare('SELECT id FROM caldav_accounts').get().id);
  for (const [url, name] of [[CAL_A, 'Kalender A'], [CAL_B, 'Kalender B']]) {
    db.prepare(`INSERT INTO caldav_calendar_selection
      (account_id, calendar_url, calendar_name, calendar_color, enabled)
      VALUES (?, ?, ?, '#4A90E2', 1)`).run(accountId, url, name);
  }
}

const gItem = (id) => ({
  id,
  status: 'confirmed',
  summary: 'Zahnarzt',
  start: { dateTime: '2026-04-01T09:00:00Z' },
  end: { dateTime: '2026-04-01T10:00:00Z' },
});

describe('#1270 - der Umzug nimmt die unangetastete Standard-Zuweisung mit', () => {
  beforeEach(resetTables);

  it('CalDAV: A -> B stellt die Zuweisung auf die Standard-Person von B um', async () => {
    externalCalendar('caldav', CAL_A, 'Kalender A', ANNA);
    externalCalendar('caldav', CAL_B, 'Kalender B', BEN);
    seedCaldavAccount();

    await caldavSync({ createClient: caldavClient(CAL_A) });
    const imported = eventRow();
    assert.ok(imported, 'Der Termin wurde aus Kalender A importiert');
    assert.equal(Number(imported.assigned_to), ANNA, 'Import: Standard-Person von A');
    assert.deepEqual(assignmentsOf(imported.id), [ANNA]);

    // Derselbe Termin, gleiche UID, jetzt in Kalender B.
    await caldavSync({ createClient: caldavClient(CAL_B) });
    const moved = eventRow();
    assert.equal(Number(moved.id), Number(imported.id), 'dieselbe Zeile, kein Neuimport');
    const calB = db.prepare('SELECT id FROM external_calendars WHERE external_id = ?').get(CAL_B);
    assert.equal(Number(moved.calendar_ref_id), Number(calB.id), 'der Kalender ist B');
    assert.equal(Number(moved.assigned_to), BEN, 'die primaere Zuweisung ist die Person von B');
    assert.deepEqual(assignmentsOf(moved.id), [BEN], 'und sie ist die einzige');
  });

  it('CalDAV: eine von Hand gesetzte Zuweisung bleibt beim Umzug stehen', async () => {
    externalCalendar('caldav', CAL_A, 'Kalender A', ANNA);
    externalCalendar('caldav', CAL_B, 'Kalender B', BEN);
    seedCaldavAccount();

    await caldavSync({ createClient: caldavClient(CAL_A) });
    const imported = eventRow();
    // Von Hand auf Chris umgestellt - so, wie die Route es schreibt.
    db.prepare('UPDATE calendar_events SET assigned_to = ? WHERE id = ?').run(CHRIS, imported.id);
    db.prepare('DELETE FROM event_assignments WHERE event_id = ?').run(imported.id);
    db.prepare('INSERT INTO event_assignments (event_id, user_id) VALUES (?, ?)').run(imported.id, CHRIS);

    await caldavSync({ createClient: caldavClient(CAL_B) });
    const moved = eventRow();
    assert.equal(Number(moved.assigned_to), CHRIS, 'die Handarbeit bleibt');
    assert.deepEqual(assignmentsOf(moved.id), [CHRIS]);
  });

  it('CalDAV: zwei Zugewiesene sind keine Standard-Zuweisung und bleiben stehen', async () => {
    externalCalendar('caldav', CAL_A, 'Kalender A', ANNA);
    externalCalendar('caldav', CAL_B, 'Kalender B', BEN);
    seedCaldavAccount();

    await caldavSync({ createClient: caldavClient(CAL_A) });
    const imported = eventRow();
    db.prepare('INSERT INTO event_assignments (event_id, user_id) VALUES (?, ?)').run(imported.id, CHRIS);

    await caldavSync({ createClient: caldavClient(CAL_B) });
    assert.deepEqual(assignmentsOf(imported.id), [ANNA, CHRIS].sort((a, b) => a - b));
    assert.equal(Number(eventRow().assigned_to), ANNA);
  });

  it('CalDAV: ein Kalender ohne Standard-Person nimmt keine Zuweisung weg', async () => {
    externalCalendar('caldav', CAL_A, 'Kalender A', ANNA);
    externalCalendar('caldav', CAL_B, 'Kalender B', null);
    seedCaldavAccount();

    await caldavSync({ createClient: caldavClient(CAL_A) });
    const imported = eventRow();
    await caldavSync({ createClient: caldavClient(CAL_B) });
    assert.deepEqual(assignmentsOf(imported.id), [ANNA], 'die Zuweisung bleibt');
    assert.equal(Number(eventRow().assigned_to), ANNA);
  });

  it('CalDAV: eine entfernte Zuweisung kehrt beim Umzug nicht zurueck', async () => {
    externalCalendar('caldav', CAL_A, 'Kalender A', ANNA);
    externalCalendar('caldav', CAL_B, 'Kalender B', BEN);
    seedCaldavAccount();

    await caldavSync({ createClient: caldavClient(CAL_A) });
    const imported = eventRow();
    db.prepare('DELETE FROM event_assignments WHERE event_id = ?').run(imported.id);
    db.prepare('UPDATE calendar_events SET assigned_to = NULL WHERE id = ?').run(imported.id);

    await caldavSync({ createClient: caldavClient(CAL_B) });
    assert.deepEqual(assignmentsOf(imported.id), [], 'bleibt leer');
    assert.equal(eventRow().assigned_to, null);
  });

  it('Apple: A -> B stellt die Zuweisung um', async () => {
    externalCalendar('apple', CAL_A, 'Kalender A', ANNA);
    externalCalendar('apple', CAL_B, 'Kalender B', BEN);

    await appleSync({ makeClient: appleClient(CAL_A) });
    const imported = eventRow();
    assert.ok(imported, 'Der Termin wurde aus Kalender A importiert');
    assert.equal(Number(imported.assigned_to), ANNA);

    await appleSync({ makeClient: appleClient(CAL_B) });
    assert.equal(Number(eventRow().assigned_to), BEN);
    assert.deepEqual(assignmentsOf(imported.id), [BEN]);
  });

  it('Apple: eine von Hand gesetzte Zuweisung bleibt stehen', async () => {
    externalCalendar('apple', CAL_A, 'Kalender A', ANNA);
    externalCalendar('apple', CAL_B, 'Kalender B', BEN);

    await appleSync({ makeClient: appleClient(CAL_A) });
    const imported = eventRow();
    db.prepare('UPDATE calendar_events SET assigned_to = ? WHERE id = ?').run(CHRIS, imported.id);
    db.prepare('DELETE FROM event_assignments WHERE event_id = ?').run(imported.id);
    db.prepare('INSERT INTO event_assignments (event_id, user_id) VALUES (?, ?)').run(imported.id, CHRIS);

    await appleSync({ makeClient: appleClient(CAL_B) });
    assert.equal(Number(eventRow().assigned_to), CHRIS);
    assert.deepEqual(assignmentsOf(imported.id), [CHRIS]);
  });

  it('Google: A -> B stellt die Zuweisung um (gleiche Event-ID)', () => {
    const refA = externalCalendar('google', GCAL_A, 'Kalender A', ANNA);
    const refB = externalCalendar('google', GCAL_B, 'Kalender B', BEN);

    google.upsertGoogleEvents(db, [gItem('gev-1')], refA, '#4A90E2', {});
    const imported = db.prepare(
      'SELECT id, assigned_to, calendar_ref_id FROM calendar_events WHERE external_calendar_id = ?'
    ).get('gev-1');
    assert.ok(imported, 'Der Termin wurde aus Kalender A importiert');
    assert.equal(Number(imported.assigned_to), ANNA);

    // A meldet den Umzug als 'cancelled', B liefert ihn aktiv - dieselbe ID.
    //
    // UND ZWAR IN DIESER REIHENFOLGE: B zuerst. Googles Abarbeitung geht Kalender
    // fuer Kalender, und nur so bleibt die Zeile ueberhaupt bestehen - danach
    // zeigt ihr calendar_ref_id auf B, und As ID-plus-Kalender-DELETE trifft sie
    // nicht mehr (der Grund, aus dem es auf den meldenden Kalender eingegrenzt
    // ist). Kommt As Absage zuerst, faellt die Zeile und B legt sie neu an; dann
    // greift der INSERT-Zweig und die Zuweisung stimmt auch ohne diesen Fix.
    // Der gemeldete Fall ist der andere.
    google.upsertGoogleEvents(db, [gItem('gev-1')], refB, '#4A90E2', {});
    google.upsertGoogleEvents(db, [{ id: 'gev-1', status: 'cancelled' }], refA, '#4A90E2', {});
    const moved = db.prepare(
      'SELECT id, assigned_to, calendar_ref_id FROM calendar_events WHERE external_calendar_id = ?'
    ).get('gev-1');
    assert.equal(Number(moved.id), Number(imported.id), 'dieselbe Zeile');
    assert.equal(Number(moved.calendar_ref_id), refB);
    assert.equal(Number(moved.assigned_to), BEN);
    assert.deepEqual(assignmentsOf(moved.id), [BEN]);
  });

  it('Google: eine von Hand gesetzte Zuweisung bleibt stehen', () => {
    const refA = externalCalendar('google', GCAL_A, 'Kalender A', ANNA);
    const refB = externalCalendar('google', GCAL_B, 'Kalender B', BEN);

    google.upsertGoogleEvents(db, [gItem('gev-2')], refA, '#4A90E2', {});
    const imported = db.prepare('SELECT id FROM calendar_events WHERE external_calendar_id = ?').get('gev-2');
    db.prepare('UPDATE calendar_events SET assigned_to = ? WHERE id = ?').run(CHRIS, imported.id);
    db.prepare('DELETE FROM event_assignments WHERE event_id = ?').run(imported.id);
    db.prepare('INSERT INTO event_assignments (event_id, user_id) VALUES (?, ?)').run(imported.id, CHRIS);

    google.upsertGoogleEvents(db, [gItem('gev-2')], refB, '#4A90E2', {});
    assert.deepEqual(assignmentsOf(imported.id), [CHRIS]);
  });

  it('die Erinnerung folgt der Zuweisung, eine vergangene aber nicht als Meldung', async () => {
    externalCalendar('caldav', CAL_A, 'Kalender A', ANNA);
    externalCalendar('caldav', CAL_B, 'Kalender B', BEN);
    seedCaldavAccount();

    await caldavSync({ createClient: caldavClient(CAL_A) });
    const imported = eventRow();
    // Zwei Erinnerungen des Anlegers: eine vergangene, eine kuenftige.
    db.prepare(`INSERT INTO reminders (entity_type, entity_id, remind_at, created_by)
      VALUES ('event', ?, '2020-01-01T08:00:00Z', ?)`).run(imported.id, OWNER);
    db.prepare(`INSERT INTO reminders (entity_type, entity_id, remind_at, created_by)
      VALUES ('event', ?, '2099-01-01T08:00:00Z', ?)`).run(imported.id, OWNER);

    await caldavSync({ createClient: caldavClient(CAL_B) });
    assert.deepEqual(assignmentsOf(imported.id), [BEN]);

    const bens = db.prepare(`SELECT remind_at, dismissed FROM reminders
      WHERE entity_type = 'event' AND entity_id = ? AND created_by = ?
      ORDER BY remind_at`).all(imported.id, BEN);
    assert.equal(bens.length, 2, 'Ben erbt beide Erinnerungen des Anlegers');
    assert.equal(Number(bens[0].dismissed), 1, 'die vergangene gilt als verworfen');
    assert.equal(Number(bens[1].dismissed), 0, 'die kuenftige kommt wie gewohnt');

    const annas = db.prepare(`SELECT COUNT(*) AS n FROM reminders
      WHERE entity_type = 'event' AND entity_id = ? AND created_by = ?`).get(imported.id, ANNA);
    assert.equal(Number(annas.n), 0, 'Anna hat den Termin nicht mehr und keine Erinnerung daran');
  });
});

// Die Erinnerung im Fall oben erbt Anna nie (sie kam erst nach dem Import), ihr
// "keine Erinnerung" haelt also nur das Verteilen fest, nicht das Zurueckziehen.
describe('#921 - der Umzug zieht geerbte Erinnerungen zurueck', () => {
  beforeEach(resetTables);

  it('der Umzug zieht der alten Person ihre geerbten Erinnerungen zurueck, eigene bleiben', async () => {
    externalCalendar('caldav', CAL_A, 'Kalender A', ANNA);
    externalCalendar('caldav', CAL_B, 'Kalender B', BEN);
    seedCaldavAccount();

    await caldavSync({ createClient: caldavClient(CAL_A) });
    const imported = eventRow();
    assert.deepEqual(assignmentsOf(imported.id), [ANNA]);
    // Die Erinnerung des Anlegers, an Anna verteilt - so, wie der Termin-Editor
    // sie nach dem Speichern verteilt (#921). Dazu eine, die Anna sich selbst
    // gestellt hat (`assigned_from IS NULL`).
    db.prepare(`INSERT INTO reminders (entity_type, entity_id, remind_at, created_by)
      VALUES ('event', ?, '2099-01-01T08:00:00Z', ?)`).run(imported.id, OWNER);
    assert.equal(fanOutEventReminders(db, imported.id, OWNER), 1, 'Anna erbt die Erinnerung');
    db.prepare(`INSERT INTO reminders (entity_type, entity_id, remind_at, created_by)
      VALUES ('event', ?, '2099-01-02T08:00:00Z', ?)`).run(imported.id, ANNA);
    const annasReminders = () => db.prepare(`SELECT remind_at, assigned_from FROM reminders
      WHERE entity_type = 'event' AND entity_id = ? AND created_by = ?
      ORDER BY remind_at`).all(imported.id, ANNA);
    assert.deepEqual(annasReminders(), [
      { remind_at: '2099-01-01T08:00:00Z', assigned_from: OWNER },
      { remind_at: '2099-01-02T08:00:00Z', assigned_from: null },
    ], 'vor dem Umzug: eine geerbte, eine eigene');

    // ECHTER Inbound: derselbe Termin liegt jetzt in Kalender B.
    await caldavSync({ createClient: caldavClient(CAL_B) });
    assert.deepEqual(assignmentsOf(imported.id), [BEN]);
    assert.deepEqual(annasReminders(), [
      { remind_at: '2099-01-02T08:00:00Z', assigned_from: null },
    ], 'die geerbte ist weg, die selbst gestellte bleibt');
  });
});

describe('#1270 - der Helfer selbst', () => {
  beforeEach(resetTables);

  /** Ein importierter Termin in `refId`, zugewiesen an `userIds`. */
  function seedEvent(refId, userIds, primary = userIds[0] ?? null) {
    const id = Number(db.prepare(`
      INSERT INTO calendar_events
        (title, start_datetime, end_datetime, external_calendar_id, external_source,
         calendar_ref_id, created_by, assigned_to)
      VALUES ('X', '2026-04-01T09:00', '2026-04-01T10:00', ?, 'caldav', ?, ?, ?)
      RETURNING id
    `).get(UID, refId, OWNER, primary).id);
    for (const uid of userIds) {
      db.prepare('INSERT INTO event_assignments (event_id, user_id) VALUES (?, ?)').run(id, uid);
    }
    return id;
  }

  it('eine Altzeile ohne calendar_ref_id bleibt unangetastet', () => {
    const refB = externalCalendar('caldav', CAL_B, 'B', BEN);
    const id = seedEvent(null, [ANNA]);
    assert.equal(
      reassignDefaultOnCalendarMove(db, id, {
        fromCalRefId: null, toCalRefId: refB, toDefaultUserIds: BEN,
      }),
      false,
    );
    assert.deepEqual(assignmentsOf(id), [ANNA]);
  });

  it('derselbe Kalender ist kein Umzug', () => {
    const refA = externalCalendar('caldav', CAL_A, 'A', ANNA);
    const id = seedEvent(refA, [ANNA]);
    assert.equal(
      reassignDefaultOnCalendarMove(db, id, {
        fromCalRefId: refA, toCalRefId: refA, toDefaultUserIds: ANNA,
      }),
      false,
    );
  });

  it('ein alter Kalender ohne Standard-Person laesst die Zuweisung stehen', () => {
    const refA = externalCalendar('caldav', CAL_A, 'A', null);
    const refB = externalCalendar('caldav', CAL_B, 'B', BEN);
    const id = seedEvent(refA, [ANNA]);
    assert.equal(
      reassignDefaultOnCalendarMove(db, id, {
        fromCalRefId: refA, toCalRefId: refB, toDefaultUserIds: BEN,
      }),
      false,
    );
    assert.deepEqual(assignmentsOf(id), [ANNA]);
  });

  it('eine verwaiste Standard-Person des neuen Kalenders wird still uebergangen', () => {
    const refA = externalCalendar('caldav', CAL_A, 'A', ANNA);
    const refB = externalCalendar('caldav', CAL_B, 'B', null);
    const id = seedEvent(refA, [ANNA]);
    assert.equal(
      reassignDefaultOnCalendarMove(db, id, {
        fromCalRefId: refA, toCalRefId: refB, toDefaultUserIds: 9999,
      }),
      false,
    );
    assert.deepEqual(assignmentsOf(id), [ANNA]);
  });

  it('beide Kalender mit derselben Standard-Person: nichts zu tun', () => {
    const refA = externalCalendar('caldav', CAL_A, 'A', ANNA);
    const refB = externalCalendar('caldav', CAL_B, 'B', ANNA);
    const id = seedEvent(refA, [ANNA]);
    assert.equal(
      reassignDefaultOnCalendarMove(db, id, {
        fromCalRefId: refA, toCalRefId: refB, toDefaultUserIds: ANNA,
      }),
      false,
    );
    assert.deepEqual(assignmentsOf(id), [ANNA]);
  });

  it('eine abweichende primaere Zuweisung schuetzt die Zeile', () => {
    const refA = externalCalendar('caldav', CAL_A, 'A', ANNA);
    const refB = externalCalendar('caldav', CAL_B, 'B', BEN);
    // event_assignments = {Anna}, aber assigned_to nennt Chris - kein
    // unangetasteter Import.
    const id = seedEvent(refA, [ANNA], CHRIS);
    assert.equal(
      reassignDefaultOnCalendarMove(db, id, {
        fromCalRefId: refA, toCalRefId: refB, toDefaultUserIds: BEN,
      }),
      false,
    );
    assert.deepEqual(assignmentsOf(id), [ANNA]);
  });

  it('eine leere primaere Spalte hindert den Umzug nicht', () => {
    const refA = externalCalendar('caldav', CAL_A, 'A', ANNA);
    const refB = externalCalendar('caldav', CAL_B, 'B', BEN);
    const id = seedEvent(refA, [ANNA], null);
    assert.equal(
      reassignDefaultOnCalendarMove(db, id, {
        fromCalRefId: refA, toCalRefId: refB, toDefaultUserIds: BEN,
      }),
      true,
    );
    assert.deepEqual(assignmentsOf(id), [BEN]);
    assert.equal(Number(db.prepare('SELECT assigned_to FROM calendar_events WHERE id = ?').get(id).assigned_to), BEN);
  });
});

// --------------------------------------------------------
// Der hinausgepushte Termin (Folgebefund zu #1270).
//
// Ein eigener Termin, den jemand von Hand der Person zuweist, die AUCH der
// Zielkalender vergibt, sieht nach dem Push wie ein unangetasteter Import aus:
// `calendar_ref_id` zeigt auf A, die Zuweisung nennt As Standard-Person. Die
// Schwester-Abfrage des Nachtragens (#1154) kennt diesen Fall und nimmt einen
// hinausgepushten Termin ausdruecklich aus; der Umzug tat es nicht und stellte
// die Handarbeit auf die Person von B um.
//
// Gefahren wird der ECHTE Weg: der Outbound-Push uebergibt die Zeile an den
// Sync (eigene UID, `calendar_ref_id`), der Inbound haengt sie danach um.
// --------------------------------------------------------

describe('#1270 - ein hinausgepushter Termin behaelt seine Zuweisung', () => {
  beforeEach(resetTables);

  const rowOf = (id) => db.prepare(
    `SELECT assigned_to, calendar_ref_id, external_source, external_calendar_id
     FROM calendar_events WHERE id = ?`
  ).get(id);
  const refOf = (externalId) => Number(
    db.prepare('SELECT id FROM external_calendars WHERE external_id = ?').get(externalId).id
  );

  it('CalDAV: der eigene Termin, von Hand zugewiesen und hinausgepusht, behaelt sie', async () => {
    externalCalendar('caldav', CAL_A, 'Kalender A', ANNA);
    externalCalendar('caldav', CAL_B, 'Kalender B', BEN);
    seedCaldavAccount();
    const accountId = Number(db.prepare('SELECT id FROM caldav_accounts').get().id);

    // Eigener Termin, von Hand an Anna - die Person, die auch Kalender A vergibt.
    const id = Number(db.prepare(`
      INSERT INTO calendar_events
        (title, start_datetime, end_datetime, created_by, assigned_to,
         target_caldav_account_id, target_caldav_calendar_url)
      VALUES ('Zahnarzt', '2026-04-01T09:00', '2026-04-01T10:00', ?, ?, ?, ?)
      RETURNING id
    `).get(OWNER, ANNA, accountId, CAL_A).id);
    db.prepare('INSERT INTO event_assignments (event_id, user_id) VALUES (?, ?)').run(id, ANNA);

    // ECHTER Outbound: kein Kalender liefert etwas, der Push laeuft.
    await caldavSync({ createClient: caldavClient(null) });
    const uid = eventUidFor(db, id);
    const pushed = rowOf(id);
    assert.equal(pushed.external_source, 'caldav', 'der Push hat die Zeile uebergeben');
    assert.equal(pushed.external_calendar_id, uid, 'und ihr die eigene UID gegeben');
    assert.equal(Number(pushed.calendar_ref_id), refOf(CAL_A), 'sie liegt in Kalender A');

    // ECHTER Inbound: derselbe Termin liegt jetzt in Kalender B.
    await caldavSync({ createClient: caldavClient(CAL_B, uid) });
    const moved = rowOf(id);
    assert.equal(Number(moved.calendar_ref_id), refOf(CAL_B), 'der Umzug kam an');
    assert.equal(Number(moved.assigned_to), ANNA, 'die Handarbeit bleibt');
    assert.deepEqual(assignmentsOf(id), [ANNA], 'und sie ist die einzige');
  });

  it('Apple: die eigene UID allein haelt die Zuweisung, ohne jedes Ziel', async () => {
    externalCalendar('apple', CAL_A, 'Kalender A', ANNA);
    externalCalendar('apple', CAL_B, 'Kalender B', BEN);

    // Der Apple-Legacy-Outbound laedt JEDEN lokalen Termin in den ersten
    // Kalender - ohne Zielspalte. Die UID ist die einzige Spur des Pushs.
    const id = Number(db.prepare(`
      INSERT INTO calendar_events
        (title, start_datetime, end_datetime, created_by, assigned_to)
      VALUES ('Zahnarzt', '2026-04-01T09:00', '2026-04-01T10:00', ?, ?)
      RETURNING id
    `).get(OWNER, ANNA).id);
    db.prepare('INSERT INTO event_assignments (event_id, user_id) VALUES (?, ?)').run(id, ANNA);

    // ECHTER Outbound: kein Kalender liefert etwas, der Push laeuft.
    await appleSync({ makeClient: appleClient(null) });
    const uid = eventUidFor(db, id);
    const pushed = rowOf(id);
    assert.equal(pushed.external_source, 'apple', 'der Push hat die Zeile uebergeben');
    assert.equal(pushed.external_calendar_id, uid, 'und ihr die eigene UID gegeben');
    assert.equal(Number(pushed.calendar_ref_id), refOf(CAL_A), 'sie liegt in Kalender A');
    const targets = db.prepare(`SELECT target_caldav_calendar_url AS c,
      target_google_calendar_id AS g FROM calendar_events WHERE id = ?`).get(id);
    assert.equal(targets.c, null, 'Apple setzt keine CalDAV-Zielspalte');
    assert.equal(targets.g, null, 'und keine Google-Zielspalte');

    // ECHTER Inbound: derselbe Termin liegt jetzt in Kalender B.
    await appleSync({ makeClient: appleClient(CAL_B, uid) });
    const moved = rowOf(id);
    assert.equal(Number(moved.calendar_ref_id), refOf(CAL_B), 'der Umzug kam an');
    assert.equal(Number(moved.assigned_to), ANNA, 'die Handarbeit bleibt');
    assert.deepEqual(assignmentsOf(id), [ANNA], 'und sie ist die einzige');
  });

  it('Google: der gewaehlte Zielkalender haelt die Zuweisung', () => {
    const refA = externalCalendar('google', GCAL_A, 'Kalender A', ANNA);
    const refB = externalCalendar('google', GCAL_B, 'Kalender B', BEN);

    // Der Stand, den der Google-Outbound nach dem Push schreibt
    // (google-calendar/outbound.js: external_source='google' + calendar_ref_id, das
    // gewaehlte Ziel bleibt stehen). Von Hand an Anna, die auch A vergibt.
    const id = Number(db.prepare(`
      INSERT INTO calendar_events
        (title, start_datetime, end_datetime, created_by, assigned_to,
         external_source, external_calendar_id, calendar_ref_id,
         target_google_calendar_id)
      VALUES ('Zahnarzt', '2026-04-01T09:00', '2026-04-01T10:00', ?, ?,
              'google', 'gev-push', ?, ?)
      RETURNING id
    `).get(OWNER, ANNA, refA, GCAL_A).id);
    db.prepare('INSERT INTO event_assignments (event_id, user_id) VALUES (?, ?)').run(id, ANNA);

    // ECHTER Inbound: dieselbe Event-ID, jetzt aus Kalender B.
    google.upsertGoogleEvents(db, [gItem('gev-push')], refB, '#4A90E2', {});
    const moved = rowOf(id);
    assert.equal(Number(moved.calendar_ref_id), refB, 'der Umzug kam an');
    assert.equal(Number(moved.assigned_to), ANNA, 'die Handarbeit bleibt');
    assert.deepEqual(assignmentsOf(id), [ANNA], 'und sie ist die einzige');
  });

  it('Google: ein Termin von vor Migration 47 bleibt aussen vor', () => {
    const refA = externalCalendar('google', GCAL_A, 'Kalender A', ANNA);
    const refB = externalCalendar('google', GCAL_B, 'Kalender B', BEN);

    // Vor Migration 47 lud der Google-Outbound JEDEN lokalen Termin in den einen
    // Google-Kalender, ohne Ziel, und die Migration hat target_google_calendar_id
    // nicht nachgetragen: ein solcher Push ist von einem Import nicht zu
    // unterscheiden. Dass hier nur Handarbeit stehen kann, sagt das Datum - die
    // Standard-Person je Kalender kam erst mit Migration 79, der Import konnte
    // die Zuweisung damals also nicht gesetzt haben.
    const id = Number(db.prepare(`
      INSERT INTO calendar_events
        (title, start_datetime, end_datetime, created_by, assigned_to,
         external_source, external_calendar_id, calendar_ref_id)
      VALUES ('Zahnarzt', '2026-04-01T09:00', '2026-04-01T10:00', ?, ?,
              'google', 'gev-legacy', ?)
      RETURNING id
    `).get(OWNER, ANNA, refA).id);
    db.prepare('INSERT INTO event_assignments (event_id, user_id) VALUES (?, ?)').run(id, ANNA);
    db.prepare(`UPDATE calendar_events SET created_at = '2020-01-01T00:00:00Z' WHERE id = ?`).run(id);
    const applied = db.prepare('SELECT applied_at FROM schema_migrations WHERE version = 47').get();
    assert.ok(applied, 'Migration 47 steht in schema_migrations');

    google.upsertGoogleEvents(db, [gItem('gev-legacy')], refB, '#4A90E2', {});
    const moved = rowOf(id);
    assert.equal(Number(moved.calendar_ref_id), refB, 'der Umzug kam an');
    assert.equal(Number(moved.assigned_to), ANNA, 'die Handarbeit bleibt');
    assert.deepEqual(assignmentsOf(id), [ANNA], 'und sie ist die einzige');
  });
});

describe('#1358 - der Umzug oeffnet kein Anhang-Dokument', () => {
  beforeEach(resetTables);

  function seedWithDocument(refId, visibility, eventVisibility = 'all') {
    const documentId = Number(db.prepare(`
      INSERT INTO family_documents (name, original_name, mime_type, file_size, content_data, visibility, created_by)
      VALUES ('anhang', 'anhang.txt', 'text/plain', 1, 'x', ?, ?) RETURNING id
    `).get(visibility, OWNER).id);
    const id = Number(db.prepare(`
      INSERT INTO calendar_events
        (title, start_datetime, end_datetime, external_calendar_id, external_source,
         calendar_ref_id, created_by, assigned_to, visibility, attachment_document_id)
      VALUES ('X', '2026-04-01T09:00', '2026-04-01T10:00', ?, 'caldav', ?, ?, ?, ?, ?)
      RETURNING id
    `).get(UID, refId, OWNER, ANNA, eventVisibility, documentId).id);
    db.prepare('INSERT INTO event_assignments (event_id, user_id) VALUES (?, ?)').run(id, ANNA);
    return { id, documentId };
  }
  const docState = (documentId) => ({
    visibility: db.prepare('SELECT visibility FROM family_documents WHERE id = ?').get(documentId).visibility,
    access: db.prepare('SELECT user_id FROM family_document_access WHERE document_id = ? ORDER BY user_id')
      .all(documentId).map((r) => Number(r.user_id)),
  });
  const move = (id, refA, refB) => reassignDefaultOnCalendarMove(db, id, {
    fromCalRefId: refA, toCalRefId: refB, toDefaultUserIds: BEN,
  });

  it('ein privates Dokument bleibt privat, auch an einem Termin fuer alle', () => {
    const refA = externalCalendar('caldav', CAL_A, 'A', ANNA);
    const refB = externalCalendar('caldav', CAL_B, 'B', BEN);
    for (const eventVisibility of ['all', 'assignees']) {
      const { id, documentId } = seedWithDocument(refA, 'private', eventVisibility);
      assert.equal(move(id, refA, refB), true);
      assert.deepEqual(assignmentsOf(id), [BEN]);
      assert.deepEqual(docState(documentId), { visibility: 'private', access: [] }, `Termin ${eventVisibility}`);
    }
  });

  it('an einem Termin fuer Zugewiesene bekommt ein eingeschraenktes Dokument die neue Person dazu, family wird es nie', () => {
    const refA = externalCalendar('caldav', CAL_A, 'A', ANNA);
    const refB = externalCalendar('caldav', CAL_B, 'B', BEN);
    const { id, documentId } = seedWithDocument(refA, 'restricted', 'assignees');
    db.prepare('INSERT INTO family_document_access (document_id, user_id) VALUES (?, ?)').run(documentId, CHRIS);
    assert.equal(move(id, refA, refB), true);
    assert.deepEqual(docState(documentId), { visibility: 'restricted', access: [BEN, CHRIS].sort((a, b) => a - b) },
      'Ben kommt dazu, die Freigabe an Chris bleibt, family wird es nicht');
  });

  it('an einem Termin fuer alle bleibt die Einschraenkung der Besitzerin, wie sie ist', () => {
    const refA = externalCalendar('caldav', CAL_A, 'A', ANNA);
    const refB = externalCalendar('caldav', CAL_B, 'B', BEN);
    const { id, documentId } = seedWithDocument(refA, 'restricted', 'all');
    db.prepare('INSERT INTO family_document_access (document_id, user_id) VALUES (?, ?)').run(documentId, CHRIS);
    assert.equal(move(id, refA, refB), true);
    assert.deepEqual(docState(documentId), { visibility: 'restricted', access: [CHRIS] },
      'der Sync fuegt niemanden hinzu - die Entscheidung der Besitzerin geht vor');
  });

  it('an einem privaten Termin bekommt die neue Person keinen Zugriff auf das Dokument', () => {
    const refA = externalCalendar('caldav', CAL_A, 'A', ANNA);
    const refB = externalCalendar('caldav', CAL_B, 'B', BEN);
    const { id, documentId } = seedWithDocument(refA, 'restricted', 'private');
    db.prepare('INSERT INTO family_document_access (document_id, user_id) VALUES (?, ?)').run(documentId, CHRIS);
    assert.equal(move(id, refA, refB), true);
    assert.deepEqual(docState(documentId), { visibility: 'restricted', access: [CHRIS] },
      'Ben kommt nicht dazu, und der Sync nimmt auch nichts weg: Chris behaelt die Freigabe der Besitzerin');
  });

  it('der Sync aendert Dokumentrechte sonst nie - ein family-Dokument an einem privaten Termin bleibt family', () => {
    const refA = externalCalendar('caldav', CAL_A, 'A', ANNA);
    const refB = externalCalendar('caldav', CAL_B, 'B', BEN);
    const { id, documentId } = seedWithDocument(refA, 'family', 'private');
    assert.equal(move(id, refA, refB), true);
    assert.deepEqual(docState(documentId), { visibility: 'family', access: [] });
  });
});

// ── #2202: ein geaendertes Einzelvorkommen erbt die Zuweisung seiner Serie ───────
//
// Wer in iOS ein Vorkommen einer Serie aendert ("Nur dieses Ereignis"), legt eine
// RECURRENCE-ID-Ausnahme unter derselben UID ab. Der Inbound fuehrt sie als eigene
// Zeile `<uid>::<Tag>` (normalizeRecurrenceOverrides), Google als eigenes Event
// mit `recurringEventId`. Diese Zeile bekam bisher nur die Standard-Person des
// Kalenders - die Zuweisung, die jemand in Yuvomi an der Serie gesetzt hatte,
// fehlte an genau dem Vorkommen, das gerade bearbeitet wurde.
//
// Regel: beim ERSTEN Import erbt die Ausnahme die Zuweisung des Masters; hat der
// Master keine, gilt wie bisher die Standard-Person. Was danach an der Ausnahme
// selbst zugewiesen wird, fasst kein weiterer Lauf an.

const SERIES_UID = 'weekly@example.org';
const OVERRIDE_ID = `${SERIES_UID}::2026-04-08`;

const seriesObject = (withOverride) => [
  'BEGIN:VCALENDAR', 'VERSION:2.0',
  'BEGIN:VEVENT', `UID:${SERIES_UID}`, 'SUMMARY:Schwimmen',
  'DTSTART:20260401T090000Z', 'DTEND:20260401T100000Z', 'RRULE:FREQ=WEEKLY',
  'END:VEVENT',
  ...(withOverride ? [
    'BEGIN:VEVENT', `UID:${SERIES_UID}`, 'SUMMARY:Schwimmen',
    'RECURRENCE-ID:20260408T090000Z',
    'DTSTART:20260408T090000Z', 'DTEND:20260408T100000Z',
    'LOCATION:Hallenbad\\nBadstrasse 1',
    'END:VEVENT',
  ] : []),
  'END:VCALENDAR',
].join('\r\n');

/** Ein Kalender A mit einem Serienobjekt; `state.withOverride` schaltet die Ausnahme zu. */
const seriesClient = (state) => async () => ({
  fetchCalendars: async () => [
    { url: CAL_A, displayName: 'Kalender A', components: ['VEVENT'], calendarColor: '#FF0000' },
  ],
  fetchCalendarObjects: async ({ calendar }) => (calendar.url === CAL_A
    ? [{ data: seriesObject(state.withOverride), url: `${CAL_A}weekly.ics` }]
    : []),
  createCalendarObject: async () => ({}),
});

function rowOf(externalId) {
  return db.prepare('SELECT id, assigned_to FROM calendar_events WHERE external_calendar_id = ?').get(externalId);
}

/** So, wie die Route eine Zuweisung von Hand schreibt: primaer + Liste. */
function assignByHand(eventId, users) {
  db.prepare('UPDATE calendar_events SET assigned_to = ? WHERE id = ?').run(users[0] ?? null, eventId);
  db.prepare('DELETE FROM event_assignments WHERE event_id = ?').run(eventId);
  for (const u of users) db.prepare('INSERT INTO event_assignments (event_id, user_id) VALUES (?, ?)').run(eventId, u);
}

const DAV_PROVIDERS = [
  { name: 'CalDAV', source: 'caldav', setup: seedCaldavAccount, run: (state) => caldavSync({ createClient: seriesClient(state) }) },
  { name: 'Apple', source: 'apple', setup: () => {}, run: (state) => appleSync({ makeClient: seriesClient(state) }) },
];

describe('#2202 - eine Ausnahme der Serie erbt beim ersten Import deren Zuweisung', () => {
  beforeEach(resetTables);

  for (const p of DAV_PROVIDERS) {
    it(`${p.name}: die Ausnahme uebernimmt die Zuweisung, die an der Serie von Hand steht`, async () => {
      externalCalendar(p.source, CAL_A, 'Kalender A', ANNA);
      p.setup();
      const state = { withOverride: false };

      await p.run(state);
      const master = rowOf(SERIES_UID);
      assert.ok(master, 'die Serie wurde importiert');
      assignByHand(master.id, [BEN, CHRIS]);

      state.withOverride = true;
      await p.run(state);
      const override = rowOf(OVERRIDE_ID);
      assert.ok(override, 'die Ausnahme ist eine eigene Zeile');
      assert.equal(Number(override.assigned_to), BEN, 'primaer wie an der Serie, nicht die Standard-Person');
      assert.deepEqual(assignmentsOf(override.id), [BEN, CHRIS].sort((a, b) => a - b));
      assert.deepEqual(assignmentsOf(master.id), [BEN, CHRIS].sort((a, b) => a - b), 'die Serie behaelt ihre');
    });

    it(`${p.name}: eine spaeter an der Ausnahme gesetzte Zuweisung bleibt bei weiteren Laeufen`, async () => {
      externalCalendar(p.source, CAL_A, 'Kalender A', ANNA);
      p.setup();
      const state = { withOverride: false };
      await p.run(state);
      assignByHand(rowOf(SERIES_UID).id, [BEN]);
      state.withOverride = true;
      await p.run(state);

      const override = rowOf(OVERRIDE_ID);
      assignByHand(override.id, [CHRIS]);
      await p.run(state);
      assert.equal(Number(rowOf(OVERRIDE_ID).assigned_to), CHRIS);
      assert.deepEqual(assignmentsOf(override.id), [CHRIS]);

      assignByHand(override.id, []);
      await p.run(state);
      assert.equal(rowOf(OVERRIDE_ID).assigned_to, null, 'eine entfernte Zuweisung kehrt nicht zurueck');
      assert.deepEqual(assignmentsOf(override.id), []);
    });

    it(`${p.name}: ohne Zuweisung an der Serie gilt die Standard-Person des Kalenders`, async () => {
      externalCalendar(p.source, CAL_A, 'Kalender A', ANNA);
      p.setup();
      const state = { withOverride: false };
      await p.run(state);
      assignByHand(rowOf(SERIES_UID).id, []);
      state.withOverride = true;
      await p.run(state);
      const override = rowOf(OVERRIDE_ID);
      assert.equal(Number(override.assigned_to), ANNA);
      assert.deepEqual(assignmentsOf(override.id), [ANNA]);
    });
  }

  const gMaster = {
    id: 'gseries', status: 'confirmed', summary: 'Schwimmen',
    start: { dateTime: '2026-04-01T09:00:00Z' }, end: { dateTime: '2026-04-01T10:00:00Z' },
    recurrence: ['RRULE:FREQ=WEEKLY'],
  };
  const gOverride = {
    id: 'gseries_20260408T090000Z', status: 'confirmed', summary: 'Schwimmen',
    recurringEventId: 'gseries', originalStartTime: { dateTime: '2026-04-08T09:00:00Z' },
    start: { dateTime: '2026-04-08T09:00:00Z' }, end: { dateTime: '2026-04-08T10:00:00Z' },
  };

  it('Google: die Ausnahme (recurringEventId) uebernimmt die Zuweisung der Serie', () => {
    const refA = externalCalendar('google', GCAL_A, 'Kalender A', ANNA);
    google.upsertGoogleEvents(db, [gMaster], refA, '#4A90E2', {});
    const master = rowOf('gseries');
    assert.ok(master);
    assignByHand(master.id, [BEN, CHRIS]);

    google.upsertGoogleEvents(db, [gOverride], refA, '#4A90E2', {});
    const override = rowOf(gOverride.id);
    assert.ok(override, 'die Ausnahme ist eine eigene Zeile');
    assert.equal(Number(override.assigned_to), BEN);
    assert.deepEqual(assignmentsOf(override.id), [BEN, CHRIS].sort((a, b) => a - b));

    assignByHand(override.id, [CHRIS]);
    google.upsertGoogleEvents(db, [gMaster, gOverride], refA, '#4A90E2', {});
    assert.deepEqual(assignmentsOf(override.id), [CHRIS], 'eine eigene Zuweisung bleibt');
  });

  it('Google: ohne Zuweisung an der Serie gilt die Standard-Person', () => {
    const refA = externalCalendar('google', GCAL_A, 'Kalender A', ANNA);
    google.upsertGoogleEvents(db, [gMaster], refA, '#4A90E2', {});
    assignByHand(rowOf('gseries').id, []);
    google.upsertGoogleEvents(db, [gOverride], refA, '#4A90E2', {});
    assert.deepEqual(assignmentsOf(rowOf(gOverride.id).id), [ANNA]);
  });
});

// ------------------------------------------------------------------------- Birthdays (#2233)
//
// The people a birthday names are mirrored onto its event. An exception made in
// the calendar app of a phone inherits the assignments of its series (#2202), but
// not these: being named gives no right to change the birthday or its event.
// In Yuvomi itself a birthday has no exceptions (classifyLocalSeries).

describe('#2233 - being named in a birthday gives no right to an exception the sync imports', () => {
  /** @type {any} */
  let server;
  /** @type {number} */
  let actor;
  /** @type {any} */
  let birthday;
  /** @type {string} */
  let uid;
  /** @type {number | null} the default person of the calendar */
  let fallback;

  before(async () => {
    const { default: birthdays } = await import('../server/routes/birthdays.js');
    const app = await createCalendarApp({
      mount: ['calendar'], after: [['/api/v1/birthdays', birthdays]],
      auth: (req, _res, next) => {
        req.authUserId = actor;
        req.authRole = 'member';
        req.session = { userId: actor, role: 'member' };
        next();
      },
    });
    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
  });
  after(() => server.close());

  /** @param {number} who @param {string} method @param {string} path @param {object} [body] */
  async function as(who, method, path, body) {
    actor = who;
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/v1${path}`, {
      method, headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body),
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  }

  beforeEach(async () => {
    db.prepare('DELETE FROM birthdays').run();
    db.prepare('DELETE FROM access_permissions').run();
    resetTables();
    fallback = null;
    for (const who of [ANNA, BEN]) {
      db.prepare(`INSERT INTO access_permissions (subject_type, subject_id, resource_type, resource_key, access) VALUES ('user', ?, 'capability', 'calendar_edit_others', 'none')`).run(String(who));
    }
    const created = await as(CHRIS, 'POST', '/birthdays', { name: 'Bea', birth_date: '2000-06-15', person_ids: [ANNA] });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    birthday = created.body.data;
  });

  const DAV = [
    'BEGIN:VCALENDAR', 'VERSION:2.0',
    'BEGIN:VEVENT', 'UID:@', 'SUMMARY:Bea', 'DTSTART;VALUE=DATE:20000615', 'RRULE:FREQ=YEARLY', 'END:VEVENT',
    'BEGIN:VEVENT', 'UID:@', 'SUMMARY:Bea, Feier', 'RECURRENCE-ID;VALUE=DATE:20270615', 'DTSTART;VALUE=DATE:20270616', 'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');
  const davClient = async () => ({
    fetchCalendars: async () => [{ url: CAL_A, displayName: 'Kalender A', components: ['VEVENT'] }],
    fetchCalendarObjects: async () => [{ data: DAV.replaceAll('@', uid), url: `${CAL_A}bea.ics` }],
    createCalendarObject: async () => ({}),
    updateCalendarObject: async () => ({}),
  });
  const googleException = () => google.upsertGoogleEvents(db, [{
    id: `${uid}_20270615`, status: 'confirmed', summary: 'Bea, Feier', recurringEventId: uid,
    originalStartTime: { date: '2027-06-15' }, start: { date: '2027-06-16' }, end: { date: '2027-06-17' },
  }], externalCalendar('google', GCAL_A, 'Kalender A', fallback), '#4A90E2', {});

  /** The event of the birthday as after its upload, then the exception from the provider. */
  const WAYS = [
    ['CalDAV', 'caldav', '::2027-06-15', async () => { seedCaldavAccount(); db.prepare('UPDATE calendar_events SET caldav_account_id = (SELECT id FROM caldav_accounts)').run(); await caldavSync({ createClient: davClient }); }],
    ['Apple', 'apple', '::2027-06-15', () => appleSync({ makeClient: davClient })],
    ['Google', 'google', '_20270615', async () => googleException()],
  ];

  for (const [label, source, suffix, run] of /** @type {[string, string, string, () => Promise<any>][]} */ (WAYS)) {
    const imported = async () => {
      uid = source === 'google' ? 'gbirthday' : eventUidFor(db, birthday.calendar_event_id);
      db.prepare('UPDATE calendar_events SET external_source = ?, external_calendar_id = ?, external_object_url = ?, seen_on_server = 1 WHERE id = ?')
        .run(source, uid, source === 'google' ? null : `${CAL_A}bea.ics`, birthday.calendar_event_id);
      if (source !== 'google') externalCalendar(source, CAL_A, 'Kalender A', fallback);
      await run();
      const row = rowOf(uid + suffix);
      assert.ok(row, 'the exception is a row of its own');
      return Number(row.id);
    };
    /** @param {number} who @param {number} id */
    const change = async (who, id) => (await as(who, 'PUT', `/calendar/${id}`, { title: 'Mine' })).status;

    const people = (/** @type {number[]} */ ids) => as(CHRIS, 'PUT', `/birthdays/${birthday.id}`, { person_ids: ids });

    it(`${label}: named, the exception cannot be changed or deleted, nor once the name or the birthday is gone`, async () => {
      const id = await imported();
      assert.deepEqual(assignmentsOf(birthday.calendar_event_id), [ANNA]);
      assert.deepEqual(assignmentsOf(id), [], 'a name is no assignment');
      assert.equal(await change(ANNA, id), 403);
      assert.equal((await as(ANNA, 'DELETE', `/calendar/${id}`)).status, 403);
      assert.equal((await people([])).status, 200);
      assert.equal(await change(ANNA, id), 403, 'taken off the birthday');
      assert.equal((await as(CHRIS, 'DELETE', `/birthdays/${birthday.id}`)).status, 204);
      assert.ok(rowOf(uid + suffix), 'the row stays until the next sync');
      assert.equal(await change(ANNA, id), 403, 'the birthday is gone');
    });

    it(`${label}: the exception tells the person filter whom the birthday names (#4030)`, async () => {
      const id = await imported();
      const listed = async () => (await as(BEN, 'GET', '/calendar?from=2027-06-01&to=2027-06-30')).body.data;
      const row = (await listed()).find((/** @type {any} */ e) => e.id === id);
      assert.deepEqual([row.assigned_users, row.birthday_person_ids], [[], [ANNA]]);
      assert.ok((await listed()).every((/** @type {any} */ e) => e.id === id || !('birthday_person_ids' in e)), 'only an exception carries it');
      const byPerson = async (/** @type {number} */ who) => (await as(BEN, 'GET', `/calendar?from=2027-06-01&to=2027-06-30&assigned_to=${who}`)).body.data.map((/** @type {any} */ e) => e.id);
      assert.deepEqual([await byPerson(ANNA), await byPerson(BEN)], [[id], []]);
      const next = (/** @type {number} */ who) => getUpcomingEvents(db, /** @type {any} */ ({ userId: who, now: new Date('2027-06-10T10:00:00Z'), assignedTo: who })).map((/** @type {any} */ e) => e.id);
      assert.deepEqual([next(ANNA), next(BEN)], [[id], []], 'the event tile and the family card');
      assert.deepEqual((await as(BEN, 'GET', `/calendar/${id}`)).body.data.birthday_person_ids, [ANNA], 'also alone');
      const days = (/** @type {number} */ who) => getEventsOverlappingDays(db, /** @type {any} */ ({ userId: who, fromKey: '2027-06-14', days: 7, assignedTo: who })).map((/** @type {any} */ e) => e.id);
      assert.deepEqual([days(ANNA), days(BEN)], [[id], []], '"only mine" of the overview');
      assert.equal((await people([])).status, 200);
      assert.deepEqual((await listed()).find((/** @type {any} */ e) => e.id === id).birthday_person_ids, []);
    });

    it(`${label}: with birthdays switched off the exception is gone like its series (#4030)`, async () => {
      const id = await imported();
      const ids = async () => (await as(BEN, 'GET', '/calendar?from=2027-06-01&to=2027-06-30')).body.data.map((/** @type {any} */ e) => e.id);
      assert.deepEqual(await ids(), [id]);
      db.prepare("INSERT OR REPLACE INTO sync_config (key, value) VALUES ('disabled_modules', '[\"birthdays\"]')").run();
      const reminder = [{ entity_type: 'event', entity_id: id }];
      try {
        assert.deepEqual(await ids(), []);
        assert.deepEqual(withoutSwitchedOffModules(db, reminder), [], 'and so are its reminders');
      } finally { db.prepare("DELETE FROM sync_config WHERE key = 'disabled_modules'").run(); }
    });

    it(`${label}: a creator who names themself keeps the right to the exception (#4030)`, async () => {
      const made = await as(BEN, 'POST', '/birthdays', { name: 'Eva', birth_date: '2000-06-15', person_ids: [BEN, ANNA] });
      birthday = made.body.data;
      const id = await imported();
      assert.deepEqual(assignmentsOf(id), [BEN]);
      assert.equal(await change(BEN, id), 200);
      assert.equal(await change(ANNA, id), 403);
    });

    it(`${label}: an assignment to the exception itself gives the right and outlives the names`, async () => {
      const id = await imported();
      db.prepare('INSERT INTO event_assignments (event_id, user_id) VALUES (?, ?)').run(id, BEN);
      assert.equal(await change(BEN, id), 200);
      assert.equal((await people([OWNER])).status, 200);
      assert.deepEqual(assignmentsOf(id), [BEN]);
    });

    it(`${label}: the person whose birthday it is stays on the exception, the named one does not`, async () => {
      assert.equal((await people([ANNA, BEN])).status, 200);
      db.prepare('UPDATE birthdays SET family_user_id = ? WHERE id = ?').run(BEN, birthday.id);
      const id = await imported();
      assert.deepEqual(assignmentsOf(id), [BEN]);
      assert.equal(await change(BEN, id), 200);
      assert.equal(await change(ANNA, id), 403);
    });

    it(`${label}: an edit that made the named person the primary one changes nothing, a real assignee is copied`, async () => {
      assert.equal((await as(CHRIS, 'PUT', `/calendar/${birthday.calendar_event_id}`, { icon: 'cake' })).status, 200);
      const primary = () => db.prepare('SELECT assigned_to FROM calendar_events WHERE id = ?').get(birthday.calendar_event_id).assigned_to;
      assert.equal(Number(primary()), ANNA);
      db.prepare('INSERT INTO event_assignments (event_id, user_id) VALUES (?, ?)').run(birthday.calendar_event_id, OWNER);
      const id = await imported();
      assert.deepEqual(assignmentsOf(id), [OWNER]);
      assert.equal(Number(rowOf(uid + suffix).assigned_to), OWNER);
      assert.equal(await change(ANNA, id), 403);
    });

    if (source === 'apple') {
      it('Apple: taking the series out of iCloud hands its exceptions no names either', async () => {
        const id = await imported();
        const narrowed = await as(CHRIS, 'PUT', `/calendar/${birthday.calendar_event_id}`, { visibility: 'assignees', remove_from_icloud: true });
        assert.equal(narrowed.status, 200, JSON.stringify(narrowed.body));
        assert.equal(db.prepare('SELECT visibility FROM calendar_events WHERE id = ?').get(id).visibility, 'assignees', 'it follows the series');
        assert.deepEqual(assignmentsOf(id), []);
        assert.equal(db.prepare('SELECT assigned_to FROM calendar_events WHERE id = ?').get(id).assigned_to, null);
        assert.equal(await change(ANNA, id), 404);
        assert.equal(await change(CHRIS, id), 200);
      });
    }

    it(`${label}: the default person of the calendar does not step in for the names`, async () => {
      fallback = ANNA;
      const id = await imported();
      assert.deepEqual(assignmentsOf(id), []);
      assert.equal(await change(ANNA, id), 403);
    });
  }
});
