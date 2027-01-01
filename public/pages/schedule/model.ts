// What the views Tag, Woche and Monat read from the entries: pure, no DOM, no state of its own.
// The clock rules (night shift, 24 h, continuation) come from utils/schedule-today.ts.
import type { ScheduleEntry, ShiftType } from './types.ts';
import type { DayRow } from '/utils/schedule-types.ts';
import { dayRows, hasClockTimes, clockMinutes, shiftMinutes, isTimetableDay, MINUTES_PER_DAY } from '/utils/schedule-today.ts';
import { addLocalDays } from '/shared/date.ts';
import { isCancelled } from '/utils/schedule-plan.ts';

export type DayIndex = Map<string, ScheduleEntry[]>;

export function indexEntries(entries: readonly ScheduleEntry[]): DayIndex {
  const byKey: DayIndex = new Map();
  for (const entry of entries ?? []) {
    const key = `${entry.date_key}:${entry.user_id}`;
    if (!byKey.has(key)) byKey.set(key, []);
    byKey.get(key)!.push(entry);
  }
  return byKey;
}

const entriesOf = (index: DayIndex, dateKey: string, userId: number) => index.get(`${dateKey}:${userId}`) ?? [];

/** One person on one day, as every view draws it. */
export interface PersonDay {
  userId: number;
  dateKey: string;
  /** Every row in clock order: what reaches in from yesterday first. Free markers are no rows. */
  rows: DayRow[];
  /** Today's own entries of the plan (rotation or override), in clock order. */
  main: ScheduleEntry[];
  extras: ScheduleEntry[];
  cont: ScheduleEntry[];
  /** Two or more rotation entries: the day reads as one block with lines. */
  timetable: boolean;
  /** A day off entered for this date (an override without a shift type). */
  markedFree: boolean;
}

export function personDay(index: DayIndex, dateKey: string, userId: number, { nowMinutes = null }: { nowMinutes?: number | null } = {}): PersonDay {
  const all = entriesOf(index, dateKey, userId);
  const rows = dayRows(all, entriesOf(index, addLocalDays(dateKey, -1), userId), { nowMinutes });
  return {
    userId,
    dateKey,
    rows,
    main: rows.filter((row) => !row.cont && row.entry.source !== 'extra').map((row) => row.entry),
    extras: rows.filter((row) => !row.cont && row.entry.source === 'extra').map((row) => row.entry),
    cont: rows.filter((row) => row.cont).map((row) => row.entry),
    timetable: isTimetableDay(rows),
    markedFree: all.some((entry) => entry.source === 'override' && !entry.shift_type),
  };
}

/**
 * Who of `ids` has nothing on any of `dateKeys`, nothing running over from the night before either: they stand in one
 * line instead of taking a row or column each. One person alone, and `keep` (the one chosen), stay where they are.
 */
export function splitFree(index: DayIndex, ids: readonly number[], dateKeys: readonly string[], keep: number | null = null): { busy: number[]; free: number[] } {
  const free = ids.length < 2 ? [] : ids.filter((id) => id !== keep && dateKeys.every((dateKey) => !personDay(index, dateKey, id).rows.length));
  return { busy: ids.filter((id) => !free.includes(id)), free };
}

export type Span = [start: number, end: number];

/** Start and end of an entry in minutes of the shown day; an end past midnight stops at 24:00. null without times. */
export function clockSpan(entry: ScheduleEntry, cont = false): Span | null {
  const type: ShiftType | null | undefined = entry.shift_type;
  if (!hasClockTimes(type) || isCancelled(entry)) return null;
  if (cont) return [0, clockMinutes(type.end_time)];
  const start = clockMinutes(type.start_time);
  return [start, Math.min(start + shiftMinutes(type), MINUTES_PER_DAY)];
}

export const daySpans = (day: PersonDay): Span[] => day.rows
  .map((row) => clockSpan(row.entry, row.cont))
  .filter((span): span is Span => !!span && span[1] > span[0]);

/** The time of day from which a common free window is looked for on a day other than today. */
const FREE_FROM_MINUTES = 6 * 60;
const FREE_WINDOW_MINUTES = 60;

export type CommonFree =
  | { kind: 'allDay' }
  | { kind: 'never' }
  | { kind: 'from'; from: number }
  | { kind: 'between'; from: number; to: number };

/**
 * The longest time (at least an hour) in which nobody of `days` has anything with clock times, from `after`
 * (now for today, else 06:00). All-day entries (vacation, sick) block nothing: the person is at home.
 */
export function commonFree(days: readonly PersonDay[], { nowMinutes = null }: { nowMinutes?: number | null } = {}): CommonFree {
  const busy = days.flatMap(daySpans).sort((a, b) => a[0] - b[0]);
  if (!busy.length) return { kind: 'allDay' };
  let cursor = nowMinutes === null ? FREE_FROM_MINUTES : Math.max(FREE_FROM_MINUTES, nowMinutes);
  let best: Span = [0, 0];
  for (const [start, end] of [...busy, [MINUTES_PER_DAY, MINUTES_PER_DAY] as Span]) {
    if (start - cursor > best[1] - best[0]) best = [cursor, start];
    cursor = Math.max(cursor, end);
  }
  if (best[1] - best[0] < FREE_WINDOW_MINUTES) return { kind: 'never' };
  return best[1] === MINUTES_PER_DAY ? { kind: 'from', from: best[0] } : { kind: 'between', from: best[0], to: best[1] };
}

/**
 * The hours the timeline shows: from 06 (or an hour before the earliest start) to 22 or later, and today with the
 * current time in them. A shift running over from the night before does not count for the start: it is cut there.
 */
export function timelineHours(days: readonly PersonDay[], nowMinutes: number | null = null): Span {
  const own = days.flatMap((day) => day.rows.filter((row) => !row.cont).map((row) => clockSpan(row.entry))).filter((span): span is Span => !!span);
  const now = nowMinutes === null ? [] : [nowMinutes];
  const from = Math.min(6 * 60, ...own.map(([start]) => start - 60), ...now);
  const to = Math.max(22 * 60, ...days.flatMap(daySpans).map(([, end]) => end), ...now);
  return [Math.max(0, Math.floor(from / 60)), Math.min(24, Math.ceil(to / 120) * 2)];
}

/** ISO week number of a day key. */
export function isoWeek(dateKey: string): number {
  const [y, m, d] = dateKey.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  date.setUTCDate(date.getUTCDate() + 4 - (date.getUTCDay() || 7));
  const yearStart = Date.UTC(date.getUTCFullYear(), 0, 1);
  return Math.ceil(((date.getTime() - yearStart) / 86400000 + 1) / 7);
}

/** The values a field has been filled with before, newest first: overrides and extras by entry time, then the rotation days. */
export function recentFieldValues(
  fieldId: number,
  { overrides = [], extras = [], patterns = [] }: { overrides?: any[]; extras?: any[]; patterns?: any[] },
  limit = 4,
): string[] {
  const stamp = (row: any) => String(row.updated_at ?? row.created_at ?? '');
  const rows = [
    ...[...overrides, ...extras].sort((a, b) => stamp(b).localeCompare(stamp(a)) || String(b.date_key).localeCompare(String(a.date_key))),
    ...patterns.flatMap((pattern) => pattern.days ?? []),
  ];
  const values: string[] = [];
  for (const row of rows) {
    const value = String(row.field_values?.[fieldId] ?? '').trim();
    if (value && !values.includes(value)) values.push(value);
    if (values.length >= limit) break;
  }
  return values;
}
