// --------------------------------------------------------
// Feld-Abbildung Google <-> Yuvomi: Ganztagsgrenzen, Wiederholung, eingehende
// Felder und der Request-Body eines lokalen Termins. Ohne Netz; aus der Datenbank
// liest der Teil nur die Haushaltszone.
// Überblick und Schichtung: server/services/google-calendar.js.
// --------------------------------------------------------

import { nearestColorId } from '../../utils/ical-color.js';
import {
  configuredHouseholdTimeZone, hasExplicitZone, householdTimeZone, isValidTimeZone,
  localToUTCOccurrence, localToUTCPrecise, shiftDateKey, storedDayDiffersFromSeriesDay,
  storedToInstantIso, utcToWall,
} from '../../utils/timezone.js';
import { anchorZone } from '../../utils/ics-datetime.js';
import { localDayEndUtc, utcStamp } from '../../utils/rrule-until.js';
import { formatWall } from '../../utils/vtimezone.js';
import { isOccurrenceKey, occurrenceClock } from '../calendar-events.js';
import { outboundEvent, outboundRecurrenceRule } from '../outbound-dtstart.js';
import { alignmentMoved, googleReading, sentSnapshot } from '../outbound-echo.js';
import { rruleValue } from '../recurrence.js';

/** @typedef {ReturnType<typeof import('../../db.js').get>} Connection */

// Google Calendar uses exclusive end dates for all-day events (RFC 5545).
// A 2-day event Jan 1–2 is stored as end.date = "2026-01-03" (exclusive).
// Subtract 1 day to convert to Yuvomi-style inclusive end date.
export function googleAllDayEndToInclusive(dateStr) {
  if (!dateStr) return null;
  const d = new Date(dateStr + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

// Yuvomi stores inclusive end dates. Add 1 day when sending to Google (exclusive).
export function localAllDayEndToExclusive(dateStr) {
  if (!dateStr) return null;
  const d = new Date(dateStr + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

// --------------------------------------------------------
// Helfer: Google-Event in lokale DB upserten
// --------------------------------------------------------

/**
 * Die RRULE-Zeile aus Googles `recurrence`-Liste. Die Liste führt neben der Regel
 * auch EXDATE/RDATE, deren Reihenfolge nicht zugesichert ist.
 */
export function recurrenceRuleOf(item) {
  if (!Array.isArray(item.recurrence)) return null;
  return item.recurrence.find((line) => /^RRULE[:;]/i.test(line)) || null;
}

/** Die EXDATE-Daten (YYYY-MM-DD) aus Googles `recurrence`-Liste. */
export function exdatesOf(item) {
  if (!Array.isArray(item.recurrence)) return [];
  const dates = [];
  for (const line of item.recurrence) {
    if (!/^EXDATE[:;]/i.test(line)) continue;
    const values = line.slice(line.indexOf(':') + 1).split(',');
    for (const value of values) {
      const digits = value.trim().replace(/[^0-9]/g, '');
      if (digits.length >= 8) {
        dates.push(`${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6, 8)}`);
      }
    }
  }
  return dates;
}

/**
 * Datum, an dem ein Ausnahme-Vorkommen ursprünglich lag - das ist der Slot, den
 * die Serienexpansion überspringen muss, nicht der (womöglich verschobene) neue
 * Termin.
 */
export function originalStartDate(item) {
  const raw = item.originalStartTime?.dateTime || item.originalStartTime?.date || null;
  return raw ? String(raw).slice(0, 10) : null;
}

/**
 * Start, Ende, ganztaegig, Zone und Regel, wie sie der Abruf aus einem
 * Google-Eintrag in die Zeile schreibt. EINE Stelle, weil der Sende-
 * Schnappschuss (#1956) dieselbe Lesart auf den gesendeten Body anwendet.
 *
 * @param {object} item         Google-Eintrag (oder gesendeter Body)
 * @param {string|null} calTimeZone  Zone des Kalenders, falls der Eintrag keine nennt
 */
export function inboundFields(item, calTimeZone) {
  const allDay  = !!(item.start?.date && !item.start?.dateTime);
  const startDt = allDay ? item.start.date : (item.start?.dateTime || item.start?.date);
  const endDt   = allDay
    ? googleAllDayEndToInclusive(item.end?.date)
    : (item.end?.dateTime || item.end?.date || null);
  // Zeitzone der Serie (#829). Google liefert die IANA-Zone neben der Zeit;
  // ohne sie wiederholt die Expansion den festen Offset des ersten Vorkommens
  // und die Serie driftet über die Sommer-/Winterzeit-Grenze um eine Stunde -
  // derselbe Fehler, der für CalDAV/Apple schon als #549 behoben wurde, nur
  // hier nie nachgezogen. Ganztags-Termine tragen keine Zone.
  const tzid    = allDay ? null : (item.start?.timeZone || calTimeZone || null);
  // recurrence ist eine Liste von RFC-5545-Zeilen und enthält neben der RRULE
  // auch EXDATE/RDATE. Gezielt die RRULE greifen statt blind die erste Zeile -
  // steht ein EXDATE vorn, landete es sonst als Wiederholungsregel in der DB.
  const rrule   = recurrenceRuleOf(item);
  return { allDay, startDt, endDt, tzid, rrule };
}

// Yuvomi speichert getimte Events als "YYYY-MM-DDTHH:MM" (ohne Sekunden,
// siehe api/formats.ts). Die Google Calendar API verlangt RFC 3339 mit
// Sekunden, sonst "Bad Request" bzw. bei Wiederholungen "Invalid
// recurrence rule" (Issue #217). Sekunden ergänzen, falls sie fehlen.
function toRfc3339(dt) {
  if (!dt) return dt;
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(dt) ? `${dt}:00` : dt;
}

// RFC 5545: Der Werttyp von UNTIL muss dem von DTSTART entsprechen.
//   - all-day-Events (start.date):    UNTIL muss DATE sein (YYYYMMDD)
//   - getimte Events (start.dateTime): UNTIL muss UTC DATE-TIME sein
// Andernfalls lehnt Google die Recurrence ab ("Invalid recurrence rule").
//
// EIN REINES DATUM AN EINER GETIMTEN SERIE IST DAS ENDE EINES ORTSTAGS (#1974).
// Google rechnet die Vorkommen in der mitgesendeten `timeZone` und vergleicht
// sie mit einem UTC-Zeitpunkt; die Grenze ist deshalb das Ende des UNTIL-Tags in
// `timeZone` (`localDayEndUtc`, utils/rrule-until.js - dort auch, warum nicht
// 23:59:59 als Wanduhr).
//
// TRAEGT DIE SERIE EINE EIGENE ZONE, IST ES DIE IHRE (Review zu #1989). Yuvomi
// expandiert eine Serie mit `tzid` in dieser Zone, auch wenn `timeZone` die
// Haushaltszone ist: eine Serie aus Los Angeles in einem Berliner Haushalt
// endete bei Google sonst am Berliner Tagesende, ein Vorkommen zu frueh.
//
// EINE UHRZEIT OHNE ZONE IST EINE ORTSZEIT (#1974). Yuvomi liest sie in der
// Zone der Serie (`untilInstantMs`, services/recurrence.js). Hier bekam sie
// bisher ein `Z` angehaengt und wurde damit zu einem anderen Zeitpunkt -
// westlich von UTC frueher, oestlich spaeter. Ohne eigene Zone hat sie fuer
// Yuvomi keinen Zeitpunkt, und es bleibt beim Tag (`nextOccurrence`): dann
// geht wie bei einem reinen Datum das Ende dieses Ortstags hinaus.
function normalizeRecurrenceUntil(rule, allDay, timeZone, seriesZone = null) {
  const ownZone = isValidTimeZone(seriesZone) ? seriesZone : null;
  return rule.split(';').map((segment) => {
    const eq = segment.indexOf('=');
    if (eq === -1) return segment;
    if (segment.slice(0, eq).toUpperCase() !== 'UNTIL') return segment;
    const raw      = segment.slice(eq + 1).trim();
    const digits   = raw.replace(/\D/g, '');
    const datePart = digits.slice(0, 8);
    if (allDay) return `UNTIL=${datePart}`;
    if (digits.length > 8) {
      const time = digits.slice(8, 14).padEnd(6, '0');
      if (/Z$/i.test(raw)) return `UNTIL=${datePart}T${time}Z`;
      if (!ownZone) return `UNTIL=${localDayEndUtc(datePart, timeZone)}`;
      const wall = `${datePart.slice(0, 4)}-${datePart.slice(4, 6)}-${datePart.slice(6, 8)}`
        + `T${time.slice(0, 2)}:${time.slice(2, 4)}:${time.slice(4, 6)}`;
      const ms = Date.parse(localToUTCPrecise(wall, ownZone));
      return Number.isFinite(ms) ? `UNTIL=${utcStamp(ms)}` : `UNTIL=${datePart}T${time}Z`;
    }
    return `UNTIL=${localDayEndUtc(datePart, ownZone ?? timeZone)}`;
  }).join(';');
}

/**
 * Die Zone, in der eine ausgehende Wanduhrzeit gemeint ist (#1875).
 *
 * `start_datetime` ist zonenlos, und gelesen wie geschrieben wird die Spalte
 * überall in der Haushaltszone (`readStoredInstant`, die Kalender-Routen). Nur
 * hier stand die Zone des ZIELKALENDERS vorn: steht der auf UTC, ging "14:00"
 * als 14:00 UTC hinaus, lag in Amsterdam auf 16:00, und der nächste Inbound
 * holte genau diesen verschobenen Zeitpunkt zurück.
 *
 * Reihenfolge:
 *   1. die GESETZTE Haushaltszone - die einzige Aussage darüber, welche Uhr
 *      gemeint war, als jemand "14:00" eintippte;
 *   2. die Zone des Zielkalenders - ohne Einstellung die beste Auskunft, die es
 *      gibt (#572: `TZ` ist im Container meist UTC und hat den Termin in
 *      Australien um Stunden verschoben);
 *   3. der Rückfall von `householdTimeZone()` (`TZ` → System → UTC).
 *
 * Ein Bestandshaushalt ohne Einstellung erlebt damit keinen Wechsel.
 *
 * @param {Connection} conn
 * @param {string|null|undefined} calendarTimeZone  Zone aus calendarList.get
 * @returns {string} IANA-Zone
 */
export function outboundTimeZone(conn, calendarTimeZone) {
  return configuredHouseholdTimeZone(conn) || calendarTimeZone || householdTimeZone(conn);
}

/**
 * Lokales Event → Google-Event-Body.
 * @param {Connection} conn
 * @param {object} event
 * @param {Record<string,string>} colorMap
 * @param {string} [timeZone]  IANA-Zone, in der Google die Wanduhrzeit interpretiert
 *                             (siehe outboundTimeZone()).
 */
export function localEventToGoogle(conn, rawEvent, colorMap = {}, timeZone = outboundTimeZone(conn, null)) {
  return buildGoogleRequest(conn, rawEvent, colorMap, timeZone).body;
}

/**
 * Der Google-Body UND sein Sende-Schnappschuss (#1956, services/outbound-echo.js).
 *
 * Der Schnappschuss ist das, was der Abruf aus genau diesem Body lesen wuerde
 * (`inboundFields`), dazu der Zeilenstand, aus dem er entstand - und null,
 * wenn das Ausrichten den Start nicht verschoben hat.
 *
 * @param {Connection} conn
 * @returns {{ body: object, snapshot: string|null }}
 */
export function buildGoogleRequest(conn, rawEvent, colorMap = {}, timeZone = outboundTimeZone(conn, null)) {
  const body = googleBody(conn, rawEvent, colorMap, timeZone);
  const aligned = alignmentMoved(rawEvent, { zone: timeZone, householdZone: householdTimeZone(conn) });
  return { body, snapshot: sentSnapshot(rawEvent, googleReading(inboundFields(body, null)), { aligned }) };
}

const GOOGLE_OVERRIDE_SUFFIX_RE = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/i;
const EXACT_UTC_KEY_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
const FLOATING_KEY_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/;
const DATE_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** @param {string} iso */
function compactUtcStamp(iso) {
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? utcStamp(ms) : null;
}

/**
 * Aktive Google-Einzelvorkommen (verschobene/bearbeitete Overrides) zu einer
 * Serie. Google-Inbound legt fuer diese dasselbe Datum in
 * `calendar_event_exceptions` ab wie fuer abgesagte Vorkommen, damit die
 * lokale Expansion nicht doppelt rendert (`sync.js`). Ein EXDATE fuer ein
 * aktives Override wuerde es bei Google jedoch absagen.
 *
 * `calendar_events` speichert Googles `recurringEventId`/`originalStartTime`
 * nicht gesondert; wie `retireLegacyInstances()` in `sync.js` werden aktive
 * Overrides deshalb ueber `<masterId>_<stamp>` erkannt. Ohne Blick auf den
 * Kalender: ein Umzug setzt `calendar_ref_id` nur an der Serie.
 *
 * Verglichen wird der Tag der Serienzone, nicht der Zeitpunkt: eine neue
 * Uhrzeit in Yuvomi schluesselt die Ausnahme um, die ID behaelt den alten
 * Originalstart. Die Engine kennt hoechstens ein Vorkommen je Tag.
 *
 * @param {Connection} conn
 * @param {any} rawEvent
 * @param {string} timeZone
 * @returns {{ days: Set<string>, dates: Set<string> }} `days` fuer Schluessel
 *   mit Uhrzeit, `dates` (dazu der UTC-Tag) fuer reine Datums-Schluessel
 */
function googleOverrideKeys(conn, rawEvent, timeZone) {
  const days = new Set();
  const dates = new Set();
  if (rawEvent?.external_source !== 'google' || !rawEvent.external_calendar_id) {
    return { days, dates };
  }
  const masterId = String(rawEvent.external_calendar_id);
  // Eine in Google geteilte Serie heisst `<basis>_R<stamp>`. Ihre Vorkommen
  // tragen nach fremden Beobachtungen nur `<basis>_<stamp>`; dokumentiert ist
  // das nicht, deshalb gelten beide Formen. Die kurze erst ab der Teilung,
  // davor gehoert sie zur Ursprungsserie.
  const split = /^(.+)_R(\d{8})(?:T\d{6}Z?)?$/.exec(masterId);
  const prefixes = [{ prefix: `${masterId}_`, from: '' }];
  if (split) prefixes.push({ prefix: `${split[1]}_`, from: split[2] });
  const find = conn.prepare(`
    SELECT external_calendar_id FROM calendar_events
    WHERE external_source = 'google'
      AND recurrence_rule IS NULL
      AND external_calendar_id LIKE ? ESCAPE '\\'
      AND id <> ?
  `);

  // Serienzone zuerst. `dates` nimmt auch den Tag der Kalenderzone: in ihr kann
  // Google `originalStartTime` liefern, aus dem der Datums-Schluessel stammt.
  const zones = [rawEvent.tzid, timeZone].filter((z) => isValidTimeZone(z));
  for (const { prefix, from } of prefixes) {
    const rows = find.all(`${prefix.replace(/([%_\\])/g, '\\$1')}%`, Number(rawEvent.id));
    for (const row of rows) {
      const extId = String(row.external_calendar_id ?? '');
      if (!extId.startsWith(prefix)) continue;
      const m = GOOGLE_OVERRIDE_SUFFIX_RE.exec(extId.slice(prefix.length));
      if (!m) continue;
      const [, y, mo, d, hh, mi, ss, z] = m;
      if (`${y}${mo}${d}` < from) continue;
      const rawDate = `${y}-${mo}-${d}`;
      const walls = hh !== undefined && z
        ? zones.map((zone) => utcToWall(`${rawDate}T${hh}:${mi}:${ss}Z`, zone)?.date ?? rawDate)
        : [];
      days.add(walls[0] ?? rawDate);
      for (const date of [rawDate, ...walls]) dates.add(date);
    }
  }
  return { days, dates };
}

/**
 * Verknuepfte lokale Ersatzvorkommen (`recurrence_parent_id`) derselben Serie.
 * Wie im ICS-Export (`ics-export.js`) bekommt ein Slot mit aktivem Ersatz
 * kein EXDATE.
 *
 * @param {Connection} conn
 * @param {any} rawEvent
 * @param {string} householdZone
 * @returns {(key: string) => boolean}
 */
function linkedOverrideMatch(conn, rawEvent, householdZone) {
  const children = conn.prepare(
    'SELECT recurrence_id FROM calendar_events WHERE recurrence_parent_id = ?'
  ).all(Number(rawEvent.id));
  if (children.length === 0) return () => false;
  const linked = new Set();
  /** @type {ReturnType<typeof occurrenceClock>|null} */
  let clock = null;
  if (!rawEvent.all_day) {
    try { clock = occurrenceClock(rawEvent, householdZone); } catch { clock = null; }
  }
  for (const child of children) {
    const rid = child.recurrence_id;
    if (!rid) continue;
    linked.add(rid);
    if (clock) {
      const days = clock.dayCandidatesOfKey(rid);
      if (days.length === 1) linked.add(clock.keyFor(days[0]));
    }
  }
  return (key) => {
    if (linked.has(key)) return true;
    if (clock && DATE_KEY_RE.test(key)) {
      const days = clock.dayCandidatesOfKey(key);
      if (days.length === 1 && linked.has(clock.keyFor(days[0]))) return true;
    }
    return false;
  };
}

/**
 * @param {string} key
 * @param {(key: string) => boolean} isLinked
 * @param {{ days: Set<string>, dates: Set<string> }} googleOverrides
 * @param {string|null} zone  Zone der Serie fuer Schluessel mit Zeitpunkt
 */
function isOverriddenException(key, isLinked, googleOverrides, zone) {
  if (isLinked(key)) return true;
  if (EXACT_UTC_KEY_RE.test(key)) {
    const day = (zone && utcToWall(key, zone)?.date) || key.slice(0, 10);
    return googleOverrides.days.has(day);
  }
  if (FLOATING_KEY_RE.test(key)) return googleOverrides.days.has(key.slice(0, 10));
  if (DATE_KEY_RE.test(key)) return googleOverrides.dates.has(key);
  return false;
}

/**
 * Formatiert einen gespeicherten Ausnahmen-Schluessel passend zu `gEvent.start`
 * (`VALUE=DATE`, `TZID=<zone>` oder UTC `Z`).
 *
 * @param {string} key
 * @param {any} event          ausgerichtetes Event (`outboundEvent`)
 * @param {any} rawEvent       unveraenderte DB-Zeile
 * @param {boolean} allDay
 * @param {string|null} exdateZone  `anchorZone(timeZone)` (null bei UTC)
 * @param {string} householdZone
 * @returns {string|null}
 */
function formatGoogleExdateValue(key, event, rawEvent, allDay, exdateZone, householdZone) {
  if (!isOccurrenceKey(key)) return null;
  if (allDay) return key.slice(0, 10).replace(/-/g, '');

  if (EXACT_UTC_KEY_RE.test(key)) {
    return exdateZone ? formatWall(key, exdateZone) : compactUtcStamp(key);
  }
  if (FLOATING_KEY_RE.test(key)) {
    if (!exdateZone) return `${key.replace(/[-:]/g, '')}Z`;
    return formatWall(localToUTCOccurrence(key, exdateZone), exdateZone);
  }

  // Alte/importierte Datumsform YYYY-MM-DD an einer getimten Serie.
  const targetZone = exdateZone ?? 'UTC';
  const startRaw = String(event.start_datetime ?? '');
  if (!hasExplicitZone(startRaw)) {
    const rawStart = String(rawEvent.start_datetime ?? '');
    if (rawEvent.tzid && isValidTimeZone(rawEvent.tzid)
        && storedDayDiffersFromSeriesDay(rawStart, rawEvent.tzid, householdZone)) {
      const startIso = storedToInstantIso(rawStart, householdZone);
      const wall = startIso ? utcToWall(startIso, targetZone) : null;
      if (wall) {
        const instant = resolveUtcDayInstant(key, wall.time, targetZone);
        return exdateZone ? formatWall(instant, exdateZone) : compactUtcStamp(instant);
      }
    }
    const timeMatch = /T(\d{2}:\d{2}(?::\d{2})?)/.exec(startRaw);
    const time = timeMatch
      ? (timeMatch[1].length === 5 ? `${timeMatch[1]}:00` : timeMatch[1])
      : '00:00:00';
    if (!exdateZone) return `${key.replace(/-/g, '')}T${time.replace(/:/g, '')}Z`;
    return formatWall(localToUTCOccurrence(`${key}T${time}`, exdateZone), exdateZone);
  }

  const wall = utcToWall(startRaw, targetZone);
  if (!wall) return null;
  const instant = wall.date === startRaw.slice(0, 10)
    ? localToUTCOccurrence(`${key}T${wall.time}`, targetZone)
    : resolveUtcDayInstant(key, wall.time, targetZone);
  return exdateZone ? formatWall(instant, exdateZone) : compactUtcStamp(instant);
}

/**
 * Findet zu einem UTC-Tages-Schluessel `YYYY-MM-DD` das Vorkommen mit derselben
 * Wanduhr in `targetZone` (wie `exceptionSlotProp` in `ics-export.js`, nur mit
 * `localToUTCOccurrence` statt `localToUTC`).
 * @param {string} dateKey
 * @param {string} wallTime
 * @param {string} targetZone
 */
function resolveUtcDayInstant(dateKey, wallTime, targetZone) {
  for (const offset of [0, -1, 1]) {
    const candidate = localToUTCOccurrence(`${shiftDateKey(dateKey, offset)}T${wallTime}`, targetZone);
    if (candidate.slice(0, 10) === dateKey) return candidate;
  }
  return localToUTCOccurrence(`${dateKey}T${wallTime}`, targetZone);
}

/**
 * Baut die eine sortierte, deduplizierte `EXDATE`-Zeile fuer Googles
 * `recurrence`-Liste - oder null, wenn keine wirksamen Loeschungen vorliegen.
 *
 * @param {Connection} conn
 * @param {any} event
 * @param {any} rawEvent
 * @param {boolean} allDay
 * @param {string} timeZone
 * @param {string} householdZone
 * @returns {string|null}
 */
function buildGoogleExdateLine(conn, event, rawEvent, allDay, timeZone, householdZone) {
  const id = Number(rawEvent?.id);
  if (!Number.isInteger(id) || id < 1) return null;
  const exRows = conn.prepare(
    'SELECT exception_date FROM calendar_event_exceptions WHERE event_id = ?'
  ).all(id);
  if (exRows.length === 0) return null;

  const isLinked = linkedOverrideMatch(conn, rawEvent, householdZone);
  const googleOverrides = googleOverrideKeys(conn, rawEvent, timeZone);
  const exdateZone = allDay ? null : anchorZone(timeZone);
  const values = new Set();
  const seriesZone = [rawEvent.tzid, timeZone].find((z) => isValidTimeZone(z)) ?? null;
  for (const row of exRows) {
    const key = String(row.exception_date ?? '');
    if (isOverriddenException(key, isLinked, googleOverrides, seriesZone)) continue;
    const formatted = formatGoogleExdateValue(key, event, rawEvent, allDay, exdateZone, householdZone);
    if (formatted) values.add(formatted);
  }
  if (values.size === 0) return null;
  const sorted = [...values].sort();
  if (allDay) return `EXDATE;VALUE=DATE:${sorted.join(',')}`;
  return exdateZone ? `EXDATE;TZID=${exdateZone}:${sorted.join(',')}` : `EXDATE:${sorted.join(',')}`;
}

/** @param {Connection} conn */
function googleBody(conn, rawEvent, colorMap, timeZone) {
  // Start und Ende mit der eigenen Wiederholungsregel in Einklang (#986), bevor
  // irgendein Feld daraus abgeleitet wird - ein importiertes DTSTART bleibt
  // unberuehrt (#756). Begruendung in services/outbound-dtstart.js.
  // Ausgerichtet wird in der Zone, die unten als `timeZone` hinausgeht: in
  // ihr rechnet Google die Vorkommen, nicht in der `tzid` der Zeile (#1935).
  const householdZone = householdTimeZone(conn);
  const event = outboundEvent(rawEvent, { zone: timeZone, householdZone });
  const allDay = !!event.all_day;
  const gEvent = {
    summary:     event.title,
    description: event.description || undefined,
    location:    event.location    || undefined,
  };

  // Event-Farbe verlustbehaftet auf die nächste der 11 Google-colorIds mappen.
  // Ohne verfügbare Palette (colors.get fehlgeschlagen) bleibt colorId ungesetzt,
  // dann erbt das Event in Google die Kalenderfarbe.
  //
  // NULL STATT WEGLASSEN, wenn der Nutzer die Farbe GELEERT hat (#891/#899).
  // Der Unterschied zählt nur beim Update, und dort entscheidet er alles: der
  // Push ist ein `events.patch`, und ein PATCH fasst genau die Felder an, die im
  // Body STEHEN. Ein fehlendes `colorId` heißt also "nicht anfassen", nicht
  // "löschen" - Google behielte seine alte Farbe, während Yuvomi die der
  // zugewiesenen Person zeigt, und die beiden blieben dauerhaft verschieden.
  //
  // ABER NUR BEI EINEM ECHTEN LEEREN, und das ist der Unterschied zu #891: dort
  // ging das null bei jedem Termin ohne Farbe hinaus, auch bei einem, der nie
  // eine hatte. Ein Termin kommt ohne `colorId` herein (lokal NULL), jemand
  // färbt ihn später in Google, und die nächste beliebige Bearbeitung in Yuvomi
  // hätte dessen Farbe abgeräumt, ohne dass sie hier je jemand angefasst hätte.
  // `color_modified` trennt die beiden Zustände: nur wer die Farbe wirklich
  // geleert hat, leert sie auch drüben.
  //
  // Eine fehlende Palette ist wieder etwas anderes als eine fehlende Farbe: dann
  // trägt der Termin sehr wohl eine, wir können sie nur nicht auf eine colorId
  // abbilden. Dort ist "nicht anfassen" richtig, und ein Nullwert würde eine in
  // Google gesetzte Farbe löschen, obwohl niemand das wollte.
  if (event.color) {
    const colorId = nearestColorId(event.color, colorMap);
    if (colorId) gEvent.colorId = colorId;
  } else if (event.color_modified) {
    gEvent.colorId = null;
  }

  // Ein `events.patch` fasst nur die Felder an, die im Body stehen (#3409).
  // Wechselt ein Event zwischen ganztaegig und getimt, bleibt das alte Feld bei
  // Google sonst stehen - ein Eintrag mit SOWOHL start.date ALS AUCH
  // start.dateTime lehnt Google als "Invalid start time." ab. Das jeweils
  // andere Feld muss also EXPLIZIT null sein, nicht bloss fehlen; bei einem
  // neuen Event (events.insert) gibt es nichts zu loeschen, und das Nullfeld
  // schadet dort nicht.
  if (allDay) {
    const startDate = event.start_datetime.slice(0, 10);
    const endDate   = event.end_datetime ? event.end_datetime.slice(0, 10) : startDate;
    gEvent.start = { date: startDate, dateTime: null };
    gEvent.end   = { date: localAllDayEndToExclusive(endDate), dateTime: null };
  } else {
    // Yuvomi speichert getimte Events als naive Wanduhrzeit ohne Zone. Ohne
    // timeZone lehnt Google Serien ab ("recurring events: field is required"),
    // mit einer festen Zone landet das Event bei allen Nutzern außerhalb dieser
    // Zone verschoben (Issue #572: Australien = +7,5 h gegenüber Europe/Berlin).
    // Welche Zone es ist, entscheidet outboundTimeZone() - die Uhrzeit selbst
    // wird nie umgerechnet.
    const startDt = toRfc3339(event.start_datetime);
    const endDt   = toRfc3339(event.end_datetime) || startDt;
    gEvent.start = { dateTime: startDt, timeZone, date: null };
    gEvent.end   = { dateTime: endDt,   timeZone, date: null };
  }

  // Ein UNTIL aus dem alten Formular geht an einer eigenen Serie ohne Zone als
  // Datum in `normalizeRecurrenceUntil` (#1992, services/outbound-dtstart.js).
  // Ausgenommene Vorkommen gehen bei Erst-Upload und jedem Patch als EXDATE
  // mit (#3762), weil Google `recurrence` beim Patch als Ganzes ersetzt.
  if (event.recurrence_rule) {
    const rule = outboundRecurrenceRule(event);
    const recurrence = [`RRULE:${normalizeRecurrenceUntil(rruleValue(rule), allDay, timeZone, event.tzid)}`];
    const exdateLine = buildGoogleExdateLine(conn, event, rawEvent, allDay, timeZone, householdZone);
    if (exdateLine) recurrence.push(exdateLine);
    gEvent.recurrence = recurrence;
  }

  return gEvent;
}
