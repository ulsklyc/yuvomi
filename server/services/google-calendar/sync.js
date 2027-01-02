// --------------------------------------------------------
// Eingang: der Sync-Lauf (sync, runSync) und das Übernehmen der Google-Termine
// (upsertGoogleEvents) samt abgelöster Einzeltermine.
// Überblick und Schichtung: server/services/google-calendar.js.
// --------------------------------------------------------

import { createLogger } from '../../logger.js';
import { withTx } from '../../db/tx.ts';
import { holdGoogleComments, releaseHeldGoogleComments, returnHeldGoogleComments } from '../event-comments.ts';
import * as outbound from '../calendar-outbound/index.js';
import { authoredAfterInbound } from '../outbound-dtstart.js';
import { googleReading, isEcho } from '../outbound-echo.js';
import {
  assignNewOverride, calendarDefaultAssignees, reassignDefaultOnCalendarMove,
} from '../sync-assignment.js';
import { recordSyncOutcome, withSyncOutcome } from '../sync-outcome.js';
import { runSerializedDb } from '../../utils/sync-lock.js';
import { hasExplicitZone, shiftDateKey, utcToWall } from '../../utils/timezone.js';
import { followInboundStartChange } from '../calendar-occurrence-overrides.js';
import { recurrenceRuleOf, exdateRawsOf, originalStartRaw, inboundFields, outboundTimeZone } from './fields.js';
import { rawOccurrenceKey, storeImportedExceptions } from '../imported-occurrence-key.js';
import {
  GOOGLE_COLOR, cfgSet, isReadonly, GoogleReauthRequiredError, needsReauth,
  GoogleConnectionReplacedError, bindToConnection, logSuperseded, withReauthGuard, passOnRefusal,
  ensureAccessToken, loadCalendarMeta, enabledCalendarIds, selectionWatch, recordSyncToken, getSyncToken,
  recordFailedEvents, unseenFailedEvents, countFailedEvents, MAX_EVENT_ATTEMPTS,
  authorizedCalendar, fetchEventColorMap,
} from './client.js';
import { processPendingDeletions, processPendingUpdates, uploadLocalEvents } from './outbound.js';

/** @typedef {ReturnType<typeof import('../../db.js').get>} Connection */

const log = createLogger('Google');

// better-sqlite3 ist synchron: ein ganzer Abruf mit Tausenden Terminen hielte
// sonst jede andere Anfrage auf. Wie YIELD_EVERY in caldav-sync/run.js (#519).
const YIELD_EVERY = 50;

/**
 * Bidirektionaler Sync.
 * Inbound:  Google → lokale DB (Upsert via external_calendar_id)
 * Outbound: lokale Termine (external_source='local', external_calendar_id IS NULL) → Google
 */
/**
 * Ein Lauf, dessen Ausgang den Lauf überlebt (#820). Der Wrapper liegt um
 * runSync() statt in ihm, damit JEDER Ausstieg erfasst wird - auch das frühe
 * Werfen bei fehlendem Token, das ohne Verbindung der wahrscheinlichste Fall ist.
 */
export async function sync({ createCalendar = authorizedCalendar } = {}) {
  // Abgelehntes Token: kein Zugriff, kein neuer Fehlereintrag. Der bleibt vom
  // Lauf stehen, der die Ablehnung bemerkt hat, und die Karte sagt
  // "neu verbinden". Der Scheduler ruft gar nicht erst (#2019). Geprüft wird
  // in der Sperre: ein Lauf, der davor wartete, kann die Ablehnung gerade
  // festgehalten haben.
  return runSerializedDb('google', 'sync', async (conn) => {
    if (needsReauth(conn)) throw new GoogleReauthRequiredError();
    try {
      const result = await withSyncOutcome(conn, 'google', () => withReauthGuard(conn, (track) => runSync(conn, () => track(createCalendar(conn)))));
      // Der Lauf ging durch, aber einzelne Termine fehlen (#3529): das steht in
      // der Statuszeile, bis sie gespeichert sind.
      const failed = countFailedEvents(conn);
      if (failed) recordSyncOutcome(conn, 'google', `${failed} event(s) from Google could not be saved.`);
      return result;
    } catch (err) {
      // Abgelöst (#2035): kein Fehler der neuen Verbindung, ihr nächster Lauf holt nach.
      if (!(err instanceof GoogleConnectionReplacedError)) throw err;
      logSuperseded('Sync');
      return undefined;
    }
  });
}

/** @param {Connection} conn */
async function runSync(conn, createCalendar) {
  const { calendar, assertCurrent } = bindToConnection(conn, createCalendar());
  await ensureAccessToken(calendar);

  // Event-Farbpalette (colorId → Hex) einmalig für den ganzen Sync laden.
  const eventColorMap = await fetchEventColorMap(calendar);

  const calendarIds = enabledCalendarIds(conn);
  // Kalender-Metadaten (Rolle, Zeitzone, Name, Farbe), memoisiert über alle Phasen.
  const metaCache = new Map();

  // --------------------------------------------------------
  // Löschungen und Änderungen zuerst (#593): vor dem Inbound, damit ein lokal
  // gelöschter Termin bei einem Full-Resync (verfallener syncToken) nicht kurz
  // wieder auftaucht und eine lokale Bearbeitung Google erreicht, bevor der
  // Inbound den alten Google-Stand über sie schreiben könnte.
  // --------------------------------------------------------
  if (!isReadonly(conn)) {
    // Ein Stoppsignal für Löschen und Ändern (#2136).
    const stop = outbound.createRefusalStop();
    const removed = await processPendingDeletions(conn, calendar, { stop });
    if (removed) log.info(`${removed} pending deletion(s) applied at Google.`);
    const pushed = await processPendingUpdates(conn, calendar, eventColorMap, metaCache, { stop });
    if (pushed) log.info(`${pushed} local change(s) pushed to Google.`);
  }

  // --------------------------------------------------------
  // Inbound: jeder aktivierte Kalender mit eigenem syncToken
  // --------------------------------------------------------
  const inboundStart = new Date().toISOString();
  for (const calendarId of calendarIds) {
    returnHeldGoogleComments(conn);
    const stillSelected = selectionWatch(conn, calendarId);
    const meta     = await loadCalendarMeta(conn, calendar, calendarId, metaCache);
    const calRefId = meta?.refId ?? null;
    const calColor = meta?.color ?? GOOGLE_COLOR;
    const calTimeZone = meta?.timeZone ?? null;

    let syncToken    = getSyncToken(conn, calendarId);
    let pageToken    = undefined;
    let newSyncToken = null;
    // Alle Seiten zuerst, dann in einem Zug übernehmen: eine Serie und ihre
    // geänderten Vorkommen können auf verschiedenen Seiten liegen. Je Seite
    // übernommen, hielte das Aufräumen alter Einzelvorkommen ein Vorkommen der
    // nächsten Seite für Altbestand.
    /** @type {any[]} */
    let items = [];
    const timeMax = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString();

    do {
      // singleEvents:false liefert eine Serie als EINEN Master mit ihrer RRULE
      // statt als hunderte Einzelvorkommen - so, wie CalDAV und ICS sie schon
      // immer liefern, und wie Yuvomi Serien lokal führt und expandiert (#593).
      // showDeleted:true ist dabei Pflicht: ein einzeln abgesagtes Vorkommen ist
      // nur als cancelled-Instanz erkennbar, aus der das EXDATE entsteht.
      const listParams = { calendarId, singleEvents: false, showDeleted: true, pageToken };
      if (syncToken) {
        listParams.syncToken = syncToken;
      } else {
        // Kein timeMin: ohne singleEvents wird der Zeitraum gegen den Serienstart
        // geprüft, nicht gegen die Vorkommen. Eine 2019 begonnene, bis heute
        // laufende Wochenserie fiele damit aus dem Abruf. Das kostet nichts an
        // Volumen - ein Master ersetzt alle seine Instanzen.
        listParams.timeMax = timeMax;
      }

      let response;
      try {
        response = await calendar.events.list(listParams);
      } catch (err) {
        if (err.code === 410) {
          log.warn(`syncToken invalid (${calendarId}) - full resync.`);
          recordSyncToken(conn, calendarId, null);
          syncToken = null;
          items = [];
          pageToken = undefined;
          continue;
        }
        throw err;
      }

      items.push(...(response.data.items || []).filter(Boolean));
      pageToken    = response.data.nextPageToken;
      newSyncToken = response.data.nextSyncToken || newSyncToken;
    } while (pageToken);

    // Während des Lesens abgewählt: seine Termine sind schon gelöscht.
    if (!stillSelected()) continue;

    // Google liefert nur Änderungen seit dem Token: ein Termin, dessen Upsert
    // scheitert, käme nach dem Vorrücken nie wieder. Der Token wartet deshalb,
    // aber höchstens MAX_EVENT_ATTEMPTS Läufe je Termin (#3529) - sonst hielte
    // ein nie speicherbarer Termin den Kalender auf Dauer fest.
    const fullRead = !syncToken;
    const steps = upsertSteps(
      conn, items, calRefId, calColor, eventColorMap, { fullResync: fullRead, timeMax, calTimeZone },
    );
    let step = steps.next();
    while (!step.done) {
      await new Promise((resolve) => setImmediate(resolve));
      // In der Pause kann die Verbindung getrennt oder der Kalender abgewählt worden sein.
      assertCurrent();
      if (!stillSelected()) break;
      step = steps.next();
    }
    // Halb übernommen zählt wie nicht gelesen: kein Token, keine Vermerke.
    if (!step.done) continue;
    const failed = new Set(step.value.failedIds);
    const seen = new Set(items.map((item) => item.id));
    const { retry, recovered } = recordFailedEvents(conn, calendarId, { seen, failed });
    if (!fullRead && items.some((item) => recovered.has(item.id) && isLiveSeries(item))) {
      // Vor `retry`: der Vermerk der Serie ist schon weg, der nächste Lauf wüsste nichts mehr davon.
      recordSyncToken(conn, calendarId, null);
    } else if (retry) {
      log.warn(`${calendarId}: ${failed.size} event(s) failed to save - syncToken not advanced, retrying next run (up to ${MAX_EVENT_ATTEMPTS} attempts per event).`);
    } else if (newSyncToken) {
      recordSyncToken(conn, calendarId, newSyncToken);
    }

    // Ohne Kalenderzeile träfe eine Löschung den Termin auch in einem anderen Kalender.
    if (calRefId !== null) {
      await retryFailedEvents(conn, calendar, calendarId, seen, stillSelected, (list) => upsertGoogleEvents(
        conn, list, calRefId, calColor, eventColorMap, { calTimeZone },
      ));
    }
  }

  releaseHeldGoogleComments(conn, inboundStart);

  // --------------------------------------------------------
  // Outbound: nur lokale Events mit explizitem Google-Ziel
  // --------------------------------------------------------
  if (isReadonly(conn)) {
    log.debug('Read-only mode – outbound sync skipped.');
  } else {
    const localEvents = await uploadLocalEvents(conn, calendar, enabledCalendarIds(conn), eventColorMap, metaCache);
    // Ohne Kandidaten hat der Outbound nichts getan - das gehört nicht in jeden
    // Scheduler-Tick des Standard-Logs.
    const outboundSummary = `Sync completed - ${localEvents.length} candidate local → Google.`;
    if (localEvents.length > 0) log.info(outboundSummary);
    else log.debug(outboundSummary);
  }

  assertCurrent();
  cfgSet(conn, 'google_last_sync', new Date().toISOString());
}

/**
 * Eine Serie, die nach dem Vorrücken des syncToken doch noch gespeichert wurde,
 * braucht einen ganzen Abruf (#3529): ihre geänderten und abgesagten Vorkommen
 * kamen ohne sie an, ihre Daten sind also nicht ausgenommen.
 * @param {any} item
 */
function isLiveSeries(item) {
  return item.status !== 'cancelled' && Boolean(recurrenceRuleOf(item));
}

/**
 * Holt die gescheiterten Termine einzeln, die Google nicht mehr von sich aus
 * schickt (#3529): das täte es erst nach einer Änderung dort, speicherbar
 * werden sie aber auch durch eine Änderung hier.
 * @param {Connection} conn
 * @param {any} calendar
 * @param {string} calendarId
 * @param {Set<string>} seen in diesem Lauf schon versucht
 * @param {() => boolean} stillSelected
 * @param {(list: any[]) => { failedIds: string[] }} upsert
 */
async function retryFailedEvents(conn, calendar, calendarId, seen, stillSelected, upsert) {
  for (const eventId of unseenFailedEvents(conn, calendarId, seen)) {
    /** @type {any} */
    let item = null;
    try {
      item = (await calendar.events.get({ calendarId, eventId })).data;
    } catch (caught) {
      passOnRefusal(caught);
      const err = /** @type {any} */ (caught);
      const status = Number(err.code ?? err.response?.status);
      if (status !== 404 && status !== 410) {
        log.warn(`${calendarId}: could not read event ${eventId} again:`, err.message);
        // Zählt als Versuch, damit beim nächsten Lauf andere zuerst drankommen.
        if (stillSelected()) recordFailedEvents(conn, calendarId, { seen: new Set(), failed: new Set([eventId]) });
        continue;
      }
      // Bei Google gibt es ihn nicht mehr: eine alte Fassung hier geht mit.
      item = { id: eventId, status: 'cancelled' };
    }
    if (!stillSelected()) return;
    const failed = new Set(upsert([item]).failedIds.length ? [eventId] : []);
    recordFailedEvents(conn, calendarId, { seen: new Set([eventId]), failed });
    if (!failed.size && isLiveSeries(item)) recordSyncToken(conn, calendarId, null);
  }
}

/**
 * Legt Googles Ausnahmen unter dem Schluessel des gemeinten Vorkommens ab (wie
 * CalDAV). Eine Serie ohne eigene Zone schluesselt ihre Vorkommen als Wanduhr:
 * dort zaehlt die Uhrzeit in `zone`, der Zone, in der Google die Serie rechnet.
 *
 * @param {Connection} conn
 * @param {number} seriesId
 * @param {Array<{value: string, tzid: string|null, isDate: boolean, legacy: string}>} raws
 * @param {string} zone
 */
function storeSeriesExceptions(conn, seriesId, raws, zone) {
  const series = conn.prepare('SELECT start_datetime, all_day, tzid FROM calendar_events WHERE id = ?').get(seriesId);
  const floating = !series.all_day && !series.tzid && !hasExplicitZone(series.start_datetime);
  storeImportedExceptions(conn, seriesId, {
    exdateRaws: !floating ? raws : raws.map((/** @type {typeof raws[number]} */ raw) => {
      const key = rawOccurrenceKey(raw);
      const wall = key?.endsWith('Z') ? utcToWall(key, zone) : null;
      return wall ? { ...raw, tzid: null, value: `${wall.date}T${wall.time}`.replace(/[-:]/g, '') } : raw;
    }),
  });
}

/**
 * @param {Connection} conn
 * @param {any[]} items
 * @param {number|null} [calRefId]
 * @param {string} [calColor]
 * @param {Record<string, string>} [colorMap]
 * @param {{ fullResync?: boolean, timeMax?: string|null, calTimeZone?: string|null }} [options]
 *   `timeMax`: bis dahin reicht der ganze Abruf
 * @returns {{ failedIds: string[] }} die IDs der Events, deren Upsert warf
 *   (#3529) - leer, wenn keiner scheiterte.
 */
export function upsertGoogleEvents(conn, items, calRefId = null, calColor = GOOGLE_COLOR, colorMap = {}, options = {}) {
  const steps = upsertSteps(conn, items, calRefId, calColor, colorMap, options);
  let step = steps.next();
  while (!step.done) step = steps.next();
  return step.value;
}

/**
 * upsertGoogleEvents() in Schritten: nach je YIELD_EVERY Terminen und vor jeder
 * Serie, deren Altbestand es aufräumt, hält es an, damit runSync() dem Event-Loop Luft geben kann.
 * Was in einer Pause hier geändert oder gelöscht wird, sieht der nächste Termin:
 * Vormerkungen und Zeilen liest insertOrUpdate() je Termin frisch.
 * @param {Connection} conn
 * @param {any[]} items
 * @param {number|null} calRefId
 * @param {string} calColor
 * @param {Record<string, string>} colorMap
 * @param {{ fullResync?: boolean, timeMax?: string|null, calTimeZone?: string|null }} options
 * @returns {Generator<void, { failedIds: string[] }, void>}
 */
function* upsertSteps(conn, items, calRefId, calColor, colorMap, { fullResync = false, timeMax = null, calTimeZone = null }) {
  // Auf den meldenden Kalender eingegrenzt: wird ein Event in Google von Kalender
  // A nach B verschoben, meldet A es als 'cancelled', während B es als aktiv
  // liefert - bei beiden dieselbe Event-ID. Ein ID-only-DELETE löscht dann je
  // nach Abarbeitungsreihenfolge die Zeile, die B gerade aktualisiert hat, und
  // der Termin verschwindet lokal, obwohl er in Google existiert.
  // Ohne bekannten calRefId (Metadaten nicht abrufbar) und für Altzeilen ohne
  // calendar_ref_id bleibt es beim ID-only-Verhalten - sonst kämen echte
  // Löschungen dort nicht mehr an.
  const del = conn.prepare(`
    DELETE FROM calendar_events
    WHERE external_calendar_id = ? AND external_source = 'google'
      AND (? IS NULL OR calendar_ref_id IS NULL OR calendar_ref_id = ?)
  `);

  // Standard-Personen dieses Kalenders (#459, #1897) - einmal je Abschnitt auflösen.
  let defaultAssignees = calendarDefaultAssignees(conn, calRefId);

  // Ein Event mit offenem Tombstone ist lokal bereits gelöscht und wartet nur
  // noch auf die Löschung bei Google. Solange darf der Inbound es nicht wieder
  // anlegen - sonst kehrt es bei jedem Full-Resync zurück (#593).
  const pendingDeletion = conn.prepare(
    `SELECT 1 FROM calendar_pending_deletions WHERE source = 'google' AND event_external_id = ?`
  );

  const dropRow = conn.prepare('DELETE FROM calendar_events WHERE id = ?');
  const findLocal = conn.prepare(
    `SELECT id, start_datetime FROM calendar_events WHERE external_calendar_id = ? AND external_source = 'google'`
  );

  // created_by ist ein Fremdschlüssel auf users, und hier stand die 1 fest. Wer
  // den bei der Installation angelegten Nutzer löscht, bekommt seither jeden
  // Insert mit "FOREIGN KEY constraint failed" zurück (#839): der Sync läuft
  // durch, importiert aber nichts. CalDAV und Apple hatten denselben Fehler,
  // Google wurde damals nicht nachgezogen. Einmal je Abschnitt auflösen statt je
  // Event: ändern kann sich die Zeile nur in einer Pause.
  const ownerId = conn.prepare('SELECT id FROM users ORDER BY id ASC LIMIT 1').pluck();
  let createdBy = ownerId.get() ?? null;
  if (createdBy === null) log.warn('No user in database - new events are not imported.');

  // Ausgenommene Vorkommen einer Serie (#489). Additiv: eine vom Nutzer lokal
  // gesetzte Ausnahme wird dabei nicht entfernt.
  const exceptOriginalStart = (/** @type {any} */ item) => {
    const master = findLocal.get(item.recurringEventId);
    const raw = originalStartRaw(item);
    if (master && raw) {
      storeSeriesExceptions(conn, master.id, [raw], item.originalStartTime.timeZone || outboundTimeZone(conn, calTimeZone));
    }
  };

  const insertOrUpdate = (item) => withTx(conn, () => {
    // Löschung aus diesem Kalender - eine Zeile, die inzwischen zu einem anderen
    // Kalender gehört, ist davon nicht gemeint.
    if (item.status === 'cancelled') {
      // Abgesagtes Einzelvorkommen einer Serie: nicht die Serie löschen, sondern
      // genau dieses Datum aus ihr ausnehmen.
      if (item.recurringEventId) exceptOriginalStart(item);
      // It may only have moved to another calendar, which then delivers it again.
      holdGoogleComments(conn, item.id, calRefId);
      del.run(item.id, calRefId, calRefId);
      return;
    }
    // Tombstone: diese Event-ID darf lokal gar nicht existieren, unabhängig vom
    // Kalender - der Nutzer hat den Termin gelöscht.
    if (pendingDeletion.get(item.id)) {
      del.run(item.id, null, null);
      return;
    }
    // Geändertes Einzelvorkommen: als eigenständiger Termin führen und sein
    // ursprüngliches Datum aus der Serie ausnehmen, sonst stünde es doppelt -
    // einmal aus der Expansion des Masters, einmal als Ausnahme. Dasselbe
    // Verfahren wie bei CalDAV/ICS (normalizeRecurrenceOverrides).
    if (item.recurringEventId) exceptOriginalStart(item);

    const incoming    = inboundFields(item, calTimeZone);
    let { allDay, startDt, endDt, tzid, rrule } = incoming;
    const title       = item.summary || '(kein Titel)';
    const description = item.description || null;
    const location    = item.location    || null;

    // NUR die Eigenfarbe des Termins, aufgelöst aus Googles colorId (die API
    // liefert die Paletten-ID, nicht den Hex-Wert). Die Kalenderfarbe gehört
    // NICHT hierher: sie ist geerbt und sagt über diesen einen Termin nichts.
    // Sie hier einzusetzen hat sie ununterscheidbar von einer ausdrücklichen
    // Angabe gemacht und damit die Farbe der zugewiesenen Person verdrängt
    // (#891). Der Lesepfad holt sie weiterhin als cal_color über calendar_ref_id.
    //
    // Google selbst denkt genauso: ein Event ohne colorId erbt dort die
    // Kalenderfarbe, und `localEventToGoogle` schickt für einen Termin ohne
    // eigene Farbe folgerichtig keine colorId zurück.
    const evColor = (item.colorId && colorMap[item.colorId]) || null;

    const existing = conn.prepare(`
      SELECT id, outbound_dirty, calendar_ref_id, start_datetime, end_datetime, all_day, recurrence_rule, tzid,
             series_authored, outbound_snapshot
      FROM calendar_events WHERE external_calendar_id = ? AND external_source = ?
    `).get(item.id, 'google');

    // Eine lokale Bearbeitung, die noch auf ihren Push wartet, darf der Inbound
    // nicht mit dem alten Google-Stand überschreiben (#593). Der Push kommt im
    // selben Lauf davor; kommt er nicht durch, gewinnt die lokale Änderung bis
    // sie durchgeht - sonst verschwände sie beim Nutzer ohne jede Spur.
    if (existing?.outbound_dirty) return;

    if (existing) {
      // color nur überschreiben, solange der Nutzer nicht lokal umgefärbt hat
      // (color_modified = 0). Dadurch bleiben benutzerdefinierte Event-Farben über
      // Syncs hinweg erhalten (Issue #219), während echte Google-Farbänderungen
      // weiterhin durchkommen. Titel/Zeit bleiben unverändert remote-geführt.
      //
      // Das Gatter hing bis #899 an `user_modified`, das JEDE Bearbeitung setzt:
      // wer den Titel änderte, fror die Farbspalte für immer ein und erfuhr von
      // einer Umfärbung in Google nie mehr etwas.
      // Der Vergleich in der WHERE-Klausel hält Schreibvorgänge ab, die nichts
      // ändern: ein Full-Resync (abgelaufener syncToken) liefert den kompletten
      // Kalender erneut, und ohne den Vergleich würde jede Zeile davon neu
      // geschrieben. `IS NOT` statt `<>`, weil der Vergleich NULL-sicher sein
      // muss; die Farbspalte wiederholt ihren SET-Ausdruck, damit eine lokale
      // Umfärbung (color_modified) nicht als Unterschied zählt. Die Bindings der
      // SET-Liste kommen dafür ein zweites Mal.
      //
      // DIE MARKE `series_authored` (#1935) faellt, wenn hier ein anderer Start
      // oder eine andere Regel in die Zeile kommt, als dort stand - auch der
      // ausgerichtete Start, den Yuvomi selbst hinaufgegeben hat
      // (services/outbound-dtstart.js). Geschrieben wird wie bisher.
      //
      // DAS ECHO DES EIGENEN PUSHS (#1956, services/outbound-echo.js): liefert
      // Google genau das zurueck, was der letzte ausgerichtete Push gesendet
      // hat, und hat sich die Zeile seitdem nicht geaendert, bleiben Start,
      // Ende, ganztaegig, Regel und Zone wie eingegeben, die Marke bleibt und
      // die Erinnerungen wandern nicht. Die anderen Felder nimmt der Abruf.
      const echo = isEcho(existing, googleReading(incoming));
      if (echo) {
        ({ start_datetime: startDt, end_datetime: endDt, recurrence_rule: rrule, tzid } = existing);
        allDay = !!existing.all_day;
      }
      const authored = echo
        ? existing.series_authored
        : authoredAfterInbound(existing, { start_datetime: startDt, recurrence_rule: rrule });
      const values = [
        title, description, startDt, endDt, allDay ? 1 : 0, location, rrule, tzid, evColor, calRefId, authored,
      ];
      conn.prepare(`
        UPDATE calendar_events
        SET title = ?, description = ?, start_datetime = ?, end_datetime = ?,
            all_day = ?, location = ?, recurrence_rule = ?, tzid = ?,
            color = CASE WHEN color_modified = 0 THEN ? ELSE color END,
            calendar_ref_id = ?, series_authored = ?
        WHERE id = ?
          AND (   title           IS NOT ?
               OR description     IS NOT ?
               OR start_datetime  IS NOT ?
               OR end_datetime    IS NOT ?
               OR all_day         IS NOT ?
               OR location        IS NOT ?
               OR recurrence_rule IS NOT ?
               OR tzid            IS NOT ?
               OR color           IS NOT CASE WHEN color_modified = 0 THEN ? ELSE color END
               OR calendar_ref_id IS NOT ?
               OR series_authored IS NOT ?
              )
      `).run(...values, existing.id, ...values);
      // In Google verschoben (#1377): die Erinnerungen ziehen mit.
      followInboundStartChange(conn, existing.id, existing.start_datetime, startDt);
      // Von einem Kalender in einen anderen verschoben (#1270): die unangetastete
      // Standard-Zuweisung zieht mit um.
      reassignDefaultOnCalendarMove(conn, existing.id, {
        fromCalRefId: existing.calendar_ref_id,
        toCalRefId: calRefId,
        toDefaultUserIds: defaultAssignees,
      });
    } else {
      // Ohne Nutzer gibt es niemanden, dem der Termin gehören könnte. Die Zweige
      // darüber - Aktualisierung und Löschung - kommen ohne ihn aus und laufen
      // weiter; gewarnt wurde einmal beim Auflösen, nicht je Event.
      if (createdBy === null) return;
      const inserted = conn.prepare(`
        INSERT INTO calendar_events
          (title, description, start_datetime, end_datetime, all_day,
           location, color, external_calendar_id, external_source, recurrence_rule, tzid, calendar_ref_id, created_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'google', ?, ?, ?, ?)
      `).run(title, description, startDt, endDt, allDay ? 1 : 0, location, evColor, item.id, rrule, tzid, calRefId, createdBy);
      // Ein geaendertes Einzelvorkommen erbt die Zuweisung seiner Serie (#2202),
      // sonst gilt die Standard-Person des Kalenders.
      const series = item.recurringEventId ? findLocal.get(item.recurringEventId) : null;
      assignNewOverride(conn, Number(inserted.lastInsertRowid), series?.id ?? null, defaultAssignees);
    }

    // EXDATEs, die Google an der Serie selbst führt, als Ausnahmen ablegen.
    if (rrule) {
      const row = findLocal.get(item.id);
      if (row) storeSeriesExceptions(conn, row.id, exdateRawsOf(item), item.start?.timeZone || outboundTimeZone(conn, calTimeZone));
    }
  });

  // Master vor ihren Ausnahmen: ein Ausnahme-Vorkommen braucht die Master-Zeile,
  // um sein EXDATE daran zu hängen. Googles Reihenfolge ist nicht zugesichert.
  const ordered = items.filter(Boolean)
    .map((item, index) => ({ item, index }))
    .sort((a, b) => (a.item.recurringEventId ? 1 : 0) - (b.item.recurringEventId ? 1 : 0) || a.index - b.index)
    .map((entry) => entry.item);

  // #3529: wer hier scheitert, braucht die naechste Antwort noch einmal -
  // sonst traegt runSync() den syncToken trotzdem weiter, Google liefert das
  // Event (nur Aenderungen seit dem Token) nie wieder, und die Zeile bleibt
  // auf Dauer veraltet oder fehlt. Gesammelt statt nur geloggt, damit der
  // Aufrufer weiss, ob er den Token fuer DIESEN Kalender ueberhaupt setzen darf.
  /** @type {Set<string>} */
  const failed = new Set();
  for (const [index, item] of ordered.entries()) {
    if (index && index % YIELD_EVERY === 0) {
      yield;
      defaultAssignees = calendarDefaultAssignees(conn, calRefId);
      createdBy = ownerId.get() ?? null;
    }
    try {
      insertOrUpdate(item);
      // Steht er zweimal in der Antwort, gilt die letzte Fassung.
      failed.delete(item.id);
    } catch (err) {
      log.error(`Upsert error for event ${item?.id}:`, err.message);
      if (item.id) failed.add(item.id);
    }
  }

  // Beim Full-Resync: Zeilen aus der Zeit vor der Umstellung aufräumen. Damals
  // wurde jede Serie als ihre Einzelvorkommen gespeichert (`<masterId>_<stamp>`);
  // neben dem jetzt geführten Master wären das lauter Dubletten. Nur beim
  // Full-Resync, weil nur dort alle echten Ausnahmen in derselben Antwort liegen
  // und sich damit von Altlasten unterscheiden lassen.
  if (fullResync) {
    const seen = new Set(ordered.map((item) => item.id));
    for (const item of ordered) {
      // Eine gescheiterte Serie deckt ihre alten Einzelvorkommen nicht ab.
      if (item.recurringEventId || !recurrenceRuleOf(item) || failed.has(item.id)) continue;
      yield;
      try {
        retireLegacyInstances(conn, item.id, seen, timeMax, outboundTimeZone(conn, calTimeZone));
      } catch (err) {
        log.error(`Could not retire legacy instances of ${item.id}:`, err.message);
      }
    }
  }

  return { failedIds: [...failed] };
}

/**
 * Wandelt die Einzelvorkommen um, die vor der Umstellung auf Serien-Master
 * gespeichert wurden (#593).
 *
 * Unangetastete Zeilen verschwinden - der Master deckt sie ab. Zeilen mit
 * eigener Farbe oder Zuweisung werden dagegen zu eigenständigen lokalen
 * Terminen und ihr Datum aus der Serie ausgenommen: so bleibt die Arbeit des
 * Nutzers erhalten, ohne dass der Termin doppelt erscheint.
 * @param {Connection} conn
 * @param {string} masterExternalId
 * @param {Set<string>} seen IDs der ganzen Antwort
 * @param {string|null} timeMax Ende des Abrufs: was später beginnt, fehlt in der
 *   Antwort auch als echte Ausnahme und bleibt deshalb stehen
 * @param {string} timeZone Zone, in der Google die Serie rechnet, wenn sie keine eigene traegt
 */
function retireLegacyInstances(conn, masterExternalId, seen, timeMax, timeZone) {
  const master = conn.prepare(
    `SELECT id, tzid, all_day FROM calendar_events WHERE external_calendar_id = ? AND external_source = 'google'`
  ).get(masterExternalId);
  if (!master) return;

  const legacy = conn.prepare(`
    SELECT e.id, e.external_calendar_id, e.start_datetime, e.user_modified,
           (SELECT COUNT(*) FROM event_assignments ea WHERE ea.event_id = e.id) AS assignments
    FROM calendar_events e
    WHERE e.external_source = 'google'
      AND e.external_calendar_id LIKE ? ESCAPE '\\'
      AND e.id <> ?
  `).all(`${masterExternalId.replace(/([%_\\])/g, '\\$1')}\\_%`, master.id);

  const drop     = conn.prepare('DELETE FROM calendar_events WHERE id = ?');
  const detach   = conn.prepare(`
    UPDATE calendar_events
    SET external_source = 'local', external_calendar_id = NULL, recurrence_rule = NULL
    WHERE id = ?
  `);
  const insException = conn.prepare(
    'INSERT OR IGNORE INTO calendar_event_exceptions (event_id, exception_date) VALUES (?, ?)'
  );

  // Eine Zeile, die Google nicht mehr nennt, ist dort keine Ausnahme mehr: der
  // Platz, den sie belegte, darf nicht als geloescht hinausgehen (#3762).
  // Verglichen wird der Tag der Serie, denn eine neue Uhrzeit in Yuvomi hat den
  // Schluessel mitgenommen, die ID der Zeile nicht.
  const zone = master.tzid || timeZone;
  const dayOf = (/** @type {string} */ key) => (key.endsWith('Z') ? utcToWall(key, zone)?.date : null) ?? key.slice(0, 10);
  const exceptions = conn.prepare('SELECT exception_date FROM calendar_event_exceptions WHERE event_id = ?');
  const forget = conn.prepare('DELETE FROM calendar_event_exceptions WHERE event_id = ? AND exception_date = ?');
  /** Der Serientag, den eine Vorkommens-ID `<masterId>_<stamp>` nennt, sonst null. */
  const slotDay = (/** @type {string} */ externalId) => {
    const original = externalId.startsWith(`${masterExternalId}_`)
      ? rawOccurrenceKey({ value: externalId.slice(masterExternalId.length + 1) })
      : null;
    return original ? dayOf(original) : null;
  };
  // An diesen Tagen meldet dieselbe Antwort selbst eine Ausnahme.
  const reported = new Set([...seen].map((/** @type {unknown} */ id) => slotDay(String(id))));
  const freeSlot = (/** @type {string} */ externalId) => {
    const day = slotDay(externalId);
    if (!day || reported.has(day)) return;
    for (const { exception_date: key } of exceptions.all(master.id)) {
      if ((master.all_day || key.length > 10) && dayOf(key) === day) forget.run(master.id, key);
    }
  };

  let removed = 0;
  let kept = 0;
  for (const row of legacy) {
    // In dieser Antwort enthalten heißt: echte Ausnahme, kein Altbestand.
    if (seen.has(row.external_calendar_id)) continue;
    // Nach Tagen, einen Tag Abstand: die Zeile kann eine Ortszeit tragen.
    if (timeMax && shiftDateKey(timeMax.slice(0, 10), -1) <= String(row.start_datetime).slice(0, 10)) continue;

    freeSlot(row.external_calendar_id);
    if (row.user_modified === 0 && row.assignments === 0) {
      drop.run(row.id);
      removed++;
    } else {
      insException.run(master.id, String(row.start_datetime).slice(0, 10));
      detach.run(row.id);
      kept++;
    }
  }
  if (removed || kept) {
    log.info(
      `Series ${masterExternalId}: ${removed} legacy occurrence(s) folded into the series` +
      `${kept ? `, ${kept} kept as separate event(s) because they carry local edits` : ''}.`
    );
  }
}
