/**
 * Module: Tasks (detach)
 * Purpose: subtasks the deleting person does not see outlive their task. They become
 *          tasks of their own, with what hung on them (assignments, tags, comments,
 *          documents, reminders and points belong to the row). Nobody is told: the
 *          answer of DELETE is the same with and without one. The same rule holds for
 *          the hidden occurrences of a calendar series (keepHiddenOccurrences()).
 * Dependencies: authorize, ./core.ts
 */

import type * as db from '../../db.js';
import { rowVisible } from '../../authorize/index.ts';
import { setAssignments } from './core.ts';

type Connection = ReturnType<typeof db.get>;

/**
 * Splits the subtasks of `parent` by what `viewerId` sees.
 * @returns the visible ones go with the task, the hidden ones are to be kept
 */
export function subtasksOf(database: Connection, parent: any, viewerId: number) {
  const seen: any[] = [];
  const hidden: any[] = [];
  for (const sub of database.prepare('SELECT * FROM tasks WHERE parent_task_id = ?').all(parent.id) as any[]) {
    (rowVisible(database, 'tasks', sub, viewerId) ? seen : hidden).push(sub);
  }
  return { seen, hidden };
}

/**
 * Makes `subtasks` tasks of their own. Call it before the parent is deleted, in the
 * same transaction. What the parent gave them is written into the row:
 * - its lock and its place in the archive;
 * - its audience: whoever saw neither the parent nor therefore the subtask loses the
 *   assignment, or the detached task would open for them;
 * `recurrence_origin_id` goes: on a subtask it names the copied line, on a task the
 * occurrence before it, and reopening that line would withdraw the task (#924).
 * `recurrence_series_id` stays, it carries the limit of points per series.
 */
export function detachSubtasks(database: Connection, parent: any, subtasks: any[]) {
  const assigned = database.prepare('SELECT user_id FROM task_assignments WHERE task_id = ? ORDER BY rowid');
  const detach = database.prepare(`
    UPDATE tasks
       SET parent_task_id = NULL, recurrence_origin_id = NULL, assigned_to = ?,
           locked = MAX(locked, ?), archived_at = COALESCE(archived_at, ?)
     WHERE id = ?
  `);
  for (const sub of subtasks) {
    const people = assigned.all(sub.id).map((row: any) => Number(row.user_id));
    const kept = people.filter((id: number) => rowVisible(database, 'tasks', parent, id));
    if (kept.length !== people.length) setAssignments(database, sub.id, kept);
    const first = sub.assigned_to === null || kept.includes(Number(sub.assigned_to)) ? sub.assigned_to : kept[0] ?? null;
    detach.run(first, parent.locked ? 1 : 0, parent.archived_at, sub.id);
  }
}
