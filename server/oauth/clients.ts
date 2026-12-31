/**
 * Module: AI apps an administrator registered by hand (#4175)
 * Purpose: create, list and revoke the rows of `oauth_clients`, for apps that do
 *          not identify themselves with a Client ID Metadata Document. The
 *          caller checks that an administrator is asking.
 *
 * The secret is returned once by `createClient()`; the table holds its SHA-256.
 * 32 random bytes need no slow hash: there is nothing to guess.
 *
 * Dependencies: revoke.ts, adapter.ts (hash), db/tx.ts
 */

import { randomBytes } from 'node:crypto';
import { withTx } from '../db/tx.ts';
import { hashKey } from './adapter.ts';
import { revokeConnections, type OAuthDatabase } from './revoke.ts';

const CLIENT_AUTH_METHODS = ['none', 'client_secret_basic', 'client_secret_post'] as const;
type ClientAuthMethod = (typeof CLIENT_AUTH_METHODS)[number];

const MAX_NAME = 120;
const MAX_REDIRECT_URIS = 10;
const MAX_REDIRECT_URI = 2000;
const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '[::1]']);

export function isLoopbackUri(uri: string): boolean {
  const url = URL.parse(uri);
  return url?.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname);
}

/** https, or http to this very computer. No fragment, no user info, no other scheme. */
export function isAllowedRedirectUri(uri: unknown): uri is string {
  if (typeof uri !== 'string' || uri.length > MAX_REDIRECT_URI || uri.includes('#')) return false;
  const url = URL.parse(uri);
  if (!url || url.username || url.password) return false;
  return url.protocol === 'https:' || isLoopbackUri(uri);
}

const MAX_SHOWN_NAME = 120;

/** What a person is shown about an app, taken when it asks and stored with the request. */
export type ShownApp = {
  /** What the app calls itself. */
  name: string;
  /** Where its own description lies; `null` for one an administrator registered. */
  host: string | null;
};

/** An app that identifies itself by the address of a description instead of a row here. */
export const describesItself = (clientId: string): boolean => clientId.toLowerCase().startsWith('https://');

/** A name for the screen has no control, direction or invisible characters. */
export function shownApp(clientId: string, name: unknown): ShownApp {
  const host = describesItself(clientId) ? new URL(clientId).host : null;
  const clean = String(name ?? '').replace(/[\p{C}\p{Zl}\p{Zp}]/gu, '').trim().slice(0, MAX_SHOWN_NAME);
  return { name: clean || (host ?? clientId), host };
}

/** Is there a registered app of this id that is not revoked? */
export function isRegistered(database: OAuthDatabase, clientId: string): boolean {
  return Boolean(database.prepare('SELECT 1 FROM oauth_clients WHERE client_id = ? AND revoked_at IS NULL').get(clientId));
}

export type NewClient = {
  name: string;
  redirectUris: string[];
  authMethod: ClientAuthMethod;
  createdBy: number;
};
export type CreatedClient =
  | { status: 'created'; id: number; clientId: string; clientSecret: string | null }
  | { status: 'invalid'; reason: 'name' | 'redirect_uris' | 'auth_method' };

/** Register an app. `clientSecret` is not readable again afterwards; `null` for an app without one. */
export function createClient(database: OAuthDatabase, input: NewClient): CreatedClient {
  const name = String(input.name ?? '').trim();
  if (!name || name.length > MAX_NAME) return { status: 'invalid', reason: 'name' };
  const uris = input.redirectUris;
  if (!Array.isArray(uris) || uris.length === 0 || uris.length > MAX_REDIRECT_URIS || !uris.every(isAllowedRedirectUri)) {
    return { status: 'invalid', reason: 'redirect_uris' };
  }
  if (!CLIENT_AUTH_METHODS.includes(input.authMethod)) return { status: 'invalid', reason: 'auth_method' };
  const clientId = `yuvomi-${randomBytes(12).toString('hex')}`;
  const clientSecret = input.authMethod === 'none' ? null : randomBytes(32).toString('base64url');
  const row = database.prepare(`
    INSERT INTO oauth_clients (client_id, name, secret_hash, redirect_uris, token_endpoint_auth_method, created_by, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id
  `).get(
    clientId, name, clientSecret === null ? null : hashKey(clientSecret),
    JSON.stringify([...new Set(uris)]), input.authMethod, input.createdBy, new Date().toISOString(),
  ) as { id: number };
  return { status: 'created', id: row.id, clientId, clientSecret };
}

export type RegisteredClient = {
  id: number;
  clientId: string;
  name: string;
  redirectUris: string[];
  authMethod: ClientAuthMethod;
  createdBy: number | null;
  createdAt: string;
  revokedAt: string | null;
};

/** Every registered app, revoked ones included, newest first. Never the hash. */
export function listClients(database: OAuthDatabase): RegisteredClient[] {
  const rows = database.prepare(`
    SELECT id, client_id, name, redirect_uris, token_endpoint_auth_method, created_by, created_at, revoked_at
      FROM oauth_clients ORDER BY id DESC
  `).all() as {
    id: number; client_id: string; name: string; redirect_uris: string; token_endpoint_auth_method: ClientAuthMethod;
    created_by: number | null; created_at: string; revoked_at: string | null;
  }[];
  return rows.map((row) => ({
    id: row.id,
    clientId: row.client_id,
    name: row.name,
    redirectUris: JSON.parse(row.redirect_uris) as string[],
    authMethod: row.token_endpoint_auth_method,
    createdBy: row.created_by,
    createdAt: row.created_at,
    revokedAt: row.revoked_at,
  }));
}

/** Revoke an app and end every connection made with it. `false`: no such app, or revoked before. */
export function revokeClient(database: OAuthDatabase, id: number): boolean {
  return withTx(database, () => {
    const row = database.prepare(`
      UPDATE oauth_clients SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL RETURNING client_id
    `).get(new Date().toISOString(), id) as { client_id: string } | undefined;
    if (!row) return false;
    revokeConnections(database, { clientId: row.client_id });
    return true;
  });
}
