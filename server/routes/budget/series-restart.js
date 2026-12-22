/**
 * Eine beendete Serie laeuft wieder (#3493). Das Beenden loescht ihre Definition;
 * ihr Raster haelt `budget_series_ended` fest, und der Neustart nimmt es auf.
 */
import { effectiveMonthly, seedSeriesResponsibles, seriesDatesBefore, seriesDatesInMonth, seriesRow } from './helpers.js';

/**
 * Traegt die Anfrage einen anderen Rhythmus als `before`?
 * @param {any} before  der Anker, bei einer beendeten Serie mit ihrem letzten Raster
 * @param {{ interval: string, count: number, virtual: number, rule: string|null }} next
 */
export const rhythmDiffers = (before, { interval, count, virtual, rule }) => interval !== before.recurrence_interval
  || count !== before.recurrence_interval_count
  || virtual !== before.recurrence_virtual
  || rule !== before.recurrence_rule;

/**
 * Der Starttag einer Serie, die vor v296 endete: festgehalten hat ihn niemand, und
 * die erste Buchung kann einzeln verlegt worden sein. Es gilt der Kandidat, auf
 * dessen Raster die meisten der letzten drei Vorkommen liegen, bei Gleichstand die
 * erste Buchung. Drei: ein einzelnes verlegtes Vorkommen darf nicht entscheiden,
 * und ein frueheres Raster der Serie auch nicht. Und mindestens zwei muessen
 * passen: auf seinem eigenen liegt jedes, auch der Zahltag einer Buchung, die mit
 * abweichendem Datum bestaetigt wurde.
 * @param {any} database
 * @param {any} anchor
 * @returns {string}
 */
function guessedStart(database, anchor) {
  /** @type {string[]} */
  const last = database.prepare(`
    SELECT COALESCE(due_date, date) FROM budget_entries WHERE recurrence_parent_id = ? ORDER BY 1 DESC LIMIT 3
  `).pluck().all(anchor.id).reverse();
  const fits = (/** @type {string} */ start) => last.filter((day) => day === start
    || seriesDatesInMonth({ ...anchor, start_date: start, end_date: null }, day.slice(0, 7)).includes(day)).length;
  return last.reduce((best, day) => (fits(day) > Math.max(1, fits(best)) ? day : best), anchor.date);
}

/**
 * Das Raster einer beendeten Serie, oder null: die Buchung war nie eine Serie,
 * oder sie laeuft gerade.
 * @param {any} database
 * @param {any} anchor
 * @returns {any}
 */
export function endedGrid(database, anchor) {
  if (anchor.is_recurring) return null;
  const grid = database.prepare(`
    SELECT start_date, grid_from, recurrence_rule, recurrence_interval, recurrence_interval_count, recurrence_virtual,
           ended_on, anchor_date
      FROM budget_series_ended WHERE anchor_id = ?
  `).get(anchor.id);
  if (!grid) return null;
  return { ...grid, start_date: grid.start_date ?? guessedStart(database, { ...anchor, ...grid }) };
}

/**
 * Haelt den Tag des Endes fest, nachdem der Anker umgestellt ist: der Trigger kennt
 * die Haushaltszone nicht und hinterlaesst dort das Enddatum der Serie, das frueher
 * liegen kann. Bis dahin faellige, nie geoeffnete Monate legt das Beenden
 * bewusst nicht an, sonst aenderte es den Kontostand.
 * @param {any} database
 * @param {number} anchorId
 * @param {string} today  YYYY-MM-DD
 */
export function recordSeriesEnd(database, anchorId, today) {
  database.prepare('UPDATE budget_series_ended SET ended_on = MIN(COALESCE(ended_on, ?), ?) WHERE anchor_id = ?').run(today, today, anchorId);
}

/**
 * Der Starttag nach dem Neustart: der letzte der Serie, es sei denn, das Datum der
 * ersten Buchung ist seit dem Ende ein anderes geworden, in der Pause oder jetzt.
 * Eine Korrektur VOR dem Ende galt nur dieser Buchung.
 * @param {any} grid  aus endedGrid()
 * @param {string} date  das Datum der ersten Buchung nach der Anfrage
 * @returns {string}
 */
export const restartDay = (grid, date) => (date === grid.anchor_date ? grid.start_date : date);

/**
 * Zuerst laeuft die Serie wieder genau so, wie sie aufgehoert hat, auf ihrem alten
 * Raster und ohne die Tage der Pause. Was die Anfrage daran aendert, behandelt der
 * Aufrufer danach wie an jeder laufenden Serie. Damit gibt es fuer den Neustart
 * keine eigenen Regeln: gleiches Raster heisst, dass nichts wegfaellt, ein anderes
 * beginnt nach der letzten bestaetigten Buchung.
 * @param {any} database
 * @param {any} anchor  der Anker VOR der Aenderung
 * @param {any} grid  aus endedGrid()
 * @param {number} confirm  der neue Schalter: beim Beenden ist er geloescht worden
 * @param {string} today  YYYY-MM-DD
 */
export function resumeSeries(database, anchor, grid, confirm, today) {
  database.prepare(`
    UPDATE budget_entries SET is_recurring = 1, recurrence_confirm = ?, recurrence_rule = ?,
      recurrence_interval = ?, recurrence_interval_count = ?, recurrence_virtual = ?
     WHERE id = ?
  `).run(confirm, grid.recurrence_rule, grid.recurrence_interval, grid.recurrence_interval_count, grid.recurrence_virtual, anchor.id);
  // Beendet traegt der Anker den Betrag der Periode, ein geglaettetes Vorkommen den Monatsanteil.
  const share = grid.recurrence_virtual
    ? effectiveMonthly(anchor.amount, grid.recurrence_interval, grid.recurrence_interval_count) : anchor.amount;
  database.prepare('UPDATE budget_series SET start_date = ?, grid_from = ?, amount = ?, full_amount = ? WHERE anchor_id = ?')
    .run(grid.start_date, grid.grid_from, share, grid.recurrence_virtual ? anchor.amount : null, anchor.id);
  seedSeriesResponsibles(anchor.id);
  database.prepare('DELETE FROM budget_series_ended WHERE anchor_id = ?').run(anchor.id);
  skipPause(database, anchor.id, grid.ended_on, today);
}

/**
 * Die Faelligkeitstage der Pause gelten als uebersprungen: nach dem Tag des Endes
 * und vor heute wurde nichts faellig. Was davor faellig und nie geoeffnet war,
 * entsteht weiter beim Aufruf des Monats. Ohne Tag des Endes (vor v296 beendet)
 * bleibt die ganze Vergangenheit, wie sie ist. Uebersprungen und nicht ueber
 * grid_from: das hiesse "neues Raster" und verkuerzte den Zeitraum, den eine
 * bestaetigte Buchung abdeckt (#3489).
 * @param {any} database
 * @param {number} anchorId
 * @param {string|null} endedOn
 * @param {string} today
 */
function skipPause(database, anchorId, endedOn, today) {
  const skip = database.prepare(`
    INSERT OR IGNORE INTO budget_recurrence_skipped (parent_id, date)
    SELECT @anchorId, @date WHERE NOT EXISTS (
      SELECT 1 FROM budget_entries WHERE recurrence_parent_id = @anchorId AND COALESCE(due_date, date) = @date)
  `);
  for (const date of seriesDatesBefore(seriesRow(database, anchorId), today)) {
    if (!endedOn || date > endedOn) skip.run({ anchorId, date });
  }
}

/**
 * Die Vorlage der neu begonnenen Serie nimmt ihre Werte aus der ersten Buchung, wie
 * beim ersten Start. Nach dem Schreiben des Ankers aufrufen.
 * @param {any} database
 * @param {number} id
 * @param {string} startDate  aus restartDay()
 */
export function refreshDefinition(database, id, startDate) {
  database.prepare(`
    UPDATE budget_series SET
      (title, amount, full_amount, category, subcategory, account_id, visibility) =
        (SELECT title, amount, recurrence_full_amount, category, subcategory, account_id, visibility
           FROM budget_entries WHERE id = @id),
      start_date = @startDate
     WHERE anchor_id = @id
  `).run({ id, startDate });
}
