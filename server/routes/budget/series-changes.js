/**
 * Modul: Budget-Tracker - Aenderungen an einer Serie
 * Zweck: Was eine Aenderung an den schon vorhandenen Vorkommen tun darf.
 * Wird von den Cluster-Routern unter server/routes/budget/ importiert.
 */

import { todayKey } from '../../utils/timezone.js';

/**
 * Traegt die Buchung schon Vorkommen (oder geloeschte)? Dann ist sie der Anker
 * einer beendeten Serie, keine Einzelbuchung.
 * @param {any} database
 * @param {number} anchorId
 */
export function hasOccurrences(database, anchorId) {
  return Boolean(database.prepare(`
    SELECT 1 FROM budget_entries WHERE recurrence_parent_id = ?
    UNION ALL SELECT 1 FROM budget_recurrence_skipped WHERE parent_id = ?
  `).get(anchorId, anchorId));
}

/**
 * NEUBEGINN IST KEINE NEUE SERIE (#3493). Die vorhandenen Vorkommen stehen auf
 * dem alten Raster, und ohne Grenze fuellte der Monatsaufruf jeden vergangenen
 * Monat mit dem neuen. Deshalb wie ueber PUT /:id/series: ab heute neu, davor
 * nichts mehr. Bestaetigte Vorkommen sind Zahlungen und bleiben (#1742).
 * @param {any} database
 * @param {any} anchor  der Anker VOR der Aenderung
 */
export function restartSeries(database, anchor) {
  const today = todayKey(database);
  database.prepare(`
    DELETE FROM budget_entries
     WHERE recurrence_parent_id = ? AND date >= ? AND (is_pending = 1 OR ? = 0)
  `).run(anchor.id, today, anchor.recurrence_confirm);
  database.prepare('UPDATE budget_series SET grid_from = ? WHERE anchor_id = ?').run(today, anchor.id);
}
