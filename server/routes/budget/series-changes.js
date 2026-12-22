/**
 * Modul: Budget-Tracker - Aenderungen an einer Serie
 * Zweck: Was eine Aenderung an den schon vorhandenen Vorkommen tun darf.
 * Wird von den Cluster-Routern unter server/routes/budget/ importiert.
 */

import { todayKey } from '../../utils/timezone.js';
import { transferPair } from '../../services/budget-transfers.js';
import { materializeDueDate } from './helpers.js';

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
 * Raeumt die Vorkommen einer Serie ab `from` ab, die das neue Raster ersetzt.
 * In einer Serie mit Bestaetigung heisst "nicht ausstehend" bestaetigt: eine
 * Zahlung, die nie weggeworfen wird (#1742, #3489).
 * @param {any} database
 * @param {any} anchor  der Anker VOR der Aenderung
 * @param {string | null} from  YYYY-MM-DD; null nur ohne Rasteraenderung
 */
export function deleteOpenOccurrences(database, anchor, from) {
  database.prepare(`
    DELETE FROM budget_entries
     WHERE recurrence_parent_id = ? AND date >= ? AND (is_pending = 1 OR ? = 0)
  `).run(anchor.id, from, anchor.recurrence_confirm);
}

/**
 * Vor dem Verlegen eines erzeugten Vorkommens auf einen anderen Tag (#3489):
 * sein Faelligkeitstag gilt wie beim Loeschen als erledigt, sonst legte der
 * naechste Monatsaufruf es dort ein zweites Mal an. Bei einer Umbuchung fuer
 * beide Haelften.
 * @param {any} database
 * @param {any} entry  die Buchung VOR der Aenderung
 * @param {string | null | undefined} date  ihr neues Datum
 */
export function keepDueDayOccupied(database, entry, date) {
  if (!entry.recurrence_parent_id || !date || date === entry.date) return;
  materializeDueDate(database, entry.recurrence_parent_id, date);
  const skip = database.prepare('INSERT OR IGNORE INTO budget_recurrence_skipped (parent_id, date) VALUES (?, ?)');
  const legs = entry.transfer_entry_id ? [entry, transferPair(database, entry)] : [entry];
  for (const leg of legs) skip.run(leg.recurrence_parent_id, leg.date);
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
  deleteOpenOccurrences(database, anchor, today);
  database.prepare('UPDATE budget_series SET grid_from = ? WHERE anchor_id = ?').run(today, anchor.id);
}
