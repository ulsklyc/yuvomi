/**
 * Modul: Budget-Tracker - Zeitraeume
 * Zweck: from/to fuer Statistik und CSV-Export. Welche Tage ein Budgetmonat
 *        hat, sagt allein public/shared/budget-period.ts (#2063).
 */
import { budgetPeriod, budgetMonthOf } from '../../../public/shared/budget-period.ts';
import { MONTH_RE } from '../../api/formats.ts';
import { utcDateKey } from '../../utils/timezone.js';
import { DATE_RE, STATS_RANGES, addMonths, todayLocalDateKey } from './helpers.js';

const MS_PER_DAY = 86_400_000;
const ymd = utcDateKey;

/**
 * Leitet Zeitraum, Vorperiode und lückenlose Bucket-Keys aus range+anchor ab.
 * @param {'week'|'month'|'year'} range
 * @param {string} anchor  YYYY-MM-DD
 * @param {number} [startDay]
 */
export function computeStatsRange(range, anchor, startDay = 1) {
  if (!STATS_RANGES.has(range)) throw new Error('invalid range');
  if (!DATE_RE.test(anchor)) throw new Error('invalid anchor');
  const a = new Date(`${anchor}T00:00:00Z`);
  if (Number.isNaN(a.getTime())) throw new Error('invalid anchor');

  if (range === 'week') {
    const dow = (a.getUTCDay() + 6) % 7; // Mo=0 .. So=6
    const start = new Date(a); start.setUTCDate(a.getUTCDate() - dow);
    const end   = new Date(start); end.setUTCDate(start.getUTCDate() + 6);
    const prevS = new Date(start); prevS.setUTCDate(start.getUTCDate() - 7);
    const prevE = new Date(start); prevE.setUTCDate(start.getUTCDate() - 1);
    const bucketKeys = [];
    for (let i = 0; i < 7; i++) {
      const d = new Date(start); d.setUTCDate(start.getUTCDate() + i);
      bucketKeys.push(ymd(d));
    }
    return { range, from: ymd(start), to: ymd(end), prevFrom: ymd(prevS), prevTo: ymd(prevE), granularity: 'day', bucketKeys };
  }

  // The rolled-over day, as ever: an anchor of 30 February is in March.
  const anchorKey = ymd(a);

  if (range === 'month') {
    const month = budgetMonthOf(anchorKey, startDay);
    const { from, end } = budgetPeriod(month, startDay);
    const prev = budgetPeriod(addMonths(month, -1), startDay);
    const bucketKeys = [];
    for (let at = Date.parse(`${from}T00:00:00Z`); at <= Date.parse(`${end}T00:00:00Z`); at += MS_PER_DAY) {
      bucketKeys.push(ymd(new Date(at)));
    }
    return { range, from, to: end, prevFrom: prev.from, prevTo: prev.end, granularity: 'day', bucketKeys };
  }

  // year: the twelve budget months named after it.
  const y = Number(budgetMonthOf(anchorKey, startDay).slice(0, 4));
  const months = (/** @type {number} */ year) => Array.from({ length: 12 }, (_, i) => `${year}-${String(i + 1).padStart(2, '0')}`);
  const span = (/** @type {number} */ year) => ({ from: budgetPeriod(`${year}-01`, startDay).from, to: budgetPeriod(`${year}-12`, startDay).end });
  const current = span(y);
  const previous = span(y - 1);
  return {
    range, from: current.from, to: current.to,
    prevFrom: previous.from, prevTo: previous.to,
    granularity: 'month', bucketKeys: months(y),
  };
}

/**
 * Leitet Zeitraum aus from/to oder month ab.
 * @param {{ from?: string, to?: string, month?: string }} query
 * @param {number} [startDay]
 * @param {string} [today]  picks the period when neither is given
 * @returns {{ from: string, to: string }} YYYY-MM-DD
 */
export function resolveExportRange({ from, to, month }, startDay = 1, today = todayLocalDateKey()) {
  if (DATE_RE.test(from || '') && DATE_RE.test(to || '')) return { from: String(from), to: String(to) };
  const m = MONTH_RE.test(month || '') ? String(month) : budgetMonthOf(today, startDay);
  const period = budgetPeriod(m, startDay);
  return { from: period.from, to: period.to };
}
