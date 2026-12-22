/**
 * Modul: Budget-Tracker - Aenderungen an einer Serie
 * Zweck: Was eine Aenderung an den schon vorhandenen Vorkommen tun darf.
 * Wird von den Cluster-Routern unter server/routes/budget/ importiert.
 */

import { todayKey } from '../../utils/timezone.js';
import { transferPair } from '../../services/budget-transfers.js';
import { materializeDueDate, SERIES_SELECT, seriesDatesInMonth } from './helpers.js';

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
 * Die Faelligkeitsfrage einer Serie nach ihrem JETZIGEN Raster (#3489), ohne
 * Enddatum (es laesst sich wieder verlaengern). Der Starttag zaehlt mit, siehe
 * materializeSeriesStart(). null ohne Definition (beendete Serie).
 * @param {any} database
 * @param {number} anchorId
 * @returns {((date: string) => boolean) | null}
 */
function dueDateTest(database, anchorId) {
  const orig = database.prepare(`${SERIES_SELECT} AND a.id = ?`).get(anchorId);
  if (!orig) return null;
  return (date) => date === orig.start_date
    || seriesDatesInMonth({ ...orig, end_date: null }, date.slice(0, 7)).includes(date);
}

/**
 * Die von Hand verlegten Vorkommen einer Serie (#3489): abseits des Rasters
 * oder zu zweit auf einem Tag. Ihr Faelligkeitstag ist als erledigt vermerkt,
 * ein neuer Rhythmus legte sie also nie wieder an. Ohne einen solchen Vermerk
 * hat niemand etwas verlegt. VOR der Aenderung lesen, solange das alte Raster
 * gilt.
 * @param {any} database
 * @param {number} anchorId
 * @returns {Set<number>}
 */
export function movedOccurrenceIds(database, anchorId) {
  const isDue = dueDateTest(database, anchorId);
  if (!isDue || !database.prepare('SELECT 1 FROM budget_recurrence_skipped WHERE parent_id = ?').get(anchorId)) return new Set();
  const rows = database.prepare('SELECT id, date FROM budget_entries WHERE recurrence_parent_id = ?').all(anchorId);
  /** @type {Map<string, number>} */
  const perDay = new Map();
  for (const { date } of rows) perDay.set(date, (perDay.get(date) ?? 0) + 1);
  return new Set(rows.filter((/** @type {any} */ row) => (perDay.get(row.date) ?? 0) > 1 || !isDue(row.date))
    .map((/** @type {any} */ row) => row.id));
}

/**
 * Raeumt die Vorkommen einer Serie ab `from` ab, die das neue Raster ersetzt.
 * Bestaetigte (`is_confirmed`) sind Zahlungen und werden nie weggeworfen, auch
 * ohne den Schalter. In einer Serie mit Bestaetigung zaehlt "nicht ausstehend"
 * genauso: Bestand von vorher traegt die Spalte nicht (#1742, #3489).
 * Verlegte bleiben auch.
 * @param {any} database
 * @param {any} anchor  der Anker VOR der Aenderung
 * @param {string | null} from  YYYY-MM-DD; null nur ohne Rasteraenderung
 * @param {Set<number>} [moved]  siehe movedOccurrenceIds()
 */
export function deleteOpenOccurrences(database, anchor, from, moved = new Set()) {
  const ids = database.prepare(`
    SELECT id FROM budget_entries
     WHERE recurrence_parent_id = ? AND date >= ? AND is_confirmed = 0 AND (is_pending = 1 OR ? = 0)
  `).pluck().all(anchor.id, from, anchor.recurrence_confirm);
  const remove = database.prepare('DELETE FROM budget_entries WHERE id = ?');
  for (const id of ids) if (!moved.has(id)) remove.run(id);
}

/**
 * Vor dem Verlegen eines erzeugten Vorkommens auf einen anderen Tag (#3489):
 * sein Faelligkeitstag gilt wie beim Loeschen als erledigt, sonst legte der
 * naechste Monatsaufruf es dort ein zweites Mal an. Bei einer Umbuchung fuer
 * beide Haelften. Nicht vermerkt wird ein Tag, der nie faellig war oder den ein
 * anderes Vorkommen haelt: er bliebe sonst fuer ein neues Raster gesperrt.
 * @param {any} database
 * @param {any} entry  die Buchung VOR der Aenderung
 * @param {string | null | undefined} date  ihr neues Datum
 */
export function keepDueDayOccupied(database, entry, date) {
  if (!entry.recurrence_parent_id || !date || date === entry.date) return;
  materializeDueDate(database, entry.recurrence_parent_id, date);
  const skip = database.prepare('INSERT OR IGNORE INTO budget_recurrence_skipped (parent_id, date) VALUES (?, ?)');
  const held = database.prepare('SELECT 1 FROM budget_entries WHERE recurrence_parent_id = ? AND date = ? AND id != ?');
  const legs = entry.transfer_entry_id ? [entry, transferPair(database, entry)] : [entry];
  for (const leg of legs) {
    const isDue = dueDateTest(database, leg.recurrence_parent_id);
    if ((isDue && !isDue(leg.date)) || held.get(leg.recurrence_parent_id, leg.date, leg.id)) continue;
    skip.run(leg.recurrence_parent_id, leg.date);
  }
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
