/**
 * Module: the one-time pass for an internal call (#4197)
 * Purpose: a tool of a connected AI app calls our own REST API. It cannot carry
 *          the token of the app, which only /mcp accepts, so the request carries
 *          a random secret that is worth exactly this one request: 30 seconds,
 *          one method, one path with its query, one connection.
 *
 * THE FIRST LOOK USES IT UP, also when something does not match. A request that
 * has the header is judged by it alone: requireAuth answers 401 and asks neither
 * cookie nor token. A guessed value costs one hash and no query.
 *
 * WHAT IT STANDS FOR IS READ AGAIN when it is redeemed (access.ts): only the hash
 * of the token is kept here, no person, no scope and no right.
 *
 * Only addresses of the modules an AI app can be given, and the search, get a
 * pass at all. The gates of /api/v1 still decide with the scopes behind it.
 *
 * In memory: the instance lock allows one process. Dependencies: server/scopes.js
 */

import { createHash, randomBytes } from 'node:crypto';
import { isAiScopeModule, moduleForPath } from '../scopes.js';

/** Lower case, as Node hands headers over. */
export const INTERNAL_PASS_HEADER = 'x-yuvomi-internal-pass';
const PASS_MS = 30_000;
/** Far more than run at the same time; a pass is gone as soon as its request arrives. */
const MAX_PASSES = 500;
/** For one connection, so that no app takes the room of the others. */
const MAX_PASSES_PER_CONNECTION = 20;
const FORM = /^[A-Za-z0-9_-]{43}$/;
const API = '/api/v1';
const SEARCH = `${API}/search`;

type Pass = Readonly<{ tokenHash: string; connectionId: number; method: string; target: string; expiresAt: number }>;
type PassRequest = { headers?: Record<string, unknown>; method?: string; originalUrl?: string };

/** By hash, so that a lookup says nothing about how close a guess was. */
const passes = new Map<string, Pass>();
const keyOf = (secret: string) => createHash('sha256').update(secret).digest('hex');
const pathOf = (target: string) => target.split('?')[0];

function mayHavePass(path: string): boolean {
  return path === SEARCH || (path.startsWith(`${API}/`) && isAiScopeModule(moduleForPath(path.slice(API.length))));
}

/** No room for another pass right now; the tool answers it with a sentence (server/mcp/server.js). */
export class TooManyPassesError extends Error {
  constructor() {
    super('Too many internal passes are open.');
    this.name = 'TooManyPassesError';
  }
}

/** A pass for this one request; throws where there must be none. `target` is path and query as sent. */
export function issueInternalPass(
  { tokenHash, connectionId }: { tokenHash: string; connectionId: number }, method: string, target: string,
): string {
  if (!mayHavePass(pathOf(target))) throw new Error('No internal pass for this address.');
  const now = Date.now();
  let ofThisConnection = 0;
  for (const [key, pass] of passes) {
    if (pass.expiresAt <= now) passes.delete(key);
    else if (pass.connectionId === connectionId) ofThisConnection += 1;
  }
  if (passes.size >= MAX_PASSES || ofThisConnection >= MAX_PASSES_PER_CONNECTION) throw new TooManyPassesError();
  const secret = randomBytes(32).toString('base64url');
  passes.set(keyOf(secret), { tokenHash, connectionId, method: method.toUpperCase(), target, expiresAt: now + PASS_MS });
  return secret;
}

/** For the sender, when its request is over: one that never arrived leaves nothing behind. */
export function dropInternalPass(secret: string): void {
  passes.delete(keyOf(secret));
}

/** Does the request carry the header at all, whatever is in it? */
export function carriesInternalPass(req: PassRequest): boolean {
  return req.headers?.[INTERNAL_PASS_HEADER] !== undefined;
}

/** Where the secret of this request would be kept; `null` if it cannot be one. */
function keyIn(req: PassRequest): string | null {
  const secret = req.headers?.[INTERNAL_PASS_HEADER];
  return typeof secret === 'string' && FORM.test(secret) ? keyOf(secret) : null;
}

function fits(pass: Pass | undefined, req: PassRequest): pass is Pass {
  return pass !== undefined && pass.expiresAt > Date.now() && pass.method === req.method && pass.target === req.originalUrl;
}

/** The pass of this request, used up by this call; `null` if it is not good for exactly this request. */
export function takeInternalPass(req: PassRequest): Pass | null {
  const key = keyIn(req);
  if (key === null) return null;
  const pass = passes.get(key);
  passes.delete(key);
  return fits(pass, req) ? pass : null;
}

/**
 * Would the pass of this request be good for it? Without using it up, and only
 * for the limiter in front of the sign-in: all internal calls come from this
 * machine and would share one counter. Such a call was counted at /mcp, for its
 * connection. The header alone is never enough, so a guess counts as before.
 */
export function hasGoodInternalPass(req: PassRequest): boolean {
  const key = keyIn(req);
  return key !== null && fits(passes.get(key), req);
}

/**
 * The scopes the redeemed request runs with. `/search` belongs to no module an
 * app can be given, so the scope gate would refuse it to every connection. This
 * one address gets the scope it asks for; the route still searches only what the
 * other scopes and the rights of the person let it read.
 */
export function scopesForPass(pass: Pass, scopes: readonly string[]): string[] {
  return pathOf(pass.target) === SEARCH && pass.method === 'GET' ? [...scopes, 'search:read'] : [...scopes];
}
