/**
 * Module: default reminder for tasks with a due date (#1036)
 * Purpose: keep, for everybody a task concerns and who has a default, one row in
 *          `reminders` that says what the default says about the task NOW.
 *
 * WHY ROWS AND NOT A COMPUTATION AT DELIVERY TIME. Dismissing, `pushed_at`, the
 * delivery log, `/pending` and `/upcoming` all hang on a row. So the rows are
 * stored, and reconciled in one place before anything reads them: every
 * notification run and every reminder read. No write path of a task has to
 * know about them, and one that is missed cannot leave them stale.
 *
 * A reminder set by hand always wins: a task with such a row gets none from
 * here, and a removed one is remembered in `task_reminder_optouts`.
 *
 * Erasable TS syntax only (runs through type stripping, no build).
 */

import { actorForUser, authorize, visibleWhere } from '../authorize/index.ts';
import { readSetting, type SettingsDatabase } from '../settings/registry.ts';
import { householdDisabledModules } from './household-modules.js';
import { householdMemberSql } from './household-members.js';
import { forgetReminderDeliveries } from './reminder-delivery-log.js';
import { householdTimeZone, localToUTCPrecise, shiftDateKey, todayKey } from '../utils/timezone.js';
import { REMINDER_TIME_SUFFIX } from '../utils/reminder-schedule.js';

const DAY_MINUTES = 1440;
/**
 * A time this little in the past still counts as ahead: the next run is up to a
 * minute away, and a task made just before its reminder must still ring. Older
 * ones get no row, so switching the default on brings no late notifications.
 */
const GRACE_MS = 5 * 60 * 1000;

/** Naive UTC, the form of `reminders.remind_at`; null for a wall time that is none. */
function utcOfWall(date: string, time: string, zone: string): string | null {
  const wall = `${date}T${time}:00`;
  if (Number.isNaN(Date.parse(`${wall}Z`))) return null;
  return localToUTCPrecise(wall, zone).slice(0, 19);
}

/**
 * When the default rings for a task, and when the task is due.
 *
 * Without a time the task counts as due at 09:00 household time and only whole
 * days of the lead apply ("1 hour before" rings at 09:00 on the day). With a
 * time, a lead of days keeps the wall time across a DST change, a shorter one
 * counts real minutes.
 */
export function defaultRemindAt(dueDate: string, dueTime: string | null, offsetMinutes: number, zone: string): { remindAt: string; dueAt: string } | null {
  const time = dueTime ? dueTime.slice(0, 5) : REMINDER_TIME_SUFFIX.slice(1);
  const dueAt = utcOfWall(dueDate, time, zone);
  if (!dueAt) return null;
  const days = Math.floor(offsetMinutes / DAY_MINUTES);
  let remindAt: string | null = dueAt;
  if (days) remindAt = utcOfWall(shiftDateKey(dueDate, -days), time, zone);
  else if (dueTime) remindAt = new Date(Date.parse(`${dueAt}Z`) - offsetMinutes * 60000).toISOString().slice(0, 19);
  return remindAt ? { remindAt, dueAt } : null;
}

/** The person removed the reminder of this task: the default stays out. */
export function optOutOfDefaultReminder(db: SettingsDatabase, taskId: number, userId: number): void {
  db.prepare(`
    INSERT OR IGNORE INTO task_reminder_optouts (task_id, user_id)
    SELECT id, ? FROM tasks WHERE id = ?
  `).run(userId, taskId);
}

/** The next round of a repeating task keeps who removed their reminder. */
export function carryDefaultReminderOptOuts(db: SettingsDatabase, fromId: number | bigint, toId: number | bigint): void {
  db.prepare(`
    INSERT OR IGNORE INTO task_reminder_optouts (task_id, user_id)
    SELECT ?, user_id FROM task_reminder_optouts WHERE task_id = ?
  `).run(toId, fromId);
}

/**
 * The lead of everybody who gets a default reminder: their own value, else the
 * household's. Household members with access to tasks only, nobody while the
 * module is switched off.
 */
function leads(db: SettingsDatabase, userId: number | null): Map<number, number> {
  const result = new Map<number, number>();
  if (householdDisabledModules(db).has('tasks')) return result;
  const fallback = readSetting(db, 'tasks_reminder_offset_default') as number | null;
  const members = db.prepare(`
    SELECT u.id FROM users u WHERE ${householdMemberSql('u')} AND (? IS NULL OR u.id = ?)
  `).all(userId, userId) as { id: number }[];
  for (const { id } of members) {
    const own = readSetting(db, 'tasks_reminder_offset', id) as number | 'off' | null;
    const lead = own === 'off' ? null : own ?? fallback;
    if (lead === null) continue;
    const actor = actorForUser(db, id);
    if (actor && authorize(actor, 'receive', { module: 'tasks' }).allowed) result.set(id, lead);
  }
  return result;
}

/**
 * The tasks under `t` that concern `@me` and that `@me` may see: assigned to
 * them, or their own where nobody is assigned. Checklist items (subtasks) get
 * no default.
 */
function concernsSql(): string {
  return `t.parent_task_id IS NULL AND t.due_date IS NOT NULL
    AND (EXISTS (SELECT 1 FROM task_assignments a WHERE a.task_id = t.id AND a.user_id = @me)
      OR (t.created_by = @me AND NOT EXISTS (SELECT 1 FROM task_assignments a WHERE a.task_id = t.id)))
    AND ${visibleWhere('tasks', 't', '@me')}`;
}

type TaskRow = { id: number; due_date: string; due_time: string | null; status: string; archived_at: string | null };
type DefaultRow = { id: number; entity_id: number; created_by: number; remind_at: string };

/**
 * Bring the rows of the default up to date, for one person or for all.
 *
 * A row is removed when the default no longer covers it (switched off, no
 * longer assigned, not visible, module gone). A done task is left alone: it
 * sends nothing anyway, and reopened it finds its reminder again.
 */
export function syncTaskDefaultReminders(db: SettingsDatabase, now: Date = new Date(), userId: number | null = null): void {
  const existing = db.prepare(`
    SELECT id, entity_id, created_by, remind_at FROM reminders
    WHERE entity_type = 'task' AND from_default = 1 AND (? IS NULL OR created_by = ?)
  `).all(userId, userId) as DefaultRow[];
  const byUser = leads(db, userId);
  if (!existing.length && !byUser.size) return;

  const zone = householdTimeZone(db);
  const earliest = new Date(now.getTime() - GRACE_MS).toISOString().slice(0, 19);
  const concerns = concernsSql();
  const columns = 't.id, t.due_date, t.due_time, t.status, t.archived_at';

  const one = db.prepare(`SELECT ${columns} FROM tasks t WHERE t.id = @id AND ${concerns}`);
  const remove = db.prepare('DELETE FROM reminders WHERE id = ?');
  const move = db.prepare('UPDATE reminders SET remind_at = ?, pushed_at = NULL, dismissed = 0 WHERE id = ?');
  for (const row of existing) {
    const lead = byUser.get(row.created_by);
    const task = lead === undefined ? undefined : one.get({ id: row.entity_id, me: row.created_by }) as TaskRow | undefined;
    if (task && (task.status === 'done' || task.archived_at)) continue;
    const at = task && defaultRemindAt(task.due_date, task.due_time, lead as number, zone);
    if (!at) {
      remove.run(row.id);
    } else if (at.remindAt === row.remind_at) {
      continue;
    } else if (at.remindAt > earliest) {
      move.run(at.remindAt, row.id);
      forgetReminderDeliveries(db, row.id);
    } else if (row.remind_at > at.dueAt) {
      // The new time is over. A row that still rings before the task is due
      // stays; one that would ring after it goes.
      remove.run(row.id);
    }
  }

  // Due yesterday or later: an older date cannot have a time still ahead.
  const fresh = db.prepare(`
    SELECT ${columns} FROM tasks t
    WHERE ${concerns} AND t.due_date >= @from AND t.status != 'done' AND t.archived_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM reminders r WHERE r.entity_type = 'task' AND r.entity_id = t.id AND r.created_by = @me)
      AND NOT EXISTS (SELECT 1 FROM task_reminder_optouts o WHERE o.task_id = t.id AND o.user_id = @me)
  `);
  const insert = db.prepare(`
    INSERT INTO reminders (entity_type, entity_id, remind_at, created_by, from_default)
    VALUES ('task', ?, ?, ?, 1)
  `);
  const from = shiftDateKey(todayKey(db, now), -1);
  for (const [me, lead] of byUser) {
    for (const task of fresh.all({ me, from }) as TaskRow[]) {
      const at = defaultRemindAt(task.due_date, task.due_time, lead, zone);
      if (at && at.remindAt > earliest) insert.run(task.id, at.remindAt, me);
    }
  }
}
