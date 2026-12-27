/**
 * The change numbers of migration 307 (#2994): those of the account that asks,
 * for the areas its request may read.
 */
import { hiddenModulesFor, personReader, readerVisibleWhere, rowReader } from '../authorize/index.ts';
import type * as db from '../db.js';
import { withTx } from '../db/tx.ts';

type LiveVersion = { area: string; version: number };
type LiveRequest = Parameters<typeof hiddenModulesFor>[0] & { authUserId?: unknown; session?: { userId?: unknown } };

const AREAS = ['calendar', 'rewards', 'tasks'];

/** A paired display reads as the wall, everybody else as a person. */
const WALL = rowReader(null, { household: true });
const PERSON = personReader(null);
const IS_DISPLAY = 'EXISTS (SELECT 1 FROM display_accounts d WHERE d.user_id = u.id)';
const sees = (type: 'tasks' | 'events' | 'ics_subscriptions') => `CASE WHEN ${IS_DISPLAY}
  THEN ${readerVisibleWhere(WALL, type, 'x', 'u.id')} ELSE ${readerVisibleWhere(PERSON, type, 'x', 'u.id')} END`;

/** Who sees the noted row `x`, asked for account `u`. */
const READERS = {
  tasks: `tasks x WHERE x.id = n.row_id AND ${sees('tasks')}`,
  calendar: `calendar_events x WHERE x.id = n.row_id AND ${sees('events')} AND ${sees('ics_subscriptions')}`,
};

/**
 * Counts the noted tasks and events for whoever sees them now. The triggers cannot:
 * inside a transaction the people of a row may still be the old ones (migration 307).
 * A number is read before and after every write of a request (live-receipt.ts) and by
 * every open page, so the notes stay few.
 */
function settle(database: ReturnType<typeof db.get>): void {
  if (database.inTransaction || !database.prepare('SELECT 1 FROM live_change_touched LIMIT 1').get()) return;
  withTx(database, () => {
    for (const [area, readers] of Object.entries(READERS)) {
      database.prepare(`
        INSERT INTO live_change_counters (area, user_id, version)
        SELECT @area, u.id, 1 FROM users u
        WHERE EXISTS (SELECT 1 FROM live_change_touched n WHERE n.area = @area AND EXISTS (SELECT 1 FROM ${readers}))
        ON CONFLICT (area, user_id) DO UPDATE SET version = version + 1
      `).run({ area });
    }
    database.prepare('DELETE FROM live_change_touched').run();
  });
}

export function liveVersions(database: ReturnType<typeof db.get>, req: LiveRequest): LiveVersion[] {
  settle(database);
  const hidden = hiddenModulesFor(req, AREAS);
  const rows = database.prepare('SELECT area, version FROM live_change_counters WHERE user_id = ?')
    .all(req.authUserId || req.session?.userId || 0) as LiveVersion[];
  const moved = new Map(rows.map((row) => [row.area, row.version]));
  return AREAS.filter((area) => !hidden.has(area)).map((area) => ({ area, version: moved.get(area) ?? 0 }));
}
