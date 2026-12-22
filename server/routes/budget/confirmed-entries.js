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
    const anchor = database.prepare('SELECT * FROM budget_entries WHERE id = ?').get(entry.recurrence_parent_id);
    const series = database.prepare('SELECT start_date, grid_from FROM budget_series WHERE anchor_id = ?').get(entry.recurrence_parent_id);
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
 * Eine beendete Serie beginnt neu (#3493). Das Beenden hat ihre Definition samt
 * `grid_from` geloescht; ohne neuen Rasterbeginn fuellte der Monatsaufruf jeden
 * Monat seit dem Starttag, auch laengst abgeschlossene. Was vor heute steht,
 * bleibt deshalb, wie es ist.
 *
 * Laeuft sie auf demselben Raster weiter, bleiben auch die kuenftigen Vorkommen
 * stehen, samt allem, was jemand daran geaendert hat, und es beginnt heute. Auf
 * einem anderen gilt dasselbe wie bei jeder Rasteraenderung (moveSeriesGrid()).
 * Ob es dasselbe ist, sagen die Vorkommen selbst: der letzte Starttag ist mit
 * der Definition verloren.
 *
 * Nach dem Schreiben des Ankers aufrufen. Eine Buchung ohne Vorkommen war noch
 * keine Serie und beginnt an ihrem eigenen Tag (#1035).
 * @param {any} database
 * @param {number} anchorId
 * @param {string} gridStart  aus gridStartAfterConfirmed()
 * @param {string} today  YYYY-MM-DD
 * @param {boolean} rhythmChanged
 */
export function restartSeriesGrid(database, anchorId, gridStart, today, rhythmChanged) {
  const occurrences = database.prepare(`
    SELECT COALESCE(due_date, date) AS due, confirmed_at, confirmed_until
      FROM budget_entries WHERE recurrence_parent_id = ?
  `).all(anchorId);
  if (!occurrences.length) return;
  const anchor = database.prepare('SELECT * FROM budget_entries WHERE id = ?').get(anchorId);
  const orig = { ...anchor, start_date: anchor.date, end_date: null };
  const sameGrid = !rhythmChanged && occurrences
    .filter((/** @type {{ due: string }} */ { due }) => due >= today)
    .every((/** @type {{ due: string, confirmed_at: string|null, confirmed_until: string|null }} */ entry) =>
      seriesDatesInMonth(orig, entry.due.slice(0, 7)).includes(entry.due)
      && (!entry.confirmed_at || !entry.confirmed_until || entry.confirmed_until === nextDueDay(anchor, null, entry.due)));
  if (sameGrid) database.prepare('UPDATE budget_series SET grid_from = ? WHERE anchor_id = ?').run(today, anchorId);
  else moveSeriesGrid(database, anchorId, gridStart, today);
}
