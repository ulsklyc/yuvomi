/**
 * Module: which AI apps are connected (#4196)
 * Purpose: the list a person sees, how many connections work, and who may end one.
 *
 * WHAT THE HOUSEHOLD SEES: a connected app reads shared entries of everybody,
 * so every member sees that it is there: the person and the name of the app,
 * no more. What an app may do is known to its own person. Accounts that are no
 * household member (guests, wall displays, household help) see nothing.
 *
 * ONLY WHAT CAN STILL ACT (`openConnections()`, for the list, the count and the
 * question whether a person has one): not ended, not over (365 days, or 90
 * without use), and with a code or token that can be used. NOT LISTED THEREFORE:
 * a consent whose way back to the app was not opened yet has no code so far, and
 * one whose app never fetched its token has none that works after a minute.
 * Ending reaches these rows all the same: by id, and all of them at once.
 *
 * Dependencies: revoke.ts, lifetimes.ts, clients.ts, access.ts, requests.ts,
 * services/household-members.js, server/authorize/; never server/db.js
 */

import { aiConnectSwitchedOn, aiConnectionsEnabled, baseUrlProblem, personMayConnectAi, type BaseUrlProblem } from '../authorize/index.ts';
import { withTx } from '../db/tx.ts';
import { parseScopes } from '../scopes.js';
import { householdMemberSql, isHouseholdMember, memberOrderSql } from '../services/household-members.js';
import { connectionLevels } from './access.ts';
import { describesItself } from './clients.ts';
import { epochSeconds, withinLifetime } from './lifetimes.ts';
import { rightsOf } from './requests.ts';
import { revokeConnections, type OAuthDatabase } from './revoke.ts';
import { intersect } from './scopes.ts';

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

/** The connections of household members that can still act; the one reading of "still works". */
function openConnections(database: OAuthDatabase): Row[] {
  return (database.prepare(`
    SELECT c.id, c.user_id, u.display_name, c.client_id, c.client_name, c.redirect_host, c.scopes, c.created_at, c.last_used_at
      FROM oauth_connections c JOIN users u ON u.id = c.user_id
     WHERE c.revoked_at IS NULL AND ${householdMemberSql('u')}
       AND EXISTS (SELECT 1 FROM oauth_records r
                    WHERE r.connection_id = c.id AND r.kind IN ('AuthorizationCode', 'AccessToken', 'RefreshToken')
                      AND r.consumed_at IS NULL AND r.expires_at > ?)
     ORDER BY ${memberOrderSql('u')}, c.id DESC
  `).all(epochSeconds()) as Row[]).filter(withinLifetime);
}

export type ConnectionStatus = { enabled: boolean; blocked_reason: BaseUrlProblem | null; active_connections: number };

/**
 * For an administrator: the switch, what keeps AI apps out, and how many connections act while
 * the switch is on - also asked while it is off, to say what switching on brings back.
 */
export function connectionStatus(database: OAuthDatabase): ConnectionStatus {
  const works = (row: Row) => personMayConnectAi(database, row.user_id)
    && Object.keys(intersect(connectionLevels(row.scopes), rightsOf(database, row.user_id))).length > 0;
  return {
    enabled: aiConnectSwitchedOn(database),
    blocked_reason: baseUrlProblem(),
    active_connections: openConnections(database).filter(works).length,
  };
}

/** Does this person need the sheet "AI apps": they work here, or one of their own is still open? */
export function seesAiApps(database: OAuthDatabase, userId: number): boolean {
  if (!isHouseholdMember(database, userId)) return false;
  return aiConnectionsEnabled(database) || openConnections(database).some((row) => row.user_id === userId);
}

export function listConnections(
  database: OAuthDatabase, { userId, administrator }: { userId: number; administrator: boolean },
): { own: OwnConnection[]; others: OtherConnection[] } {
  if (!isHouseholdMember(database, userId)) return { own: [], others: [] };
  const rows = openConnections(database);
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

/** End every connection of the household. How many of them could still act. */
export function endAllConnections(database: OAuthDatabase): number {
  return withTx(database, () => {
    const ended = openConnections(database).length;
    revokeConnections(database, 'all');
    return ended;
  });
}
