/**
 * Modul: ICS-Export
 * Zweck: Erzeugt einen read-only iCalendar-Feed (VCALENDAR) aus den für einen
 *        Nutzer sichtbaren Kalendereinträgen. Gegenstück zum ICS-Import.
 * Abhängigkeiten: keine externen.
 */

import { localCalendarIdSql } from './local-calendars.js';
import { visibleWhere } from '../authorize/index.ts';

import { randomBytes, timingSafeEqual } from 'node:crypto';
import {
  householdTimeZone, isValidTimeZone, localToUTC, shiftDateKey, storedToInstantIso, utcToWall,
} from '../utils/timezone.js';
import { formatWall, vtimezoneFor } from '../utils/vtimezone.js';
import { outboundDateRange, outboundRecurrenceRule } from './outbound-dtstart.js';
import { rruleLine } from './recurrence.js';
import { timedSeriesUntil } from '../utils/rrule-until.js';
import { activeAccountSql } from './account-state.js';
import { birthdaysSwitchedOff, notBirthdayEventSql } from './household-modules.js';
import {
  BODY_FREE_EVENT_COLUMNS, eventProjectionSql, resolveProjectedEventRows,
} from './calendar-event-reader.js';
import { baseOccurrenceFor, isLinkedOccurrence } from './calendar-occurrence-overrides.js';
import { occurrenceSlotOf } from './calendar-events.js';
import { sqlInList } from '../utils/sql-in-list.ts';

function escapeICSText(s) {
  if (s == null) return '';
  return String(s)
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    // Jeder Zeilenumbruch wird zu '\n' - nicht nur '\r\n'/'\n'. Ein einzelnes
    // '\r' (kein Editor tippt das, aber ein praeparierter Titel kann es tragen)
    // ging vorher unveraendert durch: eine rohe CR-Steuerzeichenfolge in einer
    // gefalteten ICS-Zeile ist eine Zeilenumbruch-Injektion in den generierten
    // Feed (ein Abonnent koennte sie als Beginn einer neuen Property lesen).
    .replace(/\r\n|\r|\n/g, '\\n');
}

function foldLine(line) {
  // RFC 5545: Zeilen auf 75 Oktett falten, Folgezeile mit einem Space.
  const bytes = Buffer.from(line, 'utf8');
  if (bytes.length <= 75) return line;
  const parts = [];
  let start = 0;
  let limit = 75;
  while (start < bytes.length) {
    let end = Math.min(start + limit, bytes.length);
    // Nicht mitten in einem Multibyte-Zeichen schneiden.
    while (end < bytes.length && (bytes[end] & 0xc0) === 0x80) end--;
    parts.push(bytes.slice(start, end).toString('utf8'));
    start = end;
    limit = 74; // Folgezeilen haben ein führendes Space (1 Oktett).
  }
  return parts.join('\r\n ');
}

function pad(n) { return String(n).padStart(2, '0'); }

function hasExplicitOffset(iso) {
  // true, wenn der String ein 'Z' oder ein explizites [+-]HH:MM / [+-]HHMM Offset trägt.
  return /Z$|[+-]\d{2}:?\d{2}$/.test(iso);
}

function formatUTC(iso) {
  // iso: 'YYYY-MM-DDTHH:MM:SSZ', mit explizitem Offset (z.B. '+02:00') oder naiv
  // (→ als UTC interpretiert). Nur naive Werte bekommen ein 'Z' angehängt — bei
  // einem vorhandenen Offset würde das sonst einen ungültigen String erzeugen
  // (z.B. '...+02:00Z' → Date ist invalid → 'NaN...' im Feed).
  const d = new Date(hasExplicitOffset(iso) ? iso : iso + 'Z');
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}` +
         `T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`;
}

function formatLocal(iso) {
  // iso (naiv, ohne Offset): 'YYYY-MM-DDTHH:MM' oder 'YYYY-MM-DDTHH:MM:SS'
  // → 'YYYYMMDDTHHMMSS', reines String-Parsing (kein Date-Objekt!), damit die
  // Ziffern unverändert vom Eingabewert übernommen werden (floating local time,
  // RFC 5545 — kein 'Z', kein TZID).
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?/.exec(iso);
  if (!m) throw new Error(`formatLocal: unerwartetes Format: ${iso}`);
  const [, y, mo, d, h, mi, s] = m;
  return `${y}${mo}${d}T${h}${mi}${s || '00'}`;
}

function isRecurrenceExpired(rrule, windowStart) {
  // Begrenzte Prüfung: nur UNTIL=-Klauseln werden berücksichtigt (RFC 5545: YYYYMMDD
  // oder YYYYMMDDTHHMMSSZ). COUNT-basierte oder offene RRULEs gelten als nicht
  // abgelaufen — eine vollständige Occurrence-Expansion ist hier bewusst out of scope.
  const m = /UNTIL=(\d{8})/.exec(rrule || '');
  if (!m) return false;
  const untilDate = `${m[1].slice(0, 4)}-${m[1].slice(4, 6)}-${m[1].slice(6, 8)}`;
  return untilDate < windowStart;
}

function formatDate(dateKey) {
  // dateKey: 'YYYY-MM-DD' → 'YYYYMMDD'
  return dateKey.slice(0, 10).replace(/-/g, '');
}

function addDaysDateKey(dateKey, days) {
  const d = new Date(dateKey.slice(0, 10) + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + days);
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}`;
}

// --------------------------------------------------------
// TZID-Export für wiederkehrende Serien (#549)
// --------------------------------------------------------
// Die Rechnung selbst - Wanduhrzeit und der VTIMEZONE-Block mit den
// DST-Übergängen - steht seit #938 in utils/vtimezone.js: der ausgehende
// CalDAV-Pfad braucht dieselbe und darf sie nicht ein zweites Mal führen.

// Nutzt dieses Event den TZID-Export-Pfad? Nur zeitgebundene Serien mit bekannter
// Zone - Einzeltermine sind als UTC-Instant bereits eindeutig (kein DST-Problem).
function usesTzid(ev) {
  return !!(ev.tzid && !ev.all_day && ev.recurrence_rule);
}

// --------------------------------------------------------
// Verankerung naiver Zeiten an der Haushaltszone (#818)
// --------------------------------------------------------
// Lokal angelegte Termine speichern reine Wanduhrzeit ohne Offset. Als floating
// local time exportiert (RFC 5545: gültig, gemeint ist "die Uhr des Betrachters")
// legen Google, Apple, Thunderbird, Outlook und Home Assistant sie in der Praxis
// auf UTC - ein 16:00-Termin in Madrid erscheint um 18:00. Weil diese Ziffern die
// Uhr des Haushalts meinen, tragen sie im Feed jetzt deren Zone: DTSTART;TZID=…
// plus VTIMEZONE, dazu X-WR-TIMEZONE als Kalenderzone für die Clients, die den
// Header auswerten.

// Die Zone, an der naive Werte verankert werden. null, wenn sie UTC-gleich oder
// nicht auflösbar ist: dann sind die Ziffern bereits UTC und ein 'Z' ist eindeutiger
// als ein VTIMEZONE über eine Zone, die viele Clients nicht als solche führen.
/**
 * Die Zone, in der zonenlose Ziffern geschrieben sind, aus der Feed-Zone: null
 * heisst dort "UTC-gleich", und genau so sind die Ziffern dann gemeint.
 */
function householdReadingZone(feedZone) {
  return feedZone || 'UTC';
}

function resolveFeedZone(tz) {
  const zone = (tz || '').trim();
  if (!zone || /^(UTC|GMT|Z|Etc\/(UTC|GMT|GMT0|GMT\+0|GMT-0|Zulu|Universal|Greenwich))$/i.test(zone)) return null;
  return isValidTimeZone(zone) ? zone : null;
}

// Eine Datums-/Zeit-Property. Werte mit eigenem Offset sind als UTC-Instant
// eindeutig; naive Werte bekommen die Feed-Zone (bzw. 'Z', wenn diese UTC ist).
function stampProp(prop, iso, feedZone) {
  if (hasExplicitOffset(iso)) return `${prop}:${formatUTC(iso)}`;
  return feedZone
    ? `${prop};TZID=${feedZone}:${formatLocal(iso)}`
    : `${prop}:${formatLocal(iso)}Z`;
}

// Braucht dieses Event ein VTIMEZONE der Feed-Zone? Nur der naive Pfad; Ganztags-
// Werte sind VALUE=DATE, Serien mit eigener tzid bringen ihre Zone selbst mit.
function usesFeedZone(ev) {
  if (ev.all_day || usesTzid(ev)) return false;
  return !hasExplicitOffset(ev.start_datetime) ||
    !!(ev.end_datetime && !hasExplicitOffset(ev.end_datetime));
}

// EXDATE and RECURRENCE-ID identify the same original recurrence slot. Keeping
// their notation in one formatter prevents a moved replacement from using a
// date-only, floating or TZID form different from the master's RRULE set.
/**
 * Ein Schluessel in Format A (#2034) IST der Originalstart nach RFC 5545 und
 * geht ohne Rechnung hinaus: ein UTC-Zeitpunkt als Wanduhr der Serienzone
 * (oder mit `Z`), eine schwebende Wanduhr wie jeder zonenlose Wert des Feeds.
 * null fuer die alte Form `YYYY-MM-DD` an einer getimten Serie - die braucht
 * die Rechnung darunter.
 */
function exactSlotProp(prop, master, key, feedZone) {
  if (master.all_day) return `${prop};VALUE=DATE:${formatDate(key)}`;
  const value = String(key ?? '');
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(value)) {
    return usesTzid(master)
      ? `${prop};TZID=${master.tzid}:${formatWall(value, master.tzid)}`
      : `${prop}:${formatUTC(value)}`;
  }
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(value)) return stampProp(prop, value, feedZone);
  return null;
}

function recurrenceSlotProp(prop, master, dateKey, feedZone) {
  const exact = exactSlotProp(prop, master, dateKey, feedZone);
  if (exact) return exact;
  if (usesTzid(master)) {
    const baseOccurrence = baseOccurrenceFor(master, dateKey, householdReadingZone(feedZone));
    return `${prop};TZID=${master.tzid}:${formatWall(baseOccurrence.start_datetime, master.tzid)}`;
  }
  const timeSuffix = master.start_datetime.slice(10);
  return stampProp(prop, dateKey + timeSuffix, feedZone);
}

// EXDATEs may outlive a changed/imported rule and therefore cannot require a
// successful occurrence expansion. Reconstruct the instant in constant time,
// retaining the wall clock across DST as the expander does after #985. When
// local and stored days differ, the identity is still a UTC day: find its
// local date among the three adjacent candidates, not by reusing a UTC suffix.
// This does not scan the rule, so retained/unreachable EXDATEs remain harmless.
function exceptionSlotProp(master, dateKey, feedZone) {
  const exact = exactSlotProp('EXDATE', master, dateKey, feedZone);
  if (exact) return exact;
  if (usesTzid(master)) {
    // Zonenlose Ziffern zuerst in der Haushaltszone zum Zeitpunkt (#1993):
    // dieselbe Lesart wie die Expansion, deren UTC-Tag die Ausnahme traegt.
    const masterStart = storedToInstantIso(master.start_datetime, householdReadingZone(feedZone))
      ?? master.start_datetime;
    const wall = utcToWall(masterStart, master.tzid);
    let instant = dateKey + masterStart.slice(10);
    if (wall?.date === masterStart.slice(0, 10)) {
      instant = localToUTC(`${dateKey}T${wall.time}`, master.tzid);
    } else if (wall) {
      for (const offset of [0, -1, 1]) {
        const candidate = localToUTC(`${shiftDateKey(dateKey, offset)}T${wall.time}`, master.tzid);
        if (candidate.slice(0, 10) === dateKey) {
          instant = candidate;
          break;
        }
      }
      // If a historical timezone jump leaves no candidate, preserve a harmless
      // legacy EXDATE rather than making the whole feed unavailable.
    }
    return `EXDATE;TZID=${master.tzid}:${formatWall(instant, master.tzid)}`;
  }
  return recurrenceSlotProp('EXDATE', master, dateKey, feedZone);
}

function buildVEvent(
  ev,
  dtstamp,
  showAssignees = false,
  feedZone = null,
  recurrenceMaster = null,
) {
  const lines = ['BEGIN:VEVENT'];
  lines.push(`UID:event-${recurrenceMaster?.id ?? ev.id}@yuvomi`);
  lines.push(`DTSTAMP:${dtstamp}`);
  // DTSTART mit der eigenen Regel in Einklang (#986) - nur fuer selbst angelegte
  // Serien; ein importiertes DTSTART geht Wort fuer Wort zurueck (#756).
  // Begruendung in services/outbound-dtstart.js. DAS ENDE WANDERT MIT: es ist
  // ein absoluter Zeitstempel, kein Abstand - bliebe es stehen, endete der
  // Termin vor seinem Beginn.
  // A replacement inherits the master's rule for effective reads, but its own
  // DTSTART/DTEND are concrete moves and must never be snapped to that rule.
  const outboundEvent = recurrenceMaster ? { ...ev, recurrence_rule: null } : ev;
  const readZone = householdReadingZone(feedZone);
  const { start_datetime: dtstart, end_datetime: dtende } = outboundDateRange(outboundEvent, { householdZone: readZone });

  if (recurrenceMaster) {
    lines.push(recurrenceSlotProp(
      'RECURRENCE-ID', recurrenceMaster, ev.recurrence_id, feedZone
    ));
  }
  if (ev.all_day) {
    lines.push(`DTSTART;VALUE=DATE:${formatDate(dtstart)}`);
    // DTEND ist exklusiv: Yuvomi speichert das letzte sichtbare Datum → +1 Tag.
    const endKey = dtende || dtstart;
    lines.push(`DTEND;VALUE=DATE:${addDaysDateKey(endKey, 1)}`);
  } else if (usesTzid(ev)) {
    // Wiederkehrende Serie mit Zone: lokale Wanduhrzeit + TZID, damit der Abonnent
    // pro Vorkommen DST-korrekt expandiert (statt fixem UTC-Suffix → Winter-Drift, #549).
    //
    // Zonenlose Ziffern sind Wanduhr des Haushalts (#1993): erst in dessen
    // Zone zum Zeitpunkt, dann zur Wanduhr der Serienzone. `formatWall` direkt
    // auf den Ziffern las sie in der Zone des PROZESSES.
    const inSeriesZone = (value) => formatWall(storedToInstantIso(value, readZone) ?? value, ev.tzid);
    lines.push(`DTSTART;TZID=${ev.tzid}:${inSeriesZone(dtstart)}`);
    if (dtende) lines.push(`DTEND;TZID=${ev.tzid}:${inSeriesZone(dtende)}`);
  } else {
    // Extern synchronisierte Events tragen ein explizites Z/Offset → echte UTC-Konvertierung.
    // Lokal angelegte Events sind naiv (keine Z/Offset) → Wanduhrzeit des Haushalts,
    // an dessen Zone verankert statt floating (#818).
    lines.push(stampProp('DTSTART', dtstart, feedZone));
    if (dtende) lines.push(stampProp('DTEND', dtende, feedZone));
  }
  // Opt-in (#482): zugewiesene Personen als Titel-Suffix "(Name, Name)".
  // Escaping erfolgt über den zusammengesetzten String, damit Kommata/Semikola
  // in Namen wie im Titel RFC-konform maskiert werden.
  let summary = ev.title || '';
  if (showAssignees) {
    const names = ev.assignee_names_json ? JSON.parse(ev.assignee_names_json) : [];
    if (names.length) summary += ` (${names.join(', ')})`;
  }
  lines.push(`SUMMARY:${escapeICSText(summary)}`);
  if (ev.description) lines.push(`DESCRIPTION:${escapeICSText(ev.description)}`);
  if (ev.location) lines.push(`LOCATION:${escapeICSText(ev.location)}`);
  // Vom Anbieter abgesagt (#2499): der Abonnent erfaehrt es wie Yuvomi.
  if (ev.provider_status === 'CANCELLED') lines.push('STATUS:CANCELLED');
  // rruleLine statt Handarbeit: eine eingelesene Serie bringt ihr `RRULE:` schon
  // mit, ein blindes Praefix erzeugte `RRULE:RRULE:FREQ=...` und liess strikte
  // Abonnenten das ganze Event verwerfen (#761).
  //
  // Ein reines Datum als UNTIL ist neben einem getimten DTSTART ungueltig und
  // wird zum Ende des Ortstags in der Zone, in der DTSTART oben steht (#1974,
  // utils/rrule-until.js): TZID der Serie, sonst die Feed-Zone fuer naive
  // Werte, sonst UTC. Ein UNTIL mit Uhrzeit aus dem alten Formular geht an einer
  // eigenen Serie ohne Zone zuvor als Datum hinaus (#1992, outboundRecurrenceRule).
  if (ev.recurrence_rule && !recurrenceMaster) {
    const untilZone = usesTzid(ev) ? ev.tzid : (hasExplicitOffset(dtstart) ? null : feedZone);
    const rule = outboundRecurrenceRule(ev);
    lines.push(rruleLine(ev.all_day ? rule : timedSeriesUntil(rule, untilZone)));
  }
  // Einzeln ausgenommene Vorkommen (EXDATE, #489). Zeit-Teil = Master-Startzeit,
  // damit die EXDATE-Instanz exakt auf ein RRULE-Vorkommen trifft.
  if (!recurrenceMaster && ev.recurrence_rule
      && Array.isArray(ev.exception_dates) && ev.exception_dates.length) {
    for (const exDate of ev.exception_dates) {
      lines.push(exceptionSlotProp(ev, exDate, feedZone));
    }
  }
  lines.push('END:VEVENT');
  return lines.map(foldLine);
}

const CALENDAR_FEED_PRODID = '-//Yuvomi//Calendar Feed//DE';

function buildFeed(conn, userId, now = new Date(), tz = householdTimeZone(conn), options = {}) {
  const windowStart = new Date(now.getTime() - 90 * 24 * 60 * 60 * 1000)
    .toISOString().slice(0, 10);
  const feedZone = resolveFeedZone(tz);
  const calendarFilterSql = options.localCalendarId
    ? `AND ${localCalendarIdSql()} = ? AND ${visibleWhere('events', 'e', 'NULL')}`
    : '';
  const calendarFilterParams = options.localCalendarId ? [options.localCalendarId] : [];
  const calendarName = options.calendarName || 'Yuvomi';

  // Not the visibility rule of GET /api/v1/calendar: this feed only drops other
  // members' unshared ICS subscriptions (icsSubscriptionVisibleWhere() below)
  // and deliberately does not filter by `visibility` - private and
  // assignee-only events are exported too, visibility being an in-app control
  // (#474, docs/SPEC.md "deliberately not filtered", test-ics-export.js).
  const showAssignees = options.showAssignees ?? !!conn.prepare(
    `SELECT calendar_feed_show_assignees AS v FROM users WHERE id = ?`
  ).get(userId)?.v;

  // Namen nur laden, wenn die Feed-Option sie im Titel anzeigen will (#482);
  // im Default-Fall (aus) spart das die korrelierte Subquery je Event.
  const assigneeSelect = showAssignees ? `,
           (SELECT json_group_array(name) FROM (
              SELECT u.display_name AS name
              FROM event_assignments ea JOIN users u ON u.id = ea.user_id
              WHERE ea.event_id = e.id
              ORDER BY u.display_name
           )) AS assignee_names_json` : '';

  // GEBURTSTAGE HAUSHALTSWEIT ABGESCHALTET (#1660): der Feed ist der Kalender
  // des Haushalts in einem fremden Programm, und die Geburtstagstermine sind
  // darin eine Einblendung aus einem anderen Modul. Wie in GET /calendar laufen
  // sie nicht mit; nach dem Wiedereinschalten holt der naechste Abruf sie zurueck.
  // Der Feed selbst bleibt auch bei abgeschaltetem Kalender erreichbar - er ist
  // die eigene Ausgabe des Moduls, keine Mischstelle (docs/DECISIONS.md 11).
  const withoutBirthdays = (birthdaysSwitchedOff(conn)
    || (!options.localCalendarId && !getFeedIncludeBirthdays(conn, userId))) ? `
    AND ${notBirthdayEventSql('e')}` : '';

  const queriedRows = conn.prepare(`
    SELECT ${eventProjectionSql(conn, 'e', BODY_FREE_EVENT_COLUMNS)}${assigneeSelect}
    FROM calendar_events e
    WHERE ${visibleWhere('ics_subscriptions', 'e', '?')}
    AND (
      e.recurrence_rule IS NOT NULL
      OR DATE(e.start_datetime) >= ?
    )${withoutBirthdays}
    ${calendarFilterSql}
    ORDER BY e.start_datetime ASC
  `).all(userId, windowStart, ...calendarFilterParams);
  const referencedMasterIds = new Set(queriedRows
    .filter(isLinkedOccurrence)
    .map((event) => Number(event.recurrence_parent_id)));
  const rows = queriedRows
    .filter((event) => !isRecurrenceExpired(event.recurrence_rule, windowStart)
      || referencedMasterIds.has(Number(event.id)));

  // Instanz-Ausnahmen (EXDATE, #489) für die wiederkehrenden Events des Feeds laden.
  const recurringIds = rows.filter(ev => ev.recurrence_rule).map(ev => ev.id);
  const exceptionsByEvent = new Map();
  if (recurringIds.length) {
    const recurringIdList = sqlInList(recurringIds);
    const exRows = conn.prepare(
      `SELECT event_id, exception_date FROM calendar_event_exceptions WHERE event_id IN (${recurringIdList.sql})`
    ).all(recurringIdList.param);
    for (const r of exRows) {
      if (!exceptionsByEvent.has(r.event_id)) exceptionsByEvent.set(r.event_id, []);
      exceptionsByEvent.get(r.event_id).push(r.exception_date);
    }
  }

  const resolvedRows = resolveProjectedEventRows(conn, rows, { lightweight: true });
  // RFC 5545 represents a reachable replacement with RECURRENCE-ID, so its
  // master must not also emit EXDATE. A child that degraded to standalone is
  // deliberately absent here: its original master slot remains excluded.
  const linkedSlotsByMaster = new Map();
  for (const event of resolvedRows.filter((row) => row.is_occurrence_override)) {
    const parentId = Number(event.series_id);
    if (!linkedSlotsByMaster.has(parentId)) linkedSlotsByMaster.set(parentId, new Set());
    linkedSlotsByMaster.get(parentId).add(event.recurrence_id);
    // Den Slot in beiden Formen (#2034): eine Ausnahme, die noch die alte Form
    // traegt, gehoert zu einem Einzelvorkommen, das schon die exakte traegt,
    // und umgekehrt.
    const slot = occurrenceSlotOf(event);
    if (slot) {
      linkedSlotsByMaster.get(parentId).add(slot.key);
      if (slot.legacyKey === event.recurrence_id || slot.legacyKey === slot.key) {
        linkedSlotsByMaster.get(parentId).add(slot.legacyKey);
      }
    }
  }
  for (const event of resolvedRows) {
    const linkedSlots = linkedSlotsByMaster.get(Number(event.id));
    event.exception_dates = (exceptionsByEvent.get(event.id) || [])
      .filter((dateKey) => !linkedSlots?.has(dateKey));
  }
  // Keep recurrence context even when an old master itself falls outside the
  // rolling feed window but one of its moved replacements is displayed now.
  const mastersById = new Map(queriedRows
    .filter((event) => event.recurrence_rule)
    .map((event) => [Number(event.id), event]));

  // Resolution owns assignment inheritance; the title suffix is an export-only
  // projection, so hydrate it once from the resolved assignment owner IDs.
  if (showAssignees && resolvedRows.length) {
    const ownerIds = [...new Set(resolvedRows
      .map((event) => Number(event.assignment_owner_id ?? event.id))
      .filter((id) => Number.isInteger(id) && id > 0))];
    if (ownerIds.length) {
      const ownerIdList = sqlInList(ownerIds);
      const nameRows = conn.prepare(`
        SELECT ea.event_id, u.display_name
        FROM event_assignments ea
        JOIN users u ON u.id = ea.user_id
        WHERE ea.event_id IN (${ownerIdList.sql})
        ORDER BY ea.event_id, u.display_name
      `).all(ownerIdList.param);
      const namesByOwner = new Map();
      for (const row of nameRows) {
        if (!namesByOwner.has(row.event_id)) namesByOwner.set(row.event_id, []);
        namesByOwner.get(row.event_id).push(row.display_name);
      }
      for (const event of resolvedRows) {
        const ownerId = Number(event.assignment_owner_id ?? event.id);
        event.assignee_names_json = JSON.stringify(namesByOwner.get(ownerId) ?? []);
      }
    }
  }

  const dtstamp = formatUTC(now.toISOString());
  const out = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    `PRODID:${CALENDAR_FEED_PRODID}`,
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${escapeICSText(calendarName)}`,
  ];
  // Kalenderzone für die Clients, die den Header auswerten (Google, Thunderbird).
  // Sie ersetzt die TZID-Parameter nicht, sondern deckt den Rest: Termine ohne
  // eigene Zone und die Zone, in der der Abonnent den Kalender angelegt sieht (#818).
  if (feedZone) out.push(`X-WR-TIMEZONE:${feedZone}`);
  // Je referenzierter Zone genau ein VTIMEZONE (RFC 5545: vor den VEVENTs), damit
  // Abonnenten die TZID-Serien auflösen können (#549) und die an der Haushaltszone
  // verankerten Termine (#818).
  const usedZones = new Set(resolvedRows.filter(usesTzid).map((ev) => ev.tzid));
  if (feedZone && resolvedRows.some(usesFeedZone)) usedZones.add(feedZone);
  const tzYear = now.getUTCFullYear();
  for (const tzid of usedZones) out.push(...vtimezoneFor(tzid, tzYear).map(foldLine));
  for (const ev of resolvedRows) {
    const recurrenceMaster = ev.is_occurrence_override
      ? mastersById.get(Number(ev.series_id))
      : null;
    out.push(...buildVEvent(ev, dtstamp, showAssignees, feedZone, recurrenceMaster));
  }
  out.push('END:VCALENDAR');
  return out.join('\r\n') + '\r\n';
}

/**
 * A calendar without events, for a subscriber whose module is `none` (#2615).
 *
 * The header lines are the ones the full feed opens with, so a calendar app
 * keeps the subscription as it is (name, zone) and only sees it empty; once the
 * permission is given back, the next poll fills it again - skip, do not delete,
 * as in the delivery of reminders (#1289). No VTIMEZONE: the full feeds only
 * write one for the events that use it.
 *
 * @param {{ prodId: string, calendarName: string, timeZone?: string|null }} head
 * @returns {string}
 */
function emptyFeed({ prodId, calendarName, timeZone = null }) {
  const out = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    `PRODID:${prodId}`,
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${escapeICSText(calendarName)}`,
  ];
  if (timeZone) out.push(`X-WR-TIMEZONE:${timeZone}`);
  out.push('END:VCALENDAR');
  return out.map(foldLine).join('\r\n') + '\r\n';
}

/** The personal feed of `buildFeed()` without its events (#2615). */
function buildEmptyFeed(conn, tz = householdTimeZone(conn)) {
  return emptyFeed({ prodId: CALENDAR_FEED_PRODID, calendarName: 'Yuvomi', timeZone: resolveFeedZone(tz) });
}

function buildCalendarFeed(conn, calendarId, now = new Date(), tz = householdTimeZone(conn)) {
  const calendar = conn.prepare('SELECT * FROM local_calendars WHERE id = ?').get(calendarId);
  if (!calendar) return null;
  // A household-wide calendar feed has no user identity. Do not inherit the
  // creator's personal preference; local feeds consistently omit assignees.
  return buildFeed(conn, 0, now, tz, {
    localCalendarId: calendar.id,
    calendarName: calendar.name,
    showAssignees: false,
  });
}

function getFeedToken(conn, userId) {
  const row = conn.prepare(`SELECT calendar_feed_token AS t FROM users WHERE id = ?`).get(userId);
  return row?.t ?? null;
}

function regenerateFeedToken(conn, userId) {
  const token = randomBytes(32).toString('base64url');
  conn.prepare(`UPDATE users SET calendar_feed_token = ? WHERE id = ?`).run(token, userId);
  return token;
}

function clearFeedToken(conn, userId) {
  conn.prepare(`UPDATE users SET calendar_feed_token = NULL WHERE id = ?`).run(userId);
}

/** Spalten, die `findUserIdByFeedToken` lesen darf - niemals aus dem Input. */
const FEED_TOKEN_COLUMNS = new Set(['calendar_feed_token', 'waste_feed_token', 'birthday_feed_token', 'meal_feed_token']);

/**
 * Findet den Besitzer eines Feed-Tokens ueber timingSafeEqual statt einer
 * SQL-Gleichheit `WHERE token = ?` (die als String-Vergleich je Zeile frueh
 * abbrechen kann, sobald das erste Byte abweicht - dieselbe Klasse Fehler,
 * gegen die CSRF/TOTP timingSafeEqual schon einsetzen). Ein Token ist immer
 * fest lang (randomBytes(32).toString('base64url')), ein `?token=`-Query-Wert
 * vom Client dagegen beliebig lang - die Laengenpruefung selbst verraet
 * nichts Geheimes, sie steht nur davor, weil timingSafeEqual bei
 * ungleicher Laenge wirft.
 *
 * `column` muss eine der vier bekannten Feed-Token-Spalten sein - sie kommt
 * aus einer Konstante im Aufrufer, nie aus dem Request.
 */
function findUserIdByFeedToken(conn, column, token) {
  if (!FEED_TOKEN_COLUMNS.has(column)) throw new Error(`Unknown feed token column: ${column}`);
  if (!token) return null;
  const candidate = Buffer.from(token, 'utf8');
  for (const row of conn.prepare(`SELECT id, ${column} AS t FROM users WHERE ${column} IS NOT NULL AND ${activeAccountSql('users')}`).all()) {
    const stored = Buffer.from(row.t, 'utf8');
    if (stored.length === candidate.length && timingSafeEqual(stored, candidate)) return row.id;
  }
  return null;
}

function getFeedIncludeBirthdays(conn, userId) {
  const row = conn.prepare('SELECT calendar_feed_include_birthdays AS v FROM users WHERE id = ?').get(userId);
  return row?.v !== 0;
}

function setFeedIncludeBirthdays(conn, userId, value) {
  conn.prepare('UPDATE users SET calendar_feed_include_birthdays = ? WHERE id = ?').run(value ? 1 : 0, userId);
  return value;
}

function getFeedShowAssignees(conn, userId) {
  const row = conn.prepare(
    `SELECT calendar_feed_show_assignees AS v FROM users WHERE id = ?`
  ).get(userId);
  return !!row?.v;
}

function setFeedShowAssignees(conn, userId, value) {
  conn.prepare(`UPDATE users SET calendar_feed_show_assignees = ? WHERE id = ?`)
    .run(value ? 1 : 0, userId);
  return !!value;
}

export {
  escapeICSText, foldLine, buildFeed, buildCalendarFeed, emptyFeed, buildEmptyFeed,
  getFeedToken, regenerateFeedToken, clearFeedToken, findUserIdByFeedToken,
  getFeedShowAssignees, setFeedShowAssignees,
  getFeedIncludeBirthdays, setFeedIncludeBirthdays,
  resolveFeedZone, stampProp,
};

export const __test = { buildVEvent };
