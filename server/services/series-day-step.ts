/**
 * Module: a series whose stored day is not the day the household sees (#4186)
 * Purpose: a series stored as an instant (`Z`) counts its rule on UTC days. Stored Friday 00:30Z,
 *          the household in New York sees Thursday 19:30. A changed start is stored as the
 *          household's wall time, and from then on the rule counts the household's days. This is
 *          the step between the two, and the rule that takes it along.
 * Dependencies: services/calendar-events.js, services/event-interval.ts, services/recurrence.js
 */

import { expandRecurringEvents, LAST_DATE_KEY, occurrenceClock, occurrenceSlotOf } from './calendar-events.js';
import { comparableEventTime } from './event-interval.ts';
import { parseRRule } from './recurrence.js';
import { hasExplicitZone, shiftDateKey } from '../utils/timezone.js';

type SeriesRow = Record<string, any>;

const DAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
/** So many occurrences are compared: a daily rule for a year, a monthly one for thirty. */
const COMPARED = 400;

/**
 * By how many days (-1, 0 or 1) the occurrences of `before` are counted anew once
 * it is stored as `after`. Zero where both count the same days: only an instant
 * that becomes wall time takes a step, and a timed series with a zone of its own
 * is still counted in that zone.
 */
export function seriesDayStep(before: SeriesRow, after: SeriesRow, zone: string): number {
  if (!before.recurrence_rule || before.all_day || !hasExplicitZone(before.start_datetime)) return 0;
  if (hasExplicitZone(after.start_datetime) || (after.tzid && !after.all_day)) return 0;
  const seen = comparableEventTime(before.start_datetime, false, zone)!.slice(0, 10);
  const counted = occurrenceClock(before, zone as any).seriesStart;
  return Math.round((Date.parse(seen) - Date.parse(counted)) / 86_400_000);
}

function countedDays(row: SeriesRow, zone: string): string[] {
  return expandRecurringEvents([row], '0001-01-01', LAST_DATE_KEY, null, {
    householdZone: zone, maxOccurrencesPerSeries: COMPARED,
  } as any).map((occurrence: any) => occurrenceSlotOf(occurrence).day);
}

/** The last day an `UNTIL` allows. One with a time ends before an occurrence that starts later that day. */
function lastDayOf(before: SeriesRow, zone: string): string {
  const until = parseRRule(before.recurrence_rule)!.untilSpec!;
  const day = comparableEventTime(until.day.toISOString(), true, zone)!;
  const start = Date.parse(String(occurrenceClock(before, zone as any).instantFor(day)));
  return until.instantMs !== null && start > until.instantMs ? shiftDateKey(day, -1) : day;
}

/**
 * The rule of `before` for the household's days, `step` days along. Null where no
 * rule says the same: "the 31st" is not "the 30th" in every month, nor is the
 * Thursday before the first Friday always the first Thursday. Nothing is guessed
 * here, the occurrences of both rules are compared.
 */
export function ruleForSeenDays(before: SeriesRow, after: SeriesRow, step: number, zone: string): string | null {
  const rule = String(before.recurrence_rule);
  if (!parseRRule(rule)) return rule;
  const shifted = rule
    .replace(/(BYDAY=)([^;]*)/i, (_, name, days) => name + days.replace(/SU|MO|TU|WE|TH|FR|SA/gi,
      (day: string) => DAYS[(DAYS.indexOf(day.toUpperCase()) + step + 7) % 7]))
    .replace(/(UNTIL=)[^;]*/i, (_, name) => name + shiftDateKey(lastDayOf(before, zone), step).replaceAll('-', ''));
  const seen = comparableEventTime(before.start_datetime, false, zone)!;
  const now = countedDays(before, zone).map((day) => shiftDateKey(day, step));
  const then = countedDays({
    ...before, tzid: null, all_day: after.all_day, end_datetime: null, recurrence_rule: shifted,
    start_datetime: after.all_day ? seen.slice(0, 10) : seen,
  }, zone);
  return now.join() === then.join() ? shifted : null;
}
