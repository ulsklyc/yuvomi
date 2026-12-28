// --------------------------------------------------------
// Feld-Abbildung Google <-> Yuvomi: Ganztagsgrenzen, Wiederholung, eingehende
// Felder und der Request-Body eines lokalen Termins. Ohne Netz; aus der Datenbank
// liest der Teil nur die Haushaltszone.
// Überblick und Schichtung: server/services/google-calendar.js.
// --------------------------------------------------------

import { nearestColorId } from '../../utils/ical-color.js';
import {
  configuredHouseholdTimeZone, householdTimeZone, isValidTimeZone, localToUTCPrecise,
} from '../../utils/timezone.js';
import { localDayEndUtc, utcStamp } from '../../utils/rrule-until.js';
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

/** @param {Connection} conn */
function googleBody(conn, rawEvent, colorMap, timeZone) {
  // Start und Ende mit der eigenen Wiederholungsregel in Einklang (#986), bevor
  // irgendein Feld daraus abgeleitet wird - ein importiertes DTSTART bleibt
  // unberuehrt (#756). Begruendung in services/outbound-dtstart.js.
  // Ausgerichtet wird in der Zone, die unten als `timeZone` hinausgeht: in
  // ihr rechnet Google die Vorkommen, nicht in der `tzid` der Zeile (#1935).
  const event = outboundEvent(rawEvent, { zone: timeZone, householdZone: householdTimeZone(conn) });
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
  if (event.recurrence_rule) {
    const rule = outboundRecurrenceRule(event);
    gEvent.recurrence = [`RRULE:${normalizeRecurrenceUntil(rruleValue(rule), allDay, timeZone, event.tzid)}`];
  }

  return gEvent;
}
