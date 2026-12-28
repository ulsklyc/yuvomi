/**
 * Test: ausgehender CalDAV/Apple-Sync für Löschungen, Änderungen und Umzüge (#593)
 * Zweck: Wie zuvor bei Google kannte der CalDAV- und der Apple-Outbound nur das
 *        Anlegen. Ein bereits synchronisierter Termin liess sich in Yuvomi löschen
 *        oder bearbeiten, ohne dass davon je etwas auf dem Server ankam.
 *
 *        CalDAV unterscheidet sich dabei grundlegend von Google:
 *          - Es gibt keinen Aufruf "ändere Event X in Kalender Y", nur PUT/DELETE
 *            auf die URL des Kalenderobjekts. Diese Suite prüft, dass die URL aus
 *            der Datenbank bzw. aus dem laufenden Abruf gefunden wird.
 *          - Ein PUT ersetzt das ganze Objekt. Der Patcher darf deshalb nur die
 *            gespiegelten Properties tauschen und muss Teilnehmer, Alarme und
 *            Ausnahme-Vorkommen unangetastet lassen - sonst wäre jede Bearbeitung
 *            ein Datenverlust auf dem Server.
 *          - CalDAV kennt kein Verschieben; ein Kalenderwechsel ist Anlegen im
 *            Ziel und Löschen in der Quelle, in genau dieser Reihenfolge.
 *
 *        Netz-frei: der tsdav-Client ist eine Attrappe.
 * Ausführen: node --test test/test-caldav-outbound.js
 */

process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret';
process.env.DB_PATH = ':memory:';

import test from 'node:test';
import assert from 'node:assert/strict';

const dbmod = await import('../server/db.js');
const db = dbmod.get();
const outbound = await import('../server/services/calendar-outbound.js');
const caldavOutbound = await import('../server/services/caldav-outbound.js');
const { appleCredentials } = await import('../server/services/apple-credentials.js');
const { icsFieldsForEvent, filenameFromUrl } = caldavOutbound;
const { patchICSEvent, countVEvents, unfoldICS, foldICSLine } =
  await import('../server/utils/ics-patch.js');
const { nearestIcalColorName, resolveIcalColor, __test: icalColorTest } =
  await import('../server/utils/ical-color.js');
// Die ICS-Builder fuer frisch hochgeladene Termine liegen je einmal im CalDAV- und
// im Apple-Sync. Beide sind ueber __test erreichbar, weil der Sync-Pfad drumherum
// zu gross ist, um ihn fuer eine Property nachzustellen.
const { __test: caldavSyncTest } = await import('../server/services/caldav-sync.js');
const { __test: appleSyncTest }  = await import('../server/services/apple-calendar.js');

db.prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES ('admin','Admin','x','admin')").run();

const CAL_URL  = 'https://dav.example/cal/family/';
const CAL2_URL = 'https://dav.example/cal/work/';

// ── Fixtures ────────────────────────────────────────────────────────────────────

// Das eine CalDAV-Konto dieser Suite. Ein gespiegelter Termin gehört einem
// Konto, und ein Durchgang arbeitet für genau eines (#1860); mehrere Konten
// prüft test-caldav-event-account.js.
let accountId = null;

function reset() {
  db.prepare('DELETE FROM calendar_pending_deletions').run();
  db.prepare('DELETE FROM calendar_events').run();
  db.prepare('DELETE FROM external_calendars').run();
  db.prepare('DELETE FROM caldav_accounts').run();
  accountId = Number(db.prepare(`INSERT INTO caldav_accounts (name, caldav_url, username, password)
              VALUES ('Radicale', 'https://dav.example/', 'u', 'p')`).run().lastInsertRowid);
}

/** Der Durchgang des einen Kontos; Apple kennt keines. */
const scopeOf = (source) => (source === 'caldav' ? { accountId } : {});
const processPendingDeletions = (client, source, index, ownCalendarUrls = null) =>
  caldavOutbound.processPendingDeletions(db, client, source, index, ownCalendarUrls, scopeOf(source));
const processPendingUpdates = (client, source, index, /** @type {Map<string, any>|null} */ calendarsByUrl = null) =>
  caldavOutbound.processPendingUpdates(db, client, source, index, calendarsByUrl, scopeOf(source));

function upsertCalendar(url, name = 'Familie') {
  return db.prepare(`
    INSERT INTO external_calendars (source, external_id, name, color)
    VALUES ('caldav', ?, ?, '#4A90E2')
    ON CONFLICT(source, external_id) DO UPDATE SET name = excluded.name
    RETURNING id
  `).get(url, name).id;
}

let seq = 0;
function insertSyncedEvent({
  uid = `evt-${++seq}@test`, calRefId = null, objectUrl = null, source = 'caldav', ...fields
} = {}) {
  const f = {
    title: 'Zahnarzt', description: null, location: null, color: '#4A90E2',
    start_datetime: '2035-03-10T09:00', end_datetime: '2035-03-10T10:00',
    all_day: 0, recurrence_rule: null, tzid: null, target: null,
    ...fields,
  };
  const r = db.prepare(`
    INSERT INTO calendar_events
      (title, description, location, color, start_datetime, end_datetime, all_day,
       recurrence_rule, tzid, external_calendar_id, external_source, calendar_ref_id,
       external_object_url, target_caldav_calendar_url, created_by, caldav_account_id)
    VALUES (@title, @description, @location, @color, @start_datetime, @end_datetime, @all_day,
       @recurrence_rule, @tzid, @uid, @source, @calRefId, @objectUrl, @target, 1, @account)
  `).run({ ...f, uid, source, calRefId, objectUrl, account: source === 'caldav' ? accountId : null });
  return db.prepare('SELECT * FROM calendar_events WHERE id = ?').get(r.lastInsertRowid);
}

function reload(id) {
  return db.prepare('SELECT * FROM calendar_events WHERE id = ?').get(id);
}

function tombstones() {
  return db.prepare('SELECT * FROM calendar_pending_deletions ORDER BY id').all();
}

/** Realistisches Serverobjekt: Termin mit Teilnehmer, Alarm und einem Override. */
function serverObject(uid, { withOverride = false, extra = [] } = {}) {
  const lines = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Example//EN',
    'BEGIN:VEVENT',
    `UID:${uid}`,
    'DTSTAMP:20260101T090000Z',
    'SEQUENCE:3',
    'SUMMARY:Alter Titel',
    'DTSTART;TZID=Europe/Berlin:20350310T090000',
    'DTEND;TZID=Europe/Berlin:20350310T100000',
    'LOCATION:Praxis',
    'ATTENDEE;CN=Maria:mailto:maria@example.com',
    'CATEGORIES:Gesundheit',
    ...extra,
    'BEGIN:VALARM', 'ACTION:DISPLAY', 'TRIGGER:-PT15M', 'END:VALARM',
    'END:VEVENT',
  ];
  if (withOverride) {
    lines.push(
      'BEGIN:VEVENT',
      `UID:${uid}`,
      'RECURRENCE-ID;TZID=Europe/Berlin:20350317T090000',
      'SUMMARY:Verschobene Ausnahme',
      'DTSTART;TZID=Europe/Berlin:20350317T110000',
      'END:VEVENT',
    );
  }
  lines.push('END:VCALENDAR');
  return lines.join('\r\n');
}

/** tsdav-Attrappe. */
function fakeClient({ onDelete, onUpdate, onCreate } = {}) {
  const deletes = [];
  const updates = [];
  const creates = [];
  return {
    deletes, updates, creates,
    deleteCalendarObject: async (p) => { deletes.push(p); return onDelete?.(p); },
    updateCalendarObject: async (p) => { updates.push(p); return onUpdate?.(p); },
    createCalendarObject: async (p) => { creates.push(p); return onCreate?.(p); },
  };
}

function httpError(status) {
  const err = new Error(`HTTP ${status}`);
  err.status = status;
  return err;
}

function indexFor(uid, { url = `${CAL_URL}${uid}.ics`, etag = '"v1"', data, calendarUrl = CAL_URL } = {}) {
  return new Map([[uid, { url, etag, data: data ?? serverObject(uid), calendarUrl }]]);
}

// ── ICS-Patcher ─────────────────────────────────────────────────────────────────

test('der Patch tauscht nur die verwalteten Properties aus', () => {
  const out = patchICSEvent(serverObject('a@t'), 'a@t', {
    SUMMARY: 'Neuer Titel',
    DTSTART: { value: '20350311T080000', params: ';TZID=Europe/Berlin' },
    DTEND:   { value: '20350311T090000', params: ';TZID=Europe/Berlin' },
  });

  assert.match(out, /SUMMARY:Neuer Titel/);
  assert.match(out, /DTSTART;TZID=Europe\/Berlin:20350311T080000/);
  assert.doesNotMatch(out, /SUMMARY:Alter Titel/);
});

test('alles, was Yuvomi nicht kennt, überlebt den Patch', () => {
  const out = patchICSEvent(serverObject('b@t'), 'b@t', { SUMMARY: 'Neu' });

  assert.match(out, /ATTENDEE;CN=Maria:mailto:maria@example.com/, 'Teilnehmer');
  assert.match(out, /CATEGORIES:Gesundheit/, 'Kategorien');
  assert.match(out, /BEGIN:VALARM/, 'Erinnerung');
  assert.match(out, /TRIGGER:-PT15M/);
});

test('ein Ausnahme-Vorkommen derselben UID bleibt unangetastet', () => {
  const out = patchICSEvent(serverObject('c@t', { withOverride: true }), 'c@t', {
    SUMMARY: 'Neu',
    DTSTART: { value: '20350310T120000', params: ';TZID=Europe/Berlin' },
  });

  assert.equal(countVEvents(out), 2);
  assert.match(out, /SUMMARY:Verschobene Ausnahme/, 'das Override behält seinen Titel');
  assert.match(out, /DTSTART;TZID=Europe\/Berlin:20350317T110000/, 'und seine Zeit');
});

test('ein leeres Feld entfernt die Property, ein neues wird ergänzt', () => {
  const out = patchICSEvent(serverObject('d@t'), 'd@t', {
    LOCATION: null,
    DESCRIPTION: 'Frisch, mit Komma; und Semikolon',
  });

  assert.doesNotMatch(out, /LOCATION:/);
  assert.match(out, /DESCRIPTION:Frisch\\, mit Komma\\; und Semikolon/);
});

// #2202: Ein ueber die Apple-Ortssuche gewaehlter Ort ist zweiteilig - LOCATION
// traegt den Text (mehrzeilig), X-APPLE-STRUCTURED-LOCATION die Verknuepfung zur
// Karte. Yuvomi verwaltet nur LOCATION. Geht der Termin aus anderem Grund hinaus
// (Titel), muss der gespeicherte Ort als derselbe LOCATION-Text zurueckkommen
// und die Apple-Zeile unberuehrt bleiben.
test('ein Titel-Push laesst LOCATION und X-APPLE-STRUCTURED-LOCATION eines Apple-Orts stehen (#2202)', async () => {
  const { parseICS } = await import('../server/services/ics-parser.js');
  const structured = 'X-APPLE-STRUCTURED-LOCATION;VALUE=URI;X-APPLE-RADIUS=70;X-TITLE="Apple Park\\nOne Apple Park Way":geo:37.334900,-122.009020';
  const original = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Apple Inc.//iOS 26//EN',
    'BEGIN:VEVENT',
    'UID:apple-loc@t',
    'DTSTAMP:20260101T090000Z',
    'SUMMARY:Alter Titel',
    'DTSTART;TZID=Europe/Berlin:20350310T090000',
    'DTEND;TZID=Europe/Berlin:20350310T100000',
    'RRULE:FREQ=WEEKLY',
    'LOCATION:Apple Park\\nOne Apple Park Way\\nCupertino CA 95014',
    structured,
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');
  const stored = parseICS(original)[0].location;
  assert.equal(stored, 'Apple Park\nOne Apple Park Way\nCupertino CA 95014', 'der Import haelt die Zeilen');

  const out = unfoldICS(patchICSEvent(original, 'apple-loc@t', { SUMMARY: 'Neuer Titel', LOCATION: stored }));
  assert.match(out, /SUMMARY:Neuer Titel/);
  assert.ok(out.split('\n').includes('LOCATION:Apple Park\\nOne Apple Park Way\\nCupertino CA 95014'),
    `LOCATION muss als derselbe Text zurueckgehen:\n${out}`);
  assert.ok(out.split('\n').includes(structured), 'die Apple-Verknuepfung bleibt Zeichen fuer Zeichen');
});

test('ergänzte Properties stehen vor der ersten Subkomponente', () => {
  const out = patchICSEvent(serverObject('e@t'), 'e@t', { DESCRIPTION: 'Text' });
  const lines = unfoldICS(out).split('\n');
  assert.ok(lines.indexOf('DESCRIPTION:Text') < lines.indexOf('BEGIN:VALARM'),
    'RFC 5545 ordnet einem VEVENT erst seine Properties zu, dann seine Alarme');
});

test('SEQUENCE wird hochgezählt, damit Clients ihre Kopie als veraltet erkennen', () => {
  const out = patchICSEvent(serverObject('f@t'), 'f@t', { SUMMARY: 'Neu' });
  assert.match(out, /SEQUENCE:4/);
});

test('ohne passendes VEVENT liefert der Patch null statt eines kaputten Objekts', () => {
  assert.equal(patchICSEvent(serverObject('g@t'), 'gibt-es-nicht', { SUMMARY: 'x' }), null);
});

test('lange Zeilen werden RFC-konform gefaltet, ohne Zeichen zu zerschneiden', () => {
  const out = patchICSEvent(serverObject('h@t'), 'h@t', { SUMMARY: 'ü'.repeat(200) });
  for (const line of out.split('\r\n')) {
    assert.ok(Buffer.byteLength(line) <= 75, `Zeile zu lang: ${line.slice(0, 30)}…`);
  }
  // Zurückgefaltet muss der Titel wieder vollständig sein.
  assert.match(unfoldICS(out), new RegExp(`SUMMARY:${'ü'.repeat(200)}`));
});

test('gefaltete Eingaben werden vor dem Patchen zusammengeführt', () => {
  const folded = serverObject('i@t').replace('SUMMARY:Alter Titel', 'SUMMARY:Alter\r\n  Titel');
  const out = patchICSEvent(folded, 'i@t', { SUMMARY: 'Neu' });
  assert.match(out, /SUMMARY:Neu/);
  assert.doesNotMatch(unfoldICS(out), /Alter Titel/);
});

test('foldICSLine lässt kurze Zeilen unangetastet', () => {
  assert.equal(foldICSLine('SUMMARY:kurz'), 'SUMMARY:kurz');
});

// ── Feldabbildung ───────────────────────────────────────────────────────────────

// Zonenlose Ziffern neben einer `tzid` sind Wanduhr des HAUSHALTS (#1993): so
// schreibt sie PUT. Bis dahin las dieser Test ohne Haushaltszone, und das Ergebnis
// hing an der Zone der Maschine (gruen in CEST, rot in der UTC-CI).
test('ein getimter Termin behält die Zone, in der er importiert wurde (Haushalt = tzid)', () => {
  const { fields } = icsFieldsForEvent({
    title: 'X', start_datetime: '2035-03-10T09:00', end_datetime: '2035-03-10T10:00',
    tzid: 'Europe/Berlin', all_day: 0,
  }, 'Europe/Berlin');
  assert.deepEqual(fields.DTSTART, { value: '20350310T090000', params: ';TZID=Europe/Berlin' });
  assert.deepEqual(fields.DTEND,   { value: '20350310T100000', params: ';TZID=Europe/Berlin' });
});

test('Haushalt != tzid: die Haushaltsziffern gehen in der Zone des Termins hinaus (#1993)', () => {
  // 09:00 in Berlin (CET) ist 00:00 in Los Angeles (PST).
  const { fields } = icsFieldsForEvent({
    title: 'X', start_datetime: '2035-03-10T09:00', end_datetime: '2035-03-10T10:00',
    tzid: 'America/Los_Angeles', all_day: 0,
  }, 'Europe/Berlin');
  assert.deepEqual(fields.DTSTART, { value: '20350310T000000', params: ';TZID=America/Los_Angeles' });
  assert.deepEqual(fields.DTEND,   { value: '20350310T010000', params: ';TZID=America/Los_Angeles' });
});

test('ohne Haushaltszone wirft ein zonenloser Start neben einer tzid, statt die Prozesszone zu lesen (#1993)', () => {
  assert.throws(() => icsFieldsForEvent({
    title: 'X', start_datetime: '2035-03-10T09:00', tzid: 'Europe/Berlin', all_day: 0,
  }), TypeError);
});

test('eine UTC-Zeit bekommt keine zusätzliche TZID aufgesetzt', () => {
  const { fields, tzid } = icsFieldsForEvent({
    title: 'X', start_datetime: '2035-03-10T09:00:00Z', tzid: 'Europe/Berlin', all_day: 0,
  });
  assert.equal(fields.DTSTART.params, '', 'Wert und Parameter würden sich sonst widersprechen');
  assert.equal(tzid, null, 'ein UTC-Instant braucht kein VTIMEZONE');
});

// ── Zeitzone im ausgehenden Objekt (#938) ────────────────────────────────────
//
// Ein lokal angelegter Termin hat kein `tzid`: die Zone steht nicht am Event,
// sondern am Haushalt. Bis #938 fiel er deshalb durch jede Verzweigung hindurch
// und ging als `DTSTART:20350310T090000` hinaus - "floating time", laut RFC 5545
// gueltig und genau deshalb heimtueckisch: es heisst "9 Uhr auf der Uhr dessen,
// der es liest". iOS und eM Client raten die Systemzone und liegen richtig; ein
// DAViCal-Backend nimmt das Objekt an, gibt es unveraendert zurueck und zeigt es
// in seiner eigenen Oberflaeche nie an, weil sein Index einen Zeitpunkt braucht.
//
// Der Melder hat genau diesen Unterschied gemessen: derselbe Termin, sichtbar im
// nativen Client, unsichtbar im Web-Frontend desselben Servers.

test('#938: ein lokal angelegter Termin traegt die Zone des Haushalts', () => {
  const { fields, tzid } = icsFieldsForEvent({
    title: 'X', start_datetime: '2035-03-10T09:00', end_datetime: '2035-03-10T10:00',
    tzid: null, all_day: 0,
  }, 'Europe/Berlin');
  assert.deepEqual(fields.DTSTART, { value: '20350310T090000', params: ';TZID=Europe/Berlin' });
  assert.deepEqual(fields.DTEND,   { value: '20350310T100000', params: ';TZID=Europe/Berlin' });
  assert.equal(tzid, 'Europe/Berlin', 'die Zone muss ihr VTIMEZONE bekommen');
});

test('#938: ohne bekannte Zone wird der Wert UTC - floating bleibt es nie', () => {
  // Die Ziffern sind dann als UTC gemeint statt als "irgendeine Uhr". Das ist
  // die schlechtere der beiden richtigen Antworten, aber es ist eine: ein
  // Zeitpunkt, den jeder Server gleich einordnet.
  const { fields, tzid } = icsFieldsForEvent({
    title: 'X', start_datetime: '2035-03-10T09:00', end_datetime: null, tzid: null, all_day: 0,
  }, null);
  assert.equal(fields.DTSTART.params, '');
  assert.match(fields.DTSTART.value, /Z$/, 'ohne Z waere es wieder floating time');
  assert.equal(tzid, null);
});

test('#938: eine Haushaltszone, die UTC gleicht, ergibt Z statt eines VTIMEZONE', () => {
  // Ein VTIMEZONE ueber 'Etc/UTC' fuehrt nicht jeder Client als Zone; ein 'Z'
  // versteht jeder.
  for (const zone of ['UTC', 'Etc/UTC', 'Etc/GMT']) {
    const { fields, tzid } = icsFieldsForEvent({
      title: 'X', start_datetime: '2035-03-10T09:00', tzid: null, all_day: 0,
    }, zone);
    assert.equal(fields.DTSTART.params, '', `${zone} sollte kein TZID setzen`);
    assert.match(fields.DTSTART.value, /Z$/);
    assert.equal(tzid, null);
  }
});

test('#938: die Zone des Termins schlaegt die des Haushalts', () => {
  // Ein importierter Termin bringt seine eigene mit; sie darf nicht von der
  // Haushaltszone ueberschrieben werden, nur weil die auch bekannt ist.
  const { fields, tzid } = icsFieldsForEvent({
    title: 'X', start_datetime: '2035-03-10T09:00', tzid: 'America/New_York', all_day: 0,
  }, 'Europe/Berlin');
  assert.equal(fields.DTSTART.params, ';TZID=America/New_York');
  assert.equal(tzid, 'America/New_York');
});

test('#938: eine unbekannte Zone ergibt kein TZID, zu dem der Block fehlte', () => {
  // Ein TZID, fuer das sich kein VTIMEZONE bauen laesst, waere schlechter als
  // gar keins: ungueltig statt nur unbestimmt.
  const { fields, tzid } = icsFieldsForEvent({
    title: 'X', start_datetime: '2035-03-10T09:00', tzid: null, all_day: 0,
  }, 'Nirgendwo/Erfunden');
  assert.equal(fields.DTSTART.params, '');
  assert.match(fields.DTSTART.value, /Z$/);
  assert.equal(tzid, null);
});

test('#938: eine Serie mit Zone geht als Wanduhrzeit hinaus, nicht als UTC', () => {
  // Der DST-Punkt (#549, hier fuer den CalDAV-Weg): eine woechentliche Serie,
  // UTC-verankert, springt am Zeitumstellungswochenende um eine Stunde. Mit
  // TZID rechnet der Empfaenger jedes Vorkommen selbst.
  const { fields, tzid } = icsFieldsForEvent({
    title: 'X', start_datetime: '2035-03-10T08:00:00Z', end_datetime: '2035-03-10T09:00:00Z',
    tzid: 'Europe/Berlin', all_day: 0, recurrence_rule: 'FREQ=WEEKLY',
  }, 'Europe/Berlin');
  assert.equal(fields.DTSTART.params, ';TZID=Europe/Berlin');
  assert.equal(fields.DTSTART.value, '20350310T090000', 'Wanduhrzeit, nicht der UTC-Wert');
  assert.equal(tzid, 'Europe/Berlin');
});

test('ein ganztägiger Termin nutzt VALUE=DATE mit exklusivem Ende', () => {
  const { fields } = icsFieldsForEvent({
    title: 'X', start_datetime: '2035-07-01', end_datetime: '2035-07-03', all_day: 1,
  });
  assert.deepEqual(fields.DTSTART, { value: '20350701', params: ';VALUE=DATE' });
  assert.deepEqual(fields.DTEND,   { value: '20350704', params: ';VALUE=DATE' }, 'RFC 5545: DTEND ist exklusiv');
});

test('ein ganztägiger Termin braucht kein VTIMEZONE - ein Datum hat keine Zone', () => {
  const { tzid } = icsFieldsForEvent({
    title: 'X', start_datetime: '2035-07-01', end_datetime: '2035-07-03', all_day: 1,
  }, 'Europe/Berlin');
  assert.equal(tzid, null);
});

// ── COLOR: die Eigenfarbe erreicht den Anbieter (#897, #899) ──────────────────
//
// `color` stand seit jeher in MIRRORED_FIELDS, aber COLOR kam im Server nur
// LESEND vor (ics-parser.js). Eine Umfaerbung kostete damit einen PUT, der beim
// Server nichts aenderte - und seit ein Termin gar keine Eigenfarbe mehr haben
// muss (#891), fehlte auch der Weg, eine gesetzte wieder loszuwerden.
//
// DREI ZUSTAENDE, nicht zwei, und das ist der Beitrag von #899: eine Farbe, die
// hinausgeht; eine geleerte, die drueben verschwinden soll; und eine, die wir
// nie gelernt haben und deshalb nicht anfassen duerfen. Die letzten beiden sahen
// vor der Spalte `color_modified` gleich aus, weshalb #898 zunaechst ganz
// geschwiegen hat.

test('die Eigenfarbe geht als CSS3-Name hinaus, nicht als Hex', () => {
  const { fields } = icsFieldsForEvent({
    title: 'Zahnarzt', start_datetime: '2035-03-10T09:00', end_datetime: '2035-03-10T10:00',
    color: '#CE5053',
  });
  assert.equal(fields.COLOR, 'indianred');
  assert.doesNotMatch(String(fields.COLOR), /^#/,
    'RFC 7986 §5.9 laesst fuer COLOR nur einen CSS3-Namen zu - ein Hex darf ein strenger Server verwerfen');
});

test('ein Termin, dessen Farbe nie gelernt wurde, gibt COLOR gar nicht erst mit', () => {
  // "Kein Feld" heisst fuer den Patcher "nicht anfassen". Ein null hiesse
  // "entfernen" - und das darf hier nicht stehen, weil eine nie gelernte Farbe
  // nicht dasselbe ist wie eine geleerte. Siehe den Repro-Test weiter unten.
  const { fields } = icsFieldsForEvent({
    title: 'Zahnarzt', start_datetime: '2035-03-10T09:00', end_datetime: '2035-03-10T10:00',
    color: null, color_modified: 0,
  });
  assert.ok(!Object.hasOwn(fields, 'COLOR'));
});

test('eine GELEERTE Farbe geht als null hinaus und entfernt COLOR (#899)', () => {
  // Die Haelfte, die #898 offenlassen musste: erst `color_modified` macht aus
  // "keine Farbe" eine Aussage. Der Patcher entfernt die Zeile daraufhin - die
  // Faehigkeit dazu steht seit #897 bereit und bekommt hier ihren Aufrufer.
  const { fields } = icsFieldsForEvent({
    title: 'Zahnarzt', start_datetime: '2035-03-10T09:00', end_datetime: '2035-03-10T10:00',
    color: null, color_modified: 1,
  });
  assert.ok(Object.hasOwn(fields, 'COLOR'), 'das Feld MUSS stehen, sonst entfernt der Patch nichts');
  assert.equal(fields.COLOR, null);
});

test('eine nicht abbildbare Farbe laesst die Property des Servers in Ruhe', () => {
  // Der Termin TRAEGT eine Farbe, wir koennen sie nur nicht schreiben. Sie beim
  // Anbieter dafuer zu loeschen waere ein Datenverlust - auch dann, wenn an
  // diesem Termin schon einmal die Farbe gewaehlt wurde (#899): geleert wurde
  // nichts, der Wert steht, er passt nur in kein CSS3-Wort.
  const { fields } = icsFieldsForEvent({
    title: 'Zahnarzt', start_datetime: '2035-03-10T09:00', end_datetime: '2035-03-10T10:00',
    color: 'nicht-hex', color_modified: 1,
  });
  assert.ok(!Object.hasOwn(fields, 'COLOR'),
    'ein fehlendes Feld heisst "nicht anfassen", ein null-Feld hiesse "entfernen"');
});

test('kein Farbname stammt aus CSS Color Level 4 - RFC 7986 kennt nur Level 3', () => {
  // rebeccapurple kam 2014 mit Level 4 dazu; RFC 7986 §5.9 verweist auf die
  // Level-3-Liste von 2011. Ein strenger Server darf den Wert verwerfen, und
  // weil ein abgelehnter PUT das ganze Kalenderobjekt betrifft, naehme er die
  // uebrigen Aenderungen desselben Termins mit.
  const { NON_CSS3_NAMES, CSS_COLOR_NAMES } = icalColorTest;
  assert.ok(NON_CSS3_NAMES.size > 0, 'die Liste steht nicht leer da');
  for (const name of NON_CSS3_NAMES) {
    assert.ok(CSS_COLOR_NAMES[name], `${name} muss beim LESEN weiter gelten`);
    const hex = CSS_COLOR_NAMES[name];
    assert.notEqual(nearestIcalColorName(hex), name,
      `${name} (${hex}) darf beim Schreiben nicht gewaehlt werden`);
    assert.ok(resolveIcalColor(name), `${name} muss beim Lesen weiter aufloesen`);
  }
});

test('jede Farbe der Yuvomi-Palette findet einen Namen, den der eigene Parser zurueckliest', () => {
  // Die Palette aus public/pages/calendar/constants.ts. Sie steht hier als Kopie, weil der
  // Server die Frontend-Palette nicht importieren darf (Schichtgrenze). Driftet sie,
  // meldet dieser Test nur den Fall, auf den es ankommt: eine Farbe, die keinen Namen
  // findet - und damit farblos hinausginge.
  const palette = [
    '#587DCE', '#3CA368', '#E0843E', '#CE5053', '#8156C0',
    '#DB684C', '#3E9DCA', '#D8B349', '#85868B', '#279EA4',
  ];
  const channels = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

  for (const hex of palette) {
    const name = nearestIcalColorName(hex);
    assert.ok(name, `${hex} bekommt keinen Namen und ginge damit farblos hinaus`);
    assert.match(name, /^[a-z]+$/, `${hex} -> ${name} ist kein CSS3-Name`);

    const back = resolveIcalColor(name);
    assert.ok(back, `${name} liest sich nicht zurueck - der Inbound saehe eine unbekannte Farbe`);

    // Die Schwelle prueft den DISTANZVERGLEICH, nicht die Feinheit der Tabelle:
    // die CSS3-Liste ist mit 147 Eintraegen dicht genug, dass die groesste echte
    // Abweichung ueber diese Palette bei 28 liegt. Ein Wert jenseits von 48 hiesse
    // nicht "knapp danebengegriffen", sondern "im falschen Farbbereich gelandet".
    const drift = Math.max(...channels(hex).map((v, i) => Math.abs(v - channels(back)[i])));
    assert.ok(drift <= 48, `${hex} -> ${name} (${back}) weicht um ${drift} je Kanal ab`);
  }
});

test('der Patch traegt COLOR in ein Objekt ein, das bisher keins hatte', () => {
  const out = patchICSEvent(serverObject('col1@t'), 'col1@t', { COLOR: 'indianred' });
  assert.match(out, /^COLOR:indianred$/m);
});

test('der Patch ersetzt ein vorhandenes COLOR, statt ein zweites danebenzustellen', () => {
  const out = patchICSEvent(
    serverObject('col2@t', { extra: ['COLOR:tomato'] }), 'col2@t', { COLOR: 'steelblue' },
  );
  assert.match(out, /^COLOR:steelblue$/m);
  assert.doesNotMatch(out, /^COLOR:tomato$/m);
  assert.equal(unfoldICS(out).split('\n').filter((l) => l.startsWith('COLOR:')).length, 1);
});

test('ein null entfernt COLOR - die Faehigkeit des Patchers, noch ohne Aufrufer', () => {
  // Verwaltet heisst ersetzen UND entfernen, hier fuer COLOR wie fuer LOCATION.
  // Der CalDAV-Outbound loest das NICHT aus: er schickt gar kein Feld, solange
  // "lokal keine Farbe" nicht von "wir haben nie eine gelernt" zu unterscheiden
  // ist (siehe den Repro weiter unten). Der Test steht trotzdem hier, weil die
  // Faehigkeit gebraucht wird, sobald es einen eigenen Zustand fuers Leeren gibt -
  // und weil ein spaeterer Aufrufer sich darauf verlassen koennen muss.
  const out = patchICSEvent(
    serverObject('col3@t', { extra: ['COLOR:tomato'] }), 'col3@t', { COLOR: null },
  );
  assert.doesNotMatch(out, /^COLOR:/m);
  assert.match(out, /ATTENDEE;CN=Maria/, 'und der Rest des Objekts bleibt unangetastet');
});

test('beide ICS-Builder geben einem frisch hochgeladenen Termin seine Farbe mit', () => {
  const event = {
    id: 7, title: 'Zahnarzt', description: null, location: null, color: '#CE5053',
    start_datetime: '2035-03-10T09:00', end_datetime: '2035-03-10T10:00',
    all_day: 0, recurrence_rule: null,
  };
  for (const [label, build] of [['CalDAV', caldavSyncTest.buildCalDAVICS], ['Apple', appleSyncTest.buildICS]]) {
    assert.match(build(db, event), /^COLOR:indianred$/m, label);
  }
});

test('ohne Eigenfarbe schreiben die Builder gar keine COLOR-Zeile', () => {
  const event = {
    id: 8, title: 'Zahnarzt', description: null, location: null, color: null,
    start_datetime: '2035-03-10T09:00', end_datetime: '2035-03-10T10:00',
    all_day: 0, recurrence_rule: null,
  };
  for (const [label, build] of [['CalDAV', caldavSyncTest.buildCalDAVICS], ['Apple', appleSyncTest.buildICS]]) {
    assert.doesNotMatch(build(db, event), /^COLOR:/m, label);
  }
});

// ── Das ganze Objekt: was wirklich auf dem Server ankommt (#938) ─────────────
//
// Die Feldabbildung oben prueft Werte und Parameter. Diese Tests pruefen das
// fertige VCALENDAR - die Ebene, auf der der Melder seinen Befund gemessen hat
// (er hat das Objekt per GET vom Server zurueckgeholt). Beide Builder muessen
// hier gleich handeln: ein Termin darf nicht davon abhaengen, ueber welchen der
// zwei Wege er hochgeladen wurde.

const BOTH_BUILDERS = () => [
  ['CalDAV', caldavSyncTest.buildCalDAVICS],
  ['Apple', appleSyncTest.buildICS],
];

// Nur der VEVENT-Teil. Ein VTIMEZONE fuehrt eigene DTSTART-Zeilen (die Onsets
// seiner DST-Regeln), und die tragen absichtlich keine Zone - sie SIND die Zone.
// Ein Suchen ueber das ganze Objekt findet seit dem Fix zuerst diese und misst
// damit die falsche Zeile.
function veventOf(ics) {
  const body = unfoldICS(ics);
  return body.slice(body.indexOf('BEGIN:VEVENT'), body.indexOf('END:VEVENT'));
}

test('#938: kein Builder gibt einen getimten Termin ohne Zonenangabe hinaus', () => {
  const event = {
    id: 983, title: 'Test-Sync-01', description: null, location: null, color: null,
    start_datetime: '2026-08-30T10:00', end_datetime: '2026-08-30T11:00',
    all_day: 0, recurrence_rule: null, tzid: null,
  };
  for (const [label, build] of BOTH_BUILDERS()) {
    const dtstart = /^DTSTART.*$/m.exec(veventOf(build(db, event, 'Europe/Berlin')))?.[0];
    // Der Befund im Wortlaut: DTSTART ohne TZID, ohne Z, ohne VTIMEZONE.
    assert.notEqual(dtstart, 'DTSTART:20260830T100000', `${label}: floating time`);
    assert.ok(/;TZID=|Z$/.test(dtstart), `${label}: ${dtstart} nennt keine Zone`);
  }
});

test('#938: zu jedem TZID steht sein VTIMEZONE im selben VCALENDAR', () => {
  // RFC 5545 §3.2.19. Ohne den Block darf ein strenger Server das Objekt
  // zurueckweisen - und mit dem Block kann ein Client offene Serien selbst
  // weiterrechnen, weil die DST-Uebergaenge als RRULE drinstehen.
  const event = {
    id: 984, title: 'Serie', description: null, location: null, color: null,
    start_datetime: '2026-08-30T10:00', end_datetime: '2026-08-30T11:00',
    all_day: 0, recurrence_rule: null, tzid: null,
  };
  for (const [label, build] of BOTH_BUILDERS()) {
    const ics = unfoldICS(build(db, event, 'Europe/Berlin'));
    assert.match(ics, /^BEGIN:VTIMEZONE$/m, `${label}: VTIMEZONE fehlt`);
    assert.match(ics, /^TZID:Europe\/Berlin$/m, label);
    assert.match(ics, /^BEGIN:DAYLIGHT$/m, `${label}: ohne DST-Regel ist der Block wertlos`);
    // Reihenfolge: die Zone muss stehen, bevor ein DTSTART sie benutzt.
    assert.ok(ics.indexOf('BEGIN:VTIMEZONE') < ics.indexOf('BEGIN:VEVENT'), `${label}: Block steht zu spaet`);
  }
});

test('#938: ein ganztaegiger Termin bekommt kein VTIMEZONE angehaengt', () => {
  const event = {
    id: 985, title: 'Urlaub', description: null, location: null, color: null,
    start_datetime: '2026-08-30', end_datetime: '2026-09-01',
    all_day: 1, recurrence_rule: null, tzid: null,
  };
  for (const [label, build] of BOTH_BUILDERS()) {
    const ics = unfoldICS(build(db, event, 'Europe/Berlin'));
    assert.doesNotMatch(ics, /BEGIN:VTIMEZONE/, `${label}: ein Datum hat keine Zone`);
    assert.match(veventOf(ics), /^DTSTART;VALUE=DATE:20260830$/m, label);
    assert.match(veventOf(ics), /^DTEND;VALUE=DATE:20260902$/m, `${label}: DTEND ist exklusiv`);
  }
});

test('#938: der Patch-Pfad schreibt das VTIMEZONE nach, wenn es fehlt', () => {
  // Der dritte Weg nach draussen: eine AENDERUNG an einem Objekt, das schon auf
  // dem Server liegt. Der Patcher tauscht nur Properties - das VTIMEZONE hat
  // dort nie jemand ergaenzt, obwohl der Serien-Pfad sein TZID seit #549 setzt.
  const original = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Fremd//EN',
    'BEGIN:VEVENT', 'UID:tz@t', 'DTSTAMP:20260101T000000Z',
    'SUMMARY:Alt', 'DTSTART:20260830T100000', 'DTEND:20260830T110000',
    'ATTENDEE;CN=Maria:mailto:maria@example.com',
    'END:VEVENT', 'END:VCALENDAR',
  ].join('\r\n');

  const { fields, tzid } = icsFieldsForEvent({
    title: 'Neu', start_datetime: '2026-08-30T10:00', end_datetime: '2026-08-30T11:00',
    tzid: null, all_day: 0,
  }, 'Europe/Berlin');
  const out = unfoldICS(patchICSEvent(original, 'tz@t', fields, { tzid }));

  assert.match(veventOf(out), /^DTSTART;TZID=Europe\/Berlin:20260830T100000$/m);
  assert.match(out, /^TZID:Europe\/Berlin$/m, 'das VTIMEZONE muss mitkommen');
  assert.match(out, /ATTENDEE;CN=Maria/, 'und der Rest des fremden Objekts bleibt stehen');
});

test('#938: das VTIMEZONE-Jahr kommt vom Termin, nicht aus einem fremden Block', () => {
  // Ein Objekt kann schon ein VTIMEZONE fuer eine ANDERE Zone tragen, und die
  // sind ueblicherweise auf 1970 datiert. Wer das Jahr aus der ersten
  // DTSTART-Zeile des Textes liest, trifft dessen Onset - und fuer 1970 kennt
  // Europe/Berlin keine Sommerzeit. Herausgekommen waere ein fester
  // +0100-Block, unter dem jeder Sommertermin eine Stunde zu spaet gelesen wird.
  const foreign = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Fremd//EN',
    'BEGIN:VTIMEZONE', 'TZID:America/New_York',
    'BEGIN:STANDARD', 'TZOFFSETFROM:-0400', 'TZOFFSETTO:-0500',
    'DTSTART:19701101T020000', 'END:STANDARD', 'END:VTIMEZONE',
    'BEGIN:VEVENT', 'UID:yr@t', 'DTSTAMP:20260101T000000Z',
    'SUMMARY:Alt', 'DTSTART:20350830T100000', 'END:VEVENT', 'END:VCALENDAR',
  ].join('\r\n');

  const { fields, tzid } = icsFieldsForEvent({
    title: 'Neu', start_datetime: '2035-08-30T10:00', end_datetime: '2035-08-30T11:00',
    tzid: null, all_day: 0,
  }, 'Europe/Berlin');
  const out = unfoldICS(patchICSEvent(foreign, 'yr@t', fields, { tzid }));

  const berlin = out.split('BEGIN:VTIMEZONE').find((b) => b.includes('TZID:Europe/Berlin'));
  assert.ok(berlin, 'der Berlin-Block fehlt');
  assert.match(berlin, /BEGIN:DAYLIGHT/, 'ein Sommerzeit-loser Block heisst: falsches Jahr gerechnet');
  // 2035 unterscheidet DREI Faelle, die sonst zusammenfallen: das Jahr des
  // Termins (richtig), 1970 aus dem fremden Block (der Fehler) und das laufende
  // Jahr (der Rueckfall). Mit einem Termin im laufenden Jahr waere der letzte
  // vom richtigen nicht zu unterscheiden - und die erste Fassung dieser
  // Gegenprobe blieb genau deshalb gruen.
  assert.match(berlin, /DTSTART:2035\d{4}T\d{6}/, 'die Onsets muessen aus dem Jahr des Termins stammen');
  // Der fremde Block bleibt unangetastet daneben stehen.
  assert.match(out, /TZID:America\/New_York/);
});

test('#938: Ausnahmen und Ueberschreibungen bekommen dieselbe Zone wie der Master', () => {
  // Ein Vorkommen wird ueber seinen ZEITWERT identifiziert. Hebt man nur den
  // Master von floating auf TZID, zeigen EXDATE und RECURRENCE-ID ins Leere:
  // der gestrichene Termin taucht wieder auf, der bearbeitete loest sich von
  // seiner Serie - beides durch eine Aenderung, die mit Serien nichts zu tun hat.
  const series = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Fremd//EN',
    'BEGIN:VEVENT', 'UID:ser@t', 'DTSTAMP:20260101T000000Z', 'SUMMARY:Alt',
    'DTSTART:20260830T100000', 'DTEND:20260830T110000', 'RRULE:FREQ=WEEKLY',
    'EXDATE:20260906T100000', 'END:VEVENT',
    'BEGIN:VEVENT', 'UID:ser@t', 'RECURRENCE-ID:20260913T100000',
    'DTSTART:20260913T140000', 'DTEND:20260913T150000', 'SUMMARY:Ausnahme', 'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');

  const { fields, tzid } = icsFieldsForEvent({
    title: 'Neu', start_datetime: '2026-08-30T10:00', end_datetime: '2026-08-30T11:00',
    tzid: null, all_day: 0, recurrence_rule: 'FREQ=WEEKLY',
  }, 'Europe/Berlin');
  const out = unfoldICS(patchICSEvent(series, 'ser@t', fields, { tzid }));

  assert.match(out, /^EXDATE;TZID=Europe\/Berlin:20260906T100000$/m);
  assert.match(out, /^RECURRENCE-ID;TZID=Europe\/Berlin:20260913T100000$/m);
});

test('#938: was seinen Bezug schon hat, wird nicht angefasst', () => {
  // Ein EXDATE mit eigenem TZID oder einem Z ist bereits eindeutig. Ein zweiter
  // Parameter daneben ergaebe eine ungueltige Zeile.
  const mixed = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Fremd//EN',
    'BEGIN:VEVENT', 'UID:mix@t', 'DTSTAMP:20260101T000000Z', 'SUMMARY:Alt',
    'DTSTART:20260830T100000', 'RRULE:FREQ=WEEKLY',
    'EXDATE;TZID=America/New_York:20260906T100000',
    'EXDATE:20260920T080000Z',
    'END:VEVENT', 'END:VCALENDAR',
  ].join('\r\n');

  const { fields, tzid } = icsFieldsForEvent({
    title: 'Neu', start_datetime: '2026-08-30T10:00', tzid: null, all_day: 0,
    recurrence_rule: 'FREQ=WEEKLY',
  }, 'Europe/Berlin');
  const out = unfoldICS(patchICSEvent(mixed, 'mix@t', fields, { tzid }));

  assert.match(out, /^EXDATE;TZID=America\/New_York:20260906T100000$/m, 'fremde Zone ueberschrieben');
  assert.match(out, /^EXDATE:20260920T080000Z$/m, 'ein UTC-Wert braucht keine Zone');
  assert.doesNotMatch(out, /TZID=[^:]*TZID=/, 'kein doppelter Parameter');
});

test('#938: ein vorhandenes VTIMEZONE wird nicht verdoppelt', () => {
  // Jeder Sync-Lauf patcht dasselbe Objekt erneut. Ein Block je Durchgang waere
  // ein Wachstum ohne Ende.
  const withZone = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Fremd//EN',
    'BEGIN:VTIMEZONE', 'TZID:Europe/Berlin',
    'BEGIN:STANDARD', 'TZOFFSETFROM:+0200', 'TZOFFSETTO:+0100',
    'DTSTART:19701025T030000', 'END:STANDARD', 'END:VTIMEZONE',
    'BEGIN:VEVENT', 'UID:tz2@t', 'DTSTAMP:20260101T000000Z',
    'SUMMARY:Alt', 'DTSTART;TZID=Europe/Berlin:20260830T100000',
    'END:VEVENT', 'END:VCALENDAR',
  ].join('\r\n');

  const { fields, tzid } = icsFieldsForEvent({
    title: 'Neu', start_datetime: '2026-08-30T10:00', tzid: 'Europe/Berlin', all_day: 0,
  }, 'Europe/Berlin');
  const out = unfoldICS(patchICSEvent(withZone, 'tz2@t', fields, { tzid }));

  assert.equal((out.match(/BEGIN:VTIMEZONE/g) || []).length, 1);
  // Und der fremde Block bleibt der des Servers - nicht durch unseren ersetzt.
  assert.match(out, /^DTSTART:19701025T030000$/m);
});

test('filenameFromUrl nimmt den Dateinamen der URL, sonst die UID', () => {
  assert.equal(filenameFromUrl('https://dav.example/cal/abc.ics', 'x@t'), 'abc.ics');
  assert.equal(filenameFromUrl('https://dav.example/cal/', 'x@t'), 'x@t.ics');
});

// ── Vormerkung über die providerneutrale Fassade ────────────────────────────────

test('ein gelöschter CalDAV-Termin wird mit Kalender und Objekt-URL vorgemerkt', () => {
  reset();
  const calRefId = upsertCalendar(CAL_URL);
  const event = insertSyncedEvent({ uid: 'del@t', calRefId, objectUrl: `${CAL_URL}del.ics` });

  assert.equal(outbound.queueEventDeletion(db, event), true);

  const [row] = tombstones();
  assert.equal(row.source, 'caldav');
  assert.equal(row.calendar_external_id, CAL_URL);
  assert.equal(row.event_external_id, 'del@t');
  assert.equal(row.object_url, `${CAL_URL}del.ics`);
});

test('auch ohne gespeicherte Objekt-URL entsteht ein Tombstone', () => {
  reset();
  const calRefId = upsertCalendar(CAL_URL);
  const event = insertSyncedEvent({ uid: 'nourl@t', calRefId });

  assert.equal(outbound.queueEventDeletion(db, event), true);
  assert.equal(tombstones()[0].object_url, null, 'die URL löst der nächste Sync auf');
});

test('ohne konfiguriertes CalDAV-Konto entsteht kein Tombstone', () => {
  reset();
  const { id } = insertSyncedEvent({ uid: 'noacc@t', calRefId: upsertCalendar(CAL_URL) });
  // Mit dem Konto verliert der Termin seines (ON DELETE SET NULL).
  db.prepare('DELETE FROM caldav_accounts').run();
  const event = reload(id);
  assert.equal(event.caldav_account_id, null);

  assert.equal(outbound.queueEventDeletion(db, event), false);
  assert.equal(tombstones().length, 0);
});

test('eine Bearbeitung markiert den Termin für den Push', () => {
  reset();
  const before = insertSyncedEvent({ uid: 'edit@t', calRefId: upsertCalendar(CAL_URL) });
  db.prepare("UPDATE calendar_events SET title = 'Neuer Titel' WHERE id = ?").run(before.id);

  assert.equal(outbound.markEventOutbound(db, before, reload(before.id)), true);
  assert.equal(reload(before.id).outbound_dirty, 1);
});

test('ein gewechselter CalDAV-Zielkalender wird als Umzug vorgemerkt', () => {
  reset();
  const calRefId = upsertCalendar(CAL_URL);
  const before = insertSyncedEvent({ uid: 'move@t', calRefId, target: CAL_URL });
  db.prepare('UPDATE calendar_events SET target_caldav_calendar_url = ? WHERE id = ?').run(CAL2_URL, before.id);

  assert.equal(outbound.markEventOutbound(db, before, reload(before.id)), true);
  assert.equal(reload(before.id).outbound_move_to, CAL2_URL);
});

test('Apple kennt keinen Zielkalender und damit keinen Umzug', () => {
  reset();
  db.prepare("INSERT OR REPLACE INTO sync_config (key, value) VALUES ('apple_username','someone'), ('apple_app_password','placeholder')").run();
  const calRefId = db.prepare(`
    INSERT INTO external_calendars (source, external_id, name, color)
    VALUES ('apple', ?, 'iCloud', '#FC3C44') RETURNING id
  `).get(CAL_URL).id;
  const before = insertSyncedEvent({ uid: 'apple@t', calRefId, source: 'apple' });
  db.prepare("UPDATE calendar_events SET title = 'Anders' WHERE id = ?").run(before.id);

  assert.equal(outbound.markEventOutbound(db, before, reload(before.id)), true);
  const row = reload(before.id);
  assert.equal(row.outbound_dirty, 1);
  assert.equal(row.outbound_move_to, null);
  db.prepare("DELETE FROM sync_config WHERE key IN ('apple_username', 'apple_app_password')").run();
});

/**
 * Runs `fn` with exactly these APPLE_* variables and an empty stored connection.
 * @template T @param {Record<string, string | undefined>} env @param {() => T} fn @returns {T}
 */
function withAppleEnv(env, fn) {
  const names = ['APPLE_CALDAV_URL', 'APPLE_USERNAME', 'APPLE_APP_SPECIFIC_PASSWORD'];
  const before = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  const clear = () => db.prepare("DELETE FROM sync_config WHERE key IN ('apple_caldav_url', 'apple_username', 'apple_app_password')").run();
  for (const name of names) {
    if (env[name] === undefined) delete process.env[name];
    else process.env[name] = env[name];
  }
  clear();
  try { return fn(); } finally {
    clear();
    for (const name of names) {
      if (before[name] === undefined) delete process.env[name];
      else process.env[name] = before[name];
    }
  }
}

test('Apple: name and password are enough, the address has a default (#3743)', async () => {
  reset();
  const apple = await import('../server/services/apple-calendar.js');
  const event = insertSyncedEvent({ uid: 'apple-default@t', calRefId: /** @type {any} */ (null), source: 'apple', objectUrl: /** @type {any} */ (`${CAL_URL}apple-default.ics`) });
  const login = { APPLE_USERNAME: 'someone', APPLE_APP_SPECIFIC_PASSWORD: 'placeholder' };
  const addressOf = async (/** @type {Record<string, string>} */ env, /** @type {string} */ stored = '') => withAppleEnv(env, () => {
    if (stored) apple.saveCredentials(db, stored, 'someone', 'placeholder');
    return appleCredentials(db)?.url;
  });

  assert.equal(withAppleEnv(login, () => apple.getStatus(db).configured), true, 'as install.sh writes it');
  assert.equal(withAppleEnv(login, () => outbound.queueEventDeletion(db, event)), true, 'the deletion goes out as well');
  assert.equal(await addressOf(login), 'https://caldav.icloud.com');
  assert.equal(await addressOf({ ...login, APPLE_CALDAV_URL: 'https://dav.example/' }), 'https://dav.example/', 'a set address wins');
  assert.equal(await addressOf({ ...login, APPLE_CALDAV_URL: 'https://dav.example/' }, 'https://stored.example/'), 'https://stored.example/', 'a stored one wins over both');
});

test('Apple: without name and password nothing waits for a server, default address or not (#3743)', async () => {
  reset();
  const apple = await import('../server/services/apple-calendar.js');
  const event = insertSyncedEvent({ uid: 'apple-none@t', calRefId: /** @type {any} */ (null), source: 'apple', objectUrl: /** @type {any} */ (`${CAL_URL}apple-none.ics`) });
  for (const env of [{}, { APPLE_CALDAV_URL: 'https://caldav.icloud.com' }, { APPLE_USERNAME: 'someone' }]) {
    withAppleEnv(env, () => {
      assert.equal(apple.getStatus(db).configured, false, JSON.stringify(env));
      assert.equal(outbound.queueEventDeletion(db, event), false, `no deletion waits: ${JSON.stringify(env)}`);
    });
  }
});

// ── Löschungen ausführen ────────────────────────────────────────────────────────

test('löscht das Kalenderobjekt über die gespeicherte URL', async () => {
  reset();
  const calRefId = upsertCalendar(CAL_URL);
  const event = insertSyncedEvent({ uid: 'x1@t', calRefId, objectUrl: `${CAL_URL}x1.ics` });
  outbound.queueEventDeletion(db, event);

  // Der Abruf nennt das Objekt nicht (leere oder unvollständige Antwort): die
  // Löschung geht trotzdem an die gespeicherte Adresse, statt zu verfallen.
  const client = fakeClient();
  assert.equal(await processPendingDeletions(client, 'caldav', new Map(), new Set([CAL_URL])), 1);

  assert.equal(client.deletes.length, 1);
  assert.equal(client.deletes[0].calendarObject.url, `${CAL_URL}x1.ics`);
  assert.equal(tombstones().length, 0);
});

test('der Lauf löscht an der Adresse, die sein Abruf nennt, nicht an der gespeicherten (#1860)', async () => {
  reset();
  const calRefId = upsertCalendar(CAL_URL);
  const stored = 'https://elsewhere.example/cal/family/x1b.ics';
  outbound.queueEventDeletion(db, insertSyncedEvent({ uid: 'x1b@t', calRefId, objectUrl: stored }));

  const client = fakeClient();
  const index = indexFor('x1b@t', { url: `${CAL_URL}x1b.ics`, etag: '"e1"' });
  assert.equal(await processPendingDeletions(client, 'caldav', index, new Set([CAL_URL])), 1);

  assert.deepEqual(client.deletes.map((d) => d.calendarObject.url), [`${CAL_URL}x1b.ics`]);
  assert.equal(tombstones().length, 0);
});

test('an der gespeicherten Adresse liegt inzwischen ein anderer Termin: der Auftrag fällt ohne DELETE', async () => {
  reset();
  const calRefId = upsertCalendar(CAL_URL);
  outbound.queueEventDeletion(db, insertSyncedEvent({ uid: 'x1d@t', calRefId, objectUrl: `${CAL_URL}reused.ics` }));

  const client = fakeClient();
  const index = indexFor('someone-else@t', { url: `${CAL_URL}reused.ics` });
  const outcome = { sent: 0 };
  assert.equal(await caldavOutbound.processPendingDeletions(
    db, client, 'caldav', index, new Set([CAL_URL]), { accountId, outcome }
  ), 1);

  assert.deepEqual(client.deletes, [], 'ein fremder Termin an der alten Adresse wurde gelöscht');
  assert.equal(tombstones().length, 0);
  assert.equal(outcome.sent, 0, 'ein verfallener Auftrag zählt als ausgeführte Löschung');
});

test('gezählt wird als gelöscht nur, was der Server gelöscht hat', async () => {
  reset();
  const calRefId = upsertCalendar(CAL_URL);
  outbound.queueEventDeletion(db, insertSyncedEvent({ uid: 'cnt1@t', calRefId, objectUrl: `${CAL_URL}cnt1.ics` }));
  outbound.queueEventDeletion(db, insertSyncedEvent({ uid: 'cnt2@t', calRefId }));                                   // ohne Adresse, nicht im Abruf: verfällt
  outbound.queueEventDeletion(db, insertSyncedEvent({ uid: 'cnt3@t', calRefId, objectUrl: `${CAL_URL}cnt3.ics` })); // 404: schon fort

  const client = fakeClient({ onDelete: (p) => { if (p.calendarObject.url.endsWith('cnt3.ics')) throw httpError(404); } });
  const outcome = { sent: 0 };
  assert.equal(await caldavOutbound.processPendingDeletions(
    db, client, 'caldav', new Map(), new Set([CAL_URL]), { accountId, outcome }
  ), 3, 'alle drei Aufträge sind erledigt');
  assert.equal(outcome.sent, 1, 'nur eine Löschung ist beim Server wirklich geschehen');
  assert.equal(tombstones().length, 0);
});

test('zwei Objekte derselben UID im Konto: gelöscht wird das im Kalender des Auftrags', async () => {
  reset();
  const calRefId = upsertCalendar(CAL2_URL);
  outbound.queueEventDeletion(db, insertSyncedEvent({ uid: 'x1c@t', calRefId }));

  // Die Map allein behielte nur das zuletzt gesehene Objekt (hier: das in CAL_URL).
  const index = new caldavOutbound.ObjectIndex();
  index.set('x1c@t', { url: `${CAL2_URL}x1c.ics`, etag: '"work"', data: serverObject('x1c@t'), calendarUrl: CAL2_URL });
  index.set('x1c@t', { url: `${CAL_URL}x1c.ics`, etag: '"family"', data: serverObject('x1c@t'), calendarUrl: CAL_URL });
  const client = fakeClient();
  assert.equal(await processPendingDeletions(client, 'caldav', index, new Set([CAL_URL, CAL2_URL])), 1);

  assert.deepEqual(client.deletes.map((d) => d.calendarObject), [{ url: `${CAL2_URL}x1c.ics`, etag: '"work"' }]);
});

test('findet die URL eines Bestandstermins über den laufenden Abruf', async () => {
  reset();
  const calRefId = upsertCalendar(CAL_URL);
  // Altbestand: vor Migration v106 synchronisiert, daher ohne gespeicherte URL.
  const event = insertSyncedEvent({ uid: 'x2@t', calRefId });
  outbound.queueEventDeletion(db, event);

  const client = fakeClient();
  const index = indexFor('x2@t', { url: `${CAL_URL}found.ics`, etag: '"e2"' });
  assert.equal(await processPendingDeletions(client, 'caldav', index, new Set([CAL_URL])), 1);

  assert.equal(client.deletes[0].calendarObject.url, `${CAL_URL}found.ics`);
  assert.equal(client.deletes[0].calendarObject.etag, '"e2"');
});

test('ein Termin, den der Server nicht mehr führt, gilt als erledigt', async () => {
  reset();
  const calRefId = upsertCalendar(CAL_URL);
  outbound.queueEventDeletion(db, insertSyncedEvent({ uid: 'gone@t', calRefId }));

  const client = fakeClient();
  assert.equal(await processPendingDeletions(client, 'caldav', new Map(), new Set([CAL_URL])), 1);
  assert.equal(client.deletes.length, 0, 'nichts zu löschen');
  assert.equal(tombstones().length, 0);
});

test('ein fremder Account lässt die Vormerkung eines anderen in Ruhe', async () => {
  reset();
  const calRefId = upsertCalendar(CAL_URL);
  outbound.queueEventDeletion(db, insertSyncedEvent({ uid: 'other@t', calRefId }));

  const client = fakeClient();
  // Lauf eines Accounts, der diesen Kalender gar nicht kennt.
  assert.equal(await processPendingDeletions(client, 'caldav', new Map(), new Set([CAL2_URL])), 0);

  assert.equal(client.deletes.length, 0);
  assert.equal(tombstones().length, 1, 'der zuständige Account übernimmt sie');
});

test('ein Serverfehler lässt die Löschung für den nächsten Lauf stehen', async () => {
  reset();
  const calRefId = upsertCalendar(CAL_URL);
  const event = insertSyncedEvent({ uid: 'err@t', calRefId, objectUrl: `${CAL_URL}err.ics` });
  outbound.queueEventDeletion(db, event);

  const client = fakeClient({ onDelete: () => { throw httpError(503); } });
  assert.equal(await processPendingDeletions(client, 'caldav', new Map(), new Set([CAL_URL])), 0);

  // Ein Serverfehler gilt dem ganzen Server und verbraucht keinen Versuch des
  // Eintrags (#1863); er steht aber am Auftrag.
  const [row] = tombstones();
  assert.equal(row.attempts, 0);
  assert.match(row.last_error, /503/);
});

test('ein 404 zählt als erledigt, nicht als Fehlversuch', async () => {
  reset();
  const calRefId = upsertCalendar(CAL_URL);
  outbound.queueEventDeletion(db, insertSyncedEvent({ uid: '404@t', calRefId, objectUrl: `${CAL_URL}a.ics` }));

  const client = fakeClient({ onDelete: () => { throw httpError(404); } });
  assert.equal(await processPendingDeletions(client, 'caldav', new Map(), new Set([CAL_URL])), 1);
  assert.equal(client.deletes.length, 1, 'die Löschung wurde gar nicht erst versucht');
  assert.equal(tombstones().length, 0);
});

// ── Änderungen ausführen ────────────────────────────────────────────────────────

function seedDirty(uid, fields = {}, { objectUrl = `${CAL_URL}${uid}.ics` } = {}) {
  const calRefId = upsertCalendar(CAL_URL);
  const before = insertSyncedEvent({ uid, calRefId, objectUrl, tzid: 'Europe/Berlin' });
  if (Object.keys(fields).length) {
    const sets = Object.keys(fields).map((f) => `${f} = @${f}`).join(', ');
    db.prepare(`UPDATE calendar_events SET ${sets} WHERE id = @id`).run({ ...fields, id: before.id });
  }
  outbound.markEventOutbound(db, before, reload(before.id));
  return reload(before.id);
}

test('schreibt die Änderung als PUT auf die Objekt-URL zurück', async () => {
  reset();
  const event = seedDirty('u1@t', { title: 'Neuer Titel' });

  const client = fakeClient();
  assert.equal(await processPendingUpdates(client, 'caldav', indexFor('u1@t', { url: `${CAL_URL}u1@t.ics` })), 1);

  assert.equal(client.updates.length, 1);
  const sent = client.updates[0].calendarObject;
  assert.equal(sent.url, `${CAL_URL}u1@t.ics`);
  assert.match(sent.data, /SUMMARY:Neuer Titel/);
  assert.match(sent.data, /ATTENDEE;CN=Maria/, 'der Teilnehmer des Servers bleibt erhalten');
  assert.equal(reload(event.id).outbound_dirty, 0);
});

test('eine Umfaerbung erreicht den Server, statt einen leeren PUT zu kosten', async () => {
  reset();
  const event = seedDirty('c1@t', { color: '#3CA368' });

  const client = fakeClient();
  assert.equal(await processPendingUpdates(client, 'caldav', indexFor('c1@t', {
    url: `${CAL_URL}c1@t.ics`, data: serverObject('c1@t', { extra: ['COLOR:tomato'] }),
  })), 1);

  assert.match(client.updates[0].calendarObject.data, /^COLOR:mediumseagreen$/m);
  assert.equal(reload(event.id).outbound_dirty, 0);
});

test('eine Bearbeitung ohne Farbwahl laesst die des Servers stehen', async () => {
  // Der Repro aus der Review von #898: ein Termin kommt ohne COLOR herein (lokal
  // null), der Nutzer aendert nur den TITEL, und danach faerbt ein anderer
  // Client ihn auf dem Server ein. Yuvomi erfaehrt davon zwischen Bearbeitung
  // und Push nichts. Ginge hier ein pauschales null hinaus, raeumte die
  // Titelaenderung eine fremde Farbe ab - vor #899 sogar dauerhaft, weil das
  // Gatter des Inbound an user_modified hing und sie nie zurueckholte.
  reset();
  const event = seedDirty('c2@t', { color: null, title: 'Neuer Titel' });
  assert.equal(reload(event.id).color_modified, 0, 'Vorbedingung: hier wurde keine Farbe gewaehlt');

  const client = fakeClient();
  assert.equal(await processPendingUpdates(client, 'caldav', indexFor('c2@t', {
    url: `${CAL_URL}c2@t.ics`, data: serverObject('c2@t', { extra: ['COLOR:tomato'] }),
  })), 1);

  const sent = client.updates[0].calendarObject.data;
  assert.match(sent, /^COLOR:tomato$/m, 'die fremde Farbe ueberlebt die Bearbeitung');
  assert.match(sent, /SUMMARY:Neuer Titel/, 'und die Bearbeitung selbst kommt an');
  assert.equal(reload(event.id).outbound_dirty, 0);
});

test('ein geleertes Feld raeumt die Farbe beim Server ab (#899)', async () => {
  // Die Gegenprobe zum Test darueber und der Fall, den #898 zurueckbekommt:
  // dieselbe Ausgangslage, nur hat der Nutzer die Farbe hier wirklich geleert.
  // Ohne diesen Test waere der Test darueber auch dann gruen, wenn der Ausgang
  // ueberhaupt keine Farbe mehr entfernen koennte.
  reset();
  const event = seedDirty('c3@t', { color: null, color_modified: 1 });

  const client = fakeClient();
  assert.equal(await processPendingUpdates(client, 'caldav', indexFor('c3@t', {
    url: `${CAL_URL}c3@t.ics`, data: serverObject('c3@t', { extra: ['COLOR:tomato'] }),
  })), 1);

  const sent = client.updates[0].calendarObject.data;
  assert.doesNotMatch(sent, /^COLOR:/m, 'die geleerte Farbe muss auch drueben verschwinden');
  assert.match(sent, /ATTENDEE;CN=Maria/, 'und nur sie - der Rest des Objekts bleibt unangetastet');
  assert.equal(reload(event.id).outbound_dirty, 0);
});

test('ohne das Originalobjekt wird nichts geschrieben, sondern vertagt', async () => {
  reset();
  const event = seedDirty('u2@t', { title: 'Neu' });

  const client = fakeClient();
  // Der Lauf hat dieses Objekt nicht geholt (anderer Kalender, Fetch-Fehler).
  assert.equal(await processPendingUpdates(client, 'caldav', new Map()), 0);

  assert.equal(client.updates.length, 0, 'ein Neuaufbau würde Serverfelder verlieren');
  assert.equal(reload(event.id).outbound_dirty, 1, 'die Änderung bleibt vorgemerkt');
});

test('ein Serverfehler lässt die Änderung für den nächsten Lauf stehen', async () => {
  reset();
  const event = seedDirty('u3@t', { title: 'Neu' });

  const client = fakeClient({ onUpdate: () => { throw httpError(500); } });
  await processPendingUpdates(client, 'caldav', indexFor('u3@t'));

  // Kein Versuch des Eintrags verbraucht: der Fehler gilt dem Server (#1863).
  const row = reload(event.id);
  assert.equal(row.outbound_dirty, 1);
  assert.equal(row.outbound_attempts, 0);
});

test('ein etag-Konflikt (412) ist ein Wiederholungsfall', async () => {
  reset();
  const event = seedDirty('u4@t', { title: 'Neu' });

  const client = fakeClient({ onUpdate: () => { throw httpError(412); } });
  await processPendingUpdates(client, 'caldav', indexFor('u4@t'));

  assert.equal(reload(event.id).outbound_dirty, 1, 'der nächste Lauf liest den frischen etag');
});

test('ein auf dem Server gelöschter Termin verwirft die Änderung', async () => {
  reset();
  const event = seedDirty('u5@t', { title: 'Neu' });

  const client = fakeClient({ onUpdate: () => { throw httpError(404); } });
  await processPendingUpdates(client, 'caldav', indexFor('u5@t'));

  assert.equal(reload(event.id).outbound_dirty, 0);
});

test('ein Objekt ohne passendes VEVENT verwirft die Änderung, statt es zu zerstören', async () => {
  reset();
  const event = seedDirty('u6@t', { title: 'Neu' });

  const client = fakeClient();
  const index = indexFor('u6@t', { data: serverObject('jemand-anderes@t') });
  assert.equal(await processPendingUpdates(client, 'caldav', index), 0);

  assert.equal(client.updates.length, 0);
  assert.equal(reload(event.id).outbound_dirty, 0);
});

// ── Kalenderwechsel ─────────────────────────────────────────────────────────────

test('ein Kalenderwechsel legt im Ziel an und löscht danach in der Quelle', async () => {
  reset();
  const calRefId = upsertCalendar(CAL_URL);
  const before = insertSyncedEvent({
    uid: 'mv@t', calRefId, objectUrl: `${CAL_URL}mv@t.ics`, target: CAL_URL,
  });
  db.prepare('UPDATE calendar_events SET target_caldav_calendar_url = ? WHERE id = ?').run(CAL2_URL, before.id);
  outbound.markEventOutbound(db, before, reload(before.id));

  const client = fakeClient();
  const calendars = new Map([[CAL2_URL, { url: CAL2_URL, displayName: 'Arbeit' }]]);
  assert.equal(await processPendingUpdates(client, 'caldav', indexFor('mv@t'), calendars), 1);

  assert.equal(client.creates.length, 1);
  assert.equal(client.creates[0].calendar.url, CAL2_URL);
  assert.equal(client.deletes.length, 1, 'die Quelle wird erst nach dem Anlegen geräumt');
  assert.equal(client.deletes[0].calendarObject.url, `${CAL_URL}mv@t.ics`);
  assert.equal(reload(before.id).outbound_move_to, null);
});

test('scheitert das Anlegen im Ziel, wird in der Quelle nichts gelöscht', async () => {
  reset();
  const calRefId = upsertCalendar(CAL_URL);
  const before = insertSyncedEvent({
    uid: 'mv2@t', calRefId, objectUrl: `${CAL_URL}mv2@t.ics`, target: CAL_URL,
  });
  db.prepare('UPDATE calendar_events SET target_caldav_calendar_url = ? WHERE id = ?').run(CAL2_URL, before.id);
  outbound.markEventOutbound(db, before, reload(before.id));

  const client = fakeClient({ onCreate: () => { throw httpError(507); } });
  const calendars = new Map([[CAL2_URL, { url: CAL2_URL, displayName: 'Arbeit' }]]);
  await processPendingUpdates(client, 'caldav', indexFor('mv2@t'), calendars);

  assert.equal(client.deletes.length, 0, 'sonst wäre der Termin nirgends mehr');
  assert.equal(reload(before.id).outbound_move_to, CAL2_URL, 'der nächste Lauf versucht es erneut');
});

// ── Nach dem Kalenderwechsel: die Zeile zeigt auf das Ziel ─────────────────────
//
// Bis zum nächsten Inbound-Lauf zeigten calendar_ref_id und external_object_url
// weiter auf die Quelle, deren Objekt der Umzug gerade gelöscht hatte. Alles, was
// in diesem Fenster am Termin geschieht, adressiert diese beiden Spalten: ein
// Löschen lief per DELETE auf die tote URL, das 404 galt als erledigt, der
// Tombstone fiel weg - und der nächste Lauf importierte den Termin aus dem Ziel
// neu. Google zieht calendar_ref_id im Umzug sofort nach (`applyMove`).

function seedMoved(uid) {
  const calRefId = upsertCalendar(CAL_URL);
  const before = insertSyncedEvent({ uid, calRefId, objectUrl: `${CAL_URL}${uid}.ics`, target: CAL_URL });
  db.prepare('UPDATE calendar_events SET target_caldav_calendar_url = ? WHERE id = ?').run(CAL2_URL, before.id);
  outbound.markEventOutbound(db, before, reload(before.id));
  return reload(before.id);
}

async function runMove(uid) {
  const calendars = new Map([[CAL2_URL, { url: CAL2_URL, displayName: 'Arbeit' }]]);
  return processPendingUpdates(fakeClient(), 'caldav', indexFor(uid), calendars);
}

function calRefFor(url) {
  return db.prepare(`SELECT id FROM external_calendars WHERE source = 'caldav' AND external_id = ?`).get(url)?.id;
}

test('a calendar move takes the changed occurrences of the object along (#4059)', async () => {
  reset();
  const event = seedMoved('mvs@t');
  const changed = insertSyncedEvent({ uid: 'mvs@t::2035-03-17', calRefId: event.calendar_ref_id, objectUrl: event.external_object_url });
  const other = insertSyncedEvent({ uid: 'mvs@t::2035-03-24', calRefId: event.calendar_ref_id });
  outbound.recordObjectUrl(db, other.id, `${CAL_URL}own.ics`);
  assert.equal(await runMove('mvs@t'), 1);

  assert.equal(reload(changed.id).external_object_url, reload(event.id).external_object_url);
  assert.equal(reload(changed.id).calendar_ref_id, reload(event.id).calendar_ref_id);
  assert.notEqual(reload(changed.id).calendar_ref_id, event.calendar_ref_id);
  assert.deepEqual(outbound.occurrencesInObjectOf(db, reload(event.id)), [changed.id], 'deleting the series still finds the occurrence');
  assert.deepEqual([reload(other.id).external_object_url, reload(other.id).calendar_ref_id], [`${CAL_URL}own.ics`, event.calendar_ref_id], 'another object stays');
});

test('a calendar move from an occurrence row takes the series row along (#4059)', async () => {
  reset();
  const event = seedMoved('mvo@t::2035-03-17');
  const series = insertSyncedEvent({ uid: 'mvo@t', calRefId: event.calendar_ref_id, objectUrl: event.external_object_url });
  assert.equal(await runMove(event.external_calendar_id), 1);

  assert.equal(reload(series.id).external_object_url, reload(event.id).external_object_url);
  assert.equal(reload(series.id).calendar_ref_id, reload(event.id).calendar_ref_id);
});

test('nach dem Kalenderwechsel zeigt der Termin auf den Zielkalender und sein neues Objekt', async () => {
  reset();
  const event = seedMoved('mv4@t');
  assert.equal(await runMove('mv4@t'), 1);

  const row = reload(event.id);
  assert.ok(calRefFor(CAL2_URL), 'der Zielkalender hat seine external_calendars-Zeile');
  assert.equal(row.calendar_ref_id, calRefFor(CAL2_URL), 'calendar_ref_id folgt dem Umzug');
  assert.equal(row.external_object_url, `${CAL2_URL}mv4@t.ics`,
    'die Objekt-URL ist die, unter der der Umzug angelegt hat');
});

test('ein Löschen direkt nach dem Umzug trifft das Objekt im Zielkalender', async () => {
  reset();
  const event = seedMoved('mv5@t');
  await runMove('mv5@t');

  assert.equal(outbound.queueEventDeletion(db, reload(event.id)), true);
  const [row] = tombstones();
  assert.equal(row.calendar_external_id, CAL2_URL, 'der Tombstone gehört zum Zielkalender');
  assert.equal(row.object_url, `${CAL2_URL}mv5@t.ics`);

  const client = fakeClient();
  await processPendingDeletions(client, 'caldav', new Map(), new Set([CAL_URL, CAL2_URL]));
  assert.equal(client.deletes[0].calendarObject.url, `${CAL2_URL}mv5@t.ics`,
    'die alte URL ist schon gelöscht - ihr 404 hätte den Tombstone als erledigt verworfen');
});

test('eine Bearbeitung nach dem Umzug geht an das Objekt im Zielkalender', async () => {
  reset();
  const event = seedMoved('mv6@t');
  await runMove('mv6@t');

  db.prepare("UPDATE calendar_events SET title = 'Nach dem Umzug' WHERE id = ?").run(event.id);
  outbound.markOutbound(db, event.id, { dirty: true });

  // Der volle Lauf findet das Objekt nur noch im Ziel. Der Inbound überspringt
  // einen Termin mit ausstehendem Push, korrigiert die Spalten also nicht vorher.
  const client = fakeClient();
  const index = indexFor('mv6@t', { url: `${CAL2_URL}mv6@t.ics`, calendarUrl: CAL2_URL });
  assert.equal(await processPendingUpdates(client, 'caldav', index), 1);
  assert.equal(client.updates[0].calendarObject.url, `${CAL2_URL}mv6@t.ics`,
    'ein PUT auf die gelöschte URL endet im 404, und das verwirft die Bearbeitung');
});

test('ein Wechsel zurück in den Ausgangskalender wird als Umzug erkannt', async () => {
  reset();
  const event = seedMoved('mv7@t');
  await runMove('mv7@t');

  const before = reload(event.id);
  db.prepare('UPDATE calendar_events SET target_caldav_calendar_url = ? WHERE id = ?').run(CAL_URL, event.id);
  assert.equal(outbound.markEventOutbound(db, before, reload(event.id)), true,
    'zeigte calendar_ref_id noch auf die Quelle, sähe das Ziel wie der aktuelle Kalender aus');
  assert.equal(reload(event.id).outbound_move_to, CAL_URL);
});

test('der Umzug übernimmt Name und Farbe des Zielkalenders aus der Kontoauswahl', async () => {
  // Dieselben Werte, die der nächste Inbound-Lauf schreibt: sonst setzte der Umzug
  // eine vorhandene Kalenderfarbe bis dahin auf null.
  reset();
  db.prepare('DELETE FROM caldav_calendar_selection').run();
  const accountId = db.prepare('SELECT id FROM caldav_accounts LIMIT 1').get().id;
  db.prepare(`INSERT INTO caldav_calendar_selection (account_id, calendar_url, calendar_name, calendar_color, enabled)
              VALUES (?, ?, 'Arbeit (Auswahl)', '#FF8800', 1)`).run(accountId, CAL2_URL);
  // Eine ältere Kalenderzeile mit anderem Stand: die Auswahl gewinnt, wie im Inbound.
  upsertCalendar(CAL2_URL, 'Arbeit (alt)');

  const event = seedMoved('mv8@t');
  await runMove('mv8@t');

  const cal = db.prepare('SELECT id, name, color FROM external_calendars WHERE external_id = ?').get(CAL2_URL);
  assert.equal(reload(event.id).calendar_ref_id, cal.id);
  assert.equal(cal.name, 'Arbeit (Auswahl)');
  assert.equal(cal.color, '#FF8800');
});

test('eine Ziel-URL ohne Schrägstrich am Ende wird als Collection behandelt', async () => {
  // tsdav bildet die Objekt-URL mit new URL(filename, calendar.url). Ohne den
  // Schrägstrich ersetzt das das letzte Segment: das Objekt käme nach /cal/ statt
  // nach /cal/work/, und die gespeicherte URL zeigte auf dieselbe falsche Stelle.
  reset();
  const bare = 'https://dav.example/cal/work';
  const calRefId = upsertCalendar(CAL_URL);
  const before = insertSyncedEvent({ uid: 'mv10@t', calRefId, objectUrl: `${CAL_URL}mv10@t.ics`, target: CAL_URL });
  db.prepare('UPDATE calendar_events SET target_caldav_calendar_url = ? WHERE id = ?').run(bare, before.id);
  outbound.markEventOutbound(db, before, reload(before.id));

  const client = fakeClient();
  const calendars = new Map([[bare, { url: bare, displayName: 'Arbeit' }]]);
  assert.equal(await processPendingUpdates(client, 'caldav', indexFor('mv10@t'), calendars), 1);

  assert.equal(client.creates[0].calendar.url, `${bare}/`, 'der PUT geht in die Collection');
  const row = reload(before.id);
  assert.equal(row.external_object_url, `${bare}/mv10@t.ics`);
  assert.equal(row.calendar_ref_id, calRefFor(bare), 'die Kalenderzeile behält die URL der Auswahl');
});

test('wird der Termin während des Umzugs gelöscht, wird auch die Kopie im Ziel gelöscht', async () => {
  // Der Sofortversuch läuft ohne await hinter der Antwort. Löscht jemand den
  // Termin, während das Anlegen im Ziel noch unterwegs ist, legt die Route den
  // Tombstone mit der alten Quelle an - die neue Kopie bliebe sonst stehen und
  // käme mit dem nächsten Lauf zurück.
  reset();
  const event = seedMoved('mv11@t');

  const client = fakeClient({
    onCreate: () => {
      outbound.queueEventDeletion(db, reload(event.id));
      db.prepare('DELETE FROM calendar_events WHERE id = ?').run(event.id);
    },
  });
  const calendars = new Map([[CAL2_URL, { url: CAL2_URL, displayName: 'Arbeit' }]]);
  await processPendingUpdates(client, 'caldav', indexFor('mv11@t'), calendars);

  const target = tombstones().find((t) => t.calendar_external_id === CAL2_URL);
  assert.ok(target, 'für die Kopie im Ziel steht ein Tombstone');
  assert.equal(target.event_external_id, 'mv11@t');
  assert.equal(target.object_url, `${CAL2_URL}mv11@t.ics`);
  assert.ok(outbound.hasPendingDeletion(db, 'caldav', 'mv11@t', { accountId }), 'der Inbound importiert die UID nicht neu');

  const cleanup = fakeClient();
  await processPendingDeletions(cleanup, 'caldav', new Map(), new Set([CAL_URL, CAL2_URL]));
  assert.ok(cleanup.deletes.some((d) => d.calendarObject.url === `${CAL2_URL}mv11@t.ics`),
    'der nächste Lauf räumt die Kopie im Ziel ab');
});

// ── Ein widerrufener Umzug ──────────────────────────────────────────────────────
//
// Zwischen Vormerkung und Ausführung liegt mindestens ein Sync-Lauf, und der kann
// scheitern (Server offline, Ziel gerade weg). In diesem Fenster darf der Nutzer
// seine Wahl zurücknehmen: markOutbound schreibt das Ziel über COALESCE, damit eine
// Feldänderung einen wartenden Umzug nicht verschluckt - ohne ausdrückliches
// Zurücknehmen kam deshalb keine spätere Wahl mehr gegen die alte Vormerkung an.

test('nach einem gescheiterten Umzug nimmt die Rückkehr zum aktuellen Kalender ihn zurück', async () => {
  reset();
  const event = seedMoved('mv18@t');
  const calendars = new Map([[CAL2_URL, { url: CAL2_URL, displayName: 'Arbeit' }]]);
  await processPendingUpdates(
    fakeClient({ onCreate: () => { throw httpError(507); } }), 'caldav', indexFor('mv18@t'), calendars,
  );
  assert.equal(reload(event.id).outbound_move_to, CAL2_URL, 'Vorbedingung: der Umzug steht weiter an');

  const before = reload(event.id);
  db.prepare('UPDATE calendar_events SET target_caldav_calendar_url = ? WHERE id = ?').run(CAL_URL, event.id);
  assert.equal(outbound.markEventOutbound(db, before, reload(event.id)), false, 'es bleibt nichts auszuführen');
  assert.equal(reload(event.id).outbound_move_to, null);

  const client = fakeClient();
  assert.equal(await processPendingUpdates(client, 'caldav', indexFor('mv18@t'), calendars), 0);
  assert.equal(client.creates.length, 0, 'der Termin bleibt in dem Kalender, der gewählt ist');
});

test('ein drittes Ziel ersetzt den wartenden Umzug', () => {
  reset();
  const CAL3_URL = 'https://dav.example/cal/school/';
  const event  = seedMoved('mv19@t');
  const before = reload(event.id);
  db.prepare('UPDATE calendar_events SET target_caldav_calendar_url = ? WHERE id = ?').run(CAL3_URL, event.id);

  assert.equal(outbound.markEventOutbound(db, before, reload(event.id)), true);
  assert.equal(reload(event.id).outbound_move_to, CAL3_URL, 'der letzte Wunsch gilt');
});

test('eine Feldänderung ohne Zielwahl lässt den wartenden Umzug stehen', () => {
  // Die Gegenprobe zum Zurücknehmen: nur eine Zielwahl IM REQUEST darf einen Umzug
  // beenden. Der Zustand allein sagt nichts - sonst verlöre jede andere Bearbeitung
  // den wartenden Umzug.
  reset();
  const event  = seedMoved('mv20@t');
  const before = reload(event.id);
  db.prepare("UPDATE calendar_events SET title = 'Anders' WHERE id = ?").run(event.id);

  assert.equal(outbound.markEventOutbound(db, before, reload(event.id)), true);
  const row = reload(event.id);
  assert.equal(row.outbound_move_to, CAL2_URL);
  assert.equal(row.outbound_dirty, 1);
});

test('ein noch offener Push macht die Rücknahme zum Sofortversuch wert', () => {
  // Der Rückgabewert steuert den Sofortversuch der Route. Er muss den Zustand NACH
  // dem Aufruf melden, nicht nur die Arbeit dieses Aufrufs: bleibt aus einem
  // gescheiterten Versuch ein Push offen, wartete er sonst auf den nächsten Sync.
  reset();
  const event   = seedMoved('mv21@t');
  const renamed = reload(event.id);
  db.prepare("UPDATE calendar_events SET title = 'Anders' WHERE id = ?").run(event.id);
  outbound.markEventOutbound(db, renamed, reload(event.id));
  assert.equal(reload(event.id).outbound_dirty, 1, 'Vorbedingung: ein Push steht an');

  const before = reload(event.id);
  db.prepare('UPDATE calendar_events SET target_caldav_calendar_url = ? WHERE id = ?').run(CAL_URL, event.id);

  assert.equal(outbound.markEventOutbound(db, before, reload(event.id)), true);
  const row = reload(event.id);
  assert.equal(row.outbound_move_to, null);
  assert.equal(row.outbound_dirty, 1, 'der Push bleibt, nur der Umzug fällt');
});

test('auch ohne CalDAV-Konto wird ein wartender Umzug zurückgenommen', () => {
  // Zurücknehmen ist eine lokale Buchung und braucht kein schreibbares Konto. Bliebe
  // der Umzug stehen, liefe er los, sobald wieder ein Konto eingerichtet ist.
  reset();
  const event  = seedMoved('mv22@t');
  const before = reload(event.id);
  db.prepare('UPDATE calendar_events SET target_caldav_calendar_url = ? WHERE id = ?').run(CAL_URL, event.id);

  db.prepare('DELETE FROM caldav_accounts').run();
  assert.equal(outbound.markEventOutbound(db, before, reload(event.id)), false, 'kein Sofortversuch, es geht nichts hinaus');

  assert.equal(reload(event.id).outbound_move_to, null);
});

test('ohne CalDAV-Konto entsteht dagegen kein neuer Umzug', () => {
  // Die Gegenprobe: der Guard fällt nur für das Zurücknehmen, nicht fürs Vormerken.
  reset();
  const calRefId = upsertCalendar(CAL_URL);
  const before = insertSyncedEvent({ uid: 'mv23@t', calRefId, target: CAL_URL });
  db.prepare('UPDATE calendar_events SET target_caldav_calendar_url = ? WHERE id = ?').run(CAL2_URL, before.id);

  db.prepare('DELETE FROM caldav_accounts').run();
  assert.equal(outbound.markEventOutbound(db, before, reload(before.id)), false);

  assert.equal(reload(before.id).outbound_move_to, null);
});

// ── Was während des Provider-Aufrufs eintrifft ──────────────────────────────────
//
// Der Patch wird vor den awaits aus der Zeile gebaut. Eine Bearbeitung, die in
// dieser Zeit ankommt, setzt outbound_dirty erneut - ein pauschales Abräumen
// danach löschte ihre Markierung, und der nächste Inbound überschriebe sie.

test('eine Bearbeitung während des Umzugs bleibt für den nächsten Push vorgemerkt', async () => {
  reset();
  const event = seedMoved('mv12@t');

  const client = fakeClient({
    onCreate: () => {
      const before = reload(event.id);
      db.prepare("UPDATE calendar_events SET title = 'Während des Umzugs' WHERE id = ?").run(event.id);
      outbound.markEventOutbound(db, before, reload(event.id));
    },
  });
  const calendars = new Map([[CAL2_URL, { url: CAL2_URL, displayName: 'Arbeit' }]]);
  assert.equal(await processPendingUpdates(client, 'caldav', indexFor('mv12@t'), calendars), 1);

  assert.doesNotMatch(client.creates[0].iCalString, /Während des Umzugs/,
    'Vorbedingung: das angelegte Objekt trägt noch den alten Stand');
  const row = reload(event.id);
  assert.equal(row.outbound_dirty, 1, 'die neuere Bearbeitung wartet auf ihren Push');
  assert.equal(row.outbound_move_to, null, 'der Umzug selbst ist erledigt');
  assert.equal(row.calendar_ref_id, calRefFor(CAL2_URL));
});

test('eine Bearbeitung während des PUT bleibt für den nächsten Push vorgemerkt', async () => {
  reset();
  const event = seedDirty('u7@t', { title: 'Erste Fassung' });

  const client = fakeClient({
    onUpdate: () => {
      const before = reload(event.id);
      db.prepare("UPDATE calendar_events SET title = 'Zweite Fassung' WHERE id = ?").run(event.id);
      outbound.markEventOutbound(db, before, reload(event.id));
    },
  });
  assert.equal(await processPendingUpdates(client, 'caldav', indexFor('u7@t')), 1);

  assert.match(client.updates[0].calendarObject.data, /SUMMARY:Erste Fassung/);
  assert.equal(reload(event.id).outbound_dirty, 1, 'die zweite Fassung ist noch nicht beim Server');
});

test('ein während des PUT vorgemerkter Umzug bleibt stehen', async () => {
  reset();
  const event = seedDirty('u8@t', { title: 'Neu' });

  const client = fakeClient({
    onUpdate: () => {
      const before = reload(event.id);
      db.prepare('UPDATE calendar_events SET target_caldav_calendar_url = ? WHERE id = ?').run(CAL2_URL, event.id);
      outbound.markEventOutbound(db, before, reload(event.id));
    },
  });
  await processPendingUpdates(client, 'caldav', indexFor('u8@t'));

  const row = reload(event.id);
  assert.equal(row.outbound_move_to, CAL2_URL, 'der Umzug läuft im nächsten Durchgang');
  assert.equal(row.outbound_dirty, 0, 'die Feldänderung selbst ist angekommen');
});

// ── Was während eines früheren Termins desselben Laufs eintrifft (#2944) ────────
//
// Die Liste der wartenden Termine wird einmal gelesen, dann geht ein Termin nach
// dem anderen hinaus. Während der PUT des ersten unterwegs ist, kann der Nutzer
// den zweiten umsetzen; dessen Zeile in der Liste ist dann veraltet.

/** @param {...string} uids */
function indexForAll(...uids) {
  return new Map(uids.flatMap((uid) => [...indexFor(uid)]));
}

/**
 * Setzt das Ziel eines Termins um, wie es die Route tut.
 * @param {number} eventId
 * @param {string} url
 */
function retarget(eventId, url) {
  const before = reload(eventId);
  db.prepare('UPDATE calendar_events SET target_caldav_calendar_url = ? WHERE id = ?').run(url, eventId);
  outbound.markEventOutbound(db, before, reload(eventId));
}

test('#2944: ein während des Laufs zurückgenommener Umzug läuft nicht mehr los', async () => {
  reset();
  const first = seedDirty('race1a@t', { title: 'Erster' });
  const event = seedMoved('race1b@t');

  const client = fakeClient({ onUpdate: () => retarget(event.id, CAL_URL) });
  const calendars = new Map([[CAL2_URL, { url: CAL2_URL, displayName: 'Arbeit' }]]);
  await processPendingUpdates(client, 'caldav', indexForAll('race1a@t', 'race1b@t'), calendars);

  assert.equal(client.updates.length, 1, 'Vorbedingung: der erste Termin ging hinaus');
  assert.equal(reload(first.id).outbound_dirty, 0);
  assert.equal(client.creates.length, 0, 'der Termin bleibt in dem Kalender, der jetzt gewählt ist');
  assert.equal(client.deletes.length, 0);
  const row = reload(event.id);
  assert.equal(row.calendar_ref_id, calRefFor(CAL_URL));
  assert.equal(row.outbound_move_to, null);
});

test('#2944: ein während des Laufs gewähltes Ziel fällt nicht mit dem verschwundenen', async () => {
  reset();
  const CAL3_URL = 'https://dav.example/cal/school/';
  seedDirty('race2a@t', { title: 'Erster' });
  const event = seedMoved('race2b@t');
  retarget(event.id, CAL3_URL);
  assert.equal(reload(event.id).outbound_move_to, CAL3_URL, 'Vorbedingung: der Umzug geht in einen Kalender, den es nicht mehr gibt');

  const client = fakeClient({ onUpdate: () => retarget(event.id, CAL2_URL) });
  const calendars = new Map([[CAL2_URL, { url: CAL2_URL, displayName: 'Arbeit' }]]);
  await processPendingUpdates(client, 'caldav', indexForAll('race2a@t', 'race2b@t'), calendars);

  assert.deepEqual(client.creates.map((c) => c.calendar.url), [CAL2_URL], 'der Umzug geht in den zuletzt gewählten Kalender');
  const row = reload(event.id);
  assert.equal(row.calendar_ref_id, calRefFor(CAL2_URL));
  assert.equal(row.outbound_move_to, null);
});

test('#2944: eine während des Laufs eingetroffene Bearbeitung geht im selben Lauf hinaus', async () => {
  reset();
  const CAL3_URL = 'https://dav.example/cal/school/';
  seedDirty('race3a@t', { title: 'Erster' });
  const event = seedMoved('race3b@t');
  retarget(event.id, CAL3_URL);
  assert.equal(reload(event.id).outbound_dirty, 0, 'Vorbedingung: in der Liste steht nur der Umzug');

  const client = fakeClient({
    onUpdate: (/** @type {any} */ p) => {
      if (!p.calendarObject.url.includes('race3a@t')) return;
      const before = reload(event.id);
      db.prepare("UPDATE calendar_events SET title = 'Während des Laufs' WHERE id = ?").run(event.id);
      outbound.markEventOutbound(db, before, reload(event.id));
    },
  });
  await processPendingUpdates(client, 'caldav', indexForAll('race3a@t', 'race3b@t'), new Map());

  const sent = client.updates.find((u) => u.calendarObject.url.includes('race3b@t'));
  assert.ok(sent, 'der PUT des zweiten Termins wartet nicht auf den nächsten Lauf');
  assert.match(sent.calendarObject.data, /SUMMARY:Während des Laufs/);
  assert.equal(reload(event.id).outbound_dirty, 0);
});

test('#2944: ein während des scheiternden Anlegens gewähltes Ziel fällt nicht mit ihm', async () => {
  reset();
  const CAL3_URL = 'https://dav.example/cal/school/';
  const event = seedMoved('race4@t');

  // 404 auf das Anlegen heisst "das Ziel ist weg": nur dieser Umzug fällt.
  const client = fakeClient({ onCreate: () => { retarget(event.id, CAL3_URL); throw httpError(404); } });
  const calendars = new Map([[CAL2_URL, { url: CAL2_URL, displayName: 'Arbeit' }]]);
  await processPendingUpdates(client, 'caldav', indexFor('race4@t'), calendars);

  assert.equal(client.creates.length, 1);
  assert.equal(reload(event.id).outbound_move_to, CAL3_URL, 'der zuletzt gewählte Kalender steht weiter an');
});

test('#2944: ein während des abgelehnten Anlegens gewähltes Ziel überlebt das Aufgeben', async () => {
  reset();
  const CAL3_URL = 'https://dav.example/cal/school/';
  const event = seedMoved('race5@t');

  // 400 gibt den Umzug sofort auf (handleUpdateError -> giveUp).
  const client = fakeClient({ onCreate: () => { retarget(event.id, CAL3_URL); throw httpError(400); } });
  const calendars = new Map([[CAL2_URL, { url: CAL2_URL, displayName: 'Arbeit' }]]);
  await processPendingUpdates(client, 'caldav', indexFor('race5@t'), calendars);

  assert.equal(reload(event.id).outbound_move_to, CAL3_URL, 'der zuletzt gewählte Kalender steht weiter an');
});

test('#2944: ein während der abgelehnten Quelllöschung gewähltes Ziel überlebt das Aufgeben', async () => {
  // Die Kopie steht im Ziel, die Quelle lehnt ihr Löschen ab (400), und für das
  // Objekt wartet schon der Auftrag eines anderen Kontos: der Umzug bleibt nicht
  // vorgemerkt, sondern wird nach dem 400 aufgegeben. Während des DELETE hat der
  // Nutzer CAL3 gewählt - das ist ein neuer Umzug.
  reset();
  const CAL3_URL = 'https://dav.example/cal/school/';
  const event = seedMoved('race6@t');
  const other = Number(db.prepare(`INSERT INTO caldav_accounts (name, caldav_url, username, password)
              VALUES ('Andere', 'https://dav.example/', 'v', 'p')`).run().lastInsertRowid);
  db.prepare(`INSERT INTO calendar_pending_deletions
                (source, calendar_external_id, event_external_id, object_url, caldav_account_id)
              VALUES ('caldav', ?, 'race6@t', ?, ?)`).run(CAL_URL, `${CAL_URL}race6@t.ics`, other);

  const client = fakeClient({ onDelete: () => { retarget(event.id, CAL3_URL); throw httpError(400); } });
  const calendars = new Map([[CAL2_URL, { url: CAL2_URL, displayName: 'Arbeit' }]]);
  await processPendingUpdates(client, 'caldav', indexFor('race6@t'), calendars);

  assert.equal(client.creates.length, 1, 'Vorbedingung: die Kopie im Ziel steht');
  assert.equal(client.deletes.length, 1, 'Vorbedingung: das Löschen in der Quelle wurde abgelehnt');
  assert.equal(reload(event.id).outbound_move_to, CAL3_URL, 'der zuletzt gewählte Kalender steht weiter an');
});

test('wird der Quellkalender während des Umzugs aufgeräumt, bleibt die Kopie im Ziel stehen', async () => {
  // Abwählen mit "Termine löschen" entfernt die Zeilen lokal und fasst den Anbieter
  // ausdrücklich nicht an (calendar-prune.js). Eine fehlende Zeile ist deshalb kein
  // Löschwunsch: ein Tombstone hier löschte den Termin bei allen anderen Clients.
  reset();
  const { deleteMirroredEvents } = await import('../server/services/calendar-prune.js');
  const event = seedMoved('mv15@t');

  const client = fakeClient({ onCreate: () => { deleteMirroredEvents(db, [CAL_URL]); } });
  const calendars = new Map([[CAL2_URL, { url: CAL2_URL, displayName: 'Arbeit' }]]);
  await processPendingUpdates(client, 'caldav', indexFor('mv15@t'), calendars);

  assert.equal(reload(event.id), undefined, 'Vorbedingung: das Aufräumen hat die Zeile entfernt');
  assert.deepEqual(tombstones(), [], 'kein Tombstone - weder für die Quelle noch für das Ziel');
});

test('ein Tombstone derselben UID in einem fremden Kalender gilt nicht als Löschen dieses Termins', async () => {
  reset();
  const { deleteMirroredEvents } = await import('../server/services/calendar-prune.js');
  const CAL3_URL = 'https://dav.example/cal/school/';
  const event = seedMoved('mv16@t');
  outbound.queueDeletion(db, {
    source: 'caldav', calendarExternalId: CAL3_URL, eventExternalId: 'mv16@t', objectUrl: `${CAL3_URL}mv16@t.ics`,
  });

  const client = fakeClient({ onCreate: () => { deleteMirroredEvents(db, [CAL_URL]); } });
  const calendars = new Map([[CAL2_URL, { url: CAL2_URL, displayName: 'Arbeit' }]]);
  await processPendingUpdates(client, 'caldav', indexFor('mv16@t'), calendars);

  assert.equal(reload(event.id), undefined);
  assert.equal(tombstones().filter((t) => t.calendar_external_id === CAL2_URL).length, 0);
});

test('auch Altbestand ohne gespeicherte URL erkennt das Löschen während des Umzugs', async () => {
  // Ohne external_object_url trägt der Tombstone der Route keine URL, nur den
  // Quellkalender. Daran muss das Löschen erkannt werden.
  reset();
  const calRefId = upsertCalendar(CAL_URL);
  const before = insertSyncedEvent({ uid: 'mv17@t', calRefId, target: CAL_URL });
  db.prepare('UPDATE calendar_events SET target_caldav_calendar_url = ? WHERE id = ?').run(CAL2_URL, before.id);
  outbound.markEventOutbound(db, before, reload(before.id));

  const client = fakeClient({
    onCreate: () => {
      outbound.queueEventDeletion(db, reload(before.id));
      db.prepare('DELETE FROM calendar_events WHERE id = ?').run(before.id);
    },
  });
  const calendars = new Map([[CAL2_URL, { url: CAL2_URL, displayName: 'Arbeit' }]]);
  await processPendingUpdates(client, 'caldav', indexFor('mv17@t'), calendars);

  assert.equal(tombstones().find((t) => t.calendar_external_id === CAL_URL)?.object_url, null,
    'Vorbedingung: der Tombstone der Route kennt keine URL');
  const target = tombstones().find((t) => t.calendar_external_id === CAL2_URL);
  assert.equal(target?.object_url, `${CAL2_URL}mv17@t.ics`);
});

test('ein Rückweg in die Quelle während des Umzugs wird als neuer Umzug vorgemerkt', async () => {
  // Während das Anlegen im Ziel läuft, steht calendar_ref_id noch auf der Quelle.
  // Die Route sieht im Rückweg dorthin deshalb keinen Umzug und lässt die alte
  // Vormerkung stehen - nach dem Umzug läge der Termin im Ziel, gewählt ist die Quelle.
  reset();
  const event = seedMoved('mv13@t');

  const client = fakeClient({
    onCreate: () => {
      const before = reload(event.id);
      db.prepare('UPDATE calendar_events SET target_caldav_calendar_url = ? WHERE id = ?').run(CAL_URL, event.id);
      outbound.markEventOutbound(db, before, reload(event.id));
    },
  });
  const calendars = new Map([[CAL2_URL, { url: CAL2_URL, displayName: 'Arbeit' }]]);
  await processPendingUpdates(client, 'caldav', indexFor('mv13@t'), calendars);

  const row = reload(event.id);
  assert.equal(row.calendar_ref_id, calRefFor(CAL2_URL), 'Vorbedingung: der Umzug ins Ziel ist ausgeführt');
  assert.equal(row.outbound_move_to, CAL_URL, 'der Rückweg läuft im nächsten Durchgang');
});

test('ein Zielwechsel während des Umzugs zurück auf das Umzugsziel merkt nichts vor', async () => {
  // Das Gegenstück: liegt das Ziel der Anfrage am Ende dort, wohin der Umzug
  // gerade ging, gibt es nichts mehr zu tun - kein zweiter Umzug an denselben Ort.
  reset();
  const CAL3_URL = 'https://dav.example/cal/school/';
  const event = seedMoved('mv14@t');
  db.prepare('UPDATE calendar_events SET target_caldav_calendar_url = ? WHERE id = ?').run(CAL3_URL, event.id);

  const client = fakeClient({
    onCreate: () => {
      db.prepare('UPDATE calendar_events SET target_caldav_calendar_url = ? WHERE id = ?').run(CAL2_URL, event.id);
    },
  });
  const calendars = new Map([[CAL2_URL, { url: CAL2_URL, displayName: 'Arbeit' }]]);
  await processPendingUpdates(client, 'caldav', indexFor('mv14@t'), calendars);

  assert.equal(reload(event.id).outbound_move_to, null);
});

test('ein während des PUT gewählter und wieder verworfener Umzug verfällt', async () => {
  // Ohne Umzug in diesem Lauf: ein anderer Kalender wird vorgemerkt, dann wieder der
  // gewählt, in dem der Termin liegt. Die Route kann die Vormerkung nicht zurücknehmen,
  // der nächste Lauf verschöbe den Termin in den verworfenen Kalender.
  reset();
  const event = seedDirty('u9@t', { title: 'Neu' });

  const retarget = (url) => {
    const before = reload(event.id);
    db.prepare('UPDATE calendar_events SET target_caldav_calendar_url = ? WHERE id = ?').run(url, event.id);
    outbound.markEventOutbound(db, before, reload(event.id));
  };
  const client = fakeClient({
    onUpdate: () => {
      retarget(CAL2_URL);
      assert.equal(reload(event.id).outbound_move_to, CAL2_URL, 'Vorbedingung: der Umweg ist vorgemerkt');
      retarget(CAL_URL);
    },
  });
  await processPendingUpdates(client, 'caldav', indexFor('u9@t'));

  const row = reload(event.id);
  assert.equal(row.outbound_move_to, null, 'gewählt ist der Kalender, in dem der Termin liegt');
  assert.equal(row.outbound_dirty, 0);
});

test('ohne Eintrag in der Kontoauswahl behält eine bestehende Kalenderzeile Name und Farbe', async () => {
  reset();
  db.prepare('DELETE FROM caldav_calendar_selection').run();
  const calRefId = upsertCalendar(CAL2_URL, 'Arbeit (bekannt)');

  const event = seedMoved('mv9@t');
  await runMove('mv9@t');

  const cal = db.prepare('SELECT id, name, color FROM external_calendars WHERE external_id = ?').get(CAL2_URL);
  assert.equal(cal.id, calRefId, 'keine zweite Zeile für denselben Kalender');
  assert.equal(reload(event.id).calendar_ref_id, calRefId);
  assert.equal(cal.name, 'Arbeit (bekannt)', 'nicht der displayName des Abrufs');
  assert.equal(cal.color, '#4A90E2', 'die Farbe wird nicht auf null gesetzt');
});

// ── Sofortversuch ───────────────────────────────────────────────────────────────

/** Attrappe mit gezieltem Objektabruf, wie ihn der Sofortversuch nutzt. */
function fakeImmediateClient({ objects = {}, ...rest } = {}) {
  const client = fakeClient(rest);
  client.fetches = [];
  client.fetchCalendarObjects = async ({ calendar, objectUrls }) => {
    client.fetches.push({ calendarUrl: calendar?.url, objectUrls });
    return (objectUrls || []).filter((u) => objects[u]).map((u) => ({ url: u, etag: '"e"', data: objects[u] }));
  };
  client.fetchCalendars = async () => [{ url: CAL2_URL, displayName: 'Arbeit' }];
  return client;
}

function seedAccountCalendar(url = CAL_URL) {
  const accountId = db.prepare('SELECT id FROM caldav_accounts LIMIT 1').get().id;
  db.prepare(`INSERT INTO caldav_calendar_selection (account_id, calendar_url, calendar_name, enabled)
              VALUES (?, ?, 'Familie', 1)`).run(accountId, url);
  return accountId;
}

test('der Sofortversuch löscht ohne jeden Kalenderabruf', async () => {
  reset();
  db.prepare('DELETE FROM caldav_calendar_selection').run();
  seedAccountCalendar();
  const calRefId = upsertCalendar(CAL_URL);
  const event = insertSyncedEvent({ uid: 'now@t', calRefId, objectUrl: `${CAL_URL}now@t.ics` });
  outbound.queueEventDeletion(db, event);

  const client = fakeImmediateClient();
  const { flushOutbound } = await import('../server/services/caldav-sync.js');
  const res = await flushOutbound({ createClient: async () => client });

  assert.equal(res.deleted, 1);
  assert.equal(client.deletes[0].calendarObject.url, `${CAL_URL}now@t.ics`);
  assert.equal(client.fetches.length, 0, 'für eine Löschung genügt die gespeicherte URL');
  assert.equal(tombstones().length, 0);
});

test('der Sofortversuch holt für eine Änderung nur das eine Objekt', async () => {
  reset();
  db.prepare('DELETE FROM caldav_calendar_selection').run();
  seedAccountCalendar();
  const event = seedDirty('now2@t', { title: 'Sofort' });

  const url = `${CAL_URL}now2@t.ics`;
  const client = fakeImmediateClient({ objects: { [url]: serverObject('now2@t') } });
  const { flushOutbound } = await import('../server/services/caldav-sync.js');
  const res = await flushOutbound({ createClient: async () => client });

  assert.equal(res.updated, 1);
  assert.deepEqual(client.fetches, [{ calendarUrl: CAL_URL, objectUrls: [url] }],
    'kein voller Kalenderabruf, nur das betroffene Objekt');
  assert.match(client.updates[0].calendarObject.data, /SUMMARY:Sofort/);
  assert.equal(reload(event.id).outbound_dirty, 0);
});

test('ohne bekannte Objekt-URL bleibt alles für den Sync liegen', async () => {
  reset();
  db.prepare('DELETE FROM caldav_calendar_selection').run();
  seedAccountCalendar();
  const calRefId = upsertCalendar(CAL_URL);
  // Altbestand vor Migration v106: URL unbekannt.
  outbound.queueEventDeletion(db, insertSyncedEvent({ uid: 'old@t', calRefId }));

  const client = fakeImmediateClient();
  const { flushOutbound } = await import('../server/services/caldav-sync.js');
  const res = await flushOutbound({ createClient: async () => client });

  assert.deepEqual(res, { deleted: 0, updated: 0 });
  assert.equal(client.deletes.length, 0);
  assert.equal(tombstones().length, 1, 'der nächste Sync löst die URL über den Kalender auf');
});

test('der Sofortversuch fasst einen fremden Account nicht an', async () => {
  reset();
  db.prepare('DELETE FROM caldav_calendar_selection').run();
  // Der Kalender des Termins steht in keiner Auswahl; das Konto hat daneben
  // eigene Arbeit, für die sein Client gebaut wird.
  seedAccountCalendar();
  const own = insertSyncedEvent({ uid: 'own@t', calRefId: upsertCalendar(CAL_URL), objectUrl: `${CAL_URL}own.ics` });
  outbound.queueEventDeletion(db, own);
  db.prepare('DELETE FROM calendar_events WHERE id = ?').run(own.id);
  const calRefId = upsertCalendar(CAL2_URL);
  outbound.queueEventDeletion(db, insertSyncedEvent({
    uid: 'foreign@t', calRefId, objectUrl: `${CAL2_URL}foreign.ics`,
  }));

  const client = fakeImmediateClient();
  const { flushOutbound } = await import('../server/services/caldav-sync.js');
  assert.deepEqual(await flushOutbound({ createClient: async () => client }), { deleted: 1, updated: 0 });
  assert.deepEqual(client.deletes.map((d) => d.calendarObject.url), [`${CAL_URL}own.ics`],
    'ein Auftrag für einen Kalender ausserhalb der Auswahl wurde ausgeführt');
  assert.deepEqual(tombstones().map((t) => t.event_external_id), ['foreign@t']);
});

test('der Sofortversuch läuft mit dem Client des Kontos, dem der Auftrag gehört', async () => {
  reset();
  db.prepare('DELETE FROM caldav_calendar_selection').run();
  // Beide Konten führen denselben Kalender; der Termin gehört dem zweiten.
  seedAccountCalendar();
  const first = accountId;
  const second = Number(db.prepare(`INSERT INTO caldav_accounts (name, caldav_url, username, password)
              VALUES ('Zweites', 'https://dav.example/', 'u2', 'p')`).run().lastInsertRowid);
  db.prepare(`INSERT INTO caldav_calendar_selection (account_id, calendar_url, calendar_name, enabled)
              VALUES (?, ?, 'Familie', 1)`).run(second, CAL_URL);
  const calRefId = upsertCalendar(CAL_URL);
  const event = insertSyncedEvent({ uid: 'foreign@t', calRefId, objectUrl: `${CAL_URL}foreign.ics` });
  db.prepare('UPDATE calendar_events SET caldav_account_id = ? WHERE id = ?').run(second, event.id);
  outbound.queueEventDeletion(db, reload(event.id));

  const clients = { [first]: fakeImmediateClient(), [second]: fakeImmediateClient() };
  const built = [];
  const { flushOutbound } = await import('../server/services/caldav-sync.js');
  const res = await flushOutbound({ createClient: async (account) => { built.push(account.id); return clients[account.id]; } });

  assert.deepEqual(res, { deleted: 1, updated: 0 });
  assert.deepEqual(built, [second], 'für ein Konto ohne eigene Arbeit wurde ein Client gebaut');
  assert.equal(clients[first].deletes.length, 0, 'das Konto, dem der Auftrag nicht gehört, hat gelöscht');
  assert.equal(clients[second].deletes[0].calendarObject.url, `${CAL_URL}foreign.ics`);
  assert.equal(tombstones().length, 0);
});

test('ein nicht erreichbarer Server lässt die Vormerkung unangetastet', async () => {
  reset();
  db.prepare('DELETE FROM caldav_calendar_selection').run();
  seedAccountCalendar();
  const calRefId = upsertCalendar(CAL_URL);
  outbound.queueEventDeletion(db, insertSyncedEvent({
    uid: 'down@t', calRefId, objectUrl: `${CAL_URL}down.ics`,
  }));

  const { flushOutbound } = await import('../server/services/caldav-sync.js');
  const res = await flushOutbound({ createClient: async () => { throw new Error('ECONNREFUSED'); } });

  assert.deepEqual(res, { deleted: 0, updated: 0 });
  assert.equal(tombstones().length, 1, 'der Sync zieht nach');
});

test('ohne offene Arbeit baut der Sofortversuch keine Verbindung auf', async () => {
  reset();
  db.prepare('DELETE FROM caldav_calendar_selection').run();
  seedAccountCalendar();

  let built = false;
  const { flushOutbound } = await import('../server/services/caldav-sync.js');
  const res = await flushOutbound({ createClient: async () => { built = true; return fakeImmediateClient(); } });

  assert.deepEqual(res, { deleted: 0, updated: 0 });
  assert.equal(built, false);
});

test('ein unbekannter Zielkalender lässt den Termin, wo er ist', async () => {
  reset();
  const calRefId = upsertCalendar(CAL_URL);
  const before = insertSyncedEvent({
    uid: 'mv3@t', calRefId, objectUrl: `${CAL_URL}mv3@t.ics`, target: CAL_URL,
  });
  db.prepare('UPDATE calendar_events SET target_caldav_calendar_url = ? WHERE id = ?').run(CAL2_URL, before.id);
  outbound.markEventOutbound(db, before, reload(before.id));

  const client = fakeClient();
  await processPendingUpdates(client, 'caldav', indexFor('mv3@t'), new Map());

  assert.equal(client.creates.length, 0);
  assert.equal(client.deletes.length, 0);
  assert.equal(reload(before.id).outbound_move_to, null, 'die Vormerkung läuft nicht ewig nach');
});

test('patchICSEvent setzt genau ein RRULE-Präfix, egal welche Schreibweise ankommt (#761)', async () => {
  // Ein Termin trägt seine Regel in zwei Schreibweisen: lokal angelegt als
  // nackter Körper, aus ICS/CalDAV eingelesen mit `RRULE:` davor. Der Patch-Pfad
  // bekommt beide und muss beide auf dieselbe eine Zeile bringen - sonst landet
  // beim Server, was Home Assistant im Feed abgewiesen hat.
  const { patchICSEvent } = await import('../server/utils/ics-patch.js');
  const original = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VEVENT', 'UID:abc',
    'DTSTART:20260105T070000Z', 'SUMMARY:Alt', 'END:VEVENT', 'END:VCALENDAR',
  ].join('\r\n');

  for (const rule of ['FREQ=DAILY;INTERVAL=2', 'RRULE:FREQ=DAILY;INTERVAL=2']) {
    const out = patchICSEvent(original, 'abc', { RRULE: rule });
    const lines = out.split('\r\n').filter((l) => /^RRULE/i.test(l));
    assert.deepEqual(lines, ['RRULE:FREQ=DAILY;INTERVAL=2'], `Eingabe: ${rule}`);
  }
});

// ── Zwei Durchgänge auf einmal ──────────────────────────────────────────────────
//
// Der Sofortversuch läuft ohne await hinter der HTTP-Antwort, und der Scheduler
// startet seinen Sync unabhängig davon. Beide führen dieselbe Buchhaltung, beide
// hängen an Netzaufrufen: ohne Serialisierung (server/utils/sync-lock.js) liest
// der eine zwischen zwei awaits des anderen. Diese Tests treiben genau das - das
// Gegenstück zu den Wachen weiter oben, die je einen Einzelfall abfangen.

/** Ein Promise, dessen Ende der Test bestimmt - der Ersatz für den Netzaufruf. */
function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

/** Dem Event-Loop mehrfach Luft geben, damit ein zweiter Durchgang wirklich liefe. */
async function settle(times = 5) {
  for (let i = 0; i < times; i++) await new Promise((resolve) => setImmediate(resolve));
}

test('ein zweiter Sofortversuch räumt den Tombstone eines laufenden Umzugs nicht ab', async () => {
  // Der Fall, den keine weitere Wache in processPendingUpdates schliessen konnte:
  // Der Nutzer löscht den Termin, während sein Umzug zwischen createCalendarObject
  // und deleteCalendarObject hängt. Die Löschroute legt den Tombstone der QUELLE an
  // und stösst ihren eigenen Sofortversuch an. Arbeitet der den Tombstone ab, bevor
  // der Umzug zurückkehrt, fehlt dem Umzug das Signal "der Nutzer war das": die
  // Kopie im Ziel bliebe stehen und käme mit dem nächsten Inbound-Lauf zurück.
  reset();
  db.prepare('DELETE FROM caldav_calendar_selection').run();
  seedAccountCalendar(CAL_URL);
  seedAccountCalendar(CAL2_URL);
  const event = seedMoved('race1@t');

  const { flushOutbound } = await import('../server/services/caldav-sync.js');
  const gate = deferred();
  const second = { started: false, client: fakeImmediateClient() };

  const client = fakeImmediateClient({
    objects: { [`${CAL_URL}race1@t.ics`]: serverObject('race1@t') },
    onCreate: async () => {
      // DELETE-Route: Tombstone der Quelle, lokales Löschen, Sofortversuch.
      outbound.queueEventDeletion(db, reload(event.id));
      db.prepare('DELETE FROM calendar_events WHERE id = ?').run(event.id);
      second.started = true;
      second.promise = flushOutbound({ createClient: async () => second.client });
      await settle();
      await gate.promise;
    },
  });

  const running = flushOutbound({ createClient: async () => client });
  gate.resolve();
  await running;
  await second.promise;

  assert.equal(second.started, true, 'der zweite Sofortversuch wurde angestossen');
  // Er kommt erst nach dem Umzug zum Zug - und findet dann beides vor: den
  // Tombstone der Quelle und den, den der Umzug für seine Kopie im Ziel angelegt
  // hat. Ohne die Serialisierung entstünde der zweite nie.
  assert.ok(second.client.deletes.some((d) => d.calendarObject.url === `${CAL2_URL}race1@t.ics`),
    'die Kopie im Ziel wird abgeräumt');
  assert.equal(tombstones().length, 0, 'nichts bleibt offen');
});

test('ein Sofortversuch wartet auf einen laufenden Sync-Lauf', async () => {
  // Der zweite Fall aus der Review von #1127: der geplante Lauf importiert die
  // gerade angelegte Kopie im Ziel, während der Umzug noch auf das DELETE in der
  // Quelle wartet. Beide Richtungen teilen deshalb denselben Schlüssel.
  reset();
  db.prepare('DELETE FROM caldav_calendar_selection').run();
  seedAccountCalendar(CAL_URL);
  const calRefId = upsertCalendar(CAL_URL);
  outbound.queueEventDeletion(db, insertSyncedEvent({
    uid: 'race2@t', calRefId, objectUrl: `${CAL_URL}race2@t.ics`,
  }));

  const { sync, flushOutbound } = await import('../server/services/caldav-sync.js');
  const gate = deferred();
  const syncClient = { fetchCalendars: async () => { await gate.promise; return []; } };
  const flushClient = fakeImmediateClient();

  const syncing = sync({ createClient: async () => syncClient });
  await settle();
  const flushing = flushOutbound({ createClient: async () => flushClient });
  await settle();

  try {
    assert.equal(flushClient.deletes.length, 0, 'solange der Sync läuft, passiert nichts');
  } finally {
    // Auch wenn die Zusicherung fällt: der hängende Abruf muss enden, sonst
    // wartet die Suite auf einen Lauf, der nie zurückkehrt.
    gate.resolve();
    await Promise.allSettled([syncing, flushing]);
  }

  assert.equal(flushClient.deletes.length, 1, 'danach holt der Sofortversuch es nach');
  assert.equal(tombstones().length, 0);
});

test('mehrere Bearbeitungen während eines Laufs ergeben einen Nachlauf, nicht drei', async () => {
  // Hinter jeder Schreibroute steht ein Sofortversuch. Ohne Zusammenfassung
  // stapelte eine Bearbeitungsserie während eines langsamen Laufs für jede
  // einzelne einen eigenen Durchgang samt eigener Verbindung.
  reset();
  db.prepare('DELETE FROM caldav_calendar_selection').run();
  seedAccountCalendar(CAL_URL);
  const calRefId = upsertCalendar(CAL_URL);
  outbound.queueEventDeletion(db, insertSyncedEvent({
    uid: 'race3@t', calRefId, objectUrl: `${CAL_URL}race3@t.ics`,
  }));

  const { flushOutbound } = await import('../server/services/caldav-sync.js');
  const gate = deferred();
  let clients = 0;
  const makeClient = async () => { clients++; return fakeImmediateClient(); };
  const waiting = [];

  const running = flushOutbound({
    createClient: async () => {
      clients++;
      return fakeImmediateClient({
        onDelete: async () => {
          // Drei weitere Löschungen, während dieser Durchgang noch hängt.
          for (const uid of ['race4@t', 'race5@t', 'race6@t']) {
            outbound.queueEventDeletion(db, insertSyncedEvent({
              uid, calRefId, objectUrl: `${CAL_URL}${uid}.ics`,
            }));
            waiting.push(flushOutbound({ createClient: makeClient }));
          }
          await gate.promise;
        },
      });
    },
  });
  await settle();

  gate.resolve();
  await running;
  await Promise.all(waiting);

  assert.equal(clients, 2, 'ein laufender und genau ein nachlaufender Durchgang');
  assert.equal(tombstones().length, 0, 'der Nachlauf arbeitet alle drei zusammen ab');
});

test('auch der Apple-Legacy-Sync serialisiert seine Sofortversuche', async () => {
  // Apple teilt sich caldav-outbound.js mit dem Multi-Account-Sync, hat aber
  // seinen eigenen Einstieg - und damit seinen eigenen Schlüssel. Ohne den liefe
  // dort weiter, was hier gerade geschlossen wird.
  reset();
  const set = db.prepare('INSERT INTO sync_config (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
  set.run('apple_caldav_url', 'https://caldav.icloud.com/');
  set.run('apple_username', 'jemand@example.com');
  set.run('apple_app_password', 'abcd-efgh');
  const calRefId = db.prepare(`
    INSERT INTO external_calendars (source, external_id, name, color)
    VALUES ('apple', ?, 'iCloud', '#FC3C44')
    ON CONFLICT(source, external_id) DO UPDATE SET name = excluded.name
    RETURNING id
  `).get(CAL_URL).id;
  const deletedHere = insertSyncedEvent({
    uid: 'apple-race@t', calRefId, source: 'apple', objectUrl: `${CAL_URL}apple-race@t.ics`,
  });
  outbound.queueEventDeletion(db, deletedHere);
  // Wie die Route: wer löscht, nimmt die Zeile mit. Bliebe sie, hiesse der
  // Auftrag "aus iCloud entfernen, hier behalten".
  db.prepare('DELETE FROM calendar_events WHERE id = ?').run(deletedHere.id);

  const appleCalendar = await import('../server/services/apple-calendar.js');
  const gate = deferred();
  let clients = 0;

  const running = appleCalendar.flushOutbound({
    makeClient: async () => {
      clients++;
      return fakeClient({ onDelete: async () => { await gate.promise; } });
    },
  });
  await settle();
  const waiting = appleCalendar.flushOutbound({
    makeClient: async () => { clients++; return fakeClient(); },
  });

  gate.resolve();
  await running;
  await waiting;

  assert.equal(clients, 1, 'der Nachlauf findet nichts mehr offen');
  assert.equal(tombstones().length, 0);

  db.prepare("DELETE FROM sync_config WHERE key LIKE 'apple_%'").run();
});

// Der Sofortversuch ordnet ein Objekt der Antwort nur der Zeile zu, nach deren
// Adresse gefragt war. Fehlt das angefragte (404) und nennt der Server dafuer
// ein anderes Objekt mit Daten, galt dieses als "das einzige angefragte" - und
// der Sofortversuch schrieb an seine Adresse.
test('Sofortversuch: ein nicht angefragtes Objekt wird keiner Zeile zugeordnet, ein kodiertes schon', async () => {
  const wanted = [{ uid: 'mine@test', url: 'https://dav.example/cal/family/mine@test.ics', calendarUrl: 'https://dav.example/cal/family/' }];
  const answering = (objects) => ({ fetchCalendarObjects: async () => objects });
  const stray = await caldavOutbound.fetchObjectsByUrl(answering([{ url: 'https://dav.example/cal/family/someone-else.ics', etag: '"x"', data: 'BEGIN:VCALENDAR' }]), wanted);
  assert.equal(stray.size, 0, 'ein fremdes Objekt wurde der angefragten Zeile zugeordnet');
  const encoded = await caldavOutbound.fetchObjectsByUrl(answering([{ url: 'https://dav.example/cal/family/mine%40test.ics', etag: '"y"', data: 'BEGIN:VCALENDAR' }]), wanted);
  assert.equal(encoded.get('mine@test')?.etag, '"y"', 'dieselbe Adresse mit %40 wurde nicht erkannt');
  assert.equal(encoded.get('mine@test')?.url, 'https://dav.example/cal/family/mine@test.ics', 'geschrieben wird an die angefragte Adresse');
});

test('Apple-Legacy: ein neuer lokaler Termin geht mit dem Sofortversuch hinauf, nicht erst mit dem Lauf (#2565)', async () => {
  reset();
  const set = db.prepare('INSERT INTO sync_config (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
  set.run('apple_caldav_url', 'https://caldav.icloud.com/');
  set.run('apple_username', 'jemand@example.com');
  set.run('apple_app_password', 'abcd-efgh');
  try {
    const id = Number(db.prepare(`
      INSERT INTO calendar_events (title, start_datetime, end_datetime, all_day, external_source, created_by)
      VALUES ('Neu für iCloud', '2035-03-10T10:00', '2035-03-10T11:00', 0, 'local', 1)
    `).run().lastInsertRowid);

    const client = fakeClient();
    client.fetchCalendars = async () => [{ url: CAL_URL, displayName: 'iCloud' }];
    const appleCalendar = await import('../server/services/apple-calendar.js');
    await appleCalendar.flushOutbound({ makeClient: async () => client });

    assert.equal(client.creates.length, 1, 'der Sofortversuch hat den neuen Termin nicht hochgeladen');
    assert.match(client.creates[0].iCalString, /SUMMARY:Neu für iCloud/);
    const row = db.prepare('SELECT * FROM calendar_events WHERE id = ?').get(id);
    assert.equal(row.external_source, 'apple', 'der Upload wurde nicht gebucht');

    // Ohne Zugangsdaten fragt der Sofortversuch iCloud gar nicht erst.
    db.prepare("DELETE FROM sync_config WHERE key LIKE 'apple_%'").run();
    db.prepare(`
      INSERT INTO calendar_events (title, start_datetime, end_datetime, all_day, external_source, created_by)
      VALUES ('Ohne Verbindung', '2035-03-11T10:00', '2035-03-11T11:00', 0, 'local', 1)
    `).run();
    let built = 0;
    await appleCalendar.flushOutbound({ makeClient: async () => { built++; return client; } });
    assert.equal(built, 0, 'ohne Zugangsdaten wurde ein Client gebaut');
  } finally {
    db.prepare("DELETE FROM sync_config WHERE key LIKE 'apple_%'").run();
  }
});

test('Apple-Legacy: nach einer kontoweiten Absage im Sofortversuch geht kein Upload mehr hinaus (#2565)', async () => {
  reset();
  const set = db.prepare('INSERT INTO sync_config (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
  set.run('apple_caldav_url', 'https://caldav.icloud.com/');
  set.run('apple_username', 'jemand@example.com');
  set.run('apple_app_password', 'abcd-efgh');
  try {
    const calRefId = db.prepare(`
      INSERT INTO external_calendars (source, external_id, name, color)
      VALUES ('apple', ?, 'iCloud', '#FC3C44')
      ON CONFLICT(source, external_id) DO UPDATE SET name = excluded.name
      RETURNING id
    `).get(CAL_URL).id;
    const objectUrl = `${CAL_URL}throttled@t.ics`;
    const synced = insertSyncedEvent({ uid: 'throttled@t', calRefId, source: 'apple', objectUrl });
    db.prepare('UPDATE calendar_events SET title = ?, outbound_dirty = 1 WHERE id = ?').run('Bearbeitet', synced.id);
    const waiting = Number(db.prepare(`
      INSERT INTO calendar_events (title, start_datetime, end_datetime, all_day, external_source, created_by)
      VALUES ('Neu für iCloud', '2035-03-10T10:00', '2035-03-10T11:00', 0, 'local', 1)
    `).run().lastInsertRowid);

    const client = fakeImmediateClient({
      objects: { [objectUrl]: serverObject('throttled@t') },
      onUpdate: () => { throw httpError(429); },
    });
    let listings = 0;
    client.fetchCalendars = async () => { listings++; return [{ url: CAL_URL, displayName: 'iCloud' }]; };
    const appleCalendar = await import('../server/services/apple-calendar.js');
    await appleCalendar.flushOutbound({ makeClient: async () => client });

    assert.equal(client.updates.length, 1, 'die Bearbeitung ging nicht hinaus');
    assert.equal(listings, 0, 'nach der Absage wurden die Kalender noch aufgelistet');
    assert.equal(client.creates.length, 0, 'nach der Absage ging noch ein Upload hinaus');
    assert.equal(db.prepare('SELECT external_source FROM calendar_events WHERE id = ?').get(waiting).external_source, 'local');
  } finally {
    db.prepare("DELETE FROM sync_config WHERE key LIKE 'apple_%'").run();
  }
});
