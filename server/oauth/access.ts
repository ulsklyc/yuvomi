/**
 * Module: what a token of an AI app connection may do right now (#4197)
 * Purpose: THE ONE reading of an access token: which connection, which person,
 *          which scopes. Asked at every call of /mcp (mcp-access.ts) and once
 *          more by every internal call behind it (requireAuth); nothing is
 *          remembered between two calls. Everything unknown ends in `null`; a
 *          database error throws and never becomes a yes.
 *
 * Synchronous like the driver: between this answer and its use nothing waits.
 *
 * THE SCOPES HAVE THEIR OWN READER. `parseScopes()` of server/scopes.js turns an
 * empty or unreadable column into `null`, which means full access. Here both
 * mean none. Two lists are read, that of the token and that of the connection;
 * per module the lower level counts, and AI_SCOPE_MODULES cuts both.
 *
 * THE RIGHTS OF THE PERSON are the other half, always those of a member: see
 * `actAsConnection()`.
 *
 * Dependencies: provider.ts, adapter.ts, lifetimes.ts, scopes.ts, server/authorize/;
 * never server/db.js.
 */

import type { Database } from '../authorize/index.ts';
import { mayUseAiConnection, resolveRequestModuleAccess } from '../authorize/index.ts';
import { epochSeconds, withinLifetime } from './lifetimes.ts';
import { mcpResource, publicOrigin } from './provider.ts';
import { intersect, levelsOf, scopesOf, type ModuleLevels } from './scopes.ts';

export type ConnectionAccess = Readonly<{
  tokenHash: string;
  connectionId: number;
  userId: number;
  scopes: readonly string[];
  lastUsedAt: string | null;
  /** The same question again, for a write after an await: `requestAsOfNow()` in server/authorize/actor.ts. */
  now: (database: Database) => ConnectionAccess | null;
}>;

type TokenRow = {
  payload: string; consumed_at: number | null; expires_at: number; token_grant: string | null;
  id: number; user_id: number; client_id: string; scopes: string; grant_hash: string; created_at: string; last_used_at: string | null;
};

/** The 90 days of a connection need no finer clock, and not every call should write. */
const USE_NOTED_EVERY_MS = 60 * 60_000;

function parsed(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** The stored list of a connection. Not a list of plain scope names: nothing. */
export function connectionLevels(stored: string): ModuleLevels {
  const list = parsed(stored);
  if (!Array.isArray(list) || !list.every((scope) => typeof scope === 'string' && !/\s/.test(scope))) return {};
  return levelsOf(list.join(' '));
}

/** What the token with this hash gives now, or `null`. */
export function accessOfToken(database: Database, tokenHash: string): ConnectionAccess | null {
  const row = database.prepare(`
    SELECT r.payload, r.consumed_at, r.expires_at, r.grant_hash AS token_grant,
           c.id, c.user_id, c.client_id, c.scopes, c.grant_hash, c.created_at, c.last_used_at
      FROM oauth_records r
      JOIN oauth_connections c ON c.id = r.connection_id AND c.revoked_at IS NULL
     WHERE r.kind = 'AccessToken' AND r.id_hash = ?
  `).get(tokenHash) as TokenRow | undefined;
  if (!row || row.consumed_at !== null || !(row.expires_at > epochSeconds()) || !withinLifetime(row)) return null;
  // The switch and an https BASE_URL are part of this answer, so the address below exists.
  if (!mayUseAiConnection(database, row.user_id)) return null;
  const token = parsed(row.payload) as { aud?: unknown; accountId?: unknown; clientId?: unknown; scope?: unknown } | null;
  if (token?.aud !== mcpResource() || token.accountId !== String(row.user_id)
    || token.clientId !== row.client_id || row.token_grant !== row.grant_hash || typeof token.scope !== 'string') return null;
  const scopes = scopesOf(intersect(levelsOf(token.scope), connectionLevels(row.scopes)));
  if (scopes.length === 0) return null;
  return {
    tokenHash, connectionId: row.id, userId: row.user_id, scopes, lastUsedAt: row.last_used_at,
    now: (current) => accessOfToken(current, tokenHash),
  };
}

/** Note that the connection is in use. Not while a restore runs: the caller asks. */
export function noteUse(database: Database, { connectionId, lastUsedAt }: ConnectionAccess): void {
  const now = Date.now();
  if (lastUsedAt !== null && now - Date.parse(lastUsedAt) < USE_NOTED_EVERY_MS) return;
  database.prepare('UPDATE oauth_connections SET last_used_at = ? WHERE id = ? AND revoked_at IS NULL')
    .run(new Date(now).toISOString(), connectionId);
}

/**
 * Make this request one of the connection: the person as a MEMBER, whatever
 * role the account has, with these scopes and the module rights as they are.
 * `api_token` stays the way of signing in, several readers (CSRF, avatars) go by
 * it; `authConnection` says which kind it is.
 */
export function actAsConnection(database: Database, req: any, access: ConnectionAccess, scopes: readonly string[] = access.scopes): void {
  req.authMethod = 'api_token';
  req.authUserId = access.userId;
  req.authDeviceId = null;
  req.authActsAsMember = true;
  req.authRole = 'member';
  req.authScopes = [...scopes];
  req.authConnection = access;
  req.sessionModuleAccess = resolveRequestModuleAccess(database, req);
}

/** The value of `WWW-Authenticate` at /mcp (RFC 6750, RFC 9728). Only while AI connections are on. */
export function bearerChallenge({ error, scope }: { error?: 'invalid_token' | 'insufficient_scope'; scope?: string } = {}): string {
  return `Bearer ${[
    ...(error ? [`error="${error}"`] : []),
    ...(scope ? [`scope="${scope}"`] : []),
    `resource_metadata="${publicOrigin()}/.well-known/oauth-protected-resource/mcp"`,
  ].join(', ')}`;
}
