/**
 * Bestaetigte Buchungen und das Raster ihrer Serie (#3489): was beim Bestaetigen
 * festgehalten wird und wo ein neuer Rhythmus beginnen darf, damit eine
 * bestaetigte Buchung weder verloren geht noch eine zweite neben sich bekommt.
 */
import { shiftDateKey } from '../../utils/timezone.js';
import { MAX_INTERVAL_COUNT, effectiveMonthly, seedSeriesResponsibles, seriesDatesInMonth, skipSeriesPause } from './helpers.js';

/** Der Zeitstempel einer Bestaetigung (`confirmed_at`), in der Form der uebrigen Spalten. */
export const confirmationTime = () => new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');

/**
 * Bekommt ein Vorkommen ein anderes Datum, behaelt es seinen Faelligkeitstag in
 * `due_date` - sonst legt der Monatsaufruf dort ein zweites an (#3489). Nicht
 * ueber `budget_recurrence_skipped`: das heisst "geloescht", und eine Serien-
 * Aenderung, die das verlegte Vorkommen neu baut, faende den Tag dann gesperrt.
 * Bei einer Ueberweisung fuer beide Haelften; nur der erste Umzug zaehlt.
 * @param {any} database
 * @param {any} occurrence  die Zeile VOR der Aenderung
 * @param {string|null|undefined} nextDate
 */
export function keepDueDay(database, occurrence, nextDate) {
  if (occurrence.recurrence_parent_id == null || !nextDate || nextDate === occurrence.date) return;
  database.prepare(`
    UPDATE budget_entries SET due_date = ?
     WHERE id IN (?, ?) AND recurrence_parent_id IS NOT NULL AND due_date IS NULL
  `).run(occurrence.date, occurrence.id, occurrence.transfer_entry_id);
}

/**
 * Ab wann ein verlegter Tag zum Zeitraum des Faelligkeitstags `day` zaehlt: vom
 * Beginn seiner Woche (Montag) oder seines Monats an. Liegen mehrere dazwischen
 * ("alle 6 Monate", ein Jahr sind 12), kommt die Haelfte davon dazu - sonst fiele
 * eine Zahlung aus oder kaeme doppelt, sobald der Starttag in einen anderen Monat
 * zieht, etwa vom Dezember in den Januar. Eine geglaettete
 * Serie bucht monatlich, gleich in welchem Rhythmus.
 * @param {string} day  YYYY-MM-DD
 * @param {{ recurrence_interval?: string, recurrence_interval_count?: number, recurrence_virtual?: number }} anchor
 */
function periodStart(day, { recurrence_interval: interval, recurrence_interval_count: count, recurrence_virtual: virtual }) {
  const [year, month] = day.split('-').map(Number);
  const steps = (count ?? 1) * (interval === 'yearly' ? 12 : 1);
  const back = virtual ? 0 : Math.floor((steps - 1) / 2);
  if (interval === 'weekly' && !virtual) {
    return shiftDateKey(day, -((new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7) - 7 * back);
  }
  const months = year * 12 + (month - 1) - back;
  return `${String(Math.floor(months / 12)).padStart(4, '0')}-${String((months % 12) + 1).padStart(2, '0')}-01`;
}

/**
 * Der naechste Faelligkeitstag nach `day` im Raster der Serie. Das Enddatum
 * bleibt aussen vor, es kappt die Vorkommen, nicht das Raster.
 * @param {any} anchor
 * @param {{ start_date?: string|null }|null|undefined} series
 * @param {string} day  YYYY-MM-DD
 * @returns {string}
 */
function nextDueDay(anchor, series, day) {
  const orig = { ...anchor, start_date: series?.start_date ?? anchor.date, end_date: null };
  let [y, m] = day.slice(0, 7).split('-').map(Number);
  // Der laengste Rhythmus ist "alle MAX_INTERVAL_COUNT Jahre": ein Umlauf reicht.
  for (let i = 0; i <= 12 * MAX_INTERVAL_COUNT; i += 1) {
    const month = `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}`;
    const due = seriesDatesInMonth(orig, month).find((date) => date > day);
    if (due) return due;
    m += 1;
    if (m > 12) { y += 1; m = 1; }
  }
  return shiftDateKey(day, 1);
}

/**
 * Der erste Tag, an dem ein neues Raster gelten darf (#3489): heute, oder - wenn
 * es ab heute schon eine bestaetigte Buchung gibt - der naechste Faelligkeitstag
 * des ALTEN Rasters nach der letzten. Sie bleibt, und der Zeitraum, den sie
 * abdeckt (`confirmed_until`), bekommt keine zweite: monatlich am 1. Maerz bestaetigt und auf
 * woechentlich gestellt beginnt der neue Rhythmus im April.
 *
 * Gezaehlt wird ihr Faelligkeitstag (`due_date`), nicht der Zahltag: eine im
 * Januar bezahlte Maerzrate deckt den Maerz, und ein vertipptes Jahr verschiebt
 * das Raster nicht um Jahrzehnte. Beginnt das jetzige Raster erst nach ihr
 * (`grid_from` einer frueheren Aenderung), stammt sie aus einem aelteren, und ihr
 * Zeitraum endet genau dort: im jetzigen weiterzusuchen uebersprang bei "auf
 * jaehrlich und zurueck" ein ganzes Jahr.
 *
 * Bleibt der Rhythmus und zieht nur der Tag um (`sameRhythm`), zaehlt der ganze
 * Monat, die ganze Woche oder das ganze Jahr: vom 15. auf den 1. verlegt, faellt
 * der 1. April nicht weg, obwohl er vor dem 15. liegt.
 * @param {any} database
 * @param {any} anchor  der Anker VOR der Aenderung
 * @param {{ start_date?: string|null, grid_from?: string|null }|null|undefined} series  die
 *   Definition VOR der Aenderung; ohne sie (beendete Serie) gilt das Datum des Ankers
 * @param {string} today  YYYY-MM-DD
 * @param {boolean} [sameRhythm]
 * @returns {string}
 */
export function gridStartAfterConfirmed(database, anchor, series, today, sameRhythm = false) {
  const gridFrom = series?.grid_from ?? '';
  const last = database.prepare(`
    SELECT COALESCE(due_date, date) AS due, confirmed_until FROM budget_entries
     WHERE recurrence_parent_id = ? AND confirmed_at IS NOT NULL AND (date >= ? OR due_date >= ?)
     ORDER BY due DESC LIMIT 1
  `).get(anchor.id, today, today);
  if (!last || gridFrom > last.due) return gridFrom > today ? gridFrom : today;
  let next = last.confirmed_until ?? nextDueDay(anchor, series, last.due);
  if (sameRhythm) next = periodStart(next, anchor);
  return next > today ? next : today;
}

/**
 * Haelt an einer eben bestaetigten Buchung fest, bis wann sie gilt, solange das
 * Raster dafuer bekannt ist; an einer wieder offenen loescht es das. Nach dem
 * Schreiben der Zeile aufrufen, bei einer Ueberweisung vor dem Spiegeln.
 * @param {any} database
 * @param {number} id
 */
export function recordCoverage(database, id) {
  const entry = database.prepare('SELECT * FROM budget_entries WHERE id = ?').get(id);
  const until = () => {
    let anchor = database.prepare('SELECT * FROM budget_entries WHERE id = ?').get(entry.recurrence_parent_id);
    let series = database.prepare('SELECT start_date, grid_from FROM budget_series WHERE anchor_id = ?').get(entry.recurrence_parent_id);
    // Auch nach dem Beenden wird noch bestaetigt: dann gilt das letzte Raster (#3493).
    if (anchor && !series) {
      series = endedGrid(database, anchor);
      anchor = { ...anchor, ...series };
    }
    if (!anchor || !series) return null;
    const due = entry.due_date ?? entry.date;
    return series.grid_from > due ? series.grid_from : nextDueDay(anchor, series, due);
  };
  const value = entry.confirmed_at && entry.recurrence_parent_id != null ? entry.confirmed_until ?? until() : null;
  if (value !== entry.confirmed_until) database.prepare('UPDATE budget_entries SET confirmed_until = ? WHERE id = ?').run(value, id);
}

/**
 * Eine Serien-Aenderung verschiebt das Raster: Vorkommen, die ab `gridStart`
 * faellig sind, fallen weg und entstehen beim naechsten Aufruf neu, davor
 * entsteht nichts mehr. Bestaetigte bleiben immer (#3489), und was vor heute
 * steht, ist gebucht.
 * @param {any} database
 * @param {number} anchorId
 * @param {string} gridStart  aus gridStartAfterConfirmed()
 * @param {string} today  YYYY-MM-DD
 */
export function moveSeriesGrid(database, anchorId, gridStart, today) {
  database.prepare(`
    DELETE FROM budget_entries
     WHERE recurrence_parent_id = ? AND COALESCE(due_date, date) >= ? AND date >= ? AND confirmed_at IS NULL
  `).run(anchorId, gridStart, today);
  // Zieht nur der Tag um, beginnt es vor dem Ende des bestaetigten Zeitraums: das
  // endet dann hier, auch fuer einen spaeteren Neustart der Serie.
  database.prepare(`
    UPDATE budget_entries SET confirmed_until = ?
     WHERE recurrence_parent_id = ? AND COALESCE(due_date, date) < ? AND confirmed_until > ?
  `).run(gridStart, anchorId, gridStart, gridStart);
  // Das neue Raster gilt ab hier, auch fuer den Monatsaufruf: davor steht der
  // Bestand auf dem alten, und ein Vorkommen auf dem neuen daneben waere eine
  // zweite Buchung fuer denselben Zeitraum (Review-Befund in #1585). Siehe
  // occurrenceWriter().
  database.prepare('UPDATE budget_series SET grid_from = ? WHERE anchor_id = ?').run(gridStart, anchorId);
}

/**
 * Das Raster einer beendeten Serie (`budget_series_ended`, #3493), oder null:
 * die Buchung war nie eine Serie, oder sie laeuft gerade.
 * @param {any} database
 * @param {any} anchor
 * @returns {any}
 */
export function endedGrid(database, anchor) {
  if (anchor.is_recurring) return null;
  return database.prepare(`
    SELECT start_date, grid_from, recurrence_rule, recurrence_interval, recurrence_interval_count, recurrence_virtual
      FROM budget_series_ended WHERE anchor_id = ?
  `).get(anchor.id) ?? null;
}

/**
 * Eine beendete Serie laeuft wieder: zuerst genau so, wie sie aufgehoert hat, auf
 * ihrem alten Raster und ohne die Tage der Pause. Was die Anfrage daran aendert,
 * behandelt der Aufrufer danach wie an jeder laufenden Serie. Damit gibt es fuer
 * den Neustart keine eigenen Regeln: gleiches Raster heisst, dass nichts
 * wegfaellt, ein anderes beginnt nach der letzten bestaetigten Buchung.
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
  skipSeriesPause(database, anchor.id, today);
}
