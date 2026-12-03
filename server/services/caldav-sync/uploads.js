// --------------------------------------------------------
// Uploads: rein lokale Termine als ICS bauen und zum Anbieter hochladen, wartende
// Uploads und Löschungen zählen und melden.
// Überblick und Schichtung: server/services/caldav-sync.js.
// --------------------------------------------------------

import { createLogger } from '../../logger.js';
import * as db from '../../db.js';
import { upsertExternalCalendar } from '../external-calendars.js';
import * as outbound from '../calendar-outbound/index.js';
import { escapeICSText } from '../../utils/ics-format.js';
import { eventDateTimeFields, rruleForDtstart } from '../../utils/ics-datetime.js';
import { vtimezoneFor } from '../../utils/vtimezone.js';
import { householdTimeZone } from '../../utils/timezone.js';
import { createUploadGate, writableColumn, acceptsNewEntries } from '../../utils/caldav-client.js';
import { rruleLine } from '../recurrence.js';
import { nearestIcalColorName } from '../../utils/ical-color.js';
import { calendarDisplayName } from '../../utils/calendar-meta.js';
import { outboundEvent, outboundRecurrenceRule } from '../outbound-dtstart.js';
import { icsSnapshot } from '../outbound-echo.js';

const log = createLogger('CalDAV');

export function buildCalDAVICS(event, householdZone = null) {
  const uid  = outbound.eventUidFor(event.id);
  const now  = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  // Die Zeiten und ihre Zone bestimmt eventDateTimeFields; bis #938 stand hier
  // ein blankes `DTSTART:20260830T100000`, das keinen Zeitpunkt bezeichnet,
  // sondern eine Uhrzeit ohne Uhr.
  // Start/Ende mit der eigenen Wiederholungsregel in Einklang (#986); ein
  // importiertes DTSTART bleibt unberuehrt (#756).
  const when = eventDateTimeFields(outboundEvent(event, { householdZone }), householdZone);
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Yuvomi//CalDAV Sync//EN',
  ];
  // RFC 5545: ein TZID-Parameter braucht sein VTIMEZONE im selben VCALENDAR,
  // und zwar bevor es benutzt wird.
  if (when.tzid) lines.push(...vtimezoneFor(when.tzid, Number(String(event.start_datetime).slice(0, 4))));
  lines.push(
    'BEGIN:VEVENT',
    `UID:${uid}`,
    `DTSTAMP:${now}`,
    `SUMMARY:${escapeICSText(event.title)}`,
    `DTSTART${when.dtstart.params}:${when.dtstart.value}`,
    `DTEND${when.dtend.params}:${when.dtend.value}`,
  );

  if (event.description)     lines.push(`DESCRIPTION:${escapeICSText(event.description)}`);
  if (event.location)        lines.push(`LOCATION:${escapeICSText(event.location)}`);
  // Eigenfarbe als CSS3-Name (RFC 7986, #897). Ein Termin ohne eigene Farbe
  // bekommt keine Zeile und erbt beim Anbieter die des Kalenders.
  const colorName = nearestIcalColorName(event.color);
  if (colorName) lines.push(`COLOR:${colorName}`);

  // Ein reines Datum als UNTIL wird neben einem getimten DTSTART zum Ende des
  // Ortstags in UTC (#1974, utils/rrule-until.js); ein UNTIL aus dem alten
  // Formular an einer eigenen Serie ohne Zone zuvor zum Datum (#1992).
  if (event.recurrence_rule) {
    lines.push(rruleLine(rruleForDtstart(outboundRecurrenceRule(event), when)));
  }

  lines.push('END:VEVENT', 'END:VCALENDAR');
  return lines.join('\r\n');
}

/**
 * Die Adressen, an die dieses Konto gezielte Anfragen stellen darf: sein Server
 * und die Kalender seiner Auswahl (`withAccountOrigin`, #1860).
 */
export function accountUrls(account) {
  return [
    account.caldav_url,
    ...db.get().prepare(
      'SELECT calendar_url FROM caldav_calendar_selection WHERE account_id = ?'
    ).all(account.id).map((r) => r.calendar_url),
  ];
}

/**
 * Ist dieser Kalender für das Konto JETZT eingeschaltet (#1884)? Gelesen bei
 * jedem Aufruf: gefragt wird unmittelbar vor einem DELETE, und zwischen zwei
 * Aufträgen liegt ein await, in dem die Auswahl sich ändern kann. Ohne
 * Rücksicht auf den Schlussstrich, wie überall, wo zwei Kalender-URLs
 * verglichen werden.
 */
export function selectionOf(accountId) {
  const enabled = db.get().prepare(
    'SELECT calendar_url FROM caldav_calendar_selection WHERE account_id = ? AND enabled = 1'
  );
  return (calendarUrl) => enabled.all(accountId).some((row) => outbound.sameCalendarUrl(row.calendar_url, calendarUrl));
}

// Konto → Zahl der wartenden Aufträge, die zuletzt gemeldet wurde. Der Zustand
// kann Monate dauern; im Standard-Log steht er einmal, wenn er sich ändert,
// nicht bei jedem Lauf.
const reportedWaiting = new Map();

/**
 * Meldet, wie viele Löschaufträge dieses Kontos auf einen abgewählten Kalender
 * warten (#1884). Vorher blieben sie ohne jede Zeile liegen.
 */
export function reportWaitingDeletions(account) {
  const waiting = outbound.deletionsWaitingForSelection('caldav', {
    accountId: account.id, isSelected: selectionOf(account.id),
  });
  const before = reportedWaiting.get(account.id) || 0;
  reportedWaiting.set(account.id, waiting);
  if (!waiting) return;
  const line = `Account ${account.id} ("${account.name}"): ${waiting} pending deletion(s) wait for a calendar that is not selected. `
    + 'Nothing is deleted there while it is switched off; they are carried out once it is selected again and dropped if it no longer exists on the server.';
  if (waiting !== before) log.info(line);
  else log.debug(line);
}

// --------------------------------------------------------
// Sync
// --------------------------------------------------------

// Beim Inbound-Sync werden Kalenderobjekte synchron geparst und in die (synchrone)
// node:sqlite-DB geschrieben. Damit ein großer Kalender den Event-Loop nicht für die
// gesamte Dauer blockiert (App friert beim Navigieren ein, #519), wird nach je
// YIELD_EVERY verarbeiteten Objekten kurz an den Event-Loop zurückgegeben.
export const YIELD_EVERY = 50;

/**
 * Lokale Termine, die auf ihren Upload in dieses Konto warten. EINE Auswahl für
 * zwei Fragesteller: der Upload nimmt seine Termine daraus, und der Abruf
 * übernimmt ein schon oben liegendes eigenes Objekt nur für einen Termin, der
 * hier steht (adoptOwnEventUpload).
 *
 * Ein Ziel ist ein PAAR aus Konto und Kalender, und es zählt nur, solange
 * dieser Kalender in der Auswahl dieses Kontos eingeschaltet ist (#1860) -
 * dieselbe Menge, die das Formular anbietet und die die Route annimmt
 * (`caldavTargetOffered`). Ein gespeichertes Ziel ausserhalb davon bleibt
 * stehen und wartet: wird der Kalender wieder eingeschaltet, geht der Termin
 * hinaus.
 */
export function localUploadsOf(accountId, id = null) {
  // Mit `id` dieselbe Frage für EINEN Termin: die Upload-Schleife liest ihn
  // frisch, wenn er an der Reihe ist (#1862) - durch dieselbe Auswahl.
  return db.get().prepare(`
    SELECT e.* FROM calendar_events e
    WHERE e.external_source = 'local' AND e.target_caldav_account_id = ?
      AND EXISTS (
        SELECT 1 FROM caldav_calendar_selection s
        WHERE s.account_id = e.target_caldav_account_id
          AND s.calendar_url = e.target_caldav_calendar_url
          AND s.enabled = 1
      )
      AND (? IS NULL OR e.id = ?)
  `).all(accountId, id, id);
}

/**
 * Wie viele lokale Termine haben diesen Kalender als Ziel und warten noch
 * auf ihren Upload (#1840)? Die Kontoeinstellungen nennen die Zahl neben
 * einem Kalender, der keine neuen Termine annimmt: ein schon gewähltes Ziel,
 * das sich als nur lesbar herausstellt, wird nicht still geleert.
 */
export function countWaitingUploads(accountId, calendarUrl) {
  return db.get().prepare(`
    SELECT COUNT(*) AS n FROM calendar_events
    WHERE external_source = 'local' AND target_caldav_account_id = ?
      AND target_caldav_calendar_url = ?
  `).get(accountId, calendarUrl).n;
}

/**
 * Die Schreibrechte aus einer Auflistung in die Auswahl übernehmen (#1840):
 * jeder Lauf liest sie mit, und ein Kalender, der inzwischen nur lesbar
 * geteilt ist (oder wieder beschreibbar), steht so in der Auswahl, die die
 * Formulare anbieten. Ein Kalender, den die Auflistung nicht nennt, bleibt,
 * wie er war.
 */
export function rememberCalendarWritability(accountId, serverCalendars) {
  const update = db.get().prepare(`
    UPDATE caldav_calendar_selection SET writable = ?
    WHERE account_id = ? AND calendar_url = ?
  `);
  for (const cal of serverCalendars || []) {
    if (!cal?.url) continue;
    update.run(writableColumn(cal), accountId, cal.url);
  }
}

/**
 * Lädt die lokalen Termine hoch, die auf ihren Upload in dieses Konto warten
 * (`localUploadsOf`). EINE Schleife für den Sync-Lauf und den Sofortversuch
 * (#2565): vorher lief sie nur im Lauf, und ein neu angelegter Termin kam erst
 * mit dem nächsten Intervall an, obwohl die Doku den Versuch beim Speichern
 * zusagt. `serverCalendars` ist die Auflistung des Kontos, aus der Ziel und
 * Schreibrechte gelesen werden.
 * @returns {Promise<number>} hochgeladene und gebuchte Termine
 */
export async function uploadWaitingEvents(client, account, serverCalendars, { stop = null } = {}) {
  const localEvents = localUploadsOf(account.id);
  if (!localEvents.length) return 0;

  // Einmal je Lauf: die Zone, an der naive Zeiten haengen (#938).
  const householdZone = householdTimeZone(db.get());

  let uploaded = 0;
  const uploadGate = createUploadGate(stop);
  const readOnlyWaiting = new Map();
  for (const listed of localEvents) {
    // Frisch lesen (#1862): die Liste stammt von vor der Schleife, und
    // jeder Upload davor war ein await. Wer inzwischen bearbeitet wurde,
    // geht mit dem Stand von jetzt hinauf; wer gelöscht wurde oder nicht
    // mehr auf den Upload in dieses Konto wartet, gar nicht.
    const [event] = localUploadsOf(account.id, listed.id);
    if (!event) continue;
    try {
      // Find target calendar
      const targetCal = serverCalendars.find(sc => sc.url === event.target_caldav_calendar_url);

      if (!targetCal) {
        log.warn(`Target calendar ${event.target_caldav_calendar_url} not found, skipping event ${event.id}.`);
        continue;
      }

      // Der Kalender hat in diesem Lauf schon abgelehnt: nicht für jeden
      // wartenden Termin dieselbe Absage abholen.
      if (uploadGate.isClosed(targetCal.url)) continue;

      // Nimmt der Kalender laut seinen Rechten keine neuen Termine an
      // (#1840), geht keine Anfrage hinaus: die Absage wäre sicher. Der
      // Termin bleibt lokal und wartet, die Kontoeinstellungen nennen ihn.
      if (!acceptsNewEntries(targetCal)) {
        readOnlyWaiting.set(targetCal.url, (readOnlyWaiting.get(targetCal.url) || 0) + 1);
        continue;
      }

      const uid     = outbound.eventUidFor(event.id);
      const icsData = buildCalDAVICS(event, householdZone);

      // Upload to CalDAV. Ein 412 auf den eigenen Namen ist der eigene
      // frühere Upload und wird übernommen (uploadNewEvent).
      const { objectUrl, adopted } = await outbound.uploadNewEvent(client, targetCal, uid, icsData, {
        source: 'caldav', eventId: event.id, accountId: account.id,
      });

      const calRefId  = upsertExternalCalendar(
        'caldav', event.target_caldav_calendar_url,
        calendarDisplayName(targetCal.displayName, event.target_caldav_calendar_url), null
      );
      // Gebucht wird gegen den Stand NACH dem await (bookEventUpload).
      const booked = outbound.bookEventUpload(event, {
        source: 'caldav', uid, objectUrl, calRefId, adopted, accountId: account.id,
        calendarUrl: event.target_caldav_calendar_url,
        snapshot: icsSnapshot(event, icsData, uid, householdZone),
      });
      if (booked !== 'mirrored') continue;

      uploaded++;
    } catch (err) {
      const calendarUrl = event.target_caldav_calendar_url;
      if (!uploadGate.refused(calendarUrl, err)) {
        log.error(`Failed to upload event ${event.id} to CalDAV:`, err.message);
      }
    }
  }
  for (const [calendarUrl, waiting] of readOnlyWaiting) {
    log.warn(`Calendar ${calendarUrl} is read-only for this account; `
      + `${waiting} event(s) stay local until it accepts new events or they get another calendar.`);
  }
  // EINE Zeile je Kalender, der in diesem Lauf abgelehnt hat.
  uploadGate.report((calendarUrl, err, waiting) => log.error(
    `Calendar ${calendarUrl} is not accepting uploads (${err.message}); `
    + `${waiting} event(s) stay local and are tried again on the next run.`
  ));
  return uploaded;
}
