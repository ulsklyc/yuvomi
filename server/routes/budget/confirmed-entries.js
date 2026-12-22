/**
 * Bestaetigte Buchungen und das Raster ihrer Serie (#3489): was beim Bestaetigen
 * festgehalten wird und wo ein neuer Rhythmus beginnen darf, damit eine
 * bestaetigte Buchung weder verloren geht noch eine zweite neben sich bekommt.
 */
import { shiftDateKey } from '../../utils/timezone.js';
import { MAX_INTERVAL_COUNT, seriesDatesInMonth } from './helpers.js';

/** Der Zeitstempel einer Bestaetigung (`confirmed_at`), in der Form der uebrigen Spalten. */
export const confirmationTime = () => new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');

/**
 * Bekommt ein Vorkommen ein anderes Datum, gilt sein Faelligkeitstag als
 * erledigt, wie beim Loeschen - sonst legt der Monatsaufruf dort ein zweites an
 * (#3489). Bei einer Ueberweisung fuer beide Haelften. VOR dem Spiegeln auf die
 * andere Haelfte aufrufen, mit der Zeile vor der Aenderung.
 * @param {import('better-sqlite3-multiple-ciphers').Database} database
 * @param {any} occurrence
 * @param {string|null|undefined} nextDate
 */
export function settleDueDay(database, occurrence, nextDate) {
  if (occurrence.recurrence_parent_id == null || !nextDate || nextDate === occurrence.date) return;
  database.prepare(`
    INSERT OR IGNORE INTO budget_recurrence_skipped (parent_id, date)
    SELECT recurrence_parent_id, ? FROM budget_entries WHERE id IN (?, ?) AND recurrence_parent_id IS NOT NULL
  `).run(occurrence.date, occurrence.id, occurrence.transfer_entry_id);
}

/**
 * Der erste Tag, an dem ein neues Raster gelten darf (#3489): heute, oder - wenn
 * ab heute schon eine bestaetigte Buchung steht - der naechste Faelligkeitstag
 * des ALTEN Rasters nach der letzten. Sie bleibt, und der Zeitraum, den sie
 * abdeckt, bekommt keine zweite: monatlich am 1. Maerz bestaetigt und auf
 * woechentlich gestellt beginnt der neue Rhythmus im April.
 *
 * Ein uebersprungener Tag zaehlt nicht als naechster: eine vor ihrem Faelligkeits-
 * tag bestaetigte Buchung steht vor genau diesem Tag. Das Enddatum bleibt
 * aussen vor, es kappt die Vorkommen, nicht das Raster.
 * @param {import('better-sqlite3-multiple-ciphers').Database} database
 * @param {any} anchor  der Anker VOR der Aenderung
 * @param {string|null|undefined} startDate  der Starttag der Definition VOR der Aenderung
 * @param {string} today  YYYY-MM-DD
 * @returns {string}
 */
export function gridStartAfterConfirmed(database, anchor, startDate, today) {
  const last = database.prepare(`
    SELECT MAX(date) FROM budget_entries
     WHERE recurrence_parent_id = ? AND confirmed_at IS NOT NULL AND date >= ?
  `).pluck().get(anchor.id, today);
  if (!last) return today;
  const skipped = database.prepare('SELECT 1 FROM budget_recurrence_skipped WHERE parent_id = ? AND date = ?');
  const orig = { ...anchor, start_date: startDate ?? anchor.date, end_date: null };
  let [y, m] = last.slice(0, 7).split('-').map(Number);
  // Der laengste Rhythmus ist "alle N Jahre": ein Umlauf reicht, mit Luft fuer
  // geloeschte Vorkommen.
  for (let i = 0; i <= 24 * MAX_INTERVAL_COUNT; i += 1) {
    const month = `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}`;
    const next = seriesDatesInMonth(orig, month).find((date) => date > last && !skipped.get(anchor.id, date));
    if (next) return next;
    m += 1;
    if (m > 12) { y += 1; m = 1; }
  }
  return shiftDateKey(last, 1);
}

/**
 * Eine Serien-Aenderung verschiebt das Raster: Vorkommen ab `gridStart` fallen
 * weg und entstehen beim naechsten Aufruf neu, davor entsteht nichts mehr.
 * Bestaetigte bleiben immer (#3489).
 * @param {import('better-sqlite3-multiple-ciphers').Database} database
 * @param {number} anchorId
 * @param {string} gridStart  aus gridStartAfterConfirmed()
 */
export function moveSeriesGrid(database, anchorId, gridStart) {
  database.prepare(`
    DELETE FROM budget_entries WHERE recurrence_parent_id = ? AND date >= ? AND confirmed_at IS NULL
  `).run(anchorId, gridStart);
  // Das neue Raster gilt ab hier, auch fuer den Monatsaufruf: davor steht der
  // Bestand auf dem alten, und ein Vorkommen auf dem neuen daneben waere eine
  // zweite Buchung fuer denselben Zeitraum (Review-Befund in #1585). Siehe
  // occurrenceWriter().
  database.prepare('UPDATE budget_series SET grid_from = ? WHERE anchor_id = ?').run(gridStart, anchorId);
}
