/**
 * Module: routines (#1713)
 * Purpose: what makes a routine different from any other recurring task: which
 *          tasks may be one, and how a missed turn moves on.
 *
 * MOVING ON IS ONE UPDATE, NOT A ROW PER SKIPPED DAY. The routine row takes the
 * date of its current turn the first time somebody (or the notification run)
 * looks after that turn has passed; its reminders and checklist go with it.
 * Nothing is recorded for the days in between, so the history holds only what
 * was done. Written rather than computed per read, because `due_date` is read
 * by many queries (overview, wall, search, lists) and `reminders.remind_at` is
 * an absolute instant that would otherwise fire once and never again.
 *
 * Dependencies: services/recurrence.js (the one date arithmetic),
 * public/shared/routine.ts (which routines move on).
 */

import type { Database as ReadDatabase } from '../authorize/index.ts';
import type { TxDatabase } from '../db/tx.ts';
import { withTx } from '../db/tx.ts';
import { nextDueAfterCompletion } from './recurrence.js';
import { forgetReminderDeliveries } from './reminder-delivery-log.js';
import { releaseTaskEarnings } from './rewards.js';
import { syncTaskCompletion } from './task-completions.js';
import {
  daysBetweenDateKeys,
  hasExplicitZone,
  householdTimeZone,
  localToUTCPrecise,
  shiftDateKey,
  todayKey,
  utcToWall,
} from '../utils/timezone.js';
import { remindAtCompareKey, remindAtUtcSql } from '../utils/reminder-schedule.js';
import { createLogger } from '../logger.js';
import { routineMovesOn } from '../../public/shared/routine.ts';

type Database = ReadDatabase & TxDatabase;

const log = createLogger('Routines');

/** A stored `remind_at`, `days` later on the household's wall clock. Null if unreadable. */
export function shiftRemindAt(stored: string, days: number, zone: string): string | null {
  const wall = utcToWall(hasExplicitZone(stored) ? stored : `${stored}Z`, zone);
  if (!wall) return null;
  return localToUTCPrecise(`${shiftDateKey(wall.date, days)}T${wall.time}`, zone).slice(0, 19);
}

/**
 * Whether the task can be a routine: fills missing `due_date` with today only
 * when the routine repeats (an interval-less routine has no due date unless
 * given a one-off one), or returns the refusal. The other fields stay as
 * stored, so that the way back to an ordinary task loses nothing.
 */
export function routineFields(task: {
  parent_task_id?: unknown; is_recurring?: unknown; recurrence_rule?: string | null;
  external_source?: string | null; due_date?: string | null;
}, today: string) {
  if (task.parent_task_id) {
    return { ok: false as const, refusal: { error: 'A subtask cannot be a routine.', code: 400 as const, reason: 'tasks_routine_subtask' } };
  }
  if (task.external_source === 'caldav') {
    return { ok: false as const, refusal: { error: 'A task kept in a CalDAV list cannot be a routine.', code: 400 as const, reason: 'tasks_routine_synced' } };
  }
  const repeats = Boolean(task.is_recurring && task.recurrence_rule);
  return { ok: true as const, due_date: task.due_date || (repeats ? today : null) };
}

/**
 * Where the next turn counts from. A routine follows its interval; an ordinary
 * task follows its own switch (`recurrence_from_completion`, #658).
 */
export function countsFromCompletion(task: {
  is_routine?: unknown; recurrence_rule: string; recurrence_from_completion?: unknown;
}): boolean {
  return task.is_routine ? !routineMovesOn(task.recurrence_rule) : !!task.recurrence_from_completion;
}

/** The turn a routine due on `due` stands on today: itself while it has not passed, waits, or the series has ended. */
export function currentTurn(due: string, rule: string | null, today: string): string {
  if (!rule || due >= today || !routineMovesOn(rule)) return due;
  return nextDueAfterCompletion({ anchorDate: due, rule, completedOn: today }) ?? due;
}

/** How long a due reminder may hold its turn back when nothing sends it (switched off, no scheduler, a failing channel). */
const RING_FIRST_MS = 5 * 60 * 1000;

/**
 * A reminder of the passed turn that has just come due and is not sent yet.
 * "At the due time" without a time is 23:59:59: the turn passes one second
 * later, and moving it on then would take the reminder away before it ever
 * rang - on every turn. The same holds for a reminder of a checklist item, which
 * moves along (#3813). The next notification run (once a minute) sends it and
 * notes it as sent, also without any push target; the limit is for the cases
 * where that note never comes.
 */
function waitsToRing(d: Database, taskId: number, now: Date): boolean {
  const at = remindAtUtcSql('remind_at');
  return Boolean(d.prepare(`
    SELECT 1 FROM reminders
     WHERE entity_type = 'task' AND entity_id IN (SELECT id FROM tasks WHERE id = ? OR parent_task_id = ?)
       AND dismissed = 0 AND pushed_at IS NULL
       AND ${at} <= ? AND ${at} > ?
     LIMIT 1
  `).get(taskId, taskId, remindAtCompareKey(now), remindAtCompareKey(new Date(now.getTime() - RING_FIRST_MS))));
}

/**
 * The dates a routine is saved with: its current turn, the start date with it.
 * A dialog left open overnight sends yesterday's turn; stored as sent, the row
 * would move on once more and take everybody's reminders along a second time.
 */
export function savedTurn(due: string | null, start: string | null, rule: string | null, today: string): { due_date: string | null; start_date: string | null } {
  if (!due || !rule) return { due_date: due, start_date: start };
  const next = currentTurn(due, rule, today);
  const days = daysBetweenDateKeys(due, next);
  return { due_date: next, start_date: start && days ? shiftDateKey(start, days) : start };
}

/**
 * Move every open routine whose turn has passed on to its current one. Safe to
 * call as often as wanted: a routine that is up to date is left alone.
 * @param only  just this task (saving one), otherwise all of them
 * @returns how many routines moved
 */
export function moveRoutinesOn(d: Database, today: string = todayKey(d), now: Date = new Date(), only: number | null = null): number {
  // Runs before every API request. The `+` keep SQLite off the indexes of
  // these columns, which walk every top-level task: idx_tasks_routine_due then
  // reads the routines only.
  const behind = d.prepare(`
    SELECT id, status, due_date, start_date, recurrence_rule FROM tasks
     WHERE is_routine = 1 AND due_date < ? AND +parent_task_id IS NULL
       AND status != 'done' AND +archived_at IS NULL AND (? IS NULL OR id = ?)
     ORDER BY +id
  `).all(today, only, only) as { id: number; status: string; due_date: string; start_date: string | null; recurrence_rule: string }[];

  let moved = 0;
  for (const task of behind) {
    const next = currentTurn(task.due_date, task.recurrence_rule, today);
    const days = daysBetweenDateKeys(task.due_date, next);
    if (!days || waitsToRing(d, task.id, now)) continue;
    // The list was read before: a second process on the same file may have moved
    // or ticked off the row since, and its reminders would be carried twice.
    const took = withTx(d, () => {
      const later = (date: string | null) => (date ? shiftDateKey(date, days) : null);
      const { changes } = d.prepare(`UPDATE tasks SET due_date = ?, start_date = ?, status = 'open'
        WHERE id = ? AND due_date = ? AND status != 'done' AND archived_at IS NULL`)
        .run(next, later(task.start_date), task.id, task.due_date);
      if (!changes) return false;
      syncTaskCompletion(d, task.id, task.status, 'open', null);
      for (const id of [task.id, ...carryChecklist(d, task.id, later)]) carryReminders(d, id, days, today, now);
      return true;
    });
    if (took) moved += 1;
  }
  return moved;
}

/** A new turn starts with an unticked checklist, like a spawned follow-up. Returns its items. */
function carryChecklist(d: Database, taskId: number, later: (date: string | null) => string | null): number[] {
  const subtasks = d.prepare('SELECT id, status, start_date, due_date FROM tasks WHERE parent_task_id = ?')
    .all(taskId) as { id: number; status: string; start_date: string | null; due_date: string | null }[];
  for (const sub of subtasks) {
    d.prepare("UPDATE tasks SET status = 'open', start_date = ?, due_date = ? WHERE id = ?")
      .run(later(sub.start_date), later(sub.due_date), sub.id);
    syncTaskCompletion(d, sub.id, sub.status, 'open', null);
    if (sub.status === 'done') releaseTaskEarnings(d, sub.id);
  }
  return subtasks.map((sub) => sub.id);
}

/**
 * The reminders keep their distance to the due date and ring again - unless the
 * new time was over before today began. A lead of a day or more on a daily
 * routine always is: armed again it would ring at midnight, every night. Such a
 * row moves along silently (a dismissed one stays dismissed) and rings on the
 * next turn whose time is still to come. A time earlier today is only late.
 */
function carryReminders(d: Database, taskId: number, days: number, today: string, now: Date): void {
  const zone = householdTimeZone(d);
  const rows = d.prepare("SELECT id, remind_at FROM reminders WHERE entity_type = 'task' AND entity_id = ?")
    .all(taskId) as { id: number; remind_at: string }[];
  for (const row of rows) {
    const at = shiftRemindAt(String(row.remind_at), days, zone);
    if (!at) continue;
    if ((utcToWall(`${at}Z`, zone)?.date ?? today) < today) {
      d.prepare('UPDATE reminders SET remind_at = ?, pushed_at = COALESCE(pushed_at, ?) WHERE id = ?').run(at, now.toISOString(), row.id);
      continue;
    }
    d.prepare('UPDATE reminders SET remind_at = ?, pushed_at = NULL, dismissed = 0 WHERE id = ?').run(at, row.id);
    forgetReminderDeliveries(d, row.id);
  }
}

/**
 * Moves routines on ahead of a request. A failure never blocks the request.
 * While a restore runs the database takes no writes, so there is nothing to try.
 */
export function routineGate(database: () => Database, isRestoreRunning: () => boolean = () => false) {
  return (_req: unknown, _res: unknown, next: () => void): void => {
    try {
      if (!isRestoreRunning()) moveRoutinesOn(database());
    } catch (err) {
      log.error('Moving routines on failed:', err instanceof Error ? err.message : String(err));
    }
    next();
  };
}
