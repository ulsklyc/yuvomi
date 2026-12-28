// --------------------------------------------------------
// Kalender-Metadaten eines Providers in external_calendars.
//
// Geteilt vom CalDAV-Sync (Inbound und Upload), vom CalDAV-Outbound und vom
// iCloud-Sync: der Umzug eines Termins muss dieselbe Zeile finden bzw. anlegen,
// die der Inbound für den Zielkalender schreibt, sonst zeigt calendar_ref_id bis
// zum nächsten Lauf auf eine andere Zeile als die, zu der der Termin danach gehört.
// Der Outbound darf dafür caldav-sync.js nicht importieren - das wäre ein Zyklus.
// --------------------------------------------------------

import { decodeHtmlEntities } from '../utils/html-entities.js';

/** @typedef {ReturnType<typeof import('../db.js').get>} Connection */

/**
 * Legt die Kalenderzeile an oder aktualisiert Name und Farbe.
 * Fehlt `color` (`undefined`), bleibt die gespeicherte Farbe erhalten.
 * @param {Connection} conn
 * @param {string|null} [color]
 * @returns {number} external_calendars.id
 */
export function upsertExternalCalendar(conn, source, externalId, name, color) {
  // Provider-Namen können HTML-entity-encoded sein - zu Klartext normalisieren,
  // sonst escaped die UI doppelt (z. B. literales "&amp;").
  const decodedName = decodeHtmlEntities(name);
  if (color === undefined) {
    const row = conn.prepare(`
      INSERT INTO external_calendars (source, external_id, name, color)
      VALUES (?, ?, ?, NULL)
      ON CONFLICT(source, external_id) DO UPDATE SET
        name = excluded.name
      RETURNING id
    `).get(source, externalId, decodedName);
    return row.id;
  }
  const row = conn.prepare(`
    INSERT INTO external_calendars (source, external_id, name, color)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(source, external_id) DO UPDATE SET
      name  = excluded.name,
      color = excluded.color
    RETURNING id
  `).get(source, externalId, decodedName, color);
  return row.id;
}
