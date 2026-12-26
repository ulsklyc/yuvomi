// --------------------------------------------------------
// Ausgehende Kalender-Operationen: Termine, die iCloud verlassen sollen.
//
// Der Auftrag ist eine gewöhnliche Zeile in calendar_pending_deletions. Dass
// ihr Termin noch als 'apple' da ist, unterscheidet ihn vom Löschen: wer in
// Yuvomi löscht, nimmt die Zeile mit. Ein Auftrag steht für das ganze Objekt,
// also für eine Serie samt ihren geänderten Vorkommen.
//
// Mit MAX_OUTBOUND_ATTEMPTS Versuchen ist er aufgegeben: er wird nicht mehr
// gesendet und bleibt als Merker stehen, bis jemand es neu versucht, den
// Termin wieder für alle öffnet oder ihn löscht.
//
// Was damit geschieht, steht in services/icloud-removal.js. Hier fällt ein
// Auftrag nur, wenn die Zeilen oder die Verbindung gehen (dropIcloudRemovals).
// --------------------------------------------------------

import { MAX_OUTBOUND_ATTEMPTS } from './policy.js';
import { rowsOfSameObject } from './shared-object.js';

/** @typedef {import('./queue.js').Connection} Connection */
/** @typedef {{ id: number, uid: string, eventId: number, attempts: number, givenUp: boolean }} Removal */

/**
 * Die Aufträge samt ihrem Termin, je UID. Adresse gegen Adresse; nur wo eine
 * fehlt, entscheidet der Kalender - für dieselbe UID kann noch das Löschen
 * eines Rests in einem anderen Kalender warten.
 * @param {Connection} conn
 * @param {string | null} [uid] nur dieser Termin
 * @returns {Map<string, Removal>}
 */
export function icloudRemovals(conn, uid = null) {
  const rows = /** @type {any[]} */ (conn.prepare(`
    SELECT d.id, d.event_external_id AS uid, d.attempts, e.id AS event_id
    FROM calendar_pending_deletions d
    JOIN calendar_events e ON e.external_source = 'apple' AND e.external_calendar_id = d.event_external_id
    LEFT JOIN external_calendars c ON c.id = e.calendar_ref_id
    WHERE d.source = 'apple' AND (? IS NULL OR d.event_external_id = ?)
      AND CASE WHEN d.object_url IS NOT NULL AND e.external_object_url IS NOT NULL
               THEN d.object_url = e.external_object_url
               ELSE d.calendar_external_id = COALESCE(c.external_id, '') END
    ORDER BY d.id
  `).all(uid, uid));
  return new Map(rows.map((row) => [row.uid, {
    id: row.id, uid: row.uid, eventId: row.event_id, attempts: row.attempts,
    givenUp: row.attempts >= MAX_OUTBOUND_ATTEMPTS,
  }]));
}

/**
 * Jede Zeile, deren Objekt auf sein Löschen in iCloud wartet. Ihr Fehlen beim
 * Abruf ist keine Löschung (das DELETE kann angekommen sein, ohne gebucht zu
 * sein), und ihre Änderungen gehen nicht mehr hinauf.
 * @param {Connection} conn
 * @param {{ refused?: boolean }} [options] `refused`: auch die, deren Löschen
 *   aufgegeben ist. Ihr Fehlen zählt wieder, sobald ein Abruf sie gesehen hat
 *   (rowsMissingWithoutProof), ihre Änderungen gehen weiter nicht hinauf:
 *   jemand wollte sie dort nicht mehr haben.
 * @returns {Set<number>}
 */
export function rowsLeavingIcloud(conn, { refused = false } = {}) {
  const ids = new Set();
  const read = conn.prepare('SELECT * FROM calendar_events WHERE id = ?');
  for (const removal of icloudRemovals(conn).values()) {
    if (removal.givenUp && !refused) continue;
    ids.add(removal.eventId);
    for (const row of rowsOfSameObject(conn, /** @type {any} */ (read.get(removal.eventId)))) ids.add(row.id);
  }
  return ids;
}

/**
 * Lässt diese Aufträge fallen, ohne dass in iCloud etwas geschieht; ein
 * gewöhnlicher Löschauftrag bleibt. Vor jedem Aufräumen, das Zeilen ohne
 * Löschen in iCloud entfernt: ohne seine Zeile gälte der Auftrag als Löschen.
 * @param {Connection} conn
 * @param {{ calRefIds?: number[] | null }} [scope] nur Termine dieser Kalender
 * @returns {number} Anzahl
 */
export function dropIcloudRemovals(conn, { calRefIds = null } = {}) {
  const calendarOf = conn.prepare('SELECT calendar_ref_id AS id FROM calendar_events WHERE id = ?');
  const drop = conn.prepare('DELETE FROM calendar_pending_deletions WHERE id = ?');
  let dropped = 0;
  for (const removal of icloudRemovals(conn).values()) {
    if (calRefIds && !calRefIds.includes(/** @type {any} */ (calendarOf.get(removal.eventId)).id)) continue;
    drop.run(removal.id);
    dropped += 1;
  }
  return dropped;
}
