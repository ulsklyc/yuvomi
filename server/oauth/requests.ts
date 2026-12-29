/**
 * Module: the request of an AI app, as the consent page sees it (#4175)
 * Purpose: read a request that waits for an answer, and answer it. The page
 *          and its routes come later and call these two functions.
 *
 * BOUND TO THE BROWSER: the id alone opens nothing. The signed cookie set when
 * the app sent the person here has to carry the same id, so an address passed
 * on to somebody else shows "not found" there.
 *
 * ANSWERED ONCE: the answer claims the row, writes the connection and binds the
 * grant to it in one transaction. A second answer finds nothing.
 *
 * WHAT THE PERSON SAW COUNTS: the name of the app was stored when it asked, so
 * reading and refusing need nothing from the app, and the connection carries
 * exactly that name. Only an approval asks for the description again: without
 * it no code can be given, and the person hears that instead of a connection.
 *
 * GRANTED = asked for, and chosen, and allowed for AI apps at all, and within
 * the rights of the person at this moment.
 *
 * THE CALLER checks that the request to our own route comes from a signed-in
 * person (session, not an API token) with CSRF, and passes that person's id.
 *
 * Dependencies: adapter.ts, scopes.ts, provider.ts (the library, through the cache)
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import type { OidcInteraction, Provider } from 'oidc-provider';
import { actorForUser, authorize, mayUseAiConnection } from '../authorize/index.ts';
import { withTx } from '../db/tx.ts';
import { AI_SCOPE_MODULES, serializeScopes } from '../scopes.js';
import { hashKey } from './adapter.ts';
import { describesItself, isLoopbackUri, isRegistered } from './clients.ts';
import { ROUTES, mcpResource } from './provider.ts';
import type { OAuthDatabase } from './revoke.ts';
import { intersect, levelsOf, scopesOf, type ModuleLevels } from './scopes.ts';

/** The form of the id in `/connect?request=<id>` and in the resume address. */
const REQUEST_ID = /^[A-Za-z0-9_-]{16,64}$/;

export type ConnectionRequest = {
  id: string;
  /** What the app calls itself. Nobody checked it: show `clientHost` next to it. */
  clientName: string;
  /** Where the app's own description was loaded from; `null` for one an administrator registered. */
  clientHost: string | null;
  redirectHost: string;
  /** The answer goes to a program on this very computer. */
  loopback: boolean;
  modules: ModuleLevels;
};

export type Decision = {
  id: string;
  userId: number;
  /** The modules the person chose, or `null` for a refusal. */
  modules: ModuleLevels | null;
  /** Is the person still signed in where they answered? Asked last, in the transaction of the connection. */
  stillSignedIn: () => boolean;
};
export type DecisionResult =
  | { status: 'approved' | 'refused'; redirectTo: string }
  | { status: 'not_found' | 'not_allowed' | 'nothing_granted' | 'app_unreachable' | 'signed_out' };

type Context = {
  database: () => OAuthDatabase;
  provider: () => Promise<Provider>;
};
type Browser = { req: IncomingMessage; res: ServerResponse };

const text = (value: unknown): string => (typeof value === 'string' ? value : '');

/** The open request of this browser, or nothing. */
async function openRequest(provider: Provider, { req, res }: Browser, id: string): Promise<OidcInteraction | null> {
  if (!REQUEST_ID.test(id)) return null;
  let request: OidcInteraction;
  try {
    request = await provider.interactionDetails(req, res);
  } catch (error) {
    if ((error as { error?: string }).error === 'invalid_request') return null; // no cookie, or no row
    throw error;
  }
  // `consumed` is not a field of this kind, so an answered row is seen by the claim below.
  return request.uid === id ? request : null;
}

function isAnswered(database: OAuthDatabase, id: string): boolean {
  return !database.prepare(`
    SELECT 1 FROM oauth_records WHERE kind = 'Interaction' AND id_hash = ? AND consumed_at IS NULL
  `).get(hashKey(id));
}

/** An app an administrator registered works until it is revoked; the other kind has no row to ask. */
const mayStillAsk = (database: OAuthDatabase, clientId: string): boolean => describesItself(clientId) || isRegistered(database, clientId);

function describe(database: OAuthDatabase, request: OidcInteraction): ConnectionRequest | null {
  const app = request.prompt.details?.app;
  const redirect = URL.parse(text(request.params.redirect_uri));
  if (!app || !redirect || !mayStillAsk(database, text(request.params.client_id))) return null;
  return {
    id: request.uid,
    clientName: app.name,
    clientHost: app.host,
    redirectHost: redirect.host,
    loopback: isLoopbackUri(redirect.href),
    modules: levelsOf(text(request.params.scope)),
  };
}

/** What the person holds right now, for the modules an AI app can be given. */
export function rightsOf(database: OAuthDatabase, userId: number): ModuleLevels {
  const actor = actorForUser(database, userId);
  const levels: ModuleLevels = {};
  if (!actor) return levels;
  for (const module of AI_SCOPE_MODULES) {
    if (authorize(actor, 'write', { module }).allowed) levels[module] = 'write';
    else if (authorize(actor, 'read', { module }).allowed) levels[module] = 'read';
  }
  return levels;
}

export function createRequestService({ database, provider: currentProvider }: Context) {
  async function readRequest(browser: Browser, id: string): Promise<ConnectionRequest | null> {
    const provider = await currentProvider();
    const request = await openRequest(provider, browser, id);
    if (!request || isAnswered(database(), id)) return null;
    return describe(database(), request);
  }

  /** Claim the open row and leave the answer in it for the resume address. */
  function answer(connection: OAuthDatabase, id: string, result: unknown, bound?: { grantHash: string; connectionId: number }): boolean {
    const hit = connection.prepare(`
      UPDATE oauth_records
         SET consumed_at = ?, payload = json_set(payload, '$.result', json(?)), grant_hash = ?, connection_id = ?
       WHERE kind = 'Interaction' AND id_hash = ? AND consumed_at IS NULL
    `).run(
      Math.floor(Date.now() / 1000), JSON.stringify(result), bound?.grantHash ?? null, bound?.connectionId ?? null, hashKey(id),
    ) as { changes: number | bigint };
    return Number(hit.changes) === 1;
  }

  async function decideRequest(browser: Browser, { id, userId, modules, stillSignedIn }: Decision): Promise<DecisionResult> {
    const provider = await currentProvider();
    const request = await openRequest(provider, browser, id);
    const shown = request && describe(database(), request);
    if (!shown) return { status: 'not_found' };
    const redirectTo = `${ROUTES.authorization}/${id}`;
    if (modules === null) {
      const refusal = { error: 'access_denied', error_description: 'The person refused the connection.' };
      return answer(database(), id, refusal) ? { status: 'refused', redirectTo } : { status: 'not_found' };
    }

    const grantable = () => intersect(intersect(shown.modules, modules), rightsOf(database(), userId));
    if (!mayUseAiConnection(database(), userId)) return { status: 'not_allowed' };
    const levels = grantable();
    if (Object.keys(levels).length === 0) return { status: 'nothing_granted' };

    const clientId = text(request.params.client_id);
    try {
      await provider.Client.find(clientId);
    } catch (error) {
      if ((error as { error?: string }).error === 'invalid_client') return { status: 'app_unreachable' };
      throw error;
    }
    const grant = new provider.Grant({ accountId: String(userId), clientId });
    grant.addOIDCScope('offline_access');
    grant.addResourceScope(mcpResource(), scopesOf(levels).join(' '));
    // Without a connection below it the grant is not found by anybody, and gone in minutes.
    const grantId = await grant.save();
    const grantHash = hashKey(grantId);

    const connection = database();
    return withTx(connection, (): DecisionResult => {
      const discard = (status: 'not_found' | 'not_allowed' | 'signed_out'): DecisionResult => {
        connection.prepare("DELETE FROM oauth_records WHERE kind = 'Grant' AND id_hash = ?").run(grantHash);
        return { status };
      };
      // Asked again: the wait above is where an account can be switched off or lose a right, and where
      // signing out everywhere ends all connections: one made after that would outlive it.
      if (!stillSignedIn()) return discard('signed_out');
      if (!mayUseAiConnection(connection, userId)
        || JSON.stringify(grantable()) !== JSON.stringify(levels)) return discard('not_allowed');
      if (isAnswered(connection, id) || !mayStillAsk(connection, clientId)) return discard('not_found');
      const now = new Date().toISOString();
      const row = connection.prepare(`
        INSERT INTO oauth_connections (user_id, client_id, client_name, redirect_host, scopes, grant_hash, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id
      `).get(userId, clientId, shown.clientName, shown.redirectHost, serializeScopes(scopesOf(levels)), grantHash, now) as { id: number };
      connection.prepare("UPDATE oauth_records SET connection_id = ?, expires_at = ? WHERE kind = 'Grant' AND id_hash = ?")
        .run(row.id, grant.exp, grantHash);
      answer(connection, id, {
        login: { accountId: String(userId), remember: false },
        consent: { grantId },
      }, { grantHash, connectionId: row.id });
      return { status: 'approved', redirectTo };
    });
  }

  return { readRequest, decideRequest };
}
