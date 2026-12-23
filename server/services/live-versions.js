/**
 * The change numbers of migration 301 (#2994), for the areas this request may read.
 */
import * as db from '../db.js';
import { hiddenModulesFor } from '../authorize/index.ts';

export function liveVersions(req) {
  const hidden = hiddenModulesFor(req, ['calendar', 'tasks']);
  return db.get().prepare('SELECT area, version FROM live_change_counters ORDER BY area').all()
    .filter((row) => !hidden.has(row.area));
}
