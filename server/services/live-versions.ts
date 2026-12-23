/**
 * The change numbers of migration 301 (#2994), for the areas this request may read.
 */
import { hiddenModulesFor } from '../authorize/index.ts';
import type * as db from '../db.js';

type LiveVersion = { area: string; version: number };

export function liveVersions(database: ReturnType<typeof db.get>, req: Parameters<typeof hiddenModulesFor>[0]): LiveVersion[] {
  const hidden = hiddenModulesFor(req, ['calendar', 'tasks']);
  const rows = database.prepare('SELECT area, version FROM live_change_counters ORDER BY area').all() as LiveVersion[];
  return rows.filter((row) => !hidden.has(row.area));
}
