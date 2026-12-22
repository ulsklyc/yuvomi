/**
 * Module: Settings - cron expression in plain text
 * Purpose: `BACKUP_SCHEDULE` is a free cron line from the environment. Showing it raw
 *          ("0 2 * * *") requires the operator to read cron; the administration page
 *          therefore names the time first and only shows the expression as proof.
 * Dependencies: /i18n.js, /shared/timezone.ts.
 *
 * TWO ZONES, ONE TIME. The cron runs in the server's zone (`TZ`, otherwise UTC),
 * the card shows "Next backup" in the household zone. The sentence therefore does
 * not read its time from the expression, but from the actual next run (`nextRun`),
 * converted with the same helpers as any other point in time of the app
 * (`zonedFields`). Where that gives no statement for every run, there is no
 * sentence, and the expression stands there.
 */

import { t, formatTime, getLocale } from '/i18n.js';
import { isValidTimeZone, wallTimeCandidates, zonedFields, zonedWeekday } from '/shared/timezone.ts';

const NUMBER = /^\d+$/;
const STEP = /^\*\/(\d+)$/;
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const pad2 = (n: number) => String(n).padStart(2, '0');

// Cron counts weekdays from Sunday and accepts 7 as a second Sunday.
// node-cron accepts short and long names in any spelling (`sun`, `Sunday`).
const WEEKDAY_NAMES = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

/**
 * The ONE weekday of a field, 0 (Sunday) to 6, or null.
 *
 * THE WHOLE FIELD MUST BE THE DAY: `mon-fri` and `mon,wed,fri` start with a name,
 * but run on several days. Cut off at the start, it said "Every Monday" there, and
 * "overdue" measured against seven days instead of one.
 */
function parseWeekday(field: string): number | null {
  if (NUMBER.test(field)) {
    const value = Number(field);
    return value >= 0 && value <= 7 ? value % 7 : null;
  }
  const name = field.toLowerCase();
  const index = WEEKDAY_NAMES.findIndex((day) => name === day || name === day.slice(0, 3));
  return index === -1 ? null : index;
}

function timeLabel(hour: number, minute: number) {
  // As a plain time, not as a Date: a schedule is wall-clock time, and a Date would
  // be a point in time that a set household zone would shift.
  return formatTime(`${pad2(hour)}:${pad2(minute)}`);
}

function weekdayLabel(dow: number) {
  // 2000-01-02 was a Sunday: +dow hits every weekday without time zone arithmetic.
  const date = new Date(2000, 0, 2 + dow);
  return new Intl.DateTimeFormat(getLocale(), { weekday: 'long' }).format(date);
}

/**
 * The recognized pattern of a cron expression. ONE decomposition for the plain
 * text and for the interval between two runs: what the sentence "Daily at 02:00"
 * names is then also what the backup card measures "overdue" against. Everything
 * outside the four patterns (lists, ranges, month fields) is null.
 */
type CronPattern =
  | { kind: 'hourly'; count: number; minute: number }
  | { kind: 'daily'; hour: number; minute: number }
  | { kind: 'weekly'; weekday: number; hour: number; minute: number }
  | { kind: 'monthly'; day: number; hour: number; minute: number };

function parseCronSchedule(expression: unknown): CronPattern | null {
  const fields = String(expression ?? '').trim().split(/\s+/);
  if (fields.length !== 5) return null;

  const [minute, hour, dom, month, dow] = fields;
  if (month !== '*') return null;

  const stepHour = hour.match(STEP);
  if (stepHour && NUMBER.test(minute) && dom === '*' && dow === '*') {
    const count = Number(stepHour[1]);
    if (count < 1 || count > 23) return null;
    return { kind: 'hourly', count, minute: Number(minute) };
  }

  if (!NUMBER.test(minute) || !NUMBER.test(hour)) return null;
  const at = { hour: Number(hour), minute: Number(minute) };

  if (dom === '*' && dow === '*') return { kind: 'daily', ...at };
  if (dom === '*' && dow !== '*') {
    const weekday = parseWeekday(dow);
    if (weekday == null) return null;
    return { kind: 'weekly', weekday, ...at };
  }
  if (dow === '*' && NUMBER.test(dom)) {
    const day = Number(dom);
    if (day < 1 || day > 31) return null;
    return { kind: 'monthly', day, ...at };
  }
  return null;
}

/**
 * Does the next run in the server's zone hit the time and day of the expression?
 * If not, it does not belong to this schedule.
 */
function matchesServerClock(pattern: CronPattern, ms: number, serverZone: string): boolean {
  const f = zonedFields(ms, serverZone);
  if (!f || f.minute !== pattern.minute) return false;
  if (pattern.kind === 'hourly') return f.hour % pattern.count === 0;
  if (f.hour !== pattern.hour) return false;
  if (pattern.kind === 'weekly') return new Date(Date.UTC(f.year, f.month - 1, f.day)).getUTCDay() === pattern.weekday;
  if (pattern.kind === 'monthly') return f.day === pattern.day;
  return true;
}

/**
 * The run after `ms`, as the cron computes it: a wall-clock time in the server
 * zone, as a point in time. null if that wall-clock time does not exist there, or
 * exists twice (switchover) - then no statement is safe.
 */
function followingRunMs(pattern: CronPattern, ms: number, serverZone: string): number | null {
  const f = zonedFields(ms, serverZone);
  if (!f) return null;
  // Calendar arithmetic on Date.UTC: fields only, no zone.
  let day = Date.UTC(f.year, f.month - 1, f.day);
  let hour = f.hour;
  if (pattern.kind === 'hourly') {
    hour += pattern.count;
    if (hour > 23) { hour = 0; day += DAY_MS; }
  } else if (pattern.kind === 'daily') {
    day += DAY_MS;
  } else if (pattern.kind === 'weekly') {
    day += 7 * DAY_MS;
  } else {
    // The next month that has this day: at most two ahead (31 January -> 31 March).
    const next = [1, 2]
      .map((step) => new Date(Date.UTC(f.year, f.month - 1 + step, pattern.day)))
      .find((date) => date.getUTCDate() === pattern.day);
    if (!next) return null;
    day = next.getTime();
  }
  const date = new Date(day);
  const wall = `${String(date.getUTCFullYear()).padStart(4, '0')}-${pad2(date.getUTCMonth() + 1)}-${pad2(date.getUTCDate())}T${pad2(hour)}:${pad2(f.minute)}`;
  const candidates = wallTimeCandidates(wall, serverZone);
  return candidates.length === 1 ? Date.parse(candidates[0].instant) : null;
}

/**
 * The pattern of a run in the household zone, or null.
 */
function localPatternAt(pattern: CronPattern, ms: number): CronPattern | null {
  const f = zonedFields(ms);
  if (!f) return null;
  if (pattern.kind === 'hourly') return { kind: 'hourly', count: pattern.count, minute: f.minute };
  if (pattern.kind === 'daily') return { kind: 'daily', hour: f.hour, minute: f.minute };
  if (pattern.kind === 'weekly') {
    const weekday = zonedWeekday(ms);
    if (weekday == null) return null;
    const shift = (weekday - pattern.weekday + 7) % 7;
    if (shift !== 0 && shift !== 1 && shift !== 6) return null;
    return { kind: 'weekly', weekday, hour: f.hour, minute: f.minute };
  }
  const day = f.day;
  if (day !== pattern.day) {
    if (Math.abs(day - pattern.day) !== 1 || pattern.day > 28 || day < 1 || day > 28) return null;
  }
  return { kind: 'monthly', day, hour: f.hour, minute: f.minute };
}

/**
 * The pattern in the household zone, read from the next run, or null.
 *
 * - The time (and for the hourly interval the minute) is that of the next run in
 *   the household zone, also in zones with a half-hour offset (+05:30).
 * - Weekday and day of the month tip over if the run slips past midnight. No zone
 *   shifts further than one day; a next run that lies further away does not belong
 *   to this expression.
 * - A day of the month tips only where there is a source and target day in every
 *   month (1st-28th). The 31st at 23:00 UTC is the 1st in Berlin - but only after
 *   months with 31 days.
 * - The sentence must also hold for the run after that. This file computes that one
 *   the way the cron does - a wall-clock time of the server zone - and reads it in
 *   the household zone. If it names another time (or another day), one of the two
 *   zones switches its clocks before it and the other does not: null.
 *
 * ON THE FOLLOWING RUN, NOT AT A MEASURING POINT. A point one interval further
 * skipped situations that apply only in between: a monthly run on the 29th lies 62
 * days apart, and between New York and Berlin the interval differs by three weeks
 * in spring and one in autumn. 29.10.2026 is 07:00 in Berlin, but 29.09. and 30.11.
 * are 08:00.
 *
 * SAME FIELDS ARE NOT THE SAME ZONE. A UTC server and a household in London name
 * the same time in winter, but not after the switchover. Therefore the zone the
 * server names (`scheduler.timezone`) counts. If it names none (older server, new
 * interface from the cache), UTC applies, the scheduler's default.
 */
function householdPattern(pattern: CronPattern, nextRun: unknown, serverZone: unknown): CronPattern | null {
  if (typeof nextRun !== 'string' || !nextRun) return null;
  const ms = Date.parse(nextRun);
  if (Number.isNaN(ms)) return null;
  const known = isValidTimeZone(serverZone);
  const server = known ? (serverZone as string) : 'UTC';
  if (known && !matchesServerClock(pattern, ms, server)) return null;

  const local = localPatternAt(pattern, ms);
  if (!local) return null;
  const following = followingRunMs(pattern, ms, server);
  if (following == null) return null;
  const then = localPatternAt(pattern, following);
  return then && JSON.stringify(then) === JSON.stringify(local) ? local : null;
}

/**
 * Translates the common backup rhythms into a sentence in the household zone.
 * Everything beyond that (lists, ranges, month fields) yields null - there the
 * expression itself is the most honest information. Likewise without `nextRun` (no
 * running schedule): without it the sentence would not know in which zone its
 * "02:00" applies.
 *
 * @param expression
 * @param nextRun The next run as an ISO point in time (`scheduler.nextRun`)
 * @param [serverZone] The zone of the cron (`scheduler.timezone`); if it is missing, UTC applies
 */
export function formatCronSchedule(expression: unknown, nextRun: unknown, serverZone?: unknown): string | null {
  const parsed = parseCronSchedule(expression);
  if (!parsed) return null;
  const pattern = householdPattern(parsed, nextRun, serverZone);
  if (!pattern) return null;

  if (pattern.kind === 'hourly') {
    return t('settings.backupSchedulerCronHourly', {
      count: pattern.count,
      minute: pad2(pattern.minute),
    });
  }

  const time = timeLabel(pattern.hour, pattern.minute);
  if (pattern.kind === 'daily') return t('settings.backupSchedulerCronDaily', { time });
  if (pattern.kind === 'weekly') {
    return t('settings.backupSchedulerCronWeekly', { weekday: weekdayLabel(pattern.weekday), time });
  }
  return t('settings.backupSchedulerCronMonthly', { day: pattern.day, time });
}

/**
 * The longest interval between two runs of a recognized schedule, in
 * milliseconds; null for everything that `formatCronSchedule` does not name either.
 *
 * THE LONGEST, NOT THE USUAL ONE: whoever measures "overdue" against this must
 * never warn too early. A month therefore counts as 31 days. A run on the 29th, 30th
 * or 31st drops out in short months (cron does not catch it up), and the interval
 * then spans two months: at most 61 days (31 October to 31 December), here 62.
 */
export function cronScheduleIntervalMs(expression: unknown): number | null {
  const pattern = parseCronSchedule(expression);
  return pattern ? intervalOf(pattern) : null;
}

function intervalOf(pattern: CronPattern): number {
  if (pattern.kind === 'hourly') return pattern.count * HOUR_MS;
  if (pattern.kind === 'daily') return DAY_MS;
  if (pattern.kind === 'weekly') return 7 * DAY_MS;
  return (pattern.day > 28 ? 62 : 31) * DAY_MS;
}
