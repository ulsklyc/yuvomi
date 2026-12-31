/**
 * Module: occurrence slots in iCalendar text
 * Purpose: writes the EXDATE or RECURRENCE-ID of one occurrence in the notation
 *          of the DTSTART of its series. One formatter for the feed
 *          (ics-export.js) and for the uploads to iCloud and CalDAV
 *          (apple-calendar.js, caldav-sync/uploads.js): a value in another
 *          form is accepted by the server and matches nothing.
 */

import {
  localToUTC, shiftDateKey, storedToInstantIso, utcToWall,
} from '../utils/timezone.js';
import { formatWall } from '../utils/vtimezone.js';
import { anchorZone } from '../utils/ics-datetime.js';
import { baseOccurrenceFor } from './calendar-occurrence-overrides.js';
import { occurrenceClock } from './calendar-events.js';

/**
 * What of a series row the notation depends on.
 * @typedef {{ start_datetime: string, all_day?: number|boolean|null, tzid?: string|null, recurrence_rule?: string|null }} SeriesRow
 */

function pad(/** @type {number} */ n) { return String(n).padStart(2, '0'); }

export function hasExplicitOffset(/** @type {string} */ iso) {
  // true, wenn der String ein 'Z' oder ein explizites [+-]HH:MM / [+-]HHMM Offset trägt.
  return /Z$|[+-]\d{2}:?\d{2}$/.test(iso);
}

export function formatUTC(/** @type {string} */ iso) {
  // iso: 'YYYY-MM-DDTHH:MM:SSZ', mit explizitem Offset (z.B. '+02:00') oder naiv
  // (→ als UTC interpretiert). Nur naive Werte bekommen ein 'Z' angehängt — bei
  // einem vorhandenen Offset würde das sonst einen ungültigen String erzeugen
  // (z.B. '...+02:00Z' → Date ist invalid → 'NaN...' im Feed).
  const d = new Date(hasExplicitOffset(iso) ? iso : iso + 'Z');
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}` +
         `T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`;
}

function formatLocal(/** @type {string} */ iso) {
  // iso (naiv, ohne Offset): 'YYYY-MM-DDTHH:MM' oder 'YYYY-MM-DDTHH:MM:SS'
  // → 'YYYYMMDDTHHMMSS', reines String-Parsing (kein Date-Objekt!), damit die
  // Ziffern unverändert vom Eingabewert übernommen werden (floating local time,
  // RFC 5545 — kein 'Z', kein TZID).
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?/.exec(iso);
  if (!m) throw new Error(`formatLocal: unerwartetes Format: ${iso}`);
  const [, y, mo, d, h, mi, s] = m;
  return `${y}${mo}${d}T${h}${mi}${s || '00'}`;
}

export function formatDate(/** @type {string} */ dateKey) {
  // dateKey: 'YYYY-MM-DD' → 'YYYYMMDD'
  return dateKey.slice(0, 10).replace(/-/g, '');
}

// Nutzt dieses Event den TZID-Export-Pfad? Nur zeitgebundene Serien mit bekannter
// Zone - Einzeltermine sind als UTC-Instant bereits eindeutig (kein DST-Problem).
/**
 * @param {SeriesRow} ev
 * @returns {ev is SeriesRow & { tzid: string }}
 */
export function usesTzid(ev) {
  return !!(ev.tzid && !ev.all_day && ev.recurrence_rule);
}

/**
 * Die Zone, in der zonenlose Ziffern geschrieben sind, aus der Feed-Zone: null
 * heisst dort "UTC-gleich", und genau so sind die Ziffern dann gemeint.
 */
export function householdReadingZone(/** @type {string|null} */ feedZone) {
  return feedZone || 'UTC';
}

// Eine Datums-/Zeit-Property. Werte mit eigenem Offset sind als UTC-Instant
// eindeutig; naive Werte bekommen die Feed-Zone (bzw. 'Z', wenn diese UTC ist).
export function stampProp(/** @type {string} */ prop, /** @type {string} */ iso, /** @type {string|null} */ feedZone) {
  if (hasExplicitOffset(iso)) return `${prop}:${formatUTC(iso)}`;
  return feedZone
    ? `${prop};TZID=${feedZone}:${formatLocal(iso)}`
    : `${prop}:${formatLocal(iso)}Z`;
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
function exactSlotProp(/** @type {string} */ prop, /** @type {SeriesRow} */ master, /** @type {string} */ key, /** @type {string|null} */ feedZone) {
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

export function recurrenceSlotProp(/** @type {string} */ prop, /** @type {SeriesRow} */ master, /** @type {string} */ dateKey, /** @type {string|null} */ feedZone) {
  const exact = exactSlotProp(prop, master, dateKey, feedZone);
  if (exact) return exact;
  if (usesTzid(master)) {
    const zone = /** @type {any} */ (householdReadingZone(feedZone));
    const baseOccurrence = /** @type {SeriesRow} */ (baseOccurrenceFor(master, dateKey, zone));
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
export function exceptionSlotProp(/** @type {SeriesRow} */ master, /** @type {string} */ dateKey, /** @type {string|null} */ feedZone) {
  const exact = exactSlotProp('EXDATE', master, dateKey, feedZone);
  if (exact) return exact;
  if (usesTzid(master)) {
    // Zonenlose Ziffern zuerst in der Haushaltszone zum Zeitpunkt (#1993):
    // dieselbe Lesart wie die Expansion, deren UTC-Tag die Ausnahme traegt.
    const zone = householdReadingZone(feedZone);
    const masterStart = storedToInstantIso(master.start_datetime, zone)
      ?? master.start_datetime;
    const wall = utcToWall(masterStart, master.tzid);
    let instant = dateKey + masterStart.slice(10);
    if (wall) {
      // A day stored before the exact key names the occurrence the calendar
      // hides, read with the frozen clock of that time (#4103). localToUTC()
      // reads today's clock and is an hour off next to a clock change, whether
      // the stored day and the local day agree or not.
      const clock = occurrenceClock(master, zone);
      const days = clock.dayCandidatesOfKey(dateKey);
      if (days.length > 0) {
        instant = clock.instantFor(days[0]);
      } else if (wall.date === masterStart.slice(0, 10)) {
        instant = localToUTC(`${dateKey}T${wall.time}`, master.tzid);
      } else {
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
    }
    return `EXDATE;TZID=${master.tzid}:${formatWall(instant, master.tzid)}`;
  }
  return recurrenceSlotProp('EXDATE', master, dateKey, feedZone);
}

/**
 * The EXDATE lines of an own series that is uploaded for the first time.
 *
 * Same notation as `eventDateTimeFields()` gives its DTSTART: a zone that is
 * UTC under another name counts as none there, so it does here.
 *
 * @param {{ prepare: (sql: string) => { all: (...params: any[]) => any[] } }} conn
 * @param {{ id: number, start_datetime: string, all_day: number|boolean, tzid?: string|null, recurrence_rule?: string|null }} event
 * @param {string|null} [householdZone]
 * @returns {string[]}
 */
export function uploadExdateLines(conn, event, householdZone = null) {
  if (!event.recurrence_rule) return [];
  const rows = /** @type {{ exception_date: string }[]} */ (conn.prepare(
    'SELECT exception_date FROM calendar_event_exceptions WHERE event_id = ? ORDER BY exception_date'
  ).all(event.id));
  const master = { ...event, tzid: anchorZone(event.tzid) };
  const zone = anchorZone(householdZone);
  // Two stored forms of one occurrence (#2034) give the same line.
  return [...new Set(rows.map((row) => exceptionSlotProp(master, row.exception_date, zone)))];
}
