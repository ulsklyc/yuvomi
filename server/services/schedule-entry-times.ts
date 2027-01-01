/**
 * Module: own times of an override or extra, and keep_lessons
 * Purpose: the one place that checks, writes and lists what schedule_entry_times
 *          holds, for the override, extra and day routes.
 * Dependencies: utils/sql-in-list.ts.
 */
import { sqlInList } from '../utils/sql-in-list.ts';
import type { Database } from '../authorize/index.ts';

type Row = Record<string, any>;
export type TimesColumn = 'override_id' | 'extra_id';

/** What a body says: a key left out is `undefined`, `null` (or "") removes. */
export type TimesInput = { start_time?: string | null; end_time?: string | null; keep_lessons?: boolean | null };

const TIMES_PAIR_MESSAGE = 'start_time and end_time must be provided together.';
export const TIMES_NEED_SHIFT_MESSAGE = 'Own times need a shift type.';

export function timesInput(body: Row | null | undefined): TimesInput {
  const time = (value: unknown) => (value === undefined ? undefined : (value as string) || null);
  return { start_time: time(body?.start_time), end_time: time(body?.end_time), keep_lessons: body?.keep_lessons ?? undefined };
}

/** The sentence that refuses the input, or null. */
export function timesError(input: TimesInput, shiftTypeId: number | null): string | null {
  if ((input.start_time === undefined) !== (input.end_time === undefined)) return TIMES_PAIR_MESSAGE;
  if (Boolean(input.start_time) !== Boolean(input.end_time)) return TIMES_PAIR_MESSAGE;
  if (input.start_time && shiftTypeId == null) return TIMES_NEED_SHIFT_MESSAGE;
  return null;
}

/**
 * Applies the input to one row. Left out = kept; a row that just changed its
 * shift type has nothing left to keep (the triggers drop it). An override that
 * gets own times for the first time keeps the day's lessons unless told
 * otherwise; removing the times ends that.
 */
export function applyEntryTimes(database: Database, column: TimesColumn, rowId: number, input: TimesInput): void {
  if (input.start_time === undefined && input.keep_lessons === undefined) return;
  const old = database.prepare(`SELECT start_time, end_time, keep_lessons FROM schedule_entry_times WHERE ${column} = ?`).get(rowId) as Row | undefined;
  const start = input.start_time === undefined ? old?.start_time ?? null : input.start_time;
  const end = input.end_time === undefined ? old?.end_time ?? null : input.end_time;
  let keep = false;
  if (column === 'override_id') {
    if (input.keep_lessons != null) keep = input.keep_lessons;
    else if (input.start_time === undefined) keep = Boolean(old?.keep_lessons);
    else if (start != null) keep = old?.start_time ? Boolean(old.keep_lessons) : true;
  }
  if (start == null && !keep) {
    database.prepare(`DELETE FROM schedule_entry_times WHERE ${column} = ?`).run(rowId);
    return;
  }
  database.prepare(`INSERT INTO schedule_entry_times (${column}, start_time, end_time, keep_lessons) VALUES (?, ?, ?, ?)
    ON CONFLICT (${column}) DO UPDATE SET start_time = excluded.start_time, end_time = excluded.end_time, keep_lessons = excluded.keep_lessons`)
    .run(rowId, start, end, Number(keep));
}

/** The stored rows by override or extra id. */
export function entryTimesOf(database: Database, column: TimesColumn, ids: number[]): Map<number, Row> {
  if (!ids.length) return new Map();
  const list = sqlInList(ids);
  const rows = database.prepare(`SELECT * FROM schedule_entry_times WHERE ${column} IN (${list.sql})`).all(list.param) as Row[];
  return new Map(rows.map((row) => [row[column], row]));
}

/** Override or extra rows as the API lists them: the keys only where something is set. */
export function withEntryTimes<T extends { id: number }>(database: Database, column: TimesColumn, rows: T[]): (T & Row)[] {
  const times = entryTimesOf(database, column, rows.map((row) => row.id));
  return rows.map((row) => {
    const own = times.get(row.id);
    return {
      ...row,
      ...(own?.start_time ? { start_time: own.start_time, end_time: own.end_time } : {}),
      ...(own?.keep_lessons ? { keep_lessons: true } : {}),
    };
  });
}
