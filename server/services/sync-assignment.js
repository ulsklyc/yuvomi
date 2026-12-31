import { createHash } from 'node:crypto';
import { setEventAssignments } from './event-assignments.ts';
import { visibleWhere } from '../authorize/index.ts';

// Die Standard-Zuweisung eines Kalenders laeuft ohne Person dahinter - ueber
// den Auto-Sync, sobald jemand einen Termin im externen Client zwischen zwei
// Kalendern verschiebt, oder ueber den Backfill. Sie darf ein Anhang-Dokument
// deshalb nicht anfassen (#1358): an einem Termin fuer Zugewiesene bekommt ein
// schon eingeschraenktes Dokument die neue Person als Freigabe dazu, sonst
// aendert sich an den Dokumentrechten nichts - nichts wird `family`, enger
// oder privat, keine Freigabe faellt weg (applyDocumentAccess, `grantAssignees`).
const FOLLOW_ASSIGNMENT = Object.freeze({ grantAssigneesOnly: true });
import { sqlIsOwnEventUidOfRow } from '../utils/own-uid.js';
import { remindAtCompareKey, remindAtUtcSql } from '../utils/reminder-schedule.js';
import { readDefaultAssignees, readAllDefaultAssignees } from './default-assignees.js';
import { withTx } from '../db/tx.ts';
import { withoutNamed } from './birthday-people.ts';

// --------------------------------------------------------
// Standard-Zuweisung für synchronisierte Termine (#459, #1897).
//
// Ein Sync-Ziel (external_calendars-Zeile oder ics_subscriptions-Zeile) traegt
// eine MENGE Standard-Personen (Migration 265, default-assignees.js). Sie
// werden neu importierten Terminen dieses Ziels zugewiesen. Bewusst nur für
// NEUE Termine (nicht rückwirkend), damit eine manuell entfernte Zuweisung
// beim nächsten Sync nicht wiederkehrt.
// --------------------------------------------------------

/** Eine Person, eine Liste oder nichts - als Liste ohne Doppelte. */
function asIdList(userIds) {
  if (userIds == null) return [];
  const list = Array.isArray(userIds) ? userIds : [userIds];
  return [...new Set(list.map(Number).filter((id) => Number.isInteger(id) && id > 0))];
}

/** Nur Personen, die es (noch) gibt, in der gegebenen Reihenfolge. */
function existingUsers(d, userIds) {
  const exists = d.prepare('SELECT 1 FROM users WHERE id = ?');
  return asIdList(userIds).filter((id) => exists.get(id));
}

/**
 * Die Standard-Personen eines Kalenders (external_calendars.id).
 * @param {object} d
 * @param {number|null} calRefId
 * @returns {number[]}
 */
export function calendarDefaultAssignees(d, calRefId) {
  return readDefaultAssignees(d, 'calendar', calRefId);
}

/**
 * Weist einem frisch angelegten Termin die Standard-Personen zu.
 * No-op, wenn keine Person konfiguriert ist oder keine (mehr) existiert. Die
 * erste Person wird die primaere (`assigned_to`), wenn die Spalte noch leer ist.
 *
 * @param {object} d       better-sqlite3 Datenbank-Handle
 * @param {number} eventId ID des neu eingefügten Termins
 * @param {number|number[]|null} userIds  Standard-Personen des Sync-Ziels
 */
export function assignDefaultToEvent(d, eventId, userIds) {
  if (!eventId) return;
  // Verwaiste Referenz (Nutzer gelöscht) still ignorieren.
  const ids = existingUsers(d, userIds);
  if (!ids.length) return;

  d.prepare('UPDATE calendar_events SET assigned_to = ? WHERE id = ? AND assigned_to IS NULL')
    .run(ids[0], eventId);
  const insert = d.prepare('INSERT OR IGNORE INTO event_assignments (event_id, user_id) VALUES (?, ?)');
  for (const userId of ids) insert.run(eventId, userId);
}

/**
 * Zuweisung eines frisch angelegten Einzelvorkommens, das der Sync aus einer
 * Ausnahme seiner Serie macht (#2202): CalDAV/Apple eine RECURRENCE-ID unter
 * derselben UID (`<uid>::<Tag>`, normalizeRecurrenceOverrides), Google ein
 * Event mit `recurringEventId`.
 *
 * Die Ausnahme erbt, was an der Serie steht. Ohne das bekam sie nur die
 * Standard-Person des Kalenders, und wer in iOS ein Vorkommen aenderte ("Nur
 * dieses Ereignis"), verlor an genau diesem Vorkommen die Zuweisung, die in
 * Yuvomi an der Serie gesetzt war. Hat die Serie keine, gilt wie bisher die
 * Standard-Person. Nur beim Anlegen: was danach an der Ausnahme selbst
 * zugewiesen oder entfernt wird, fasst der Sync nicht mehr an.
 *
 * Wer an der Serie nur steht, weil ein Geburtstag ihn nennt (#2233), wird nicht
 * uebernommen: die Nennung gibt kein Recht am Termin, und an der Ausnahme waere
 * sie von einer Zuweisung nicht mehr zu unterscheiden. Dann springt auch die
 * Standard-Person nicht von selbst ein, sonst kaeme sie auf diesem Weg zum Recht.
 * Das Nachtragen (#1154) darf sie zuweisen: das ist eine eigene Entscheidung.
 *
 * Eine Serie, die aus "Alle zukuenftigen Ereignisse" entsteht, bekommt in iOS
 * eine neue UID und ist hier nicht als verwandt erkennbar - sie laeuft ueber
 * die Standard-Person wie jeder neue Termin.
 *
 * @param {object} d               Datenbank-Handle
 * @param {number} eventId         die neu angelegte Ausnahme
 * @param {number|null} masterId   Zeile der Serie, falls bekannt
 * @param {number|number[]|null} defaultUserIds  Standard-Personen des Kalenders
 */
export function assignNewOverride(d, eventId, masterId, defaultUserIds) {
  if (eventId && masterId && copyMasterAssignment(d, eventId, masterId)) return;
  assignDefaultToEvent(d, eventId, defaultUserIds);
}

function copyMasterAssignment(d, eventId, masterId) {
  const master = d.prepare(`
    SELECT e.assigned_to, u.id AS primary_exists
    FROM calendar_events e LEFT JOIN users u ON u.id = e.assigned_to
    WHERE e.id = ?
  `).get(masterId);
  if (!master) return false;
  // Verwaiste Personen (Nutzer geloescht) fallen heraus, wie in assignDefaultToEvent.
  const users = d.prepare(`
    SELECT a.user_id FROM event_assignments a JOIN users u ON u.id = a.user_id
    WHERE a.event_id = ? ORDER BY a.user_id
  `).all(masterId).map((r) => r.user_id);
  const own = withoutNamed(d, masterId, users);
  const primary = withoutNamed(d, masterId, master.primary_exists != null ? [master.assigned_to] : [])[0] ?? own[0] ?? null;
  if (primary == null) return own.length < users.length;

  d.prepare('UPDATE calendar_events SET assigned_to = ? WHERE id = ?').run(primary, eventId);
  const insert = d.prepare('INSERT OR IGNORE INTO event_assignments (event_id, user_id) VALUES (?, ?)');
  for (const userId of new Set([primary, ...own])) insert.run(eventId, userId);
  return true;
}

// --------------------------------------------------------
// Nachtragen auf bereits importierte Termine (#1154).
//
// Der Sync bleibt neu-only (Kopfkommentar). Nachgetragen wird nur auf
// ausdrücklichen Wunsch, einmalig und nur dort, wo ein Termin noch
// NIEMANDEM zugewiesen ist: eine Zuweisung von Hand gewinnt immer. Was die
// Aktion nicht unterscheiden kann, ist eine von Hand ENTFERNTE Zuweisung -
// ein solcher Termin sieht aus wie ein nie zugewiesener und wird gefüllt.
// Das sagt die Rückfrage in der Oberfläche.
//
// Geltungsbereich: jeder Kalender aller Konten (external_calendars, also
// Google/Apple/CalDAV), der eine Standard-Zuweisung trägt. ICS-Abos nicht:
// sie gehören ihrem Anleger und werden in dessen Einstellungen gepflegt,
// nicht auf der Admin-Seite, auf der die Aktion steht.
//
// „Keine Zuweisung" heißt beide Spalten leer: `assigned_to` UND keine
// event_assignments-Zeile. Eine verwaiste Standard-Person (Nutzer gelöscht)
// fällt über den JOIN auf users heraus, wie in assignDefaultToEvent.
//
// Nur HEREINGEKOMMENE Termine: die Quelle des Termins muss die des Kalenders
// sein. Ein lokal abgekoppeltes Vorkommen (retireLegacyInstances setzt
// external_source auf 'local') behält seine calendar_ref_id, gehört aber nicht
// mehr dem Kalender.
//
// Und kein HINAUSGEPUSHTER Termin - die Bedingung steht als NOT_PUSHED_OUTBOUND
// unter diesem Block, weil der Umzug (#1270) dieselbe Frage stellt.
//
// Geschrieben wird über setEventAssignments(), die eine Schreibstelle der
// Zuweisung: sie verteilt die Erinnerungen des Anlegers an die neue Person
// (#921) und gleicht die Dokumentrechte eines Anhangs an. Ein direktes INSERT
// zeigte der Person den Termin, aber weder Erinnerung noch Anhang.
// --------------------------------------------------------

// --------------------------------------------------------
// Kein HINAUSGEPUSHTER Termin: der Outbound-Sync stempelt dieselben Spalten
// (external_source, calendar_ref_id) auf einen lokal angelegten Termin, sobald er
// im Kalender liegt. Er hinterlässt aber eine Spur, die kein Import trägt -
// Google und CalDAV behalten ihr gewähltes Ziel (target_*), Apple und CalDAV
// laden unter einer eigenen UID hoch (altes und neues Muster: own-uid.js). Ein importierter Termin,
// den jemand in Yuvomi in einen anderen Kalender verschoben hat, trägt ebenfalls
// ein Ziel und bleibt damit aussen vor: an ihm hat schon eine Hand gearbeitet.
//
// Die eine Luecke dieser Spur: vor Migration 47 lud der Google-Outbound JEDEN
// lokalen Termin in den einen Google-Kalender, ohne Ziel, und Migration 47 hat
// target_google_calendar_id nicht nachgetragen. Solche Termine sehen aus wie
// Importe. Google-Termine, die vor dem Einspielen von Migration 47 angelegt
// wurden, bleiben deshalb ganz aussen vor - ein alter Import wird dabei
// mitgenommen, aber uebersprungen ist die sichere Richtung. Die Tabellen-
// Umbauten danach tragen created_at unveraendert mit.
//
// EINE Bedingung, ZWEI Fragesteller: das Nachtragen (#1154) und der Umzug
// (#1270) wollen beide wissen, ob an dieser Zeile schon eine Hand war, und
// kennen dieselben Spuren. Als zweite Schreibweise driftete die Regel - der
// Umzug hatte sie erst gar nicht und stellte damit eine von Hand gesetzte
// Zuweisung um, sobald sie zufaellig die Standard-Person des Quellkalenders
// nannte (der eigene Kalender der zugewiesenen Person ist genau dieser Fall).
//
// Der Alias `e` steht im Fragment: jede einsetzende Abfrage muss
// calendar_events als `e` fuehren.
//
// Nicht dabei: Outlook. Der Push dorthin ist einseitig, es gibt keinen Inbound,
// und die Zeile bleibt dauerhaft external_source='local' ohne calendar_ref_id
// (outlook-calendar.js, Kopfkommentar) - sie kommt an keiner der beiden Stellen
// vorbei. Geht derselbe Termin ausserdem zu Google, CalDAV oder Apple, traegt
// er deren Spur und ist damit schon draussen.
// --------------------------------------------------------

const NOT_PUSHED_OUTBOUND = `
  e.target_google_calendar_id IS NULL
    AND e.target_caldav_calendar_url IS NULL
    AND NOT ${sqlIsOwnEventUidOfRow('e.external_calendar_id', 'e.id')}
    AND NOT (e.external_source = 'google' AND e.created_at < COALESCE(
      (SELECT applied_at FROM schema_migrations WHERE version = 47), ''))
`;

// --------------------------------------------------------
// DIE MENGE EINES KALENDERS (#1897): die Standard-Personen aus
// external_calendar_assignees (Migration 265), nur Konten, die es gibt.
// `cal` ist ein SQL-Ausdruck fuer external_calendars.id, `tag` haelt die
// Aliase der Unterabfragen auseinander, wo ein Fragment zweimal steht.
// --------------------------------------------------------

const CALENDAR_SET = (cal, tag) => `
  SELECT ${tag}.user_id FROM external_calendar_assignees ${tag}
  JOIN users ${tag}u ON ${tag}u.id = ${tag}.user_id
  WHERE ${tag}.calendar_id = ${cal}
`;

const HAS_CALENDAR_SET = (cal, tag) => `EXISTS (${CALENDAR_SET(cal, tag)})`;

// Zwei Kalender nennen dieselbe Menge.
const SAME_CALENDAR_SET = (a, b, tag) => `
  NOT EXISTS (SELECT 1 FROM (${CALENDAR_SET(a, `${tag}a`)}) ${tag}x
    WHERE ${tag}x.user_id NOT IN (${CALENDAR_SET(b, `${tag}b`)}))
  AND NOT EXISTS (SELECT 1 FROM (${CALENDAR_SET(b, `${tag}c`)}) ${tag}y
    WHERE ${tag}y.user_id NOT IN (${CALENDAR_SET(a, `${tag}d`)}))
`;

// --------------------------------------------------------
// UNANGETASTET: die Zuweisung ist GENAU die Menge des Kalenders `cal` - jede
// Person der Menge steht in `event_assignments`, keine andere, und
// `assigned_to` ist leer oder eine von ihnen (so sah eine Zeile aus, deren
// Spalte beim Import schon belegt war; assignDefaultToEvent schreibt sie nur,
// wenn sie NULL ist). Dazu nicht hinausgepusht. Mit einer Person ist das die
// Regel von #1270: GENAU diese eine.
//
// EINE Regel fuer ZWEI Stellen: der Umzug zur Laufzeit (#1270,
// reassignDefaultOnCalendarMove) und das Nachholen alter Umzuege (#1307,
// MOVED_DEFAULT_EVENTS). `cal` ist ein SQL-Ausdruck - ein Parameter bei der
// einen, eine Spalte bei der anderen. Der Alias `e` wie bei NOT_PUSHED_OUTBOUND.
// --------------------------------------------------------

const ASSIGNMENT_IS_CALENDAR_SET = (cal) => `
  (e.assigned_to IS NULL OR e.assigned_to IN (${CALENDAR_SET(cal, 'uq')}))
    AND EXISTS (SELECT 1 FROM event_assignments ua WHERE ua.event_id = e.id)
    AND NOT EXISTS (SELECT 1 FROM event_assignments ub WHERE ub.event_id = e.id
      AND ub.user_id NOT IN (${CALENDAR_SET(cal, 'ur')}))
    AND NOT EXISTS (SELECT 1 FROM (${CALENDAR_SET(cal, 'us')}) uc
      WHERE NOT EXISTS (SELECT 1 FROM event_assignments ud WHERE ud.event_id = e.id AND ud.user_id = uc.user_id))
`;

const UNTOUCHED_DEFAULT_ASSIGNMENT = (cal) => `
  ${NOT_PUSHED_OUTBOUND}
    AND ${ASSIGNMENT_IS_CALENDAR_SET(cal)}
`;

const UNASSIGNED_MAPPED_EVENTS = `
  FROM calendar_events e
  JOIN external_calendars ec ON ec.id = e.calendar_ref_id
  WHERE e.external_source = ec.source
    AND ${HAS_CALENDAR_SET('ec.id', 'bk')}
    AND ${NOT_PUSHED_OUTBOUND}
    AND e.assigned_to IS NULL
    AND NOT EXISTS (SELECT 1 FROM event_assignments ea WHERE ea.event_id = e.id)
`;

// --------------------------------------------------------
// Alte Umzuege nachholen (#1307).
//
// Der Umzug zur Laufzeit (#1270) sieht nur einen Umzug, der WAEHREND eines Syncs
// passiert: `calendar_ref_id` wechselt von A nach B. Ein Termin, der vor diesem
// Fix umgezogen ist, liegt laengst in B und traegt noch die Standard-Person von
// A - der Wechsel kommt nie wieder, und mit ihm auch nicht die Korrektur.
//
// Dieselbe Aktion wie das Nachtragen (#1154) zeigt ihn an, aber EINZELN: die
// Vorschau listet jeden Kandidaten (Titel, Datum, Kalender, Person X -> Y), der
// Admin hakt ab, was umgestellt werden soll, und nur die abgehakten Termine
// gehen mit der Bestaetigung zurueck (listMovedCandidates, Route). Kandidat ist
// ein Termin in B, dessen Zuweisung die UNANGETASTETE Standard-Person eines
// anderen Kalenders A ist - dieselbe Regel wie beim Umzug
// (UNTOUCHED_DEFAULT_ASSIGNMENT). A ist dabei nicht bekannt, nur moeglich; deshalb:
//   - A liegt beim selben Anbieter und, bei CalDAV, im selben Konto (ueber
//     caldav_calendar_selection): nur dort kann ein Termin mit derselben
//     Identitaet umziehen. Google und Apple fuehren je ein Konto.
//   - B hat eine Standard-Person, und sie ist eine andere: wie beim Umzug nimmt
//     ein Kalender ohne Standard-Person nichts weg.
//   - ZUSAETZLICH `user_modified = 0`. Der Umzug zur Laufzeit hat den Wechsel
//     gesehen; hier fehlt dieser Beleg, und "genau die Person von A" kann auch
//     eine Hand sein, die einen Termin in B bewusst dieser Person gegeben hat.
//     Jede Bearbeitung in Yuvomi - auch die Zuweisung - setzt `user_modified`
//     an einem externen Termin (routes/calendar/crud/events.ts, PUT), und der Inbound
//     setzt es nie zurueck. Ein so bearbeiteter Termin bleibt stehen; die
//     sichere Richtung.
//
// WARUM EINZELN: die Regel sieht einen geaenderten Kalender nicht. Stellt ein
// Admin die Standard-Person von B von X auf Y um, und X ist die Standard-Person
// eines anderen Kalenders desselben Kontos, sehen die frueher importierten
// Termine von B genau so aus wie umgezogene. Gemessen am Schema gibt es keine
// Spur, die beides trennt: `event_assignments` hat weder Herkunft noch Zeit,
// `external_calendars` merkt sich nicht, wann eine Standard-Person wechselte,
// CalDAV und iCloud ueberschreiben `external_object_url` bei jedem Inbound, und
// Google behaelt die Event-ID ueber einen Umzug. Jede pauschale Reparatur haette
// solche Termine still umgestellt. Die Unterscheidung kennt nur, wer den Termin
// kennt - deshalb entscheidet der Admin je Termin, und ohne Haken bleibt er.
//
// Ein verknuepftes Vorkommen einer Serie ist eine lokale Zeile ohne
// calendar_ref_id: es erbt die Zuweisung vom Master und zieht mit ihm um; fuehrt
// es sie selbst, war schon eine Hand daran, und es bleibt, wie es ist.
// --------------------------------------------------------

// Mit Mengen (#1897): der Termin traegt genau die Menge eines anderen
// Kalenders A und nicht die seines Kalenders B. Ein Termin aus "Zusammen"
// (Anna und Ben), der nach "Ben" gezogen ist, steht also als "Anna, Ben ->
// Ben" in der Liste.
const MOVED_DEFAULT_EVENTS = `
  FROM calendar_events e
  JOIN external_calendars ec ON ec.id = e.calendar_ref_id
  WHERE e.external_source = ec.source
    AND e.user_modified = 0
    AND ${HAS_CALENDAR_SET('ec.id', 'mb')}
    AND NOT (${ASSIGNMENT_IS_CALENDAR_SET('ec.id')})
    AND ${NOT_PUSHED_OUTBOUND}
    AND EXISTS (
      SELECT 1 FROM external_calendars eca
      WHERE eca.source = ec.source
        AND eca.id <> ec.id
        AND ${ASSIGNMENT_IS_CALENDAR_SET('eca.id')}
        AND (ec.source <> 'caldav' OR EXISTS (
          SELECT 1 FROM caldav_calendar_selection sa
          JOIN caldav_calendar_selection sb ON sb.account_id = sa.account_id
          WHERE sa.calendar_url = eca.external_id AND sb.calendar_url = ec.external_id
        ))
    )
`;

/**
 * Stellt eine unangetastete Standard-Zuweisung auf eine andere Person um - der
 * eine Schreibweg fuer den Umzug zur Laufzeit (#1270) und das Nachholen (#1307).
 * Ueber setEventAssignments() mit FOLLOW_ASSIGNMENT (Erinnerungen; ein
 * eingeschraenkter Anhang bekommt nur die neue Person dazu, #1358); geerbte
 * Erinnerungen, deren Zeit vorbei ist, gelten als verworfen.
 *
 * @param {import('../authorize/index.ts').Database} d better-sqlite3 Datenbank-Handle
 * @param {number} eventId
 * @param {number} toUserId
 * @param {string} nowKey remindAtCompareKey(jetzt)
 */
function moveDefaultAssignment(d, eventId, toUserIds, nowKey) {
  d.prepare('UPDATE calendar_events SET assigned_to = ? WHERE id = ?').run(toUserIds[0], eventId);
  setEventAssignments(d, eventId, toUserIds, FOLLOW_ASSIGNMENT);
  settlePastInheritedReminders(d, eventId, toUserIds, nowKey);
}

/**
 * Geerbte Erinnerungen der Personen, deren Zeit vorbei ist, gelten als
 * verworfen: der Scheduler verschickte sonst jede sofort (#1154).
 * @param {object} d
 * @param {number} eventId
 * @param {number[]} userIds
 * @param {string} nowKey remindAtCompareKey(jetzt)
 */
export function settlePastInheritedReminders(d, eventId, userIds, nowKey) {
  const settle = d.prepare(`
    UPDATE reminders SET dismissed = 1
    WHERE entity_type = 'event' AND entity_id = ? AND created_by = ?
      AND assigned_from IS NOT NULL AND ${remindAtUtcSql('remind_at')} <= ?
  `);
  for (const userId of userIds) settle.run(eventId, userId, nowKey);
}

/** Zwei Mengen von Personen sind gleich, unabhaengig von der Reihenfolge. */
function sameIds(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  const set = new Set(a.map(Number));
  return b.every((id) => set.has(Number(id)));
}

/**
 * Liest die Personen an einem Termin, primaere zuerst, dann nach Id. Einmal
 * vorbereitet und je Termin gerufen - die Pruefung der Umzuege laeuft ueber
 * bis zu 5000 Eintraege (#1440).
 * @returns {(eventId: number) => number[]}
 */
function eventAssigneesReader(d) {
  const stmt = d.prepare(`
    SELECT a.user_id FROM event_assignments a
    JOIN calendar_events e ON e.id = a.event_id
    WHERE a.event_id = ?
    ORDER BY CASE WHEN a.user_id = e.assigned_to THEN 0 ELSE 1 END, a.user_id
  `);
  return (eventId) => stmt.all(eventId).map((r) => Number(r.user_id));
}

/** Dasselbe fuer die Menge eines Kalenders. @returns {(calendarId: number) => number[]} */
function calendarSetReader(d) {
  const stmt = d.prepare(`
    SELECT a.user_id FROM external_calendar_assignees a JOIN users u ON u.id = a.user_id
    WHERE a.calendar_id = ? ORDER BY a.position, a.user_id
  `);
  return (calendarId) => stmt.all(calendarId).map((r) => Number(r.user_id));
}

/**
 * Happengroesse des Nachtragens: so viele Termine schreibt ein Happen, und so
 * viele abgehakte Umzuege prueft die Bestaetigung am Stueck (#1440). Ein Objekt
 * statt einer Konstante, damit ein Test sie fuer DENSELBEN Aufrufpfad kleiner
 * stellen kann, ohne Hunderte Termine anzulegen.
 */
export const backfillBatch = { size: 50 };

/**
 * Die Kandidaten des Nachtragens, wie sie JETZT sind: Termin ohne Zuweisung und
 * die Personen seines Kalenders (#1154, #1897). Die Route vergleicht sie mit
 * der bestätigten Menge und reicht genau diese Liste an
 * applyDefaultAssigneesToExisting() weiter. Umgezogene Termine (#1307) stehen
 * NICHT darin, siehe listMovedCandidates().
 *
 * @param {object} d better-sqlite3 Datenbank-Handle
 * @returns {{ eventId: number, userIds: number[] }[]}
 */
export function listBackfillCandidates(d) {
  const sets = readAllDefaultAssignees(d, 'calendar');
  return d.prepare(
    `SELECT e.id AS eventId, ec.id AS calendarId ${UNASSIGNED_MAPPED_EVENTS} ORDER BY e.id`
  ).all().map(({ eventId, calendarId }) => ({ eventId, userIds: sets.get(Number(calendarId)) ?? [] }));
}

/**
 * Obergrenze der Einzelliste (#1307): so viele umgezogene Termine zeigt eine
 * Seite der Vorschau hoechstens, und so viele nimmt eine Bestaetigung hoechstens
 * an. EINE Zahl fuer beide Seiten - stand sie nur an der Bestaetigung, hakte die
 * Vorschau ab 5001 Kandidaten alles vor, und die Standard-Bestaetigung scheiterte
 * jedes Mal mit 400. Hinter der Grenze wird geblaettert (`after`). Ein Objekt
 * statt einer Konstante, damit ein Test die Grenze fuer DENSELBEN Aufrufpfad
 * kleiner stellen kann, ohne 5001 Termine anzulegen.
 */
export const movedCandidatesLimit = { max: 5000 };

// --------------------------------------------------------
// SICHTBARKEIT: die Einzelliste nennt Titel, Datum, Kalender und Personen - sie
// ist ein Lesepfad fuer Termine und folgt deshalb derselben Regel wie die
// Kalender-Leseroute (visibilityWhere, #474, KEIN Admin-Bypass). Ein privater
// oder nur fuer Zugewiesene sichtbarer Termin, den der Admin nicht sehen darf,
// wird weder gezeigt noch gezaehlt noch umgestellt. Das Nachtragen (#1154)
// zaehlt dagegen nur und nennt keinen Termin; es bleibt, wie es ist.
// --------------------------------------------------------

const MOVED_VISIBLE_TO_VIEWER = visibleWhere('events', 'e', '@viewerId');

// Blaettern: nach (start_datetime, id) des letzten gezeigten Eintrags, in
// derselben Ordnung wie die Liste. Ein Admin, der eine ganze Seite abwaehlt,
// erreicht so trotzdem die naechste - vorher kam jedes Mal dieselbe Seite.
const AFTER_CURSOR = '(e.start_datetime > @afterStart OR (e.start_datetime = @afterStart AND e.id > @afterId))';
const UP_TO_CURSOR = '(e.start_datetime < @afterStart OR (e.start_datetime = @afterStart AND e.id <= @afterId))';

/**
 * Der Blaetter-Zeiger als Text: `<id>:<start_datetime>`. Die ID steht vorn, weil
 * der Beginn selbst Doppelpunkte traegt.
 * @param {{ eventId: number, startDatetime: string }} row
 */
export function movedCursorOf(row) {
  return `${row.eventId}:${row.startDatetime}`;
}

/**
 * @param {string} raw
 * @returns {{ afterId: number, afterStart: string } | null} null = ungueltig
 */
export function parseMovedCursor(raw) {
  if (typeof raw !== 'string') return null;
  const cut = raw.indexOf(':');
  if (cut <= 0) return null;
  const afterId = Number(raw.slice(0, cut));
  const afterStart = raw.slice(cut + 1);
  if (!Number.isInteger(afterId) || afterId <= 0 || !afterStart || afterStart.length > 64) return null;
  return { afterId, afterStart };
}

/**
 * Wie viele umgezogene Termine der betrachtenden Person es JETZT gibt -
 * insgesamt und vor dem Zeiger (fuer "Termine N bis M von X").
 * @param {object} d better-sqlite3 Datenbank-Handle
 * @param {{ viewerId: number, after?: { afterId: number, afterStart: string } | null }} options
 * @returns {{ total: number, before: number }}
 */
export function countMovedCandidates(d, { viewerId, after = null }) {
  return d.prepare(`
    SELECT COUNT(*) AS total,
           ${after ? `COALESCE(SUM(CASE WHEN ${UP_TO_CURSOR} THEN 1 ELSE 0 END), 0)` : '0'} AS before
    ${MOVED_DEFAULT_EVENTS}
      AND ${MOVED_VISIBLE_TO_VIEWER}
  `).get({ viewerId, ...(after ?? {}) });
}

const MOVED_COLUMNS = `
  e.id AS eventId, ec.id AS calendarId,
  e.title AS title, e.start_datetime AS startDatetime, e.all_day AS allDay,
  ec.name AS calendarName
`;

/**
 * Eine Zeile der Umzugsliste mit beiden Mengen: `fromUserIds` steht am Termin,
 * `userIds` ist die Menge seines Kalenders. Die Namen in derselben Reihenfolge.
 */
function withMoveSets(d, rows) {
  if (!rows.length) return rows;
  const sets = readAllDefaultAssignees(d, 'calendar');
  const eventAssignees = eventAssigneesReader(d);
  const nameOf = d.prepare('SELECT display_name FROM users WHERE id = ?');
  const names = (ids) => ids.map((id) => nameOf.get(id)?.display_name ?? '');
  return rows.map(({ calendarId, ...row }) => {
    const userIds = sets.get(Number(calendarId)) ?? [];
    const fromUserIds = eventAssignees(row.eventId);
    return { ...row, userIds, fromUserIds, toNames: names(userIds), fromNames: names(fromUserIds) };
  });
}

/**
 * Die vor #1306 umgezogenen Termine (#1307), wie sie JETZT sind - eine Seite der
 * Vorschau, in der der Admin jeden einzeln abhakt. Kein Teil der pauschalen
 * Menge aus listBackfillCandidates(): umgestellt wird nur, was die Bestaetigung
 * einzeln nennt (siehe MOVED_DEFAULT_EVENTS, "WARUM EINZELN").
 *
 * @param {object} d better-sqlite3 Datenbank-Handle
 * @param {{ viewerId: number, limit: number,
 *   after?: { afterId: number, afterStart: string } | null }} options
 *   nur fuer `viewerId` sichtbare Termine, hoechstens `limit`, nach dem Zeiger
 * @returns {{ eventId: number, userIds: number[], fromUserIds: number[], title: string,
 *   startDatetime: string, allDay: number, calendarName: string, fromNames: string[],
 *   toNames: string[] }[]} nach Beginn sortiert, bei gleichem Beginn nach ID
 */
export function listMovedCandidates(d, { viewerId, limit, after = null }) {
  return withMoveSets(d, d.prepare(`
    SELECT ${MOVED_COLUMNS}
    ${MOVED_DEFAULT_EVENTS}
      AND ${MOVED_VISIBLE_TO_VIEWER}
      ${after ? `AND ${AFTER_CURSOR}` : ''}
    ORDER BY e.start_datetime, e.id
    LIMIT @limit
  `).all({ viewerId, limit, ...(after ?? {}) }));
}

/**
 * Stehen die abgehakten Umzuege noch genau so in der Vorschau? Die Pruefung der
 * Bestaetigung: jeder Eintrag per Punktabfrage gegen dieselbe Regel und
 * dieselbe Sichtbarkeit wie die Vorschau, statt die ganze Liste zu laden. Ein
 * Eintrag, der nicht mehr passt, beendet die Pruefung mit `false`.
 *
 * IN HAPPEN, MIT EINER VORBEREITETEN ABFRAGE (#1440). Eine volle Seite sind bis
 * zu 5000 Eintraege; je Eintrag eine frisch vorbereitete Abfrage, alle ohne
 * Pause, hielt jede andere Anfrage so lange auf. Die Abfrage wird einmal
 * vorbereitet, und nach jedem Happen von `backfillBatch.size` Eintraegen kommen
 * andere Anfragen dran - wie beim Schreiben in applyDefaultAssigneesToExisting().
 * Was sich waehrend der Pruefung aendert, faengt dort die Neupruefung jeder
 * Zeile ab.
 *
 * @param {object} d better-sqlite3 Datenbank-Handle
 * @param {{ eventId: number, userIds: number[], fromUserIds: number[] }[]} moves
 * @param {{ viewerId: number, batchSize?: number }} options
 * @returns {Promise<boolean>}
 */
export async function movesStillOffered(d, moves, { viewerId, batchSize = backfillBatch.size }) {
  const current = d.prepare(`
    SELECT ec.id AS calendarId
    ${MOVED_DEFAULT_EVENTS}
      AND e.id = @eventId
      AND ${MOVED_VISIBLE_TO_VIEWER}
  `);
  const eventAssignees = eventAssigneesReader(d);
  const calendarSet = calendarSetReader(d);
  for (let start = 0; start < moves.length; start += batchSize) {
    if (start > 0) await new Promise((resolve) => setImmediate(resolve));
    for (const { eventId, userIds, fromUserIds } of moves.slice(start, start + batchSize)) {
      const row = current.get({ eventId, viewerId });
      if (!row) return false;
      if (!sameIds(calendarSet(row.calendarId), userIds)) return false;
      if (!sameIds(eventAssignees(eventId), fromUserIds)) return false;
    }
  }
  return true;
}

/**
 * Fingerabdruck der Kandidatenliste: welche Termine an welche Person gehen.
 *
 * Die Anzahl allein bestätigt zu wenig (#1171). Zwischen Zählung und Bestätigung
 * kann sich die Menge bei gleicher Größe ändern - ein Termin wird von Hand
 * zugewiesen, während ein neuer Import seinen Platz einnimmt, oder ein anderer
 * Admin stellt die Standard-Person eines Kalenders um. Die Zahl stimmt dann
 * noch, der Lauf träfe aber andere Termine oder eine andere Person, als die
 * Rückfrage gezählt hat. Die Liste kommt nach Termin-ID sortiert, der
 * Fingerabdruck ist also für dieselbe Menge immer derselbe.
 *
 * Mit einer Person je Kalender ist der Text derselbe wie vor #1897 - ein
 * Token aus einer Zaehlung vor dem Update bestaetigt also noch dieselbe Menge.
 *
 * @param {{ eventId: number, userIds: number[] }[]} candidates
 * @returns {string} SHA-256, hex
 */
export function backfillCandidatesToken(candidates) {
  const hash = createHash('sha256');
  for (const { eventId, userIds } of candidates) hash.update(`${eventId}:${userIds.join(',')};`);
  return hash.digest('hex');
}

/**
 * Weist jedem noch unzugewiesenen Termin aus einem Kalender mit
 * Standard-Zuweisung diese Person zu. Idempotent: ein zweiter Lauf findet
 * nichts mehr.
 *
 * NUR DIE BESTÄTIGTE LISTE. Zwischen den Happen laufen andere Anfragen, auch ein
 * Sync oder eine Zuweisung von Hand. Die Liste ist deshalb die bei der
 * Bestätigung gezählte, und jede Zeile wird beim Schreiben erneut geprüft: ist
 * der Termin inzwischen zugewiesen oder zeigt sein Kalender auf eine andere
 * Person, bleibt er stehen; ein inzwischen neu hinzugekommener Kandidat wird
 * nicht angefasst. Die Rückgabe zählt nur, was tatsächlich zugewiesen wurde.
 *
 * IN HAPPEN, NICHT IN EINER TRANSAKTION. Ein Haushalt mit Jahren an
 * iCloud-Historie hat Tausende Termine; gemessen blockierten 5000 Termine den
 * Event-Loop in einer Transaktion gut zwoelf Sekunden. Jeder Happen ist eine
 * eigene Transaktion (50 Termine, gemessen unter 0,2 s), dazwischen kommen
 * andere Anfragen dran. Jeder Happen nimmt die naechsten Eintraege der
 * bestaetigten Liste; bricht der Lauf ab, bleiben die uebrigen Termine
 * unzugewiesen, und eine neue Zaehlung findet sie wieder.
 *
 * DER TEURE WEG NUR, WO ER ETWAS BEWIRKT. setEventAssignments() verteilt
 * Erinnerungen und gleicht Anhangrechte an; die allermeisten importierten
 * Termine haben keins von beidem, fuer sie reichen zwei Schreibzugriffe.
 *
 * KEINE VERGANGENEN ERINNERUNGEN. Der Scheduler verschickt jede nicht
 * verworfene Erinnerung mit remind_at <= jetzt - eine nachgetragene Zuweisung
 * an einen Termin von 2024 schickte der neuen Person sofort die alte Meldung.
 * Geerbte Erinnerungen, deren Zeit vorbei ist, gelten deshalb als verworfen;
 * kuenftige kommen wie gewohnt. Ein Termin, dessen Anleger nur vergangene
 * Erinnerungen hat, nimmt den teuren Weg gar nicht erst.
 *
 * @param {import('../authorize/index.ts').Database & import('../db/tx.ts').TxDatabase} d better-sqlite3 Datenbank-Handle
 * @param {{ eventId: number, userIds: number[], fromUserIds?: number[] }[]} [candidates]
 *   bestätigte Liste; Standard: die aktuelle des Nachtragens. Ein Eintrag mit
 *   `fromUserIds` ist ein einzeln abgehakter umgezogener Termin (#1307): er wird
 *   nur umgestellt, wenn er beim Schreiben noch genau von diesen Personen auf
 *   diese Personen ginge.
 * @param {{ batchSize?: number, now?: Date, viewerId?: number|null }} [options]
 * @returns {Promise<number>} Anzahl der zugewiesenen Termine
 */
export async function applyDefaultAssigneesToExisting(
  d,
  candidates = listBackfillCandidates(d),
  { batchSize = backfillBatch.size, now = new Date(), viewerId = null } = {},
) {
  // Derselbe Vergleich wie beim Zustellen (#1364): `remind_at` als Zeitpunkt.
  const nowKey = remindAtCompareKey(now);
  const stillEligible = d.prepare(`
    SELECT ec.id AS calendarId,
           e.created_by AS authorId, e.attachment_document_id AS documentId
    ${UNASSIGNED_MAPPED_EVENTS}
      AND e.id = ?
  `);
  const setPrimary = d.prepare(
    'UPDATE calendar_events SET assigned_to = ? WHERE id = ? AND assigned_to IS NULL'
  );
  const addAssignment = d.prepare(
    'INSERT OR IGNORE INTO event_assignments (event_id, user_id) VALUES (?, ?)'
  );
  const hasFutureTemplate = d.prepare(`
    SELECT 1 FROM reminders
    WHERE entity_type = 'event' AND entity_id = ? AND created_by = ?
      AND ${remindAtUtcSql('remind_at')} > ?
  `);
  // Mit `viewerId` (die Route) gilt beim Schreiben auch die Sichtbarkeit wie in
  // der Vorschau; ohne sie nur die Regel.
  const stillMoved = d.prepare(`
    SELECT ec.id AS calendarId
    ${MOVED_DEFAULT_EVENTS}
      AND e.id = @eventId
      ${viewerId == null ? '' : `AND ${MOVED_VISIBLE_TO_VIEWER}`}
  `);

  const eventAssignees = eventAssigneesReader(d);
  const calendarSet = calendarSetReader(d);

  let assigned = 0;
  for (let start = 0; start < candidates.length; start += batchSize) {
    const batch = candidates.slice(start, start + batchSize);
    assigned += withTx(d, () => {
      let written = 0;
      for (const { eventId, userIds, fromUserIds } of batch) {
        if (fromUserIds != null) {
          const moved = stillMoved.get(viewerId == null ? { eventId } : { eventId, viewerId });
          if (!moved) continue;
          const current = calendarSet(moved.calendarId);
          if (!sameIds(current, userIds) || !sameIds(eventAssignees(eventId), fromUserIds)) continue;
          moveDefaultAssignment(d, eventId, current, nowKey);
          written += 1;
          continue;
        }
        const row = stillEligible.get(eventId);
        if (!row) continue;
        // Die Reihenfolge wie im Kalender: die erste Person wird die primaere.
        const current = calendarSet(row.calendarId);
        if (!current.length || !sameIds(current, userIds)) continue;
        setPrimary.run(current[0], eventId);
        if (row.documentId || (row.authorId !== null && hasFutureTemplate.get(eventId, row.authorId, nowKey))) {
          setEventAssignments(d, eventId, current, FOLLOW_ASSIGNMENT);
          settlePastInheritedReminders(d, eventId, current, nowKey);
        } else {
          for (const userId of current) addAssignment.run(eventId, userId);
        }
        written += 1;
      }
      return written;
    });
    if (start + batchSize < candidates.length) await new Promise((resolve) => setImmediate(resolve));
  }
  return assigned;
}

// --------------------------------------------------------
// Umzug zwischen zwei Kalendern desselben Kontos (#1270).
//
// Verschiebt jemand einen Termin im fremden Kalender von A nach B, kommt er mit
// UNVERAENDERTER Identitaet zurueck - CalDAV und Apple ueber die iCal-UID,
// Google ueber die Event-ID. Der Inbound findet die Zeile also wieder und
// aktualisiert sie, `calendar_ref_id` wandert mit. Die Zuweisung nicht: sie
// wurde beim Import einmal gesetzt und blieb seither bei der Standard-Person von
// A. Weil die Anzeigefarbe eines Termins ohne eigene Farbe der PRIMAEREN
// zugewiesenen Person gehoert (`resolveEventColor`, #891), stand der Termin
// danach im neuen Kalender und trug die Farbe des alten.
//
// UMGESTELLT WIRD NUR EINE ZUWEISUNG, DIE NIEMAND ANGEFASST HAT. Das ist die
// ganze Bedingung: die Zuweisung muss GENAU die Standard-Person von A sein -
// eine Menge mit einem Element, denn ein Termin kann mehrere Personen tragen
// (`event_assignments`), und `assigned_to` nennt darunter die primaere. Alles
// andere ist eine Aussage eines Menschen und bleibt stehen:
//   - mehrere Personen, oder eine andere als die Standard-Person von A: von Hand
//     gesetzt.
//   - keine Person: von Hand ENTFERNT oder nie zugewiesen. Beides sieht gleich
//     aus, und der Kopfkommentar dieses Moduls entscheidet das seit #459 in
//     dieselbe Richtung - der Sync traegt nicht nach.
//   - A hatte gar keine Standard-Person: dann kann die vorhandene Zuweisung
//     nicht von ihr stammen.
//
// UND NUR, WENN B EINE STANDARD-PERSON HAT. Ein Kalender ohne Standard-Person
// weist nichts zu (`assignDefaultToEvent` ist dann ein No-op); er darf dann auch
// nichts WEGnehmen. Sonst waere der Umzug in einen Kalender ohne Standard-Person
// eine Loeschung der Zuweisung - eine Handlung, die niemand angeordnet hat, und
// mit ihr fielen die geerbten Erinnerungen der Person weg.
//
// UND KEIN HINAUSGEPUSHTER TERMIN. Die Bedingung oben - "GENAU die
// Standard-Person von A" - kann eine vom Sync gesetzte Zuweisung nicht von einer
// HANDGESETZTEN unterscheiden, wenn beide dieselbe Person nennen. Genau das ist
// der eigene Termin, den jemand Anna zuweist und in Annas eigenen Kalender
// pusht: der Push stempelt `calendar_ref_id` darauf (caldav-outbound.js,
// caldav-sync.js, apple-calendar.js, google-calendar/outbound.js), und beim naechsten
// Umzug sah der Helfer "Zuweisung == Standard-Person von A" und stellte die
// Handarbeit auf die Person von B um. Gefragt wird deshalb dasselbe wie beim
// Nachtragen (#1154), aus DERSELBEN Quelle: NOT_PUSHED_OUTBOUND.
//
// Eine Altzeile ohne `calendar_ref_id` bleibt aussen vor: woher sie kam, ist
// nicht bekannt, und ohne das Vorher gibt es kein "unangetastet".
//
// GESCHRIEBEN WIRD UEBER setEventAssignments() - die eine Schreibstelle der
// Zuweisung. Sie nimmt der alten Person ihre geerbten Erinnerungen ab, legt sie
// der neuen hin (#921) und gleicht die Dokumentrechte eines Anhangs an. Ein
// eigenes UPDATE auf `event_assignments` zeigte der neuen Person den Termin,
// aber weder Erinnerung noch Anhang - und liesse der alten ihre Erinnerungen.
//
// KEINE VERGANGENEN ERINNERUNGEN, aus demselben Grund wie beim Nachtragen
// (#1154): der Scheduler verschickt jede nicht verworfene Erinnerung mit
// remind_at <= jetzt. Ein Termin von 2024, den jemand heute in einen anderen
// Kalender schiebt, haette der neuen Person sofort die alte Meldung geschickt.
// Geerbte Erinnerungen, deren Zeit vorbei ist, gelten deshalb als verworfen;
// kuenftige kommen wie gewohnt.
// --------------------------------------------------------

/**
 * Stellt die Standard-Zuweisung eines umgezogenen Sync-Termins auf die
 * Standard-Person des neuen Kalenders um. No-op, wenn die Zuweisung nicht
 * genau die unangetastete Standard-Person des alten Kalenders ist oder der
 * Termin hinausgepusht wurde (NOT_PUSHED_OUTBOUND).
 *
 * @param {import('../authorize/index.ts').Database} d better-sqlite3 Datenbank-Handle
 * @param {number} eventId ID des umgezogenen Termins
 * @param {object} move
 * @param {number|null} move.fromCalRefId external_calendars.id VOR dem Umzug
 * @param {number|null} move.toCalRefId   external_calendars.id NACH dem Umzug
 * @param {number[]|number|null} move.toDefaultUserIds Standard-Personen des neuen
 *        Kalenders (die Aufrufer loesen sie einmal je Kalender auf, nicht je Termin)
 * @param {Date} [move.now] Bezugszeitpunkt fuer "vergangen"; ersetzbar fuer
 *        Tests, wie bei `applyDefaultAssigneesToExisting()`
 * @returns {boolean} true, wenn die Zuweisung umgestellt wurde
 */
export function reassignDefaultOnCalendarMove(
  d,
  eventId,
  { fromCalRefId = null, toCalRefId = null, toDefaultUserIds = null, now = new Date() } = {},
) {
  if (!eventId || fromCalRefId == null || toCalRefId == null) return false;
  if (Number(fromCalRefId) === Number(toCalRefId)) return false;
  // Verwaiste Referenz (Nutzer gelöscht) still ignorieren, wie in
  // assignDefaultToEvent.
  const toIds = existingUsers(d, toDefaultUserIds);
  if (!toIds.length) return false;

  const fromIds = calendarDefaultAssignees(d, fromCalRefId);
  if (!fromIds.length) return false;
  if (sameIds(fromIds, toIds)) return false;

  // GENAU die unangetastete Menge von A, und nicht hinausgepusht: an einem
  // hinausgepushten Termin war schon eine Hand, auch wenn er dieselben
  // Personen nennt wie der Kalender, in dem er liegt. Dieselbe Regel wie beim
  // Nachholen alter Umzuege (#1307).
  const untouched = d.prepare(
    `SELECT 1 FROM calendar_events e WHERE e.id = @eventId AND ${UNTOUCHED_DEFAULT_ASSIGNMENT('@fromCal')}`
  ).get({ eventId, fromCal: Number(fromCalRefId) });
  if (!untouched) return false;

  moveDefaultAssignment(d, eventId, toIds, remindAtCompareKey(now));
  return true;
}
