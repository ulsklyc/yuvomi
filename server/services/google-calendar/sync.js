// --------------------------------------------------------
// Eingang: der Sync-Lauf (sync, runSync) und das Übernehmen der Google-Termine
// (upsertGoogleEvents) samt abgelöster Einzeltermine.
// Überblick und Schichtung: server/services/google-calendar.js.
// --------------------------------------------------------

import { createLogger } from '../../logger.js';
import * as db from '../../db.js';
import { withTx } from '../../db/tx.ts';
import * as outbound from '../calendar-outbound/index.js';
import { authoredAfterInbound } from '../outbound-dtstart.js';
import { googleReading, isEcho } from '../outbound-echo.js';
import {
  assignNewOverride, calendarDefaultAssignees, reassignDefaultOnCalendarMove,
} from '../sync-assignment.js';
import { withSyncOutcome } from '../sync-outcome.js';
import { runSerialized } from '../../utils/sync-lock.js';
import { followInboundStartChange } from '../calendar-occurrence-overrides.js';
import { recurrenceRuleOf, exdatesOf, originalStartDate, inboundFields } from './fields.js';
import {
  GOOGLE_COLOR, cfgSet, isReadonly, GoogleReauthRequiredError, needsReauth,
  GoogleConnectionReplacedError, bindToConnection, logSuperseded, withReauthGuard,
  ensureAccessToken, loadCalendarMeta, enabledCalendarIds, recordSyncToken, getSyncToken,
  authorizedCalendar, fetchEventColorMap,
} from './client.js';
import { processPendingDeletions, processPendingUpdates, uploadLocalEvents } from './outbound.js';

const log = createLogger('Google');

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
  return runSerialized('google', 'sync', async () => {
    if (needsReauth()) throw new GoogleReauthRequiredError();
    try {
      return await withSyncOutcome(db.get(), 'google', () => withReauthGuard((track) => runSync(() => track(createCalendar()))));
    } catch (err) {
      // Abgelöst (#2035): kein Fehler der neuen Verbindung, ihr nächster Lauf holt nach.
      if (!(err instanceof GoogleConnectionReplacedError)) throw err;
      logSuperseded('Sync');
      return undefined;
    }
  });
}

async function runSync(createCalendar) {
  const { calendar, assertCurrent } = bindToConnection(createCalendar());
  await ensureAccessToken(calendar);

  // Event-Farbpalette (colorId → Hex) einmalig für den ganzen Sync laden.
  const eventColorMap = await fetchEventColorMap(calendar);

  const calendarIds = enabledCalendarIds();
  // Kalender-Metadaten (Rolle, Zeitzone, Name, Farbe), memoisiert über alle Phasen.
  const metaCache = new Map();

  // --------------------------------------------------------
  // Löschungen und Änderungen zuerst (#593): vor dem Inbound, damit ein lokal
  // gelöschter Termin bei einem Full-Resync (verfallener syncToken) nicht kurz
  // wieder auftaucht und eine lokale Bearbeitung Google erreicht, bevor der
  // Inbound den alten Google-Stand über sie schreiben könnte.
  // --------------------------------------------------------
  if (!isReadonly()) {
    // Ein Stoppsignal für Löschen und Ändern (#2136).
    const stop = outbound.createRefusalStop();
    const removed = await processPendingDeletions(calendar, { stop });
    if (removed) log.info(`${removed} pending deletion(s) applied at Google.`);
    const pushed = await processPendingUpdates(calendar, eventColorMap, metaCache, { stop });
    if (pushed) log.info(`${pushed} local change(s) pushed to Google.`);
  }

  // --------------------------------------------------------
  // Inbound: jeder aktivierte Kalender mit eigenem syncToken
  // --------------------------------------------------------
  for (const calendarId of calendarIds) {
    const meta     = await loadCalendarMeta(calendar, calendarId, metaCache);
    const calRefId = meta?.refId ?? null;
    const calColor = meta?.color ?? GOOGLE_COLOR;

    let syncToken    = getSyncToken(calendarId);
    let pageToken    = undefined;
    let newSyncToken = null;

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
        listParams.timeMax = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString();
      }

      let response;
      try {
        response = await calendar.events.list(listParams);
      } catch (err) {
        if (err.code === 410) {
          log.warn(`syncToken invalid (${calendarId}) - full resync.`);
          recordSyncToken(calendarId, null);
          syncToken = null;
          continue;
        }
        throw err;
      }

      upsertGoogleEvents(response.data.items || [], calRefId, calColor, eventColorMap,
        { fullResync: !syncToken, calTimeZone: meta?.timeZone ?? null });
      pageToken    = response.data.nextPageToken;
      newSyncToken = response.data.nextSyncToken || newSyncToken;
    } while (pageToken);

    if (newSyncToken) recordSyncToken(calendarId, newSyncToken);
  }

  // --------------------------------------------------------
  // Outbound: nur lokale Events mit explizitem Google-Ziel
  // --------------------------------------------------------
  if (isReadonly()) {
    log.debug('Read-only mode – outbound sync skipped.');
  } else {
    const localEvents = await uploadLocalEvents(calendar, calendarIds, eventColorMap, metaCache);
    // Ohne Kandidaten hat der Outbound nichts getan - das gehört nicht in jeden
    // Scheduler-Tick des Standard-Logs.
    const outboundSummary = `Sync completed - ${localEvents.length} candidate local → Google.`;
    if (localEvents.length > 0) log.info(outboundSummary);
    else log.debug(outboundSummary);
  }

  assertCurrent();
  cfgSet('google_last_sync', new Date().toISOString());
}

export function upsertGoogleEvents(items, calRefId = null, calColor = GOOGLE_COLOR, colorMap = {}, { fullResync = false, calTimeZone = null } = {}) {
  // Auf den meldenden Kalender eingegrenzt: wird ein Event in Google von Kalender
  // A nach B verschoben, meldet A es als 'cancelled', während B es als aktiv
  // liefert - bei beiden dieselbe Event-ID. Ein ID-only-DELETE löscht dann je
  // nach Abarbeitungsreihenfolge die Zeile, die B gerade aktualisiert hat, und
  // der Termin verschwindet lokal, obwohl er in Google existiert.
  // Ohne bekannten calRefId (Metadaten nicht abrufbar) und für Altzeilen ohne
  // calendar_ref_id bleibt es beim ID-only-Verhalten - sonst kämen echte
  // Löschungen dort nicht mehr an.
  const del = db.get().prepare(`
    DELETE FROM calendar_events
    WHERE external_calendar_id = ? AND external_source = 'google'
      AND (? IS NULL OR calendar_ref_id IS NULL OR calendar_ref_id = ?)
  `);

  // Standard-Personen dieses Kalenders (#459, #1897) - einmal auflösen.
  const defaultAssignees = calendarDefaultAssignees(db.get(), calRefId);

  // Ein Event mit offenem Tombstone ist lokal bereits gelöscht und wartet nur
  // noch auf die Löschung bei Google. Solange darf der Inbound es nicht wieder
  // anlegen - sonst kehrt es bei jedem Full-Resync zurück (#593).
  const pendingDeletion = db.get().prepare(
    `SELECT 1 FROM calendar_pending_deletions WHERE source = 'google' AND event_external_id = ?`
  );

  const dropRow = db.get().prepare('DELETE FROM calendar_events WHERE id = ?');
  // Ausgenommene Vorkommen einer Serie (#489). Additiv: eine vom Nutzer lokal
  // gesetzte Ausnahme wird dabei nicht entfernt.
  const insException = db.get().prepare(
    'INSERT OR IGNORE INTO calendar_event_exceptions (event_id, exception_date) VALUES (?, ?)'
  );
  const findLocal = db.get().prepare(
    `SELECT id, start_datetime FROM calendar_events WHERE external_calendar_id = ? AND external_source = 'google'`
  );

  // created_by ist ein Fremdschlüssel auf users, und hier stand die 1 fest. Wer
  // den bei der Installation angelegten Nutzer löscht, bekommt seither jeden
  // Insert mit "FOREIGN KEY constraint failed" zurück (#839): der Sync läuft
  // durch, importiert aber nichts. CalDAV und Apple hatten denselben Fehler,
  // Google wurde damals nicht nachgezogen. Einmal auflösen statt je Event - die
  // Zeile ist über den ganzen Lauf konstant.
  const ownerRow  = db.get().prepare('SELECT id FROM users ORDER BY id ASC LIMIT 1').get();
  const createdBy = ownerRow ? ownerRow.id : null;
  if (createdBy === null) log.warn('No user in database - new events are not imported.');

  const insertOrUpdate = (item) => withTx(db.get(), () => {
    // Löschung aus diesem Kalender - eine Zeile, die inzwischen zu einem anderen
    // Kalender gehört, ist davon nicht gemeint.
    if (item.status === 'cancelled') {
      // Abgesagtes Einzelvorkommen einer Serie: nicht die Serie löschen, sondern
      // genau dieses Datum aus ihr ausnehmen.
      if (item.recurringEventId) {
        const master = findLocal.get(item.recurringEventId);
        const date   = originalStartDate(item);
        if (master && date) insException.run(master.id, date);
      }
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
    if (item.recurringEventId) {
      const master = findLocal.get(item.recurringEventId);
      const date   = originalStartDate(item);
      if (master && date) insException.run(master.id, date);
    }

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

    const existing = db.get().prepare(`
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
      db.get().prepare(`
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
      followInboundStartChange(db.get(), existing.id, existing.start_datetime, startDt);
      // Von einem Kalender in einen anderen verschoben (#1270): die unangetastete
      // Standard-Zuweisung zieht mit um.
      reassignDefaultOnCalendarMove(db.get(), existing.id, {
        fromCalRefId: existing.calendar_ref_id,
        toCalRefId: calRefId,
        toDefaultUserIds: defaultAssignees,
      });
    } else {
      // Ohne Nutzer gibt es niemanden, dem der Termin gehören könnte. Die Zweige
      // darüber - Aktualisierung und Löschung - kommen ohne ihn aus und laufen
      // weiter; gewarnt wurde einmal beim Auflösen, nicht je Event.
      if (createdBy === null) return;
      const inserted = db.get().prepare(`
        INSERT INTO calendar_events
          (title, description, start_datetime, end_datetime, all_day,
           location, color, external_calendar_id, external_source, recurrence_rule, tzid, calendar_ref_id, created_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'google', ?, ?, ?, ?)
      `).run(title, description, startDt, endDt, allDay ? 1 : 0, location, evColor, item.id, rrule, tzid, calRefId, createdBy);
      // Ein geaendertes Einzelvorkommen erbt die Zuweisung seiner Serie (#2202),
      // sonst gilt die Standard-Person des Kalenders.
      const series = item.recurringEventId ? findLocal.get(item.recurringEventId) : null;
      assignNewOverride(db.get(), Number(inserted.lastInsertRowid), series?.id ?? null, defaultAssignees);
    }

    // EXDATEs, die Google an der Serie selbst führt, als Ausnahmen ablegen.
    if (rrule) {
      const row = findLocal.get(item.id);
      if (row) for (const date of exdatesOf(item)) insException.run(row.id, date);
    }
  });

  // Master vor ihren Ausnahmen: ein Ausnahme-Vorkommen braucht die Master-Zeile,
  // um sein EXDATE daran zu hängen. Googles Reihenfolge ist nicht zugesichert.
  const ordered = items.filter(Boolean)
    .map((item, index) => ({ item, index }))
    .sort((a, b) => (a.item.recurringEventId ? 1 : 0) - (b.item.recurringEventId ? 1 : 0) || a.index - b.index)
    .map((entry) => entry.item);

  for (const item of ordered) {
    try {
      insertOrUpdate(item);
    } catch (err) {
      log.error(`Upsert error for event ${item?.id}:`, err.message);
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
      if (item.recurringEventId || !recurrenceRuleOf(item)) continue;
      try {
        retireLegacyInstances(item.id, seen);
      } catch (err) {
        log.error(`Could not retire legacy instances of ${item.id}:`, err.message);
      }
    }
  }
}

/**
 * Wandelt die Einzelvorkommen um, die vor der Umstellung auf Serien-Master
 * gespeichert wurden (#593).
 *
 * Unangetastete Zeilen verschwinden - der Master deckt sie ab. Zeilen mit
 * eigener Farbe oder Zuweisung werden dagegen zu eigenständigen lokalen
 * Terminen und ihr Datum aus der Serie ausgenommen: so bleibt die Arbeit des
 * Nutzers erhalten, ohne dass der Termin doppelt erscheint.
 */
function retireLegacyInstances(masterExternalId, seen) {
  const master = db.get().prepare(
    `SELECT id FROM calendar_events WHERE external_calendar_id = ? AND external_source = 'google'`
  ).get(masterExternalId);
  if (!master) return;

  const legacy = db.get().prepare(`
    SELECT e.id, e.external_calendar_id, e.start_datetime, e.user_modified,
           (SELECT COUNT(*) FROM event_assignments ea WHERE ea.event_id = e.id) AS assignments
    FROM calendar_events e
    WHERE e.external_source = 'google'
      AND e.external_calendar_id LIKE ? ESCAPE '\\'
      AND e.id <> ?
  `).all(`${masterExternalId.replace(/([%_\\])/g, '\\$1')}\\_%`, master.id);

  const drop     = db.get().prepare('DELETE FROM calendar_events WHERE id = ?');
  const detach   = db.get().prepare(`
    UPDATE calendar_events
    SET external_source = 'local', external_calendar_id = NULL, recurrence_rule = NULL
    WHERE id = ?
  `);
  const insException = db.get().prepare(
    'INSERT OR IGNORE INTO calendar_event_exceptions (event_id, exception_date) VALUES (?, ?)'
  );

  let removed = 0;
  let kept = 0;
  for (const row of legacy) {
    // In dieser Antwort enthalten heißt: echte Ausnahme, kein Altbestand.
    if (seen.has(row.external_calendar_id)) continue;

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
