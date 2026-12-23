/**
 * Bestaetigte Buchungen und das Raster ihrer Serie (#3489): was beim Bestaetigen
 * festgehalten wird und wo ein neuer Rhythmus beginnen darf, damit eine
 * bestaetigte Buchung weder verloren geht noch eine zweite neben sich bekommt.
 */
import { monthsUntil, shiftDateKey } from '../../utils/timezone.js';
import { MAX_INTERVAL_COUNT, seriesDatesInMonth, seriesRow } from './helpers.js';
import { endedGrid } from './series-restart.js';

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
 * abdeckt (`covers_until`), bekommt keine zweite: monatlich am 1. Maerz bestaetigt und auf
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
    SELECT COALESCE(due_date, date) AS due, covers_until FROM budget_entries
     WHERE recurrence_parent_id = ? AND confirmed_at IS NOT NULL AND (date >= ? OR due_date >= ?)
     ORDER BY due DESC LIMIT 1
  `).get(anchor.id, today, today);
  if (!last || gridFrom > last.due) return gridFrom > today ? gridFrom : today;
  let next = last.covers_until ?? nextDueDay(anchor, series, last.due);
  if (sameRhythm) next = periodStart(next, anchor);
  return next > today ? next : today;
}

/**
 * Bis wann ein Vorkommen gilt, das an `due` faellig war: bis zum naechsten
 * Faelligkeitstag, oder bis das jetzige Raster begann, wenn es aus einem frueheren
 * stammt.
 * @param {any} anchor
 * @param {any} series
 * @param {string} due
 * @returns {string}
 */
const periodEnd = (anchor, series, due) => (series.grid_from > due ? series.grid_from : nextDueDay(anchor, series, due));

/**
 * Ist `due` bis `until` ein Zeitraum des JETZIGEN Rhythmus? Gefragt wird nicht nach
 * `grid_from`: das wandert auch, wenn nur der Tag umzieht, und dann ist es weiter
 * dieselbe Zahlung.
 * @param {any} anchor
 * @param {string} due
 * @param {string} until
 */
const isOnePeriod = (anchor, due, until) => periodStart(nextDueDay(anchor, { start_date: due }, due), anchor) === periodStart(until, anchor);

/**
 * Haelt an einer eben bestaetigten Buchung fest, bis wann sie gilt, solange das
 * Raster dafuer bekannt ist; an einer wieder offenen loescht es das, ausser sie
 * stammt aus einem frueheren Rhythmus: dann bleibt sie die Zahlung ihres Zeitraums,
 * mit ihrem Betrag (moveSeriesGrid()). Nach dem Schreiben der Zeile aufrufen, bei
 * einer Ueberweisung vor dem Spiegeln.
 * @param {any} database
 * @param {any} previous  die Zeile VOR der Aenderung
 */
export function recordCoverage(database, previous) {
  const entry = database.prepare('SELECT * FROM budget_entries WHERE id = ?').get(previous.id);
  if (entry.recurrence_parent_id == null || (!entry.confirmed_at && !previous.confirmed_at)) return;
  if (entry.confirmed_at && entry.covers_until) return;
  let anchor = database.prepare('SELECT * FROM budget_entries WHERE id = ?').get(entry.recurrence_parent_id);
  let series = database.prepare('SELECT start_date, grid_from FROM budget_series WHERE anchor_id = ?').get(entry.recurrence_parent_id);
  // Auch nach dem Beenden wird noch bestaetigt: dann gilt das letzte Raster (#3493).
  if (anchor && !series) {
    series = endedGrid(database, anchor);
    anchor = { ...anchor, ...series };
  }
  const due = entry.due_date ?? entry.date;
  const until = anchor && series ? periodEnd(anchor, series, due) : null;
  let value = until;
  if (!entry.confirmed_at) {
    const held = entry.covers_until ?? until;
    value = held && !(anchor && isOnePeriod(anchor, due, held)) ? held : null;
  }
  database.prepare('UPDATE budget_entries SET covers_until = ? WHERE id = ?').run(value, entry.id);
}

/**
 * Die Faelligkeitstage des JETZIGEN Rasters von `from` bis vor `to`.
 * @param {any} orig  aus seriesRow()
 * @param {string} from
 * @param {string} to
 */
function dueDaysBetween(orig, from, to) {
  /** @type {string[]} */
  const days = [];
  const [year, month] = from.split('-').map(Number);
  for (const key of monthsUntil(year * 12 + month - 1, to)) {
    days.push(...seriesDatesInMonth({ ...orig, end_date: null }, key).filter((day) => day >= from && day < to));
  }
  return days;
}

/**
 * Eine Serien-Aenderung verschiebt das Raster: Vorkommen, die ab `gridStart`
 * faellig sind, fallen weg und entstehen beim naechsten Aufruf neu, davor
 * entsteht nichts mehr. Bestaetigte bleiben immer (#3489), ebenso von Hand
 * verlegte (`due_date`): ihr Datum hat jemand gewaehlt. Was vor heute steht, ist
 * gebucht.
 *
 * Eine offene, die so stehen bleibt, ist weiter die Zahlung IHRES Zeitraums:
 * - neuer Rhythmus: `covers_until` haelt dessen Ende fest. Sie behaelt damit auch
 *   ihren Betrag (100 im Monat sind keine 1200 im Jahr), und der neue Rhythmus
 *   legt in diesem Zeitraum nichts daneben, solange es sie gibt (occurrenceWriter()).
 * - nur der Tag zieht um: es ist dieselbe Zahlung im neuen Raster, ihr
 *   Faelligkeitstag zieht mit.
 *
 * Nach dem Schreiben von Anker und Definition aufrufen.
 * @param {any} database
 * @param {any} anchor  der Anker VOR der Aenderung
 * @param {any} series  die Definition VOR der Aenderung
 * @param {{ gridStart: string, today: string, sameRhythm: boolean }} change  gridStart
 *   aus gridStartAfterConfirmed()
 */
export function moveSeriesGrid(database, anchor, series, { gridStart, today, sameRhythm }) {
  database.prepare(`
    DELETE FROM budget_entries
     WHERE recurrence_parent_id = ? AND date >= ? AND date >= ? AND confirmed_at IS NULL AND due_date IS NULL
  `).run(anchor.id, gridStart, today);
  // Zieht nur der Tag um, beginnt es vor dem Ende des bestaetigten Zeitraums: das
  // endet dann hier, auch fuer einen spaeteren Neustart der Serie.
  database.prepare(`
    UPDATE budget_entries SET covers_until = ?
     WHERE recurrence_parent_id = ? AND confirmed_at IS NOT NULL AND COALESCE(due_date, date) < ? AND covers_until > ?
  `).run(gridStart, anchor.id, gridStart, gridStart);
  // Das neue Raster gilt ab hier, auch fuer den Monatsaufruf: davor steht der
  // Bestand auf dem alten, und ein Vorkommen auf dem neuen daneben waere eine
  // zweite Buchung fuer denselben Zeitraum (Review-Befund in #1585). Siehe
  // occurrenceWriter().
  database.prepare('UPDATE budget_series SET grid_from = ? WHERE anchor_id = ?').run(gridStart, anchor.id);

  if (sameRhythm) keepMovedInPeriod(database, anchor, series, { gridStart, today });
  else holdOldPeriods(database, anchor, series, today);
}

/**
 * Neuer Rhythmus: was ab heute offen stehen bleibt, haelt das Ende seines alten
 * Zeitraums fest. Dieselbe Grenze wie bei den bestaetigten in
 * gridStartAfterConfirmed(): was vor heute faellig war und datiert ist, ist
 * gebucht und haelt nichts frei.
 * @param {any} database
 * @param {any} anchor
 * @param {any} series
 * @param {string} today
 */
function holdOldPeriods(database, anchor, series, today) {
  const kept = database.prepare(`
    SELECT id, COALESCE(due_date, date) AS due FROM budget_entries
     WHERE recurrence_parent_id = ? AND confirmed_at IS NULL AND covers_until IS NULL AND (date >= ? OR due_date >= ?)
  `).all(anchor.id, today, today);
  const write = database.prepare('UPDATE budget_entries SET covers_until = ? WHERE id = ?');
  for (const { id, due } of kept) write.run(periodEnd(anchor, series, due), id);
}

/**
 * Nur der Tag zieht um: der Faelligkeitstag einer verlegten Zahlung geht auf den
 * desselben Zeitraums im neuen Raster, sonst stuende dort eine zweite. Auch der
 * Starttag zaehlt, wenn die erste Buchung schon gebucht ist: dann entsteht dort
 * ein Vorkommen (materializeSeriesStart()), das seriesDatesInMonth() nicht nennt.
 * @param {any} database
 * @param {any} anchor
 * @param {any} series
 * @param {{ gridStart: string, today: string }} change
 */
function keepMovedInPeriod(database, anchor, series, { gridStart, today }) {
  const orig = seriesRow(database, anchor.id);
  const start = anchor.date < today ? orig.start_date : '';
  const held = database.prepare('SELECT 1 FROM budget_entries WHERE recurrence_parent_id = ? AND COALESCE(due_date, date) = ?');
  const moved = database.prepare(`
    SELECT id, due_date AS due FROM budget_entries
     WHERE recurrence_parent_id = ? AND confirmed_at IS NULL AND covers_until IS NULL AND due_date IS NOT NULL
     ORDER BY due_date
  `).all(anchor.id);
  for (const { id, due } of moved) {
    const [from, to] = [due, periodEnd(anchor, series, due)].map((day) => periodStart(day, anchor));
    const day = [...(start >= from && start < to ? [start] : []), ...dueDaysBetween(orig, from, to)]
      .find((next) => next >= gridStart && !held.get(anchor.id, next));
    if (day) database.prepare('UPDATE budget_entries SET due_date = ? WHERE id = ?').run(day, id);
  }
}
