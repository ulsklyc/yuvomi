/**
 * Module: task statistics (#1753)
 * Purpose: how many tasks were completed on each day of a range.
 */

import { taskVisibleWhere } from '../authorize/index.ts';
import { shiftDateKey, todayKey, utcToWall } from '../utils/timezone.js';

/**
 * The completion rows the reader may see, counted by the calendar day of
 * `zone`, one entry per day of the range that ends today, days without a
 * completion included. Same visibility rule as the completion feed.
 *
 * @param {any} d  database connection
 * @param {object} opts
 * @param {import('../authorize/index.ts').TaskReader} opts.reader
 * @param {number} opts.days
 * @param {string} opts.zone  IANA zone of the household
 * @param {Date} [opts.now]
 * @returns {{ date: string, count: number }[]}
 */
export function completionsPerDay(d, { reader, days, zone, now = new Date() }) {
  const today = utcToWall(now.toISOString(), zone)?.date ?? todayKey(d, now);
  const counts = new Map();
  for (let back = days - 1; back >= 0; back -= 1) counts.set(shiftDateKey(today, -back), 0);

  // A local day starts at most 14 hours from its UTC midnight, so one spare day
  // is enough for the index range; the exact day is decided per row below.
  const since = `${shiftDateKey(today, -days)}T00:00:00Z`;
  const rows = d.prepare(`
    SELECT c.completed_at
      FROM task_completions c
      JOIN tasks t ON t.id = c.task_id
     WHERE c.completed_at >= @since AND ${taskVisibleWhere(reader, 't')}
  `).all({ since, me: reader.userId });
  for (const row of rows) {
    const day = utcToWall(row.completed_at, zone)?.date;
    if (counts.has(day)) counts.set(day, counts.get(day) + 1);
  }
  return [...counts].map(([date, count]) => ({ date, count }));
}
