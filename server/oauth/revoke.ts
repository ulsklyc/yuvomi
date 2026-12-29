/**
 * Module: ending AI app connections (#4175)
 * Purpose: THE ONE statement that ends a connection for good: `revoked_at` is
 *          set and every protocol record of its grant (codes, access and refresh
 *          tokens, the grant, an answered request that was not picked up yet) is
 *          deleted. Every way out uses it: a refresh token used twice, the
 *          revocation address, a revoked client, a deactivated account, a
 *          restored backup, and later "disconnect".
 *
 * A revoked connection never comes back; connecting again makes a new row.
 *
 * Dependencies: db/tx.ts only. Never the protocol library, never server/db.js:
 * server/services/user-removal.js and server/db/restore.ts import this file.
 * Erasable TS syntax only (runs through type stripping, no build).
 */

import type { Database } from '../authorize/index.ts';
import { withTx, type TxDatabase } from '../db/tx.ts';

export type OAuthDatabase = Database & TxDatabase;
/** What ending needs; the staged file of a restore is opened with a narrower type. */
type Writable = TxDatabase & { prepare(sql: string): { run(...values: (string | number)[]): unknown } };

/** Which connections end. `'all'` also empties `oauth_records` completely. */
export type ConnectionSelector =
  | 'all'
  | { userId: number }
  | { clientId: string }
  | { connectionId: number }
  | { grantHash: string };

function condition(which: Exclude<ConnectionSelector, 'all'>): [string, string | number] {
  if ('userId' in which) return ['user_id = ?', which.userId];
  if ('clientId' in which) return ['client_id = ?', which.clientId];
  if ('connectionId' in which) return ['id = ?', which.connectionId];
  return ['grant_hash = ?', which.grantHash];
}

/** End these connections, in one transaction (nested in the caller's, if there is one). */
export function revokeConnections(database: Writable, which: ConnectionSelector): void {
  const now = new Date().toISOString();
  withTx(database, () => {
    if (which === 'all') {
      database.prepare('DELETE FROM oauth_records').run();
      database.prepare('UPDATE oauth_connections SET revoked_at = ? WHERE revoked_at IS NULL').run(now);
      return;
    }
    const [where, value] = condition(which);
    database.prepare(`
      DELETE FROM oauth_records
       WHERE connection_id IN (SELECT id FROM oauth_connections WHERE ${where})
          OR grant_hash IN (SELECT grant_hash FROM oauth_connections WHERE ${where})
    `).run(value, value);
    database.prepare(`UPDATE oauth_connections SET revoked_at = ? WHERE revoked_at IS NULL AND ${where}`).run(now, value);
  });
}

/**
 * For a restored backup: every connection ends and every registered app is
 * revoked, in one transaction. The file cannot know what was ended since it was
 * made, an app whose secret leaked included; an administrator registers again.
 */
export function revokeAllForRestore(database: Writable): void {
  withTx(database, () => {
    revokeConnections(database, 'all');
    database.prepare('UPDATE oauth_clients SET revoked_at = ? WHERE revoked_at IS NULL').run(new Date().toISOString());
  });
}
