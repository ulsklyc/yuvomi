// --------------------------------------------------------
// Ausgehende Kalender-Operationen: die Vormerkung (#593, S4).
//
// Löschen → Zeile in calendar_pending_deletions (überlebt das gelöschte Event)
// Ändern  → calendar_events.outbound_dirty
// Umzug   → calendar_events.outbound_move_to
//
// Synchron und ohne Provider-Importe: die Vormerkung läuft im Route-Handler,
// noch vor dem lokalen DELETE. Überblick: server/services/calendar-outbound.js.
// --------------------------------------------------------

import { createLogger } from '../../logger.js';
import { appleCredentials } from '../apple-credentials.js';
import { isAccountWideRefusal } from '../../utils/caldav-client.js';
import { HttpError } from '../../utils/http-error.js';
import { sharedObjectOf } from './shared-object.js';
import {
  MAX_OUTBOUND_ATTEMPTS, OUTBOUND_SOURCES, mirroredFieldsChanged, outboundFailureAction, sameCalendarUrl,
} from './policy.js';
import { rowsLeavingIcloud } from './leaving.js';
import { forgetSupersededCuts } from '../caldav-occurrence-delete.js';

/** @typedef {ReturnType<typeof import('../../db.js').get>} Connection */

const log = createLogger('CalendarOutbound');

// --------------------------------------------------------
// Vormerkung: Löschung
// --------------------------------------------------------

/**
 * Konto-Filter einer Abfrage, die Arbeit AUSGIBT (#1860). Für 'caldav' ist das
 * Konto Pflicht: ein Durchgang arbeitet für genau ein Konto, und eine Liste
 * über alle Konten hinweg gäbe ihm die Arbeit der anderen in die Hand. Fehlt
 * es, ist das ein Fehler im Aufrufer - er wird gemeldet, und die Abfrage
 * liefert nichts.
 *
 * @returns {{sql: string, args: Array}|null} null = nichts ausgeben
 */
function accountFilter(source, accountId, caller) {
  if (source !== 'caldav') return { sql: '', args: [] };
  if (accountId == null) {
    log.error(`${caller}('caldav') was called without an account. This is a bug in the caller; nothing is returned.`);
    return null;
  }
  return { sql: ' AND caldav_account_id = ?', args: [accountId] };
}

/**
 * Konto-Filter einer Abfrage, die nur ZÄHLT. Ohne Konto zählt sie für 'caldav'
 * alles, was überhaupt einem Konto gehört - die Frage "gibt es für diesen
 * Anbieter Arbeit?" stellt die Fassade unten, bevor sie ihn lädt. Was keinem
 * Konto gehört, wird nie gesendet und zählt deshalb nicht mit.
 */
function accountCountFilter(source, accountId) {
  if (source !== 'caldav') return { sql: '', args: [] };
  if (accountId == null) return { sql: ' AND caldav_account_id IS NOT NULL', args: [] };
  return { sql: ' AND caldav_account_id = ?', args: [accountId] };
}

/**
 * Legt einen Tombstone an. Idempotent über den UNIQUE-Index.
 *
 * Ein CalDAV-Tombstone trägt das Konto, über das er gesendet wird (#1860).
 * Ohne Konto entsteht keiner: es gäbe keinen Server, an den er gehen dürfte.
 *
 * `etag` (#1883) macht den Auftrag BEDINGT: er gilt dem Objekt an `objectUrl`
 * in genau diesem Stand und fällt, sobald dort etwas anderes liegt. Ohne ETag
 * gilt er dem Termin, gleich in welchem Stand - so merkt die Löschroute vor,
 * denn wer in Yuvomi löscht, will den Termin fort haben. Ein ETag ohne Adresse
 * bedingt nichts und wird nicht gespeichert.
 *
 * Trifft ein Auftrag ohne ETag auf einen bedingten, gilt danach der
 * unbedingte: die Bedingung fällt. Löscht der Nutzer den Termin, fällt sie
 * auch an den Aufträgen derselben UID in anderen Kalendern
 * (`queueEventDeletion`). Umgekehrt bekommt ein bestehender Auftrag
 * nachträglich keine - Adresse und ETag benennen zusammen EIN Objekt, und die
 * Adresse des bestehenden bleibt.
 * @param {Connection} conn
 * @returns {boolean} true, wenn eine Löschung vorgemerkt ist
 */
export function queueDeletion(conn, { source, calendarExternalId, eventExternalId, objectUrl = null, accountId = null, etag = null }) {
  if (!source || !eventExternalId) return false;
  if (!calendarExternalId && !objectUrl) return false;
  const state = objectUrl && etag ? String(etag) : null;

  if (source === 'caldav') {
    if (accountId == null) {
      log.error("queueDeletion('caldav') was called without an account. This is a bug in the caller; nothing is queued.");
      return false;
    }
    // Konto UND Adresse eines Auftrags gehören zusammen: sie benennen EIN
    // Objekt auf EINEM Server. Trifft ein neuer Auftrag auf einen bestehenden
    // (gleiche UID in gleichem Kalender), bleibt der bestehende unangetastet
    // und der neue füllt nur, was dort noch fehlt - nie die Adresse des einen
    // mit dem Konto des anderen paaren. Fehlt die Adresse, findet der Lauf das
    // Objekt über seinen Abruf (`processPendingDeletions`).
    conn.prepare(`
      INSERT INTO calendar_pending_deletions
        (source, calendar_external_id, event_external_id, object_url, caldav_account_id, etag)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(source, calendar_external_id, event_external_id)
        DO UPDATE SET object_url = COALESCE(object_url, excluded.object_url),
                      caldav_account_id = COALESCE(caldav_account_id, excluded.caldav_account_id),
                      etag = CASE WHEN excluded.etag IS NULL THEN NULL ELSE etag END
    `).run(source, calendarExternalId || '', eventExternalId, objectUrl, accountId, state);
    return true;
  }

  // Hier gewinnt die neue Adresse, also auch ihr Stand; ohne neue Adresse ist
  // der neue Auftrag unbedingt, und die Bedingung fällt.
  conn.prepare(`
    INSERT INTO calendar_pending_deletions (source, calendar_external_id, event_external_id, object_url, etag)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(source, calendar_external_id, event_external_id)
      DO UPDATE SET object_url = COALESCE(excluded.object_url, object_url),
                    etag = excluded.etag
  `).run(source, calendarExternalId || '', eventExternalId, objectUrl, state);
  return true;
}

/**
 * @param {Connection} conn
 * @param {{accountId?: number|null}} [scope] für 'caldav' Pflicht
 */
export function pendingDeletions(conn, source, { accountId = null } = {}) {
  const filter = accountFilter(source, accountId, 'pendingDeletions');
  if (!filter) return [];
  return conn.prepare(`
    SELECT id, calendar_external_id, event_external_id, object_url, attempts, etag
    FROM calendar_pending_deletions
    WHERE source = ?${filter.sql}
    ORDER BY id
  `).all(source, ...filter.args);
}

/** @param {Connection} conn */
export function pendingDeletionCount(conn, source, { accountId = null } = {}) {
  const filter = accountCountFilter(source, accountId);
  return conn.prepare(
    `SELECT COUNT(*) AS c FROM calendar_pending_deletions WHERE source = ?${filter.sql}`
  ).get(source, ...filter.args).c;
}

/**
 * Ist für diese externe Event-ID eine Löschung offen? Schützt den Inbound.
 * @param {Connection} conn
 */
export function hasPendingDeletion(conn, source, eventExternalId, { accountId = null } = {}) {
  const filter = accountFilter(source, accountId, 'hasPendingDeletion');
  if (!filter) return false;
  return !!conn.prepare(
    `SELECT 1 FROM calendar_pending_deletions WHERE source = ? AND event_external_id = ?${filter.sql}`
  ).get(source, eventExternalId, ...filter.args);
}

/**
 * Alle offenen Tombstone-UIDs eines Providers als Set - einmal je Sync-Lauf statt
 * einer Abfrage pro eingehendem Termin, was bei großen Kalendern messbar ist.
 * Für 'caldav' je Konto: die Löschung in einem Konto sagt nichts über den
 * Termin, den ein anderes unter derselben UID führt.
 *
 * Ein Lesefehler wirft (#3181). "Keine offenen Löschungen" wäre hier die
 * falsche Antwort: der Inbound legte den gelöschten Termin wieder an.
 * @param {Connection} conn
 */
export function pendingDeletionUids(conn, source, { accountId = null } = {}) {
  const filter = accountFilter(source, accountId, 'pendingDeletionUids');
  if (!filter) return new Set();
  return new Set(
    conn.prepare(
      `SELECT event_external_id FROM calendar_pending_deletions WHERE source = ?${filter.sql}`
    ).all(source, ...filter.args).map((r) => r.event_external_id)
  );
}

/**
 * Dieselbe Frage wie `pendingDeletionUids`, aber je OBJEKT statt je UID: steht
 * für dieses Objekt eine Löschung aus (#1861)?
 *
 * Eine UID allein sagt das nicht. Derselbe Termin kann in zwei Kalendern eines
 * Kontos liegen - nach einem Umzug, dessen Quelle das Löschen abgelehnt hat.
 * Der Auftrag gilt dann genau dem Objekt in der Quelle; über die UID verdeckte
 * er auch die Kopie im Ziel, und der Abruf sähe deren Änderungen nicht mehr.
 *
 * Ein Auftrag nennt seinen Kalender, und der entscheidet. Nur wo er fehlt,
 * entscheidet die Adresse, und zwar wörtlich: gleiche Adresse oder nicht. Ist
 * eine der beiden Adressen unbekannt, bleibt das Objekt verdeckt - lieber eine
 * Runde zu lang verborgen als ein gelöschter Termin, der zurückkommt.
 *
 * Ein BEDINGTER Auftrag (`isConditionalDeletion`, #1883) verdeckt enger: nur
 * das Objekt an seiner Adresse, und nur in dem Stand, für den er vorgemerkt
 * wurde. Liegt der Termin dort inzwischen anders oder im selben Kalender unter
 * einer anderen Adresse, ist das nicht mehr der Rest eines Umzugs, sondern der
 * Termin selbst (auf einem anderen Gerät zurückgelegt): der Abruf übernimmt
 * ihn, und `processPendingDeletions` verwirft den Auftrag im selben Lauf.
 * Liefert der Server zu dem Objekt keinen ETag, bleibt es verdeckt; dann
 * entscheidet die Vorbedingung am DELETE.
 *
 * Ein Lesefehler wirft wie bei pendingDeletionUids (#3181).
 *
 * @param {Connection} conn
 * @returns {(uid: string, calendarUrl: string, objectUrl?: string|null, etag?: string|null) => boolean}
 */
export function pendingDeletionGuard(conn, source, { accountId = null } = {}) {
  const filter = accountFilter(source, accountId, 'pendingDeletionGuard');
  if (!filter) return () => false;
  const rows = conn.prepare(`
    SELECT event_external_id, calendar_external_id, object_url, etag
    FROM calendar_pending_deletions WHERE source = ?${filter.sql}
  `).all(source, ...filter.args);
  const byUid = new Map();
  for (const row of rows) {
    if (!byUid.has(row.event_external_id)) byUid.set(row.event_external_id, []);
    byUid.get(row.event_external_id).push(row);
  }
  return (uid, calendarUrl, objectUrl = null, etag = null) => (byUid.get(uid) || []).some((row) => {
    if (row.calendar_external_id && row.calendar_external_id !== calendarUrl) return false;
    if (isConditionalDeletion(row) && objectUrl) {
      return row.object_url === objectUrl && (!etag || row.etag === etag);
    }
    if (row.calendar_external_id) return true;
    if (!row.object_url || !objectUrl) return true;
    return row.object_url === objectUrl;
  });
}

/**
 * Gilt dieser Auftrag nur einem Objekt in einem bestimmten Stand (#1883)?
 * Dazu braucht er beides, Adresse und ETag.
 */
export function isConditionalDeletion(row) {
  return !!(row?.etag && row?.object_url);
}

/**
 * Merkt eine Löschung vor, deren erster Versuch gerade abgelehnt wurde (#1861):
 * die Quelle eines Umzugs, die ihr Objekt nicht hergibt. Die Absage zählt als
 * Versuch, wie bei jeder anderen abgelehnten Löschung - und wie dort nur,
 * wenn sie am Eintrag hängt (`davFailureAction`, #1863). Eine kontoweite
 * Absage (`isAccountWideRefusal`) steht als Fehlertext am Auftrag, ohne einen
 * Versuch zu verbrauchen.
 *
 * Steht für dieselbe UID in demselben Kalender schon ein Auftrag DESSELBEN
 * Kontos, behält er seine Adresse (`queueDeletion`) und zählt die Absage; der
 * Lauf findet das Objekt über seinen Abruf, auch wenn die ältere Adresse nicht
 * mehr stimmt.
 *
 * Gehört der bestehende Auftrag einem ANDEREN CalDAV-Konto (zwei Konten
 * führen denselben Kalender), bleibt er unberührt: weder Zähler noch
 * Fehlertext noch Adresse. Der Schlüssel der Tabelle kennt das Konto nicht,
 * einen zweiten Auftrag kann dieses Konto also nicht anlegen - dann `false`,
 * und der Aufrufer lässt seine eigene Arbeit offen.
 *
 * `target.etag` (#1883): der Stand des Objekts, an das das abgelehnte DELETE
 * ging. Mit ihm wartet der Auftrag nur auf dieses Objekt in diesem Stand.
 *
 * @param {Connection} conn
 * @returns {boolean} true, wenn die Absage an einem Auftrag dieses Kontos vermerkt ist
 */
export function queueRefusedDeletion(conn, target, err) {
  const forCaldav = target.source === 'caldav';
  const key = [target.source, target.calendarExternalId || '', target.eventExternalId];
  if (forCaldav) {
    // Lesen und Schreiben ohne await dazwischen.
    const existing = conn.prepare(`
      SELECT caldav_account_id FROM calendar_pending_deletions
      WHERE source = ? AND calendar_external_id = ? AND event_external_id = ?
    `).get(...key);
    if (existing && existing.caldav_account_id != null && existing.caldav_account_id !== target.accountId) return false;
  }
  if (!queueDeletion(conn, target)) return false;
  const counts = isAccountWideRefusal(err) ? 0 : 1;
  conn.prepare(`
    UPDATE calendar_pending_deletions SET attempts = attempts + ?, last_error = ?
    WHERE source = ? AND calendar_external_id = ? AND event_external_id = ?${forCaldav ? ' AND caldav_account_id = ?' : ''}
  `).run(counts, String(err?.message || err).slice(0, 500), ...key, ...(forCaldav ? [target.accountId] : []));
  return true;
}

/**
 * Nimmt den Löschauftrag für das Objekt eines Termins in EINEM Kalender zurück
 * (#1861): der Termin ist gerade dorthin gezogen, sein Objekt dort ist also
 * gewollt. Ohne das träfe ein Auftrag aus einem früheren Umzug in die
 * Gegenrichtung genau dieses Objekt, und der Termin wäre überall fort.
 * Für 'caldav' nur der Auftrag des Kontos, das umgezogen hat.
 * @param {Connection} conn
 */
export function dropDeletionsIn(conn, { source, calendarExternalId, eventExternalId, accountId = null }) {
  if (!source || !calendarExternalId || !eventExternalId) return 0;
  const filter = accountFilter(source, accountId, 'dropDeletionsIn');
  if (!filter) return 0;
  return Number(conn.prepare(`
    DELETE FROM calendar_pending_deletions
    WHERE source = ? AND calendar_external_id = ? AND event_external_id = ?${filter.sql}
  `).run(source, calendarExternalId, eventExternalId, ...filter.args).changes) || 0;
}

/**
 * Räumt CalDAV-Löschaufträge ab, die keinem Konto gehören (#1860): Bestand,
 * den Migration 238 nicht sicher zuordnen konnte. Es gibt kein Konto, über das
 * sie gesendet werden dürften, und ohne dieses Abräumen blieben sie für immer
 * liegen. Der Termin kann danach einmal zurückkommen.
 * @param {Connection} conn
 * @returns {number} Zahl der abgeräumten Aufträge
 */
export function dropDeletionsWithoutAccount(conn) {
  let removed = 0;
  try {
    removed = Number(conn.prepare(
      "DELETE FROM calendar_pending_deletions WHERE source = 'caldav' AND caldav_account_id IS NULL"
    ).run().changes) || 0;
  } catch (err) {
    log.warn(`Pending deletions are not readable (${err.message}); nothing was cleared.`);
    return 0;
  }
  if (removed) {
    log.warn(`Dropped ${removed} pending deletion(s) that belong to no CalDAV account; the event(s) may come back once.`);
  }
  return removed;
}

/**
 * Räumt die Löschaufträge ab, deren Kalender es auf dem Server nicht mehr gibt
 * (#1884): mit dem Kalender ist auch das Objekt fort, der Auftrag hat sein
 * Ziel erreicht. Ohne das wartete er für immer - der Lauf liest einen
 * verschwundenen Kalender nie wieder (er schaltet ihn ab), und ein Auftrag
 * ohne gespeicherte Adresse hat keinen anderen Weg.
 *
 * `keep`: Aufträge, über die der Aufrufer selbst entscheidet (Termine, die
 * iCloud verlassen: ihre Zeile ist noch da, icloud-removal.js).
 *
 * `listedUrls` ist die Auflistung DIESES Laufs und muss vom Aufrufer als
 * brauchbar befunden sein: eine leere gilt bei allen Anbietern als
 * unvollständige Antwort, nicht als leeres Konto, und darf hier nicht ankommen.
 * Dieselbe Auflistung schaltet auch einen eingeschalteten Kalender ab, der in
 * ihr fehlt. Verglichen wird ohne Rücksicht auf den Schlussstrich.
 *
 * Ohne Anfrage an den Server. Taucht der Kalender doch wieder auf (die
 * Auflistung war unvollständig), kann der gelöschte Termin einmal zurückkommen.
 *
 * @param {Connection} conn
 * @param {string} source 'caldav' | 'apple'
 * @param {object} p
 * @param {number} [p.accountId]  bei CalDAV das Konto, dessen Auflistung das ist
 * @param {Iterable<string>} p.listedUrls  jede Collection, die der Server nennt
 * @param {(row: any) => boolean} [p.keep]
 * @returns {number} abgeräumte Aufträge
 */
export function dropDeletionsOfMissingCalendars(conn, source, { accountId = null, listedUrls, keep = () => false }) {
  const listed = [...(listedUrls || [])];
  if (listed.length === 0) return 0;
  let rows;
  try {
    rows = pendingDeletions(conn, source, { accountId });
  } catch (err) {
    log.warn(`Pending deletions are not readable (${err.message}); nothing was cleared.`);
    return 0;
  }
  const gone = new Map();
  for (const row of rows) {
    const calendarUrl = row.calendar_external_id;
    if (!calendarUrl || keep(row) || listed.some((url) => sameCalendarUrl(url, calendarUrl))) continue;
    dropDeletion(conn, row.id);
    gone.set(calendarUrl, (gone.get(calendarUrl) || 0) + 1);
  }
  let dropped = 0;
  for (const [calendarUrl, count] of gone) {
    dropped += count;
    log.warn(`[${source === 'apple' ? 'Apple' : 'CalDAV'}] Calendar ${calendarUrl} no longer exists on the server: dropped ${count} pending deletion(s) for it, its entries are gone with it.`);
  }
  return dropped;
}

/**
 * Wie viele Löschaufträge dieses Kontos warten, weil ihr Kalender abgewählt
 * ist (#1884)? Für die Meldung des Laufs.
 * @param {Connection} conn
 * @param {(calendarUrl: string) => boolean} isSelected
 */
export function deletionsWaitingForSelection(conn, source, { accountId = null, isSelected }) {
  return pendingDeletions(conn, source, { accountId })
    .filter((row) => row.calendar_external_id && !isSelected(row.calendar_external_id)).length;
}

/** @param {Connection} conn */
export function dropDeletion(conn, id) {
  conn.prepare('DELETE FROM calendar_pending_deletions WHERE id = ?').run(id);
}

/** @param {Connection} conn */
export function failDeletion(conn, id, err, { counts = true } = {}) {
  conn.prepare(
    'UPDATE calendar_pending_deletions SET attempts = attempts + ?, last_error = ? WHERE id = ?'
  ).run(counts ? 1 : 0, String(err?.message || err).slice(0, 500), id);
}

/**
 * Fehlerbehandlung einer vorgemerkten Löschung, geteilt von allen Providern.
 * Die Wege über CalDAV geben `davFailureAction` mit, Google
 * `googleFailureAction`, und mit `onWait`, was eine kontoweite Absage anhält
 * (#1863, #2136).
 * @param {Connection} conn
 * @returns {boolean} true, wenn der Tombstone erledigt (oder aufgegeben) ist
 */
export function handleDeletionError(conn, err, row, provider, { failureAction = outboundFailureAction, onWait = null } = {}) {
  const action = failureAction(err, row.attempts);
  if (action === 'settled') {
    dropDeletion(conn, row.id);
    return true;
  }
  if (action === 'wait') {
    onWait?.(err);
    failDeletion(conn, row.id, err, { counts: false });
    log.warn(`[${provider}] Remote deletion of ${row.event_external_id} was refused for the whole account, it waits without using up an attempt:`, err.message);
    return false;
  }
  const attempts = row.attempts + 1;
  failDeletion(conn, row.id, err);
  if (action === 'give-up') {
    log.error(`[${provider}] Giving up on remote deletion of ${row.event_external_id} after ${attempts} attempt(s):`, err.message);
    dropDeletion(conn, row.id);
    return true;
  }
  log.warn(`[${provider}] Remote deletion failed for ${row.event_external_id} (attempt ${attempts}):`, err.message);
  return false;
}

// --------------------------------------------------------
// Vormerkung: Änderung und Umzug
// --------------------------------------------------------

/**
 * Markiert ein Event für den Push und/oder den Umzug.
 *
 * Ein Umzug überlebt bewusst jede Vormerkung, die keinen kennt: COALESCE lässt die
 * bestehende Absicht stehen, damit eine Feldänderung einen wartenden Umzug nicht
 * verschluckt. Zurücknehmen lässt er sich deshalb nur ausdrücklich über
 * `cancelMove` - ein `moveTo: null` kommt gegen das COALESCE nicht an.
 *
 * @param {number} eventId
 * @param {{dirty?: boolean, moveTo?: string|null, cancelMove?: boolean}} what
 * @returns {boolean} true, wenn danach ausgehende Arbeit ansteht - nicht nur die
 *   dieses Aufrufs: nimmt er einen Umzug zurück, kann aus einem früheren,
 *   gescheiterten Versuch noch ein Push offen sein, und der Aufrufer entscheidet
 *   daran über seinen Sofortversuch.
 */
/**
 * Der Inline-Marker fuer gespiegelte Termine, deren Zeile schon in der Hand
 * ist und die ueber EINE uebergebene Verbindung geschrieben werden muss
 * (housekeeping.js, birthdays.js). Anders als `markEventOutbound` lehnt er
 * keinen schreibgeschuetzten Provider ab: der Marker ist auch der Schutz
 * davor, dass der Inbound die lokale Aenderung ueberschreibt
 * (`if (existing?.outbound_dirty) continue`).
 *
 * Nimmt ein gespiegelter CalDAV-Termin OHNE Konto (#1860) teil, wird nichts
 * vorgemerkt: er wird nie gesendet, und der Marker hielte die Zeile sonst von
 * der Uebernahme durch das naechste Konto fern. Der Aufrufer entscheidet
 * VORHER, ob ein gespiegeltes Feld sich geaendert hat; diese Funktion
 * entscheidet, OB die Zeile ueberhaupt vormerkbar ist, und schreibt dann.
 *
 * @param {object} database  die Verbindung, in der auch der Termin liegt
 * @param {{id:number, external_source:string, external_calendar_id:?string, caldav_account_id:?number}} event
 * @returns {boolean} true, wenn vorgemerkt wurde
 */
export function markInlineOutbound(database, event) {
  if (!event || !OUTBOUND_SOURCES.includes(event.external_source) || !event.external_calendar_id) return false;
  if (event.external_source === 'caldav' && event.caldav_account_id == null) return false;
  database.prepare(
    'UPDATE calendar_events SET outbound_dirty = 1, outbound_attempts = 0 WHERE id = ?'
  ).run(event.id);
  return true;
}

/** @param {Connection} conn */
export function markOutbound(conn, eventId, { dirty = false, moveTo = null, cancelMove = false } = {}) {
  if (!dirty && !moveTo && !cancelMove) return false;
  const row = conn.prepare(`
    UPDATE calendar_events
    SET outbound_dirty    = CASE WHEN ? THEN 1 ELSE outbound_dirty END,
        outbound_move_to  = CASE WHEN ? THEN NULL ELSE COALESCE(?, outbound_move_to) END,
        outbound_attempts = 0
    WHERE id = ?
    RETURNING outbound_dirty, outbound_move_to
  `).get(dirty ? 1 : 0, cancelMove ? 1 : 0, moveTo, eventId);
  return !!(row && (row.outbound_dirty || row.outbound_move_to));
}

/**
 * Ein Termin, den jemand aus iCloud nehmen will, fehlt hier, auch wenn iCloud
 * es abgelehnt hat: seine Änderungen gehen nicht mehr hinauf. Vorgemerkt
 * bleiben sie, das schützt sie vor dem Abruf, und öffnet jemand den Termin
 * wieder für alle, gehen sie nach.
 * @param {Connection} conn
 * @param {{accountId?: number|null}} [scope] für 'caldav' Pflicht
 */
export function pendingUpdates(conn, source, { accountId = null } = {}) {
  const filter = accountFilter(source, accountId, 'pendingUpdates');
  if (!filter) return [];
  const rows = conn.prepare(`
    SELECT * FROM calendar_events
    WHERE (outbound_dirty = 1 OR outbound_move_to IS NOT NULL
      OR EXISTS (SELECT 1 FROM calendar_pending_exclusions p WHERE p.event_id = calendar_events.id))
      AND external_source = ? AND external_calendar_id IS NOT NULL${filter.sql}
    ORDER BY id
  `).all(source, ...filter.args);
  if (source !== 'apple' || !rows.length) return rows;
  const leaving = rowsLeavingIcloud(conn, { refused: true });
  return rows.filter((/** @type {any} */ row) => !leaving.has(row.id));
}

/** @param {Connection} conn */
export function pendingUpdateCount(conn, source, { accountId = null } = {}) {
  if (source === 'apple') return pendingUpdates(conn, source).length;
  const filter = accountCountFilter(source, accountId);
  return conn.prepare(`
    SELECT COUNT(*) AS c FROM calendar_events
    WHERE (outbound_dirty = 1 OR outbound_move_to IS NOT NULL
      OR EXISTS (SELECT 1 FROM calendar_pending_exclusions p WHERE p.event_id = calendar_events.id))
      AND external_source = ? AND external_calendar_id IS NOT NULL${filter.sql}
  `).get(source, ...filter.args).c;
}

/**
 * Wartende Arbeit an CalDAV-Zeilen, die keinem Konto gehören (#1860): eine
 * Bearbeitung von vor Migration 238 an einer Zeile, die sie nicht sicher
 * zuordnen konnte. Gesendet wird sie nie - es gibt kein Konto, über das sie
 * hinausdürfte. Übernommen wird die Zeile aber auch nicht, solange etwas an
 * ihr wartet, sonst ginge die Bearbeitung an das Konto, das zufällig zuerst
 * ihre UID liefert.
 *
 * Damit sie nicht für immer wartet, zählt jeder Lauf einen Versuch, meldet es
 * einmal und gibt nach MAX_OUTBOUND_ATTEMPTS auf. Danach ist die Zeile sauber,
 * und das nächste Konto, das ihre UID liefert, übernimmt sie mit dem Stand des
 * Servers.
 * @param {Connection} conn
 * @returns {number} Zahl der Zeilen, an denen noch etwas wartet
 */
export function ageUpdatesWithoutAccount(conn) {
  let rows;
  try {
    rows = conn.prepare(`
      SELECT id, outbound_attempts FROM calendar_events
      WHERE external_source = 'caldav' AND caldav_account_id IS NULL
        AND (outbound_dirty = 1 OR outbound_move_to IS NOT NULL)
      ORDER BY id
    `).all();
  } catch (err) {
    log.warn(`Pending changes are not readable (${err.message}); nothing was counted.`);
    return 0;
  }
  let waiting = 0;
  for (const row of rows) {
    if (row.outbound_attempts + 1 >= MAX_OUTBOUND_ATTEMPTS) {
      log.error(`Giving up on the local change of event ${row.id} after ${row.outbound_attempts + 1} run(s): it belongs to no CalDAV account.`);
      clearOutbound(conn, row.id);
    } else {
      failOutbound(conn, row.id);
      waiting++;
    }
  }
  if (waiting) {
    log.warn(`${waiting} local change(s) wait on event(s) that belong to no CalDAV account and are not sent.`);
  }
  return waiting;
}

/**
 * Alles erledigt: Push und Umzug.
 * @param {Connection} conn
 */
export function clearOutbound(conn, eventId) {
  conn.prepare(`
    UPDATE calendar_events
    SET outbound_dirty = 0, outbound_move_to = NULL, outbound_attempts = 0
    WHERE id = ?
  `).run(eventId);
}

/**
 * Nur der Umzug fällt weg - eine gleichzeitig vorgemerkte Feldänderung soll
 * trotzdem noch rausgehen, dann eben im bisherigen Kalender.
 *
 * Mit `handled` fällt die Vormerkung nur, solange sie noch dieses Ziel nennt
 * (#2944): zwischen der Entscheidung und hier liegt oft ein await, in dem der
 * Nutzer ein anderes Ziel gewählt haben kann - das ist ein neuer Umzug.
 *
 * @param {Connection} conn
 * @param {number} eventId
 * @param {string} [handled] das Ziel, über das entschieden wurde
 */
export function clearOutboundMove(conn, eventId, handled) {
  const any = handled === undefined;
  conn.prepare(`
    UPDATE calendar_events SET outbound_move_to = NULL, outbound_attempts = 0
    WHERE id = ? AND (? = 1 OR outbound_move_to IS ?)
  `).run(eventId, any ? 1 : 0, any ? null : handled);
}

/** @param {Connection} conn */
export function failOutbound(conn, eventId) {
  conn.prepare(
    'UPDATE calendar_events SET outbound_attempts = outbound_attempts + 1 WHERE id = ?'
  ).run(eventId);
}

/**
 * Fehlerbehandlung einer ausgehenden Änderung, geteilt von allen Providern.
 * `giveUp` bestimmt, was beim Aufgeben fallen gelassen wird: beim Umzug nur die
 * Umzugs-Vormerkung (clearOutboundMove), beim Push alles (clearOutbound).
 * Die Wege über CalDAV geben `davFailureAction` mit, Google
 * `googleFailureAction`, und mit `onWait`, was eine kontoweite Absage anhält
 * (#1863, #2136).
 * @param {Connection} conn
 */
export function handleUpdateError(conn, err, event, what, provider, giveUp = (/** @type {number} */ id) => clearOutbound(conn, id), { failureAction = outboundFailureAction, onWait = null } = {}) {
  const action = failureAction(err, event.outbound_attempts);
  if (action === 'settled') {
    log.warn(`[${provider}] Event ${event.external_calendar_id} no longer exists at the provider, dropping outbound ${what}.`);
    clearOutbound(conn, event.id);
    return;
  }
  if (action === 'wait') {
    onWait?.(err);
    log.warn(`[${provider}] Outbound ${what} of event ${event.id} was refused for the whole account, it waits without using up an attempt:`, err.message);
    return;
  }
  if (action === 'give-up') {
    // giveUp setzt den Zähler ohnehin zurück, deshalb hier kein failOutbound.
    log.error(`[${provider}] Giving up on outbound ${what} of event ${event.id} after ${event.outbound_attempts + 1} attempt(s):`, err.message);
    giveUp(event.id);
    return;
  }
  const attempts = event.outbound_attempts + 1;
  failOutbound(conn, event.id);
  log.warn(`[${provider}] Outbound ${what} failed for event ${event.id} (attempt ${attempts}):`, err.message);
}

/**
 * Spalte mit dem gewählten Zielkalender eines Providers. Umzug kennt nur, wer ein
 * wählbares Ziel hat: der Apple-Legacy-Sync lädt in den ersten verfügbaren
 * Kalender, dort gibt es nichts zu wechseln.
 */
function targetFieldFor(source) {
  if (source === 'google') return 'target_google_calendar_id';
  if (source === 'caldav') return 'target_caldav_calendar_url';
  return null;
}

/**
 * Externe Kennung des Kalenders, in dem der Termin laut calendar_ref_id liegt.
 * @param {Connection} conn
 */
function currentCalendarId(conn, event) {
  if (!event.calendar_ref_id) return null;
  return conn.prepare('SELECT external_id FROM external_calendars WHERE id = ? AND source = ?')
    .get(event.calendar_ref_id, event.external_source)?.external_id ?? null;
}

/**
 * Der Event-Stand unmittelbar vor dem Provider-Aufruf; null, wenn parallel gelöscht.
 * @param {Connection} conn
 */
export function reloadEvent(conn, eventId) {
  return conn.prepare('SELECT * FROM calendar_events WHERE id = ?').get(eventId) ?? null;
}

/**
 * Schliesst die ausgehende Arbeit eines Termins nach dem Provider-Aufruf ab.
 *
 * Zwischen dem Nachladen vor dem Aufruf und hier liegt mindestens ein await. Trifft
 * in dieser Zeit eine Bearbeitung ein, setzt die Route outbound_dirty erneut, und
 * ein pauschales clearOutbound löschte genau diese Markierung: beim Provider läge
 * der ältere Stand, und der nächste Inbound überschriebe die neuere lokale
 * Änderung. Ein in dieser Zeit vorgemerkter Umzug fiele genauso weg. Erledigt ist
 * deshalb nur, was hinausging - verglichen an den gespiegelten Feldern und an dem
 * Umzug, den dieser Aufruf ausgeführt hat.
 *
 * @param {Connection} conn
 * @param {object}      sent           die Zeile, aus der der Aufruf gebaut wurde
 * @param {string|null} handledMoveTo  der Umzug, den dieser Aufruf erledigt hat
 * @param {object}      requested      die Zeile, auf deren Ziel der Umzug beruhte.
 *   Gleich `sent`, wenn Umzug und Änderung ein Aufruf sind (CalDAV); älter, wenn
 *   ein Provider erst verschiebt und danach getrennt patcht (Google).
 * @param {{ snapshot?: string|null }} [booking]  `snapshot`: der Sende-
 *   Schnappschuss dieses Aufrufs (#1956, services/outbound-echo.js), im selben
 *   Schreibvorgang gebucht. Fehlt er (ein Umzug ohne gesendete Felder), bleibt
 *   die Spalte, wie sie ist.
 */
export function settleOutbound(conn, sent, handledMoveTo = null, requested = sent, { snapshot } = {}) {
  const now = reloadEvent(conn, sent.id);
  if (!now) return;
  const edited = mirroredFieldsChanged(sent, now);
  let nextMove = (now.outbound_move_to ?? null) !== handledMoveTo ? now.outbound_move_to : null;
  // Einen Zielwechsel während eines Umzugs hat die Route noch gegen die QUELLE
  // gerechnet: calendar_ref_id wandert erst nach dem Umzug. Ein Rückweg dorthin
  // sah wie "kein Umzug" aus und liess die alte Vormerkung stehen, die hier als
  // erledigt gälte. Massgeblich ist dann das Ziel der Anfrage, gegen den Kalender,
  // in dem der Termin jetzt liegt. Dasselbe gilt für jeden während des Aufrufs
  // vorgemerkten Umzug, auch ohne Umzug in diesem Aufruf: er stammt aus einem
  // Zielwechsel, und ein späterer Wechsel zurück auf den Kalender, in dem der
  // Termin liegt, kann ihn in der Route nicht mehr zurücknehmen - das aktuelle
  // Ziel ist der letzte Wunsch.
  const targetField = targetFieldFor(now.external_source);
  const retargeted  = handledMoveTo && now[targetField] !== requested[targetField];
  if (targetField && (nextMove || retargeted)) {
    const target  = now[targetField] || null;
    const current = currentCalendarId(conn, now) ?? handledMoveTo;
    nextMove = target && target !== current ? target : null;
  }
  const withSnapshot = snapshot !== undefined;
  if (!edited && !nextMove && !withSnapshot) {
    clearOutbound(conn, sent.id);
    return;
  }
  conn.prepare(`
    UPDATE calendar_events
    SET outbound_dirty = ?, outbound_move_to = ?, outbound_attempts = 0,
        outbound_snapshot = CASE WHEN ? = 1 THEN ? ELSE outbound_snapshot END
    WHERE id = ?
  `).run(edited ? 1 : 0, nextMove, withSnapshot ? 1 : 0, withSnapshot ? snapshot : null, sent.id);
}

/** @param {Connection} conn */
export function recordObjectUrl(conn, eventId, objectUrl) {
  if (!objectUrl) return;
  conn.prepare('UPDATE calendar_events SET external_object_url = ? WHERE id = ?').run(objectUrl, eventId);
}

// --------------------------------------------------------
// Fassade für die Route
// --------------------------------------------------------

/** @param {Connection} conn */
function cfg(conn, key) {
  return conn.prepare('SELECT value FROM sync_config WHERE key = ?').get(key)?.value ?? null;
}

/**
 * Externe Kalender-Kennung, in der das Event beim Provider liegt.
 * @param {Connection} conn
 */
export function calendarExternalId(conn, event) {
  if (event.calendar_ref_id) {
    const row = conn.prepare(
      'SELECT external_id FROM external_calendars WHERE id = ? AND source = ?'
    ).get(event.calendar_ref_id, event.external_source);
    if (row?.external_id) return row.external_id;
  }
  // Termine, die Yuvomi selbst hochgeladen hat, tragen kein calendar_ref_id -
  // dort steht das ursprünglich gewählte Ziel noch in den target_*-Feldern.
  if (event.external_source === 'google') return event.target_google_calendar_id || null;
  if (event.external_source === 'caldav') return event.target_caldav_calendar_url || null;
  return null;
}

/**
 * Nimmt der Provider DIESES Events gerade ausgehende Änderungen entgegen?
 *
 * Für CalDAV entscheidet die Zeile, nicht "irgendein Konto existiert" (#1860):
 * gesendet wird nur über das Konto, dem der Termin gehört. Eine Zeile ohne
 * Konto hat keinen Server, an den sie dürfte.
 * @param {Connection} conn
 */
function acceptsOutbound(conn, event) {
  const source = event.external_source;
  if (source === 'google') return !!cfg(conn, 'google_refresh_token') && cfg(conn, 'google_readonly') !== '1';
  if (source === 'caldav') {
    if (event.caldav_account_id == null) return false;
    return !!conn.prepare('SELECT 1 FROM caldav_accounts WHERE id = ?').get(event.caldav_account_id);
  }
  // The same question the sync run asks. An address alone is no connection: a
  // deletion queued without name and password would wait for nobody (#3743).
  if (source === 'apple') return appleCredentials(conn) !== null;
  return false;
}

/**
 * Nähme das Löschen dieses Termins beim Anbieter Termine mit, für die er nicht
 * steht? Dann ist er ein geändertes Vorkommen einer Serie, die im selben
 * Kalenderobjekt liegt. Ohne ausgehenden Weg wird nur lokal gelöscht, und es
 * gibt nichts zu schützen.
 * @param {Connection} conn
 * @param {any} event
 * @returns {{ seriesId: number|null }|null}
 */
export function deletionTakesSeries(conn, event) {
  if (!event?.external_calendar_id || !acceptsOutbound(conn, event)) return null;
  return sharedObjectOf(conn, event);
}

/**
 * Merkt ein gerade lokal gelöschtes Event für die Löschung beim Provider vor.
 * Muss VOR dem lokalen DELETE mit der noch vorhandenen Zeile aufgerufen werden.
 *
 * Wirft 409 `calendar_foreign_series_occurrence` für ein Vorkommen, dessen
 * Kalenderobjekt noch andere Termine trägt: gelöscht würde das Objekt, also die
 * ganze Serie. Der Rufer läuft in einer Transaktion und speichert dann nichts.
 * @param {Connection} conn
 * @returns {boolean} true, wenn ein Tombstone entstanden ist
 */
export function queueEventDeletion(conn, event) {
  if (!event || !OUTBOUND_SOURCES.includes(event.external_source)) return false;
  if (!event.external_calendar_id) return false;
  // Lokal wird gelöscht, beim Anbieter nicht: ohne Konto gibt es keinen Weg
  // dorthin. Liefert ein Konto die UID weiter, kommt der Termin zurück - dann
  // gehört er diesem Konto und lässt sich dort löschen.
  if (event.external_source === 'caldav' && event.caldav_account_id == null) {
    log.warn(`Event ${event.id} belongs to no CalDAV account, deletion at the provider skipped.`);
    return false;
  }
  if (!acceptsOutbound(conn, event)) return false;
  if (sharedObjectOf(conn, event)) {
    throw new HttpError(409, 'This event is one occurrence of a series in a synced calendar. It cannot be deleted on its own; delete the series instead.', {
      reason: 'calendar_foreign_series_occurrence',
    });
  }

  const calId = calendarExternalId(conn, event);
  // Ohne Kalender und ohne Objekt-URL gibt es keinen Weg zum entfernten Objekt.
  if (!calId && !event.external_object_url) {
    log.warn(`No remote calendar known for event ${event.id}, deletion at the provider skipped.`);
    return false;
  }

  const accountId = event.external_source === 'caldav' ? event.caldav_account_id : null;
  const queued = queueDeletion(conn, {
    source:             event.external_source,
    calendarExternalId: calId,
    eventExternalId:    event.external_calendar_id,
    objectUrl:          event.external_object_url || null,
    accountId,
  });
  // Wartet für diesen Termin noch der Rest eines Umzugs in einem ANDEREN
  // Kalender (#1883), gilt für ihn ab jetzt dasselbe wie für die Zeile: der
  // Nutzer will den Termin fort haben, gleich in welchem Stand. Bliebe der
  // Auftrag bedingt, fiele er bei einem geänderten Rest, und der gelöschte
  // Termin käme von dort zurück. Der Schlüssel der Tabelle nennt den
  // Kalender, das ON CONFLICT oben erreicht diesen Auftrag also nicht.
  if (queued) {
    conn.prepare(`
      UPDATE calendar_pending_deletions SET etag = NULL
      WHERE source = ? AND event_external_id = ? AND etag IS NOT NULL
        AND caldav_account_id IS ?
    `).run(event.external_source, event.external_calendar_id, accountId);
  }
  // Ein aufgegebenes Entfernen aus iCloud steht als Merker mit verbrauchten
  // Versuchen da (leaving.js). Dieser Wunsch ist neu und beginnt von vorn.
  if (queued && event.external_source === 'apple') {
    conn.prepare(`
      UPDATE calendar_pending_deletions SET attempts = 0, last_error = NULL
      WHERE source = 'apple' AND event_external_id = ?
    `).run(event.external_calendar_id);
  }
  return queued;
}

/**
 * Merkt die ausgehende Arbeit nach einer lokalen Bearbeitung vor: geänderte
 * gespiegelte Felder → Push, geänderter Zielkalender → Umzug.
 *
 * Der Umzug hängt bewusst an der *Änderung im Request*, nicht am Zustand:
 * Bestandsdaten können ein Ziel tragen, das vom tatsächlichen Kalender abweicht
 * (die target_*-Felder waren für gespiegelte Termine folgenlos setzbar), und das
 * darf nicht nachträglich als Umzugswunsch gelesen werden. Aus demselben Grund
 * nimmt nur eine Zielwahl im Request einen vorgemerkten Umzug zurück.
 * @param {Connection} conn
 * @returns {boolean} true, wenn etwas aussteht
 */
export function markEventOutbound(conn, before, after) {
  if (!after || !OUTBOUND_SOURCES.includes(after.external_source)) return false;
  if (!after.external_calendar_id) return false;

  const dirty = mirroredFieldsChanged(before, after);
  if (before && before.recurrence_rule !== after.recurrence_rule) forgetSupersededCuts(conn, after.id, after.recurrence_rule);

  const targetField = targetFieldFor(after.external_source);

  let moveTo     = null;
  let cancelMove = false;
  if (targetField) {
    const target   = after[targetField] || null;
    const previous = before?.[targetField] || null;
    const current  = currentCalendarId(conn, after);
    if (target && target !== previous && current) {
      // Zurück auf den Kalender, in dem der Termin liegt: ein noch nicht
      // ausgeführter Umzug ist damit widerrufen und muss fallen. Ohne das bliebe
      // er stehen (COALESCE) und der nächste Sync schöbe den Termin in einen
      // Kalender, den niemand mehr gewählt hat.
      if (target === current) cancelMove = true;
      else moveTo = target;
    }
  }

  // Vormerken kann nur, wer überhaupt hinausschreiben darf. Das Zurücknehmen
  // nicht: es ist eine rein lokale Buchung, und genau in einer Nur-Lesen-Phase
  // muss sie durchkommen - sonst steht nach dem Abschalten des Nur-Lesen-Modus
  // noch ein Umzug an, den der Nutzer längst widerrufen hat. Ein Sofortversuch
  // lohnt dann trotzdem nicht, deshalb false.
  if (!acceptsOutbound(conn, after)) {
    if (cancelMove) markOutbound(conn, after.id, { cancelMove });
    return false;
  }

  if (!dirty && !moveTo && !cancelMove) return false;
  return markOutbound(conn, after.id, { dirty, moveTo, cancelMove });
}

/**
 * Wartet diese Zeile auf ihren ersten Upload zu Google oder einem CalDAV-Konto
 * (#2565)? Ein lokaler Termin mit Sync-Ziel geht erst mit dem Upload in den
 * Provider über; bis dahin ist er weder Änderung noch Löschung, und ohne diese
 * Frage bekam er keinen Sofortversuch. Welches Ziel der Provider annimmt, prüft
 * dessen Upload-Schleife; hier zählt nur, dass eins gesetzt ist.
 */
export function waitsForUpload(row) {
  return !!row && row.external_source === 'local'
    && (row.target_caldav_account_id != null || row.target_google_calendar_id != null);
}
