/**
 * Module: row visibility of tasks
 * Purpose: the rule all / assignees / private (rows/assignees.ts) applied to a task
 *          AND to its parent: a subtask is a checklist item of its parent and is never
 *          more visible than it. A subtask stores a `visibility` of its own ('all'
 *          unless someone sets it), so its row alone does not say who sees it; asked
 *          here, on read, existing rows need no migration and follow the parent when
 *          its visibility changes later.
 *
 *          One level is the whole depth: POST /tasks refuses a grandchild and the
 *          CalDAV sync hangs one on its topmost ancestor.
 *
 *          The household fragments are the same rule for a reader without a viewer
 *          (the wall, rows/household.ts).
 *
 * Dependencies: rows/assignees.ts, rows/household.ts, catalog.ts for the Database type.
 * Erasable TS syntax only (runs through type stripping, no build).
 */

import type { Database } from '../catalog.ts';
import { assignableRowVisible, visibilityWhere } from './assignees.ts';
import { householdVisible, householdVisibleWhere } from './household.ts';

/** The assignment table of tasks and its key column. */
const TASK_ASSIGNMENTS = Object.freeze(['task_assignments', 'task_id'] as const);

/** `rule(alias)` for the task under `alias` and, when it is a subtask, for its parent. */
function withParent(alias: string, rule: (alias: string) => string): string {
  return `(${rule(alias)} AND (${alias}.parent_task_id IS NULL OR EXISTS (
    SELECT 1 FROM tasks tparent
    WHERE tparent.id = ${alias}.parent_task_id AND ${rule('tparent')})))`;
}

/** WHERE fragment (without a leading AND): the tasks under `alias` the viewer `bind` sees. */
export function taskRowsVisibleWhere(alias: string, bind: string = '?'): string {
  return withParent(alias, (name) => visibilityWhere(name, ...TASK_ASSIGNMENTS, bind));
}

/** WHERE fragment: the tasks under `alias` the whole household sees. Binds nothing. */
export function householdTasksVisibleWhere(alias: string): string {
  return withParent(alias, householdVisibleWhere);
}

type TaskRow = Record<string, unknown>;

/**
 * The parent of a loaded task row; `null` without one. A row loaded without the column
 * cannot say whether it is a subtask: that is a mistake of the caller, not "no parent".
 */
function parentOf(database: Database, row: TaskRow): TaskRow | null | undefined {
  if (row.parent_task_id === undefined) throw new TypeError('task row visibility: parent_task_id is not loaded');
  if (row.parent_task_id === null) return null;
  return database.prepare('SELECT id, visibility, created_by FROM tasks WHERE id = ?')
    .get(row.parent_task_id) as TaskRow | undefined;
}

/** The row form of taskRowsVisibleWhere(). `assignedIds`: see assignableRowVisible(). */
export function taskRowVisibleTo(
  database: Database, row: TaskRow, viewerId: unknown, assignedIds?: readonly unknown[],
): boolean {
  const parent = parentOf(database, row);
  if (parent === undefined) return false;
  return assignableRowVisible(database, ...TASK_ASSIGNMENTS, row, viewerId, assignedIds)
    && (parent === null || assignableRowVisible(database, ...TASK_ASSIGNMENTS, parent, viewerId));
}

/** The row form of householdTasksVisibleWhere(). */
export function householdTaskVisible(database: Database, row: TaskRow | null | undefined): boolean {
  if (row == null) return false;
  const parent = parentOf(database, row);
  if (parent === undefined) return false;
  return householdVisible(row) && (parent === null || householdVisible(parent));
}
