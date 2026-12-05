// --------------------------------------------------------
// Ausgang: vorgemerkte Löschungen und Änderungen ausführen, neue lokale Termine
// hochladen und der Sofortversuch nach einer Route (flushOutbound).
// Überblick und Schichtung: server/services/google-calendar.js.
// --------------------------------------------------------

import { createLogger } from '../../logger.js';
import * as outbound from '../calendar-outbound/index.js';
import { runSerializedDb } from '../../utils/sync-lock.js';
import { outboundTimeZone, buildGoogleRequest } from './fields.js';
import {
  isReadonly, isWritableRole, isConnected, needsReauth, passOnRefusal,
  GoogleConnectionReplacedError, bindToConnection, logSuperseded, withReauthGuard,
  ensureAccessToken, loadCalendarMeta, metaFailure, enabledCalendarIds, authorizedCalendar,
  fetchEventColorMap,
} from './client.js';

/** @typedef {ReturnType<typeof import('../../db.js').get>} Connection */

const log = createLogger('Google');

// --------------------------------------------------------
// Ausgehende Löschungen und Änderungen (Issue #593)
// Vormerkung, Versuchslimit und Fehlereinordnung sind providerunabhängig und
// liegen unter calendar-outbound/; hier steht nur die Google-Ausführung.
// --------------------------------------------------------

/**
 * Kalender, in dem das Event bei Google tatsächlich liegt - aufgelöst über
 * calendar_ref_id, das Inbound wie Outbound-Push setzen. null, wenn unbekannt.
 * @param {Connection} conn
 */
export function currentGoogleCalendarId(conn, event) {
  if (!event.calendar_ref_id) return null;
  const row = conn.prepare(
    `SELECT external_id FROM external_calendars WHERE id = ? AND source = 'google'`
  ).get(event.calendar_ref_id);
  return row?.external_id || null;
}

/**
 * Google-Kalender-ID für ausgehende Operationen: der tatsächliche Kalender,
 * ersatzweise das gewählte Outbound-Ziel (Altzeilen ohne calendar_ref_id).
 * @param {Connection} conn
 */
export function googleCalendarIdForEvent(conn, event) {
  return currentGoogleCalendarId(conn, event) || event.target_google_calendar_id || null;
}

/**
 * Anzahl offener Google-Tombstones.
 * @param {Connection} conn
 */
export function pendingDeletionCount(conn) {
  return outbound.pendingDeletionCount(conn, 'google');
}

/**
 * Fehlerregel und Stopp für die Handler in calendar-outbound/queue.js (#2136): eine
 * Absage für das ganze Konto (Ratenlimit, Kontingent, 5xx, Netz) verbraucht
 * keinen Versuch und hält den Durchgang an.
 */
function googleRefusal(stop) {
  return { failureAction: outbound.googleFailureAction, onWait: (refusal) => stop.trip(refusal) };
}

/**
 * Arbeitet die vorgemerkten Löschungen bei Google ab.
 * @param {Connection} conn
 * @param {import('googleapis').calendar_v3.Calendar} calendar
 * @param {{stop?: object}} [scope] Stoppsignal des Durchgangs
 *   (`createRefusalStop`, #2136); Löschen und Ändern teilen sich eines.
 * @returns {Promise<number>} erledigte Tombstones
 */
export async function processPendingDeletions(conn, calendar, { stop = outbound.createRefusalStop() } = {}) {
  const rows = outbound.pendingDeletions(conn, 'google');
  if (rows.length === 0) return 0;

  let done = 0;
  for (const row of rows) {
    // Nach einer kontoweiten Absage in diesem Durchgang geht keine Anfrage
    // mehr an Google; der Auftrag bleibt ohne Versuch für den nächsten.
    if (stop.blocks()) continue;
    try {
      await calendar.events.delete({
        calendarId: row.calendar_external_id,
        eventId:    row.event_external_id,
      });
      outbound.dropDeletion(conn, row.id);
      done++;
    } catch (err) {
      passOnRefusal(err);
      // 404/410 zählen als erledigt (bei Google bereits weg), eine kontoweite
      // Absage wartet, alles andere wandert in den Retry bis zum gemeinsamen
      // Versuchslimit.
      if (outbound.handleDeletionError(conn, err, row, 'Google', googleRefusal(stop))
          && outbound.classifyOutboundError(err) === 'settled') {
        done++;
      }
    }
  }
  return done;
}

/** Anzahl der Events, die auf einen Push oder Umzug zu Google warten. */
/**
 * Lokale Termine mit Google-Ziel, die auf ihren Upload warten (#2565).
 * @param {Connection} conn
 */
function pendingUploadCount(conn) {
  return conn.prepare(`
    SELECT COUNT(*) AS c FROM calendar_events
    WHERE external_source = 'local' AND target_google_calendar_id IS NOT NULL
  `).get().c;
}

/** @param {Connection} conn */
export function pendingUpdateCount(conn) {
  return outbound.pendingUpdateCount(conn, 'google');
}

/**
 * Schiebt lokal bearbeitete, bereits gespiegelte Events zu Google.
 * @param {Connection} conn
 * @param {import('googleapis').calendar_v3.Calendar} calendar
 * @param {Record<string,string>} colorMap
 * @param {Map} metaCache
 * @param {{stop?: object}} [scope] Stoppsignal des Durchgangs (#2136)
 * @returns {Promise<number>} erfolgreich gepushte Events
 */
export async function processPendingUpdates(conn, calendar, colorMap = {}, metaCache = new Map(), { stop = outbound.createRefusalStop() } = {}) {
  const events = outbound.pendingUpdates(conn, 'google');
  if (events.length === 0) return 0;

  const clear     = (/** @type {number} */ id) => outbound.clearOutbound(conn, id);
  const clearMove = (/** @type {number} */ id, /** @type {string|undefined} */ handled = undefined) => outbound.clearOutboundMove(conn, id, handled);
  // Nach dem Umzug zeigt die Zeile auf den Zielkalender. Ohne das ginge ein
  // späteres Löschen an den alten Kalender und liefe dort ins Leere, während der
  // Termin in Google stehen bliebe. Die Vormerkung dieses Umzugs fällt gleich mit,
  // eine während des Aufrufs neu vorgemerkte bleibt stehen (über sie entscheidet
  // settleOutbound). Bliebe die erledigte bis nach dem Patch liegen, räumte sie
  // bei einem scheiternden Patch erst der nächste Lauf per clearOutboundMove ab -
  // und der setzt dabei den Fehlversuchszähler des Patches zurück.
  const applyMove = conn.prepare(`
    UPDATE calendar_events
    SET calendar_ref_id = ?, external_calendar_id = ?,
        outbound_move_to = CASE WHEN outbound_move_to = ? THEN NULL ELSE outbound_move_to END
    WHERE id = ?
  `);

  const handleError = (err, event, what, giveUp) =>
    outbound.handleUpdateError(conn, err, event, what, 'Google', giveUp, googleRefusal(stop));

  // Ein gescheiterter Metadaten-Abruf ist kein Kalender ohne Schreibrecht:
  // calendarList.get scheitert auch an Netz, Token-Refresh oder Ratenlimit. Eine
  // deshalb verworfene Vormerkung erreichte Google nie, und kein Inbound brächte den
  // Unterschied zurück. Es gilt dieselbe Regel wie für einen gescheiterten Aufruf:
  // verworfen wird nur bei 404/410 (nicht mehr zugänglich), 400 oder verbrauchten
  // Versuchen. `now` ist der nachgeladene Stand, dessen Zähler gilt. Eine
  // kontoweite Absage kommt hier nicht mehr an (`refusedForAccount`).
  // @returns {boolean} true, wenn der Termin auf den nächsten Lauf wartet
  const waitsForMeta = (now, calendarId) => {
    const err = metaFailure(metaCache, calendarId);
    if (!err || outbound.googleFailureAction(err, now.outbound_attempts) !== 'retry') return false;
    outbound.failOutbound(conn, now.id);
    log.warn(`Calendar metadata for ${calendarId} is unavailable, outbound work for event ${now.id} stays queued (attempt ${now.outbound_attempts + 1}):`, err.message);
    return true;
  };

  // Scheiterte der Metadaten-Abruf an einer Absage für das ganze Konto
  // (Ratenlimit, 5xx, Netz), wartet der Termin ohne Versuch, und der Durchgang
  // hält an (#2136) - gleich, ob der Termin inzwischen anders vorgemerkt ist.
  // @returns {boolean} true, wenn der Durchgang damit anhält
  const refusedForAccount = (calendarId, eventId) => {
    const err = metaFailure(metaCache, calendarId);
    if (!err || !outbound.isGoogleAccountWideRefusal(err)) return false;
    stop.trip(err);
    log.warn(`Calendar metadata for ${calendarId} was refused for the whole account, outbound work for event ${eventId} waits without using up an attempt:`, err.message);
    return true;
  };

  let done = 0;
  for (const event of events) {
    // Je Termin, nicht einmal je Liste: nach der ersten kontoweiten Absage geht
    // aus diesem Durchgang keine Anfrage mehr an Google (#2136). Jede Absage
    // weiter unten beendet ihren Termin mit `continue`, deshalb genügt die
    // Probe hier vor der ersten Anfrage des nächsten.
    if (stop.blocks()) continue;
    let calendarId = googleCalendarIdForEvent(conn, event);
    let eventId    = event.external_calendar_id;
    if (!calendarId) {
      log.warn(`No Google calendar known for event ${event.id}, outbound work skipped.`);
      clear(event.id);
      continue;
    }

    const meta = await loadCalendarMeta(conn, calendar, calendarId, metaCache);
    if (!meta && refusedForAccount(calendarId, event.id)) continue;
    if (!isWritableRole(meta?.role ?? null)) {
      const now = outbound.reloadEvent(conn, event.id);
      if (!now) continue; // parallel gelöscht - der Tombstone-Pfad übernimmt
      if (!meta && waitsForMeta(now, calendarId)) continue;
      log.warn(`Calendar ${calendarId} has no writable role (role=${meta?.role ?? null}), skipping outbound work for event ${event.id}.`);
      clear(event.id);
      continue;
    }
    // Zeigt nach einem Umzug auf den Zielkalender - dessen Zone gilt für den Patch.
    let activeMeta = meta;
    // Der Umzug, den dieser Lauf bei Google ausgeführt hat.
    let movedTo = null;

    // ── Umzug in einen anderen Kalender (events.move) ────────────────────────
    const moveTo = event.outbound_move_to;
    if (moveTo && moveTo !== calendarId) {
      const destMeta = await loadCalendarMeta(conn, calendar, moveTo, metaCache);
      if (!destMeta && refusedForAccount(moveTo, event.id)) continue;
      if (!isWritableRole(destMeta?.role ?? null)) {
        const now = outbound.reloadEvent(conn, event.id);
        if (!now) continue; // parallel gelöscht - der Tombstone-Pfad übernimmt
        // Während des Abrufs anders gewählt: das Urteil über dieses Ziel betrifft
        // den neuen Umzug nicht, über ihn entscheidet der nächste Lauf.
        if (now.outbound_move_to === moveTo) {
          // Wie ein gescheiterter Umzug: nicht im alten Kalender patchen.
          if (!destMeta && waitsForMeta(now, moveTo)) continue;
          // Der Zielkalender bleibt unangetastet: nur die Vormerkung fällt weg,
          // der Termin bleibt in Google, wo er ist.
          log.warn(`Destination calendar ${moveTo} has no writable role (role=${destMeta?.role ?? null}), keeping event ${event.id} in ${calendarId}.`);
          clearMove(event.id);
        }
      } else {
        // `moveTo` stammt aus der Auswahl; seitdem lagen die Metadaten-Abrufe von
        // Quelle und Ziel. Nennt der Termin jetzt ein anderes Ziel oder keins mehr,
        // geht in diesem Lauf nichts hinaus, der nächste entscheidet (#2944).
        const now = outbound.reloadEvent(conn, event.id);
        if (!now || now.outbound_move_to !== moveTo) continue;
        try {
          const moved = await calendar.events.move({
            calendarId,
            eventId:     event.external_calendar_id,
            destination: moveTo,
          });
          eventId    = moved?.data?.id || event.external_calendar_id;
          calendarId = moveTo;
          activeMeta = destMeta;
          applyMove.run(destMeta.refId, eventId, moveTo, event.id);
          movedTo = moveTo;
        } catch (err) {
          passOnRefusal(err);
          // Der Umzug ist die Voraussetzung für den Patch im Zielkalender -
          // hier abbrechen, statt im alten Kalender zu patchen. Wird der Umzug
          // aufgegeben, bleibt eine vorgemerkte Feldänderung für den nächsten
          // Lauf bestehen.
          // Geurteilt wird am nachgeladenen Stand: eine Bearbeitung während des
          // Aufrufs hat den Zähler zurückgesetzt, und ein inzwischen anders
          // gewähltes Ziel ist ein neuer Umzug, der mit diesem nicht fallen darf.
          const now = outbound.reloadEvent(conn, event.id);
          if (now?.outbound_move_to === moveTo) handleError(err, now, 'move', clearMove);
          // Ohne Urteil über den Termin hält eine kontoweite Absage den
          // Durchgang trotzdem an (#2136).
          else if (outbound.isGoogleAccountWideRefusal(err)) stop.trip(err);
          continue;
        }
      }
    } else if (moveTo) {
      // Ziel == aktueller Kalender: nichts zu tun (z. B. Umzug bereits erfolgt).
      // Nur diese Vormerkung fällt: ein während des Metadaten-Abrufs gewähltes
      // Ziel ist ein neuer Umzug (#2944).
      clearMove(event.id, moveTo);
    }

    // ── Geänderte Felder pushen (events.patch) ───────────────────────────────
    // Frisch nachladen: zwischen der Auswahl oben und hier liegt mindestens ein
    // await, in dem eine weitere Bearbeitung eingetroffen sein kann. Sonst ginge
    // der ältere Stand raus. Auch ob überhaupt gepatcht wird, entscheidet dieser
    // Stand: eine Bearbeitung während des Umzugs geht so noch im Zielkalender
    // hinaus, statt auf den nächsten Lauf zu warten.
    const fresh = outbound.reloadEvent(conn, event.id);
    if (!fresh) continue; // parallel gelöscht - der Tombstone-Pfad übernimmt

    // Das Ziel, auf dem der Umzug beruhte, steht in der Auswahl: `fresh` kommt erst
    // nach events.move und kennt einen Zielwechsel währenddessen schon.
    if (!fresh.outbound_dirty) {
      if (movedTo) {
        outbound.settleOutbound(conn, fresh, movedTo, event);
        done++;
      }
      continue;
    }

    try {
      const { body: gEvent, snapshot } = buildGoogleRequest(conn, fresh, colorMap, outboundTimeZone(conn, activeMeta?.timeZone));
      await calendar.events.patch({ calendarId, eventId, requestBody: gEvent });
      // Während des Patches Eingetroffenes bleibt vorgemerkt. Der Schnappschuss
      // (#1956) geht im selben Schreibvorgang.
      outbound.settleOutbound(conn, fresh, movedTo, event, { snapshot });
      done++;
    } catch (err) {
      passOnRefusal(err);
      // Mit dem Zähler des nachgeladenen Stands: eine Bearbeitung seit der Auswahl
      // hat ihn zurückgesetzt und bekommt ihre eigenen Versuche.
      handleError(err, fresh, 'update', clear);
    }
  }
  return done;
}

/**
 * Sofortiger Best-Effort-Durchlauf direkt nach einer lokalen Änderung oder
 * Löschung, damit Google nicht erst beim nächsten Sync-Intervall nachzieht.
 * Fehler sind unkritisch - die Vormerkung bleibt stehen und der Sync holt nach.
 * @returns {Promise<{deleted:number,updated:number}>}
 */
export async function flushOutbound({ createCalendar = authorizedCalendar } = {}) {
  return runSerializedDb('google', 'flush', (conn) => runFlushOutbound(conn, createCalendar));
}

/** @param {Connection} conn */
async function runFlushOutbound(conn, createCalendar) {
  const idle = { deleted: 0, updated: 0 };
  if (!isConnected(conn) || isReadonly(conn) || needsReauth(conn)) return idle;

  const hasDeletions = pendingDeletionCount(conn) > 0;
  const hasUpdates   = pendingUpdateCount(conn) > 0;
  const hasUploads   = pendingUploadCount(conn) > 0;
  if (!hasDeletions && !hasUpdates && !hasUploads) return idle;

  try {
    return await withReauthGuard(conn, (track) =>
      runFlushWith(conn, () => track(createCalendar(conn)), hasDeletions, hasUpdates, hasUploads));
  } catch (err) {
    if (!(err instanceof GoogleConnectionReplacedError)) throw err;
    logSuperseded('Outbound pass');
    return idle;
  }
}

/** @param {Connection} conn */
async function runFlushWith(conn, createCalendar, hasDeletions, hasUpdates, hasUploads = false) {
  const { calendar } = bindToConnection(conn, createCalendar());
  await ensureAccessToken(calendar);
  // Ein Stoppsignal für Löschen und Ändern (#2136).
  const stop = outbound.createRefusalStop();
  const metaCache = new Map();
  const deleted = hasDeletions ? await processPendingDeletions(conn, calendar, { stop }) : 0;
  const colorMap = (hasUpdates || hasUploads) && !stop.blocks() ? await fetchEventColorMap(calendar) : {};
  const updated = hasUpdates && !stop.blocks()
    ? await processPendingUpdates(conn, calendar, colorMap, metaCache, { stop })
    : 0;
  // Neu angelegte Termine (#2565), mit derselben Schleife wie im Lauf. Nach
  // einer kontoweiten Absage geht auch hier nichts mehr hinaus.
  if (hasUploads && !stop.blocks()) {
    await uploadLocalEvents(conn, calendar, enabledCalendarIds(conn), colorMap, metaCache);
  }
  return { deleted, updated };
}

/**
 * Lädt die lokalen Termine mit Google-Ziel hoch. EINE Schleife für den
 * Sync-Lauf und den Sofortversuch (#2565): vorher lief sie nur im Lauf, und ein
 * neu angelegter Termin kam erst mit dem nächsten Intervall an, obwohl die Doku
 * den Versuch beim Speichern zusagt. Der Aufrufer prüft vorher den
 * Nur-Lesen-Modus.
 * @param {Connection} conn
 * @returns {Promise<object[]>} die Kandidaten, die die Schleife vorfand
 */
export async function uploadLocalEvents(conn, calendar, calendarIds, eventColorMap, metaCache) {
  const localEvents = conn.prepare(`
    SELECT * FROM calendar_events
    WHERE external_source = 'local' AND target_google_calendar_id IS NOT NULL
  `).all();

  const activeIds = new Set(calendarIds);
  for (const event of localEvents) {
    const targetId = event.target_google_calendar_id;
    if (!activeIds.has(targetId)) {
      log.warn(`Target calendar ${targetId} not active, skipping event ${event.id}.`);
      continue;
    }
    // Metadaten-Abruf fehlgeschlagen (meta === null) zählt als nicht schreibbar.
    const meta = await loadCalendarMeta(conn, calendar, targetId, metaCache);
    const role = meta?.role ?? null;
    if (!isWritableRole(role)) {
      log.warn(`Target calendar ${targetId} has no writable role (role=${role}), skipping event ${event.id}.`);
      continue;
    }
    try {
      const { body: gEvent, snapshot } = buildGoogleRequest(conn, event, eventColorMap, outboundTimeZone(conn, meta?.timeZone));
      const created = await calendar.events.insert({ calendarId: targetId, requestBody: gEvent });
      // refId aus den Metadaten: trägt Name und Farbe des Kalenders statt der
      // rohen ID als Notnamen.
      const calRefId = meta.refId;
      // `color_modified` mit hoch: die gerade hinausgegangene Farbe ist unsere.
      // Die elf `colorId`s sind eine verlustbehaftete Abbildung des Hex-Werts -
      // ohne das Flag holte der nächste Inbound-Lauf die gemappte Farbe zurück
      // und ersetzte damit die gewählte (#899).
      // Gebucht wird gegen den Stand NACH dem await (#1926), und zwar in dem
      // einen Schreibvorgang selbst: Spiegel wird nur die Zeile, die die
      // Auswahl oben JETZT noch für diesen Kalender nennte. Wer inzwischen
      // gelöscht wurde, sein Ziel gewechselt oder es für einen lokalen
      // Kalender aufgegeben hat, bleibt, wie er ist - gebucht verlöre er den
      // lokalen Kalender und stünde bei Google, obwohl ihn dort niemand mehr
      // haben will. Der gerade angelegte Termin wird dann zum Löschen
      // vorgemerkt; die Löschroute tut das für eine lokale Zeile nicht.
      //
      // Wer inzwischen BEARBEITET wurde (#1932), wird Spiegel und im selben
      // Schreibvorgang als geändert vorgemerkt: bei Google liegt der Stand,
      // aus dem die Anfrage gebaut wurde, und eine lokale Zeile merkt in der
      // Route nichts vor. Als sauberer Spiegel ginge die Bearbeitung nie
      // hinaus, und der nächste Inbound überschriebe sie mit dem alten Stand.
      // Verglichen wird wie bei CalDAV und Apple (`bookEventUpload`) über die
      // gespiegelten Felder; zwischen Nachlesen und Schreiben liegt kein await.
      const now    = outbound.reloadEvent(conn, event.id);
      const edited = now && outbound.mirroredFieldsChanged(event, now) ? 1 : 0;
      const booked = conn.prepare(`
        UPDATE calendar_events
        SET external_calendar_id = ?, external_source = 'google', local_calendar_id = NULL, calendar_ref_id = ?,
            color_modified = CASE WHEN color IS NOT NULL THEN 1 ELSE color_modified END,
            outbound_dirty = CASE WHEN ? = 1 THEN 1 ELSE outbound_dirty END,
            outbound_attempts = CASE WHEN ? = 1 THEN 0 ELSE outbound_attempts END,
            outbound_snapshot = ?
        WHERE id = ? AND external_source = 'local' AND target_google_calendar_id = ?
      `).run(created.data.id, calRefId, edited, edited, snapshot, event.id, targetId).changes > 0;
      if (!booked) {
        outbound.queueDeletion(conn, { source: 'google', calendarExternalId: targetId, eventExternalId: created.data.id });
        log.info(`Event ${event.id} stopped waiting for its upload to ${targetId} while it was in flight, queued the deletion of the created entry.`);
      }
    } catch (err) {
      passOnRefusal(err);
      log.error(`Outbound error for event ${event.id}:`, err.message);
    }
  }
  return localEvents;
}
