/**
 * Modul: Apple Calendar Sync (CalDAV)
 * Zweck: Bidirektionaler Sync mit iCloud Calendar via CalDAV-Protokoll
 * Abhängigkeiten: tsdav (ESM - dynamisch importiert), server/db.js
 *
 * Konfiguration (.env):
 *   APPLE_CALDAV_URL              - optional, sonst https://caldav.icloud.com (apple-credentials.js)
 *   APPLE_USERNAME                - Apple-ID E-Mail
 *   APPLE_APP_SPECIFIC_PASSWORD   - App-spezifisches Passwort aus account.apple.com
 *
 * sync_config-Schlüssel:
 *   apple_last_sync - ISO-8601-Timestamp des letzten Syncs
 *   apple_last_error    - Fehlermeldung des letzten Laufs, fehlt nach einem sauberen (#820)
 *   apple_last_error_at - ISO-8601-Timestamp dieses Fehlers
 */

import { createLogger } from '../logger.js';
const log = createLogger('Apple');

import { withTx } from '../db/tx.ts';
import { appleCredentials } from './apple-credentials.js';
import { assignNewOverride, calendarDefaultAssignees, reassignDefaultOnCalendarMove } from './sync-assignment.js';
import { pruneDeletedEvents, countSourceEvents, deleteSourceEvents } from './calendar-prune.js';
import { applyIcloudRemovals, everyoneSees, followRemoval, forgetRemovalAccount, holdRemovalsFor, inheritFromSeries, keepExceptions, noteCopies, removalRefusal, rowsMissingWithoutProof } from './icloud-removal.js';
import { visibleWhere } from '../authorize/index.ts';
import { readSyncOutcome, withSyncOutcome } from './sync-outcome.js';
import { runSerializedDb } from '../utils/sync-lock.js';
import { unfoldLines, parseICS, formatICSDate, tzLocalToUTC, applyDuration, normalizeRecurrenceOverrides, providerStatusOf } from './ics-parser.js';
import { upsertExternalCalendar } from './external-calendars.js';
import * as outbound from './calendar-outbound/index.js';
import { assertUploadNotesReadable, dropUploadAttemptsOf } from './caldav-upload-attempts.js';
import { processPendingDeletions, processPendingUpdates, flushAccount } from './caldav-outbound.js';
import { rruleLine } from './recurrence.js';
import { eventDateTimeFields, rruleForDtstart } from '../utils/ics-datetime.js';
import { vtimezoneFor } from '../utils/vtimezone.js';
import { householdTimeZone } from '../utils/timezone.js';
import { createCalDAVClient, createUploadGate, supportsComponent, acceptsNewEntries } from '../utils/caldav-client.js';
import { nearestIcalColorName } from '../utils/ical-color.js';
import { normalizeCalColor, calendarDisplayName } from '../utils/calendar-meta.js';
import { authoredAfterInbound, outboundEvent, outboundRecurrenceRule } from './outbound-dtstart.js';
import { icsReading, icsSnapshot, isEcho } from './outbound-echo.js';
import { followInboundStartChange } from './calendar-occurrence-overrides.js';
import { startReread, storeImportedExceptions } from './imported-occurrence-key.js';
import { uploadExdateLines } from './ics-occurrence-slot.js';
import { syncAllEventRuleReminders } from './event-rule-reminders.js';

/** @typedef {ReturnType<typeof import('../db.js').get>} Connection */

const APPLE_COLOR = '#FC3C44';

/**
 * Lokale Termine, die auf ihren Upload warten. Mit `id` dieselbe Frage für EINEN
 * Termin: die Upload-Schleife liest ihn frisch, wenn er an der Reihe ist
 * (#1862), und zwar durch dieselbe Auswahl, aus der die Liste stammt.
 *
 * Nur Termine, die alle im Haushalt sehen: diese Verbindung nennt am Termin
 * kein Ziel, und wer den iCloud-Kalender liest, bestimmt nicht die App.
 * Dieselbe Grenze wie beim Export-Link eines Kalenders (ics-export.js). Sie
 * steht hier, damit sie auch für das frische Lesen vor dem Upload, das Buchen
 * danach und die Übernahme eines früheren Uploads gilt.
 */
function collectLocalOutboundEvents(database, id = null) {
  return database.prepare(`
    SELECT e.* FROM calendar_events e
    WHERE e.external_source = 'local' AND e.external_calendar_id IS NULL
      AND (e.local_calendar_id IS NULL OR EXISTS (
        SELECT 1 FROM local_calendars lc
        WHERE lc.id = e.local_calendar_id AND lc.is_default = 1
      ))
      AND e.recurrence_parent_id IS NULL
      AND NOT EXISTS (
        SELECT 1 FROM calendar_events child
        WHERE child.recurrence_parent_id = e.id
      )
      AND ${visibleWhere('events', 'e', 'NULL')}
      AND (? IS NULL OR e.id = ?)
  `).all(id, id);
}

/**
 * Will diese lokale Zeile weiter hinauf? Dieselbe Auswahl wie die Upload-Liste.
 * @param {Connection} conn
 */
function stillWaitsForUpload(conn, row) {
  return collectLocalOutboundEvents(conn, row.id).length > 0;
}

/**
 * Der Kalender, in den lokale Termine hinaufgehen (#1840): der erste der
 * Auflistung, der Termine führt (`VEVENT`) und neue annimmt. Ohne Angabe der
 * Rechte zählt ein Kalender als beschreibbar, wie vorher. null: keiner.
 */
function icloudUploadTarget(calendars) {
  return (calendars || []).find((cal) => supportsComponent(cal, 'VEVENT') && acceptsNewEntries(cal)) ?? null;
}

// --------------------------------------------------------
// sync_config Helfer
// --------------------------------------------------------

/** @param {Connection} conn */
function cfgGet(conn, key) {
  const row = conn.prepare('SELECT value FROM sync_config WHERE key = ?').get(key);
  return row ? row.value : null;
}

/** @param {Connection} conn */
function cfgSet(conn, key, value) {
  conn.prepare(`
    INSERT INTO sync_config (key, value)
    VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value,
                                   updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
  `).run(key, value);
}

/** @param {Connection} conn */
function cfgDel(conn, key) {
  conn.prepare('DELETE FROM sync_config WHERE key = ?').run(key);
}

// --------------------------------------------------------
// Credentials: gelesen in apple-credentials.js, sync_config hat Vorrang vor .env
// --------------------------------------------------------

/**
 * Lädt diese Verbindung lokale Termine zu iCloud hoch? Genau dann, wenn sie
 * Zugangsdaten hat: der Scheduler startet den Lauf nur dann (getStatus), und
 * runSync() steigt ohne sie vor dem Upload aus. Die Kalenderverwaltung fragt
 * dasselbe, bevor ein Kalender gelöscht wird - seine Termine fallen in den
 * Standardkalender, und der geht hinauf (collectLocalOutboundEvents). Eine
 * zweite, ähnliche Prüfung an anderer Stelle sagte irgendwann etwas anderes.
 * @param {Connection} conn
 */
function uploadsLocalEvents(conn) {
  return appleCredentials(conn) !== null;
}

/** @param {Connection} conn */
function saveCredentials(conn, url, username, password) {
  // Warnung wenn DB-Verschluesselung nicht aktiv - Credentials liegen dann im Klartext
  if (!process.env.DB_ENCRYPTION_KEY) {
    log.warn('WARNING: DB_ENCRYPTION_KEY is not set - CalDAV credentials will be stored unencrypted.');
  }
  cfgSet(conn, 'apple_caldav_url',  url);
  cfgSet(conn, 'apple_username',    username);
  cfgSet(conn, 'apple_app_password', password);
}

/**
 * @param {Connection} conn
 * @param {object} [opts]
 * @param {boolean} [opts.deleteEvents] Gespiegelte Termine mitnehmen (#820).
 * @returns {{ removed: number }}
 */
function clearCredentials(conn, { deleteEvents = false } = {}) {
  // In einer Transaktion, damit nicht die Termine fallen und die Verbindung
  // stehen bleibt (oder umgekehrt).
  return withTx(conn, () => {
    const removed = deleteEvents ? clearMirroredEvents(conn) : 0;
    ['apple_caldav_url', 'apple_username', 'apple_app_password', 'apple_last_sync',
     // Der Fehlerstand gehoert zur Verbindung (#820).
     'apple_last_error', 'apple_last_error_at'].forEach((key) => cfgDel(conn, key));
    // Was iCloud verlassen soll, wartet auf dasselbe Konto (icloud-removal.js).
    forgetRemovalAccount(conn);
    // Die Notizen nie gebuchter Uploads gehören zur Verbindung (#1882): ohne
    // sie gibt es keinen Weg mehr zu den Objekten, von denen sie handeln.
    // Läuft sie über die APPLE_*-Umgebungsvariablen weiter (`appleCredentials`),
    // ist nichts getrennt, und die Notizen bleiben der einzige Beleg.
    if (!appleCredentials(conn)) dropUploadAttemptsOf(conn, { source: 'apple' });
    log.info('Disconnected.' + (removed ? ` ${removed} mirrored event(s) removed.` : ''));
    return { removed };
  });
}

/**
 * Entfernt die lokal gespiegelten Apple-Termine (#820). Ohne Wirkung nach außen:
 * der iCloud-Kalender bleibt unberührt, geräumt wird nur die Kopie.
 * @param {Connection} conn
 * @returns {number} Anzahl gelöschter Termine
 */
function clearMirroredEvents(conn) {
  return deleteSourceEvents(conn, 'apple');
}

/**
 * Warum dieser Termin nicht aus iCloud genommen werden kann, sonst null.
 * @param {Connection} conn
 * @param {any} event
 */
function icloudRemovalRefusal(conn, event) {
  return removalRefusal(conn, event, { connected: uploadsLocalEvents(conn) });
}

// --------------------------------------------------------
// Verbindungsstatus
// --------------------------------------------------------

/** @param {Connection} conn */
function getStatus(conn) {
  const configured = uploadsLocalEvents(conn);
  const connected  = !!(cfgGet(conn, 'apple_caldav_url')); // via UI gespeichert
  const lastSync   = cfgGet(conn, 'apple_last_sync');
  // Reist mit dem Status, damit die Rückfrage vor dem Löschen die Zahl sofort
  // nennen kann - und damit die Einstellungen den Rückstand auch dann noch
  // zeigen, wenn längst getrennt wurde (#820).
  const mirroredEvents = countSourceEvents(conn, 'apple');
  // Ein still gescheiterter Lauf sah bisher aus wie ein Kalender, der einfach
  // aufhoert zu aktualisieren - der Fehler stand nur im Serverlog (#820).
  return { configured, connected, lastSync, mirroredEvents, ...readSyncOutcome(conn, 'apple') };
}

/**
 * Verbindungstest: CalDAV-Client erstellen und Kalender abrufen.
 * Wirft einen Fehler wenn die Credentials ungültig sind.
 * @param {Connection} conn
 */
async function testConnection(conn) {
  const creds = appleCredentials(conn);
  if (!creds) throw new Error('[Apple] No credentials configured.');

  const client = await createClient(creds);

  const calendars = await client.fetchCalendars();
  if (!calendars.length) {
    const empty = new Error('[Apple] Connected, but no calendars found.');
    empty.code = 'apple_no_calendars';
    throw empty;
  }
  return { ok: true, calendarCount: calendars.length };
}

// --------------------------------------------------------
// Minimaler ICS-Builder
// --------------------------------------------------------

/**
 * Erstellt einen minimalen ICS-String für ein lokales Event.
 * @param {Connection} conn
 * @param {{ id, title, description, start_datetime, end_datetime, all_day, location, recurrence_rule }} event
 * @returns {string}
 */
function buildICS(conn, event, householdZone = null) {
  // Gebaut wird nur für einen Termin, der noch NICHT oben liegt; seine UID
  // trägt die Kennung dieser Installation (own-uid.js). Bereits gespiegelte
  // Termine behalten `oikos-…@oikos.local` auf dem Server und in
  // external_calendar_id - umbenannt wird nichts, das gäbe Duplikate.
  const uid   = outbound.eventUidFor(conn, event.id);
  const now   = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  // Zeiten samt Zone zentral (#938). Vorher schnitt dieser Pfad die Trennzeichen
  // aus dem gespeicherten Wert und schickte die Ziffern ohne Zonenangabe los -
  // 10 Uhr auf wessen Uhr auch immer.
  // Start/Ende mit der eigenen Wiederholungsregel in Einklang (#986); ein
  // importiertes DTSTART bleibt unberuehrt (#756).
  const when = eventDateTimeFields(outboundEvent(event, { householdZone }), householdZone);
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Yuvomi//Familienplaner//DE',
  ];
  // Ein TZID ohne sein VTIMEZONE ist laut RFC 5545 ungueltig.
  if (when.tzid) lines.push(...vtimezoneFor(when.tzid, Number(String(event.start_datetime).slice(0, 4))));
  lines.push(
    'BEGIN:VEVENT',
    `UID:${uid}`,
    `DTSTAMP:${now}`,
    `SUMMARY:${escapeICS(event.title)}`,
    `DTSTART${when.dtstart.params}:${when.dtstart.value}`,
    `DTEND${when.dtend.params}:${when.dtend.value}`,
  );

  if (event.description) lines.push(`DESCRIPTION:${escapeICS(event.description)}`);
  if (event.location)    lines.push(`LOCATION:${escapeICS(event.location)}`);
  // Eigenfarbe als CSS3-Name (RFC 7986, #897). Ein Termin ohne eigene Farbe
  // bekommt keine Zeile und erbt beim Anbieter die des Kalenders.
  const colorName = nearestIcalColorName(event.color);
  if (colorName) lines.push(`COLOR:${colorName}`);

  // Beide Schreibweisen kommen vor: eingelesene Serien tragen die volle
  // ICS-Zeile, lokal angelegte nur den Regelkörper (#756). Roh übernommen ergab
  // letzteres eine Zeile ohne Property-Namen - ein VEVENT, das kein Server als
  // Serie liest. patchICSEvent normalisiert an seiner Stelle genauso.
  // Ein reines Datum als UNTIL wird neben einem getimten DTSTART zum Ende des
  // Ortstags in UTC (#1974, utils/rrule-until.js); ein UNTIL aus dem alten
  // Formular an einer eigenen Serie ohne Zone zuvor zum Datum (#1992).
  if (event.recurrence_rule) {
    lines.push(rruleLine(rruleForDtstart(outboundRecurrenceRule(event), when)));
    // Ausgenommene Tage gehen mit: ohne sie stuende ein hier geloeschtes
    // Vorkommen beim Anbieter wieder im Kalender.
    lines.push(...uploadExdateLines(conn, event, householdZone));
  }

  lines.push('END:VEVENT', 'END:VCALENDAR');
  return lines.join('\r\n');
}

function escapeICS(str) {
  return String(str).replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\n/g, '\\n');
}

function unescapeICS(str) {
  if (!str) return str;
  return str
    .replace(/\\[Nn]/g, '\n')
    .replace(/\\,/g,  ',')
    .replace(/\\;/g,  ';')
    .replace(/\\\\/g, '\\');
}

// --------------------------------------------------------
// Sync
// --------------------------------------------------------

/**
 * Bidirektionaler CalDAV-Sync mit iCloud.
 * Inbound:  iCloud → lokale DB (Upsert via external_calendar_id = UID)
 * Outbound: lokale Termine (external_source='local', external_calendar_id IS NULL) → iCloud
 */
/**
 * tsdav ist eine optionale Abhängigkeit - `createCalDAVClient` importiert sie
 * dynamisch (graceful degradation) und legt zugleich den `urlFilter` für
 * Kalenderobjekte an, ohne den tsdav Objekte ohne `.ics`-Namen still
 * verschluckt (#883).
 */
async function createClient(creds) {
  return createCalDAVClient({ caldav_url: creds.url, username: creds.username, password: creds.password });
}

/**
 * Sofortversuch direkt nach einer lokalen Änderung oder Löschung (#593), damit ein
 * Termin nicht erst beim nächsten Sync-Intervall in iCloud nachzieht. Holt nur die
 * betroffenen Objekte statt ganzer Kalender; was ohne vollen Abruf nicht geht,
 * bleibt vorgemerkt und läuft im nächsten Sync mit.
 * @returns {Promise<{deleted:number,updated:number}>}
 */
async function flushOutbound(opts = {}) {
  return runSerializedDb('apple', 'flush', (conn) => runFlushOutbound(conn, opts));
}

/** @param {Connection} conn */
async function runFlushOutbound(conn, { makeClient } = {}) {
  const idle = { deleted: 0, updated: 0 };
  const skip = staysHere(conn);
  const deletions = outbound.pendingDeletions(conn, 'apple').filter((r) => r.object_url && !skip(r));
  const removals = [...outbound.icloudRemovals(conn).values()].filter((removal) => !removal.givenUp);
  const updates   = outbound.pendingUpdates(conn, 'apple').filter((e) => e.external_object_url);
  // Neu angelegte Termine (#2565): gefragt nur mit Zugangsdaten, genau wie
  // der Lauf (uploadsLocalEvents).
  const creds = appleCredentials(conn);
  const waitingUploads = !!creds && collectLocalOutboundEvents(conn).length > 0;
  if (!deletions.length && !removals.length && !updates.length && !waitingUploads) return idle;
  if (!creds) return idle;

  const calendarForRef = conn.prepare(
    `SELECT external_id FROM external_calendars WHERE id = ? AND source = 'apple'`
  );
  const withCalendar = updates
    .map((e) => ({ ...e, __calendarUrl: e.calendar_ref_id ? calendarForRef.get(e.calendar_ref_id)?.external_id : null }))
    .filter((e) => e.__calendarUrl);

  try {
    const client = await (makeClient || createClient)(creds);
    holdRemovalsFor(conn, creds);
    // Apple kennt keinen wählbaren Zielkalender, also nie einen Umzug.
    // EIN Stoppsignal für alle Phasen (#2565): nach einer kontoweiten Absage
    // geht auch kein Upload und keine Auflistung mehr hinaus.
    const stop = outbound.createRefusalStop();
    if (removals.length) await applyIcloudRemovals(conn, client, { stop, apply: (event, obj) => applyState(conn, event, obj) });
    const res = deletions.length || updates.length
      ? await flushAccount(conn, client, 'apple', { deletions, updates: withCalendar, needsCalendars: false, stop, skip: /** @type {any} */ (skip) })
      : idle;
    if (waitingUploads && !stop.blocks()) {
      // Das Ziel steht erst mit der Auflistung fest (icloudUploadTarget). Eine
      // leere Auflistung sagt nichts; die Termine warten auf den Lauf.
      const calendars = await client.fetchCalendars();
      const defaultCal = calendars?.length ? icloudUploadTarget(calendars) : null;
      if (defaultCal) await uploadLocalEvents(conn, client, defaultCal, { stop });
    }
    return res;
  } catch (err) {
    log.warn(`Immediate outbound attempt failed: ${err.message}`);
    return idle;
  }
}

/**
 * Lädt die lokalen Termine hoch, die auf ihren Upload zu iCloud warten
 * (`collectLocalOutboundEvents`), in `defaultCal`. EINE Schleife für den
 * Sync-Lauf und den Sofortversuch (#2565): vorher lief sie nur im Lauf, und
 * ein neu angelegter Termin kam erst mit dem nächsten Intervall an.
 * @param {Connection} conn
 * @returns {Promise<object[]>} die Kandidaten, die die Schleife vorfand
 */
async function uploadLocalEvents(conn, client, defaultCal, { stop = null, stillWantsUpload = (/** @type {object} */ row) => stillWaitsForUpload(conn, row) } = {}) {
  const localEvents = collectLocalOutboundEvents(conn);
  if (!defaultCal && localEvents.length) {
    log.warn(`No calendar in this iCloud account accepts new events; `
      + `${localEvents.length} local event(s) stay local.`);
  }

  // Einmal je Lauf: die Zone, an der naive Zeiten haengen (#938).
  const householdZone = householdTimeZone(conn);

  // Lehnt der Kalender ab (nur lesbar, Konto voll), träfe jeder weitere Termin
  // dieses Laufs dieselbe Absage: nach der ersten ist Schluss, und es gibt EINE
  // Zeile mit der Anzahl statt einer je Termin.
  const uploadGate = createUploadGate(stop);
  for (const listed of localEvents) {
    if (!defaultCal || uploadGate.isClosed(defaultCal.url)) continue;
    // Frisch lesen (#1862): die Liste stammt von vor der Schleife, und jeder
    // Upload davor war ein await. Wer inzwischen bearbeitet wurde, geht mit
    // dem Stand von jetzt hinauf; wer gelöscht wurde oder nicht mehr wartet,
    // gar nicht.
    const [event] = collectLocalOutboundEvents(conn, listed.id);
    if (!event) continue;
    try {
      const icsData = buildICS(conn, event, householdZone);
      const uid     = outbound.eventUidFor(conn, event.id);

      // Ein 412 auf den eigenen Namen ist der eigene frühere Upload und wird
      // übernommen (uploadNewEvent).
      const { objectUrl, adopted } = await outbound.uploadNewEvent(conn, client, defaultCal, uid, icsData, {
        source: 'apple', eventId: event.id,
      });

      const calRefId  = upsertExternalCalendar(
        conn, 'apple', defaultCal.url, calendarDisplayName(defaultCal.displayName, 'Apple Calendar'),
        normalizeCalColor(defaultCal.calendarColor) || APPLE_COLOR
      );
      // Gebucht wird gegen den Stand NACH dem await (bookEventUpload) - und
      // nur, wenn die Auswahl oben den Termin dann noch nennt (#1926): wer
      // während des Uploads in einen anderen lokalen Kalender verschoben
      // wurde, bleibt lokal, und sein Objekt wird wieder entfernt.
      outbound.bookEventUpload(conn, event, {
        source: 'apple', uid, objectUrl, calRefId, adopted, calendarUrl: defaultCal.url,
        wantsUploadHere: stillWantsUpload, snapshot: icsSnapshot(event, icsData, uid, householdZone),
      });
    } catch (err) {
      if (!uploadGate.refused(defaultCal.url, err)) {
        log.error(`Outbound error for event ${event.id}:`, err.message);
      }
    }
  }
  uploadGate.report((calendarUrl, err, waiting) => log.error(
    `Calendar ${calendarUrl} is not accepting uploads (${err.message}); `
    + `${waiting} event(s) stay local and are tried again on the next run.`
  ));
  return localEvents;
}

/**
 * Ein Lauf, dessen Ausgang den Lauf überlebt (#820). Um runSync() statt in ihm,
 * damit auch der frühe Ausstieg bei fehlenden Zugangsdaten erfasst wird.
 */
async function sync({ makeClient } = {}) {
  return runSerializedDb('apple', 'sync',
    (conn) => withSyncOutcome(conn, 'apple', () => runSync(conn, { makeClient })));
}

/** Wem importierte Termine gehören: dem ersten Konto. @param {Connection} conn */
function importOwner(conn) {
  return /** @type {any} */ (conn.prepare('SELECT id FROM users ORDER BY id ASC LIMIT 1').get())?.id ?? null;
}

/**
 * Was in iCloud noch zu löschen ist, für den Abruf: in Yuvomi Gelöschtes wird
 * übergangen, Termine, die nur iCloud verlassen, nicht.
 * @param {Connection} conn
 */
function waitingForIcloud(conn) {
  const removals = outbound.icloudRemovals(conn);
  const pendingDeletionUids = outbound.pendingDeletionUids(conn, 'apple');
  for (const uid of removals.keys()) pendingDeletionUids.delete(uid);
  return { removals, pendingDeletionUids };
}

/**
 * Gehört dieser Löschauftrag zu einem Termin, der in Yuvomi bleibt? Je Auftrag
 * frisch gefragt: dazwischen kann jemand den Termin löschen.
 * @param {Connection} conn
 */
function staysHere(conn) {
  return (/** @type {any} */ row) => outbound.icloudRemovals(conn, row.event_external_id).get(row.event_external_id)?.id === row.id;
}

/**
 * Den Stand eines einzelnen Objekts übernehmen, das zu dieser Zeile gehört.
 * @param {Connection} conn
 * @param {any} event
 * @param {any} obj
 */
function applyState(conn, event, obj) {
  const url = outbound.calendarExternalId(conn, event);
  if (!url) return false;
  const seen = new Set();
  return importObject(conn, obj, {
    cal: { url }, calRefId: event.calendar_ref_id, calDefaultAssignees: calendarDefaultAssignees(conn, event.calendar_ref_id),
    createdBy: importOwner(conn), ...waitingForIcloud(conn), accountUids: seen,
  }) && seen.has(event.external_calendar_id);
}

/**
 * Übernimmt EIN Kalenderobjekt aus iCloud in seine Zeilen (Upsert über die
 * UID). Synchron: der Lauf ruft es je Objekt, und wer einen Termin aus iCloud
 * nimmt, holt damit vorher den Stand, den er gleich löscht.
 * @param {Connection} conn
 * @param {any} obj { url, etag, data }
 * @param {object} place
 * @param {{ url: string }} place.cal
 * @param {number} place.calRefId
 * @param {number[]} place.calDefaultAssignees
 * @param {number} place.createdBy
 * @param {string | null} [place.defaultCalUrl] der Kalender, in den Uploads gehen
 * @param {Set<string>} place.pendingDeletionUids in Yuvomi gelöscht, noch nicht dort
 * @param {Map<string, any>} place.removals Termine, die iCloud verlassen: die
 *   Zeile ist noch da und bekommt den Stand (leaving.js)
 * @param {Set<string>} [place.calendarUids]
 * @param {Set<string>} [place.accountUids]
 * @param {Map<string, any>} [place.objectIndex]
 * @param {Map<string, Set<string>>} [place.addresses] unter welchen Adressen eine UID liegt
 * @returns {boolean} false, wenn ein Termin des Objekts nicht übernommen wurde
 */
function importObject(conn, obj, {
  cal, calRefId, calDefaultAssignees, createdBy, defaultCalUrl = null, pendingDeletionUids, removals,
  calendarUids, accountUids, objectIndex, addresses,
}) {
  let applied = true;
  // RECURRENCE-ID-Overrides zusammenführen, sonst überschreibt ein geändertes
  // Einzel-Vorkommen die Serie derselben UID (#549). Was der Parser verwirft,
  // wird benannt statt still übergangen (#883).
  const parsed = normalizeRecurrenceOverrides(parseICS(obj.data || '', {
    onSkip: ({ uid, reason }) =>
      log.warn(`Skipped VEVENT (${reason}) uid=${uid ?? '(none)'} at ${obj.url ?? '(unknown URL)'}`),
  }));
  for (const ev of /** @type {any[]} */ (parsed)) {
    // Vor dem catch (#3181): eine unlesbare Notiz beendet den Lauf.
    const unbooked = outbound.isUnbookedOwnUpload(conn, { source: 'apple', uid: ev.uid, calendarUrl: cal.url });
    try {
      // Für den Leer-Guard des Prune zählt jedes gelieferte Objekt; als
      // "iCloud führt diesen Termin noch" (`accountUids`) zählt die UID
      // erst hinter dem Rest-Zweig darunter (#1905).
      calendarUids?.add(ev.uid);
      // Der eigene Upload, dessen Antwort verloren ging: übernommen wird
      // nur ein Termin, den der Upload unten in GENAU diesen Kalender
      // schicken würde (`defaultCal`) - die UID kommt vom Server und weist
      // nichts aus.
      const adoptOwn = () => !!obj.url && outbound.adoptOwnEventUpload(conn, {
        source: 'apple', uid: ev.uid, objectUrl: obj.url, calRefId, calendarUrl: cal.url,
        isWaitingHere: (eventId) => cal.url === defaultCalUrl
          && collectLocalOutboundEvents(conn).some((e) => e.id === eventId),
      });

      // Für dieses Objekt steht die Notiz eines nie gebuchten Uploads
      // (#1882, wie im CalDAV-Sync): übernehmen, wenn sein Termin hier
      // wartet, sonst weder importieren noch zuordnen. VOR dem Index
      // darunter: der führt ein Objekt je UID, und der Rest im früheren
      // ersten Kalender verdrängte sonst das Objekt, das die Zeile
      // inzwischen woanders spiegelt - ihre nächste Bearbeitung ginge mit
      // dem ETag des Rests hinaus.
      // Und VOR `accountUids` (#1905): ein übersprungener Rest gehört zu
      // keiner Zeile und zählt nicht als gesehen. Sonst hielte er die
      // Zeile fest, die inzwischen woanders Spiegel derselben UID ist und
      // dort auf dem Server gelöscht wurde - so lange, wie er liegt.
      if (unbooked && !adoptOwn()) { applied = false; continue; }
      accountUids?.add(ev.uid);
      if (obj.url && addresses) addresses.set(ev.uid, (addresses.get(ev.uid) ?? new Set()).add(obj.url));

      // Objekt merken: ausgehende Löschungen brauchen die URL, Änderungen
      // zusätzlich den Originalinhalt zum Patchen (#593).
      if (obj.url) {
        objectIndex?.set(ev.uid, {
          url: obj.url, etag: obj.etag, data: obj.data, calendarUrl: cal.url,
        });
      }
      // NUR die Eigenfarbe des Termins (RFC 7986 COLOR); die Kalenderfarbe
      // ist geerbt und gehoert nicht in die Eigenfarb-Spalte (#891), sonst
      // verdraengt sie dauerhaft die Farbe der zugewiesenen Person. Der
      // Lesepfad holt sie als cal_color ueber calendar_ref_id.
      const evColor = ev.color ?? null;

      // Vom Nutzer gelöscht und noch nicht auf dem Server: nicht wieder
      // anlegen, sonst kehrt der Termin bei jedem Sync zurück (#593).
      // Mit der Serie gehen ihre geänderten Vorkommen aus demselben Objekt.
      const { uid, seriesUid } = /** @type {{ uid: string, seriesUid?: string }} */ (ev);
      if (pendingDeletionUids.has(uid) || (seriesUid && pendingDeletionUids.has(seriesUid))) continue;

      const leaving = removals.get(ev.uid);
      if (leaving && !followRemoval(conn, leaving, { calRefId, calendarUrl: cal.url, objectUrl: obj.url })) {
        applied = false;
        continue;
      }

      const selExisting = conn.prepare(
        `SELECT id, outbound_dirty, calendar_ref_id, start_datetime, end_datetime, all_day, recurrence_rule, tzid,
                series_authored, outbound_snapshot
         FROM calendar_events WHERE external_calendar_id = ? AND external_source = 'apple'`
      );
      let existing = selExisting.get(ev.uid);

      // Der eigene Upload, dessen Antwort verloren ging: in die noch lokale
      // Zeile übernehmen statt eine zweite anzulegen (wie im CalDAV-Sync).
      if (!existing && adoptOwn()) {
        existing = selExisting.get(ev.uid);
      }

      // Eine lokale Bearbeitung, die noch auf ihren Push wartet, darf der
      // Inbound nicht mit dem alten Serverstand überschreiben (#593).
      if (existing?.outbound_dirty) {
        if (leaving) keepExceptions(conn, existing.id, ev);
        continue;
      }

      let eventId;
      if (existing) {
        // color nur überschreiben, solange der Nutzer nicht lokal umgefärbt
        // hat (color_modified = 0); Titel/Zeit bleiben remote-geführt.
        //
        // Nicht `user_modified` (#899): das wird bei jeder Bearbeitung
        // gesetzt, eine Titeländerung hätte die Farbspalte also dauerhaft
        // eingefroren und eine Umfärbung auf dem Server nie mehr erreicht.
        //
        // Beim Echo des eigenen Pushs (#1956, services/outbound-echo.js)
        // bleiben Start, Ende, ganztaegig, Regel und Zone wie eingegeben,
        // die Marke bleibt, die Erinnerungen wandern nicht.
        const echo = isEcho(existing, icsReading(ev));
        const when = echo
          ? {
            dtstart: existing.start_datetime, dtend: existing.end_datetime, allDay: !!existing.all_day,
            rrule: existing.recurrence_rule, tzid: existing.tzid,
          }
          : ev;
        conn.prepare(`
          UPDATE calendar_events
          SET title = ?, description = ?, start_datetime = ?, end_datetime = ?,
              all_day = ?, location = ?, recurrence_rule = ?, tzid = ?,
              color = CASE WHEN color_modified = 0 THEN ? ELSE color END,
              calendar_ref_id = ?,
              external_object_url = COALESCE(?, external_object_url),
              series_authored = ?,
              provider_status = ?
          WHERE id = ?
        `).run(
          ev.summary, ev.description, when.dtstart, when.dtend,
          when.allDay ? 1 : 0, ev.location, when.rrule, when.tzid ?? null, evColor, calRefId,
          obj.url ?? null,
          // Die Marke (#1935) faellt, wenn hier ein anderer Start oder eine
          // andere Regel in die Zeile kommt, als dort stand - wie im CalDAV-Sync.
          echo
            ? existing.series_authored
            : authoredAfterInbound(existing, { start_datetime: ev.dtstart, recurrence_rule: ev.rrule }),
          // Die Absage des Anbieters (#2499), bei jedem Abruf, auch zurueck
          // auf CONFIRMED oder NULL, damit eine Wiederzusage wirkt.
          providerStatusOf(ev),
          existing.id
        );
        eventId = existing.id;
        // In iCloud verschoben (#1377): die Erinnerungen ziehen mit.
        followInboundStartChange(conn, eventId, existing.start_datetime, when.dtstart);
        // Von einem Kalender in einen anderen verschoben (#1270): die
        // unangetastete Standard-Zuweisung zieht mit um.
        // Nicht bei einem Termin nur für Zugewiesene oder einem privaten:
        // dort entscheidet die Zuweisung, wer ihn sieht.
        if (everyoneSees(conn, eventId)) {
          reassignDefaultOnCalendarMove(conn, eventId, {
            fromCalRefId: existing.calendar_ref_id,
            toCalRefId: calRefId,
            toDefaultUserIds: calDefaultAssignees,
          });
        }
      } else {
        // Ganz oder gar nicht: ohne den letzten Schritt sähen es alle.
        eventId = withTx(conn, () => {
          const inserted = conn.prepare(`
            INSERT INTO calendar_events
              (title, description, start_datetime, end_datetime, all_day,
               location, color, external_calendar_id, external_source, recurrence_rule, tzid, calendar_ref_id, created_by,
               external_object_url, provider_status)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'apple', ?, ?, ?, ?, ?, ?)
          `).run(
            ev.summary, ev.description, ev.dtstart, ev.dtend,
            ev.allDay ? 1 : 0, ev.location, evColor, ev.uid, ev.rrule, ev.tzid ?? null, calRefId, createdBy,
            obj.url ?? null, providerStatusOf(ev)
          );
          const id = Number(inserted.lastInsertRowid);
          // Standard-Zuweisung dieses Kalenders (#459) auf den neuen Termin;
          // eine Ausnahme einer Serie erbt deren Zuweisung (#2202).
          const seriesId = ev.seriesUid
            ? conn.prepare(`
                SELECT id FROM calendar_events
                WHERE external_calendar_id = ? AND external_source = 'apple' ORDER BY id LIMIT 1
              `).get(ev.seriesUid)?.id ?? null
            : null;
          // Sehen die Serie nicht alle, erbt sie auch deren Sichtbarkeit (und
          // keine Standard-Personen): sonst zeigte ein am iPhone geändertes
          // Vorkommen allen, was in Yuvomi privat ist.
          const hidden = seriesId != null && !everyoneSees(conn, seriesId);
          assignNewOverride(conn, id, seriesId, hidden ? [] : calDefaultAssignees);
          if (hidden) inheritFromSeries(conn, id, seriesId);
          return id;
        });
      }

      // EXDATE + ersetzte Override-Termine als Instanz-Ausnahmen ablegen,
      // damit die Expansion diese Vorkommen überspringt (#489/#549). Additiv.
      // Schluessel in Format A, die alte Zeile desselben Rohwerts heilt
      // (#2000, #2034 Schritt 5).
      if (ev.rrule && Array.isArray(ev.exdates) && ev.exdates.length) {
        storeImportedExceptions(conn, eventId, ev, { startReread: startReread(existing, ev) });
      }
    } catch (err) {
      applied = false;
      log.error(`Upsert error for UID ${ev.uid}:`, err.message);
    }
  }
  return applied;
}

// `makeClient` wie in runFlushOutbound(): nur Tests setzen es. Ohne einen
// einsetzbaren Client gibt es keinen Weg, den Inbound als Programm zu fahren -
// tsdav spricht dann HTTP mit iCloud.
/** @param {Connection} conn */
async function runSync(conn, { makeClient } = {}) {
  const creds = uploadsLocalEvents(conn) ? appleCredentials(conn) : null;
  if (!creds) {
    // `code`: the route answers this own case with its sentence (Phase 0 H).
    throw Object.assign(new Error('[Apple] No credentials configured (neither in DB nor in .env).'), { code: 'apple_not_configured' });
  }

  const client = await (makeClient || createClient)(creds);
  holdRemovalsFor(conn, creds);

  const calendars = await client.fetchCalendars();
  if (!calendars.length) {
    log.warn('No calendars found.');
    return;
  }

  // created_by: ersten existierenden User verwenden (nicht hardcoded ID 1)
  const createdBy = importOwner(conn);
  if (!createdBy) {
    log.warn('No user in database - sync skipped.');
    return;
  }

  // Alle Kalender synchen (inklusive Geburtstags-Kalender)
  const syncCalendars = calendars;
  // Hinauf geht es in den ersten Kalender der Auflistung, der Termine führt
  // und neue annimmt (#1840) - nicht blind in den ersten: ein nur lesbar
  // geteilter oder eine Erinnerungsliste wiese jeden Upload ab. Sagt der
  // Server nichts zu den Rechten, zählt der Kalender als beschreibbar.
  const defaultCal = icloudUploadTarget(syncCalendars);
  // Will diese lokale Zeile weiter hinauf (#1882)? Gefragt wird NICHT, in
  // welchen Kalender: hinauf geht es in den ersten beschreibbaren der
  // Auflistung, und die sagt keine Reihenfolge zu. Steht beim nächsten Lauf ein anderer vorn, ist
  // das Objekt im früheren ersten erst dann ein Rest, wenn der Termin woanders
  // angekommen ist - vorher wäre sein Löschen der einzige Stand auf dem Server.
  const stillWantsUpload = (/** @type {object} */ row) => stillWaitsForUpload(conn, row);

  let totalObjects = 0;

  // Für die Löschphase (#508): pro erfolgreich abgerufenem Kalender die gesehenen
  // UIDs. Kalender, deren Fetch fehlschlägt, landen hier nicht und werden nie geprunt.
  const fetchedCalendars = [];
  const accountUids = new Set();
  // UID → das Kalenderobjekt, in dem sie steht (#593). Ausgehende Löschungen
  // brauchen dessen URL, Änderungen zusätzlich seinen Originalinhalt.
  const objectIndex     = new Map();
  const addresses       = new Map();
  const calendarsByUrl  = new Map();
  const ownCalendarUrls = new Set();
  // Objekte, deren Stand nicht (ganz) übernommen wurde.
  const unread = new Set();

  // Vor dem ersten Import (#3181).
  assertUploadNotesReadable(conn);

  for (const cal of syncCalendars) {
    let calObjects;
    try {
      calObjects = await client.fetchCalendarObjects({ calendar: cal });
    } catch (err) {
      log.warn(`Calendar "${calendarDisplayName(cal.displayName, '(unnamed)')}" is not accessible: ${err.message}`);
      continue;
    }

    totalObjects += calObjects.length;

    // Ausstehende Rückrichtung (#617): was der Nutzer während des Abrufs
    // gelöscht hat, zählt mit. Gelesen NACH dem Abruf, je Kalender (#2941);
    // bis zum Schreiben unten liegt kein await mehr.
    const waiting = waitingForIcloud(conn);

    // Kalender-Metadaten in external_calendars upserten
    const calColor = normalizeCalColor(cal.calendarColor) || APPLE_COLOR;
    const calName  = calendarDisplayName(cal.displayName, 'Apple Calendar');
    const calRefId = upsertExternalCalendar(conn, 'apple', cal.url, calName, calColor);
    // Standard-Personen dieses Kalenders (#459, #1897) einmal auflösen, nicht pro Event.
    const calDefaultAssignees = calendarDefaultAssignees(conn, calRefId);

    // --------------------------------------------------------
    // Inbound: iCloud → lokal
    // --------------------------------------------------------
    const calendarUids = new Set();
    fetchedCalendars.push({ calRefId, calendarName: calName, calendarUids });

    calendarsByUrl.set(cal.url, cal);
    ownCalendarUrls.add(cal.url);

    const place = {
      cal, calRefId, calDefaultAssignees, createdBy, defaultCalUrl: defaultCal?.url ?? null, ...waiting,
      calendarUids, accountUids, objectIndex, addresses,
    };
    for (const obj of calObjects) {
      if (!importObject(conn, obj, place) && obj.url) unread.add(obj.url);
    }
  }

  // --------------------------------------------------------
  // Löschphase (#508): in iCloud gelöschte Termine lokal entfernen. Erst nach allen
  // Kalendern, damit `accountUids` vollständig ist und ein zwischen Kalendern
  // verschobener Termin nicht fälschlich verschwindet.
  // --------------------------------------------------------
  let deletedCount = 0;
  const complete = ownCalendarUrls.size === syncCalendars.length;
  noteCopies(conn, addresses, { complete });
  const leaving = rowsMissingWithoutProof(conn);
  for (const { calRefId, calendarName, calendarUids } of fetchedCalendars) {
    try {
      const removed = pruneDeletedEvents(conn, {
        calRefId, calendarUids, accountUids, source: 'apple', calendarName, keep: leaving,
      });
      if (removed > 0) {
        log.info(`Calendar "${calendarName}": removed ${removed} event(s) deleted on the server.`);
        deletedCount += removed;
      }
    } catch (err) {
      log.error(`Failed to prune deleted events for calendar "${calendarName}":`, err.message);
    }
  }

  // --------------------------------------------------------
  // Ausgehende Löschungen und Änderungen (#593). Nach dem Inbound, weil der Weg
  // zum Objekt für Bestandstermine erst aus dessen Abruf bekannt wird; der
  // Inbound überspringt dafür alles, was hier noch aussteht.
  // --------------------------------------------------------
  // Ein Stoppsignal für jede schreibende Phase (#1863, #2135): Aufräumen,
  // Löschen, Ändern und Uploads. Nach der ersten kontoweiten Absage geht in
  // diesem Lauf nichts mehr an das Konto.
  const stop = outbound.createRefusalStop();
  try {
    // Die Reste nie bestätigter Uploads entfernen (#1882).
    await outbound.releaseLeftoverUploads(conn, client, {
      source: 'apple', wantsUploadHere: stillWantsUpload, calendarUrls: ownCalendarUrls, stop,
    });
    // iCloud kennt keine Auswahl, also keinen abgewählten Kalender. Was es
    // gibt, ist der Kalender, den die Auflistung nicht mehr nennt: sein
    // Auftrag hat sein Ziel erreicht (#1884). Die Auflistung ist oben als
    // nicht leer befunden.
    const takenOut = await applyIcloudRemovals(conn, client, {
      stop, apply: (event, obj) => applyState(conn, event, obj),
      delivered: (uid) => {
        const known = objectIndex.get(uid);
        return known && { ...known, applied: !unread.has(known.url) };
      },
      complete,
    });
    if (takenOut) log.info(`${takenOut} event(s) removed from iCloud, they stay here.`);
    const skip = staysHere(conn);
    outbound.dropDeletionsOfMissingCalendars(conn, 'apple', { listedUrls: calendars.map((cal) => cal.url), keep: skip });
    const removed = await processPendingDeletions(conn, client, 'apple', objectIndex, ownCalendarUrls, { stop, skip });
    if (removed) log.info(`${removed} pending deletion(s) applied in iCloud.`);
    const pushed = await processPendingUpdates(conn, client, 'apple', objectIndex, calendarsByUrl, { stop });
    if (pushed) log.info(`${pushed} local change(s) pushed to iCloud.`);
  } catch (err) {
    log.error('Outbound changes failed:', err.message);
  }

  // --------------------------------------------------------
  // Outbound: lokal → iCloud (erster beschreibbarer Kalender, `defaultCal`)
  // --------------------------------------------------------
  const localEvents = await uploadLocalEvents(conn, client, defaultCal, { stop, stillWantsUpload });

  cfgSet(conn, 'apple_last_sync', new Date().toISOString());
  try {
    syncAllEventRuleReminders(conn, new Date());
  } catch (err) {
    log.error('Event rule reminder sync after Apple sync failed:', err instanceof Error ? err.message : err);
  }
  log.info(
    `Sync completed - ${totalObjects} objects from ${syncCalendars.length} calendars inbound` +
    `${deletedCount > 0 ? `, ${deletedCount} deleted` : ''}, ${localEvents.length} local → iCloud.`
  );
}

export { sync, flushOutbound, getStatus, saveCredentials, clearCredentials,
         clearMirroredEvents, testConnection, uploadsLocalEvents, icloudRemovalRefusal };

// Nur fuer Tests: der ICS-Builder ist der einzige Weg, auf dem ein rein lokaler
// Termin zum Anbieter kommt, und der Sync-Pfad drumherum ist zu gross, um ihn
// dafuer nachzustellen.
export const __test = { buildICS, collectLocalOutboundEvents, icloudUploadTarget };
