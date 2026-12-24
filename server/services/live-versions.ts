/**
 * The change numbers of migration 301 (#2994): those of the account that asks,
 * for the areas its request may read.
 */
import { hiddenModulesFor } from '../authorize/index.ts';
import type * as db from '../db.js';

type LiveVersion = { area: string; version: number };
type LiveRequest = Parameters<typeof hiddenModulesFor>[0] & { authUserId?: unknown; session?: { userId?: unknown } };

const AREAS = ['calendar', 'rewards', 'tasks'];

export function liveVersions(database: ReturnType<typeof db.get>, req: LiveRequest): LiveVersion[] {
  const hidden = hiddenModulesFor(req, AREAS);
  const rows = database.prepare('SELECT area, version FROM live_change_counters WHERE user_id = ?')
    .all(req.authUserId || req.session?.userId || 0) as LiveVersion[];
  const moved = new Map(rows.map((row) => [row.area, row.version]));
  return AREAS.filter((area) => !hidden.has(area)).map((area) => ({ area, version: moved.get(area) ?? 0 }));
}
