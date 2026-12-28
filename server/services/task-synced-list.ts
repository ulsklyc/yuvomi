/**
 * Module: Tasks (synced list)
 * Purpose: which reminder list a synced task comes from (#3800), for the field
 *          `synced_list` of GET /tasks and GET /tasks/:id, for their filter
 *          and for GET /tasks/synced-lists.
 *
 * WHERE THE LIST COMES FROM. A task carries its account and the address of its own
 * object, no list id. The list is the selection row of the same account whose address
 * is the collection of that object, compared with sameDavPath() like the sync does:
 * servers write one address with and without the closing slash, with `%40` or `@`. SQL
 * cannot compare that, so the match runs here and the filter binds task ids. Without an
 * address (not uploaded yet) or a matching row (list removed) a task has no list.
 *
 * WHO SEES A LIST. The name of a list is content ("Present for Mia"): the reader gets it
 * only with a task from it that the row rule shows them. Everything here therefore starts
 * from the visible tasks, the account name of two lists of one name included. Never
 * hand out `list_url`, the object address or the account id (GET /tasks/sync-targets
 * says why).
 *
 * Dependencies: server/authorize/index.ts (row rule), utils/caldav-client.js. Synchronous.
 */

import type { Database, TaskReader } from '../authorize/index.ts';
import { taskVisibleWhere } from '../authorize/index.ts';
import { collectionUrlOf, sameDavPath } from '../utils/caldav-client.js';

/** A reminder list as a reader gets it. */
export type SyncedList = Readonly<{
  /** Id of the selection row, the value of the filter `synced_list`. */
  id: number;
  name: string;
  /** Only where another list the reader sees has the same name. */
  account_name: string | null;
}>;

type SelectionRow = { id: number; account_id: number; list_url: string; list_name: string; account_name: string };
type TaskOrigin = { external_source?: unknown; external_account_id?: unknown; external_object_url?: unknown };

/** Finds the selection row of a task; one lookup per collection, not per task. */
function selectionLookup(database: Database): ((task: TaskOrigin) => SelectionRow | null) | null {
  const selection = database.prepare(`
    SELECT s.id, s.account_id, s.list_url, s.list_name, a.name AS account_name
      FROM caldav_reminder_selection s
      JOIN caldav_accounts a ON a.id = s.account_id
     ORDER BY s.id
  `).all() as SelectionRow[];
  if (!selection.length) return null;
  const known = new Map<string, SelectionRow | null>();
  return (task) => {
    if (task.external_source !== 'caldav' || !task.external_object_url) return null;
    const collection = collectionUrlOf(task.external_object_url);
    if (!collection) return null;
    const key = `${task.external_account_id} ${collection}`;
    let row = known.get(key);
    if (row === undefined) {
      row = selection.find((entry) => entry.account_id === task.external_account_id
        && sameDavPath(entry.list_url, collection)) ?? null;
      known.set(key, row);
    }
    return row;
  };
}

/** The top-level synced tasks the reader sees, each with its selection row. */
function visibleOrigins(database: Database, reader: TaskReader, lookup: (task: TaskOrigin) => SelectionRow | null) {
  const rows = database.prepare(`
    SELECT t.id, t.external_source, t.external_account_id, t.external_object_url
      FROM tasks t
     WHERE t.parent_task_id IS NULL AND t.external_source = 'caldav' AND t.external_object_url IS NOT NULL
       AND ${taskVisibleWhere(reader, 't')}
  `).all({ me: reader.userId }) as Array<TaskOrigin & { id: number }>;
  return rows.map((task) => ({ taskId: task.id, row: lookup(task) }));
}

/** The lists the reader sees a task from, by selection id, sorted by name. */
function visibleLists(database: Database, reader: TaskReader, lookup: (task: TaskOrigin) => SelectionRow | null): Map<number, SyncedList> {
  const rows = new Map<number, SelectionRow>();
  for (const { row } of visibleOrigins(database, reader, lookup)) if (row) rows.set(row.id, row);
  const sameName = new Map<string, number>();
  for (const row of rows.values()) sameName.set(row.list_name, (sameName.get(row.list_name) ?? 0) + 1);
  const lists = [...rows.values()].map((row) => ({
    id: row.id,
    name: row.list_name,
    account_name: sameName.get(row.list_name)! > 1 ? row.account_name : null,
  }));
  lists.sort((a, b) => a.name.localeCompare(b.name)
    || (a.account_name ?? '').localeCompare(b.account_name ?? '') || a.id - b.id);
  return new Map(lists.map((list) => [list.id, list]));
}

/** GET /tasks/synced-lists. */
export function syncedListsFor(database: Database, reader: TaskReader): SyncedList[] {
  const lookup = selectionLookup(database);
  return lookup ? [...visibleLists(database, reader, lookup).values()] : [];
}

/** Sets `synced_list` on task rows the reader has already been allowed to see. */
export function attachSyncedLists<T extends TaskOrigin>(database: Database, reader: TaskReader, rows: T[]): Array<T & { synced_list: SyncedList | null }> {
  const lookup = rows.length ? selectionLookup(database) : null;
  const own = rows.map((task) => lookup?.(task)?.id ?? null);
  // Without a synced task in the answer nobody has to look at the others.
  const lists = lookup && own.some((id) => id !== null) ? visibleLists(database, reader, lookup) : null;
  return rows.map((task, i) => Object.assign(task, { synced_list: lists?.get(own[i]!) ?? null }));
}

/** The ids of the visible tasks from any of these lists; an unknown list adds none. */
export function taskIdsFromLists(database: Database, reader: TaskReader, listIds: number[]): number[] {
  const lookup = selectionLookup(database);
  if (!lookup) return [];
  return visibleOrigins(database, reader, lookup)
    .filter(({ row }) => row !== null && listIds.includes(row.id))
    .map(({ taskId }) => taskId);
}
