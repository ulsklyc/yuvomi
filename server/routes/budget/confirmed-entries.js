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
 * Bekommt ein Vorkommen ein anderes Datum, behaelt es seinen Faelligkeitstag in
 * `due_date` - sonst legt der Monatsaufruf dort ein zweites an (#3489). Nicht
 * ueber `budget_recurrence_skipped`: das heisst "geloescht", und eine Serien-
 * Aenderung, die das verlegte Vorkommen neu baut, faende den Tag dann gesperrt.
 * Bei einer Ueberweisung fuer beide Haelften; nur der erste Umzug zaehlt.
 * @param {import('better-sqlite3-multiple-ciphers').Database} database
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
 * Der Beginn des Jahres, des Monats oder der Woche (Montag), in der ein Tag
 * liegt. Eine geglaettete Serie bucht monatlich, gleich in welchem Rhythmus.
 * @param {string} day  YYYY-MM-DD
 * @param {{ recurrence_interval?: string, recurrence_virtual?: number }} anchor
 */
function periodStart(day, { recurrence_interval: interval, recurrence_virtual: virtual }) {
  if (interval === 'yearly' && !virtual) return `${day.slice(0, 4)}-01-01`;
  if (interval !== 'weekly' || virtual) return `${day.slice(0, 7)}-01`;
  return shiftDateKey(day, -((new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7));
}

/**
 * Der erste Tag, an dem ein neues Raster gelten darf (#3489): heute, oder - wenn
 * es ab heute schon eine bestaetigte Buchung gibt - der naechste Faelligkeitstag
 * des ALTEN Rasters nach der letzten. Sie bleibt, und der Zeitraum, den sie
 * abdeckt, bekommt keine zweite: monatlich am 1. Maerz bestaetigt und auf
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
 * der 1. April nicht weg, obwohl er vor dem 15. liegt. Das Enddatum bleibt aussen vor, es
 * kappt die Vorkommen, nicht das Raster.
 * @param {import('better-sqlite3-multiple-ciphers').Database} database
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
    SELECT MAX(COALESCE(due_date, date)) FROM budget_entries
     WHERE recurrence_parent_id = ? AND confirmed_at IS NOT NULL AND (date >= ? OR due_date >= ?)
  `).pluck().get(anchor.id, today, today);
  if (!last || gridFrom > last) return gridFrom > today ? gridFrom : today;
  const orig = { ...anchor, start_date: series?.start_date ?? anchor.date, end_date: null };
  const from = shiftDateKey(last, 1);
  let next = from;
  let [y, m] = from.slice(0, 7).split('-').map(Number);
  // Der laengste Rhythmus ist "alle MAX_INTERVAL_COUNT Jahre": ein Umlauf reicht.
  for (let i = 0; i <= 12 * MAX_INTERVAL_COUNT; i += 1) {
    const month = `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}`;
    const due = seriesDatesInMonth(orig, month).find((date) => date >= from);
    if (due) { next = due; break; }
    m += 1;
    if (m > 12) { y += 1; m = 1; }
  }
  if (sameRhythm) next = periodStart(next, anchor);
  return next > today ? next : today;
}

/**
 * Eine Serien-Aenderung verschiebt das Raster: Vorkommen, die ab `gridStart`
 * faellig sind, fallen weg und entstehen beim naechsten Aufruf neu, davor
 * entsteht nichts mehr. Bestaetigte bleiben immer (#3489), und was vor heute
 * steht, ist gebucht.
 * @param {import('better-sqlite3-multiple-ciphers').Database} database
 * @param {number} anchorId
 * @param {string} gridStart  aus gridStartAfterConfirmed()
 * @param {string} today  YYYY-MM-DD
 */
export function moveSeriesGrid(database, anchorId, gridStart, today) {
  database.prepare(`
    DELETE FROM budget_entries
     WHERE recurrence_parent_id = ? AND COALESCE(due_date, date) >= ? AND date >= ? AND confirmed_at IS NULL
  `).run(anchorId, gridStart, today);
  // Das neue Raster gilt ab hier, auch fuer den Monatsaufruf: davor steht der
  // Bestand auf dem alten, und ein Vorkommen auf dem neuen daneben waere eine
  // zweite Buchung fuer denselben Zeitraum (Review-Befund in #1585). Siehe
  // occurrenceWriter().
  database.prepare('UPDATE budget_series SET grid_from = ? WHERE anchor_id = ?').run(gridStart, anchorId);
}
