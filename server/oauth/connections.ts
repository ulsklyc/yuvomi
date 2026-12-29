/**
 * Module: which AI apps are connected (#4196)
 * Purpose: the list a person sees, and who may end a connection.
 *
 * WHAT THE HOUSEHOLD SEES: a connected app reads shared entries of everybody,
 * so every member sees that it is there: the person and the name of the app,
 * no more. What an app may do is known to its own person. Accounts that are no
 * household member (guests, wall displays, household help) see nothing.
 *
 * ONLY WHAT STILL WORKS: an ended connection and one that is over (365 days, or
 * 90 without use) is not listed.
 *
 * Dependencies: revoke.ts, lifetimes.ts, clients.ts, services/household-members.js
 */

import { withTx } from '../db/tx.ts';
import { parseScopes } from '../scopes.js';
import { householdMemberSql, isHouseholdMember, memberOrderSql } from '../services/household-members.js';
import { describesItself } from './clients.ts';
import { withinLifetime } from './lifetimes.ts';
import { revokeConnections, type OAuthDatabase } from './revoke.ts';

type Row = {
  id: number; user_id: number; display_name: string; client_id: string; client_name: string; redirect_host: string;
  scopes: string; created_at: string; last_used_at: string | null;
};

/** The name is the app's own claim; `host` tells two apps of one name apart, null for a registered one. */
type ShownApp = { name: string; host: string | null };

export type OwnConnection = {
  id: number;
  app: ShownApp;
  redirect_host: string;
  scopes: string[];
  created_at: string;
  last_used_at: string | null;
};
/** `id` only for an administrator, who may end it. */
export type OtherConnection = { id?: number; person: { id: number; name: string }; app: ShownApp };

const shownAppOf = (row: Row): ShownApp => ({
  name: row.client_name,
  host: describesItself(row.client_id) ? new URL(row.client_id).host : null,
});

export function listConnections(
  database: OAuthDatabase, { userId, administrator }: { userId: number; administrator: boolean },
): { own: OwnConnection[]; others: OtherConnection[] } {
  if (!isHouseholdMember(database, userId)) return { own: [], others: [] };
  const rows = (database.prepare(`
    SELECT c.id, c.user_id, u.display_name, c.client_id, c.client_name, c.redirect_host, c.scopes, c.created_at, c.last_used_at
      FROM oauth_connections c JOIN users u ON u.id = c.user_id
     WHERE c.revoked_at IS NULL AND ${householdMemberSql('u')}
     ORDER BY ${memberOrderSql('u')}, c.id DESC
  `).all() as Row[]).filter(withinLifetime);
  return {
    own: rows.filter((row) => row.user_id === userId).map((row) => ({
      id: row.id,
      app: shownAppOf(row),
      redirect_host: row.redirect_host,
      scopes: parseScopes(row.scopes) ?? [],
      created_at: row.created_at,
      last_used_at: row.last_used_at,
    })),
    others: rows.filter((row) => row.user_id !== userId).map((row) => ({
      ...(administrator ? { id: row.id } : {}),
      person: { id: row.user_id, name: row.display_name },
      app: shownAppOf(row),
    })),
  };
}

/** End one's own connection, or any as an administrator. `false`: none like that for this person. */
export function endConnection(
  database: OAuthDatabase, { id, userId, administrator }: { id: number; userId: number; administrator: boolean },
): boolean {
  return withTx(database, () => {
    const row = database.prepare('SELECT user_id FROM oauth_connections WHERE id = ? AND revoked_at IS NULL').get(id) as
      | { user_id: number }
      | undefined;
    if (!row || (row.user_id !== userId && !administrator)) return false;
    revokeConnections(database, { connectionId: id });
    return true;
  });
}
