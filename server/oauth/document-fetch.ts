/**
 * Module: fetching the documents of an AI app (#4175)
 * Purpose: the `fetch` hook of the library. It loads two things, a Client ID
 *          Metadata Document and the public keys it names. Both addresses come
 *          from whoever opens /oauth/authorize, so this is a request to a place
 *          a stranger chose.
 *
 * Only https, only names (an IP address in the URL never reaches a lookup and
 * is refused here), only public addresses (checked when the socket connects),
 * no redirect, at most 64 KB counted while reading and after decompression, at
 * most five seconds for all of it. There is no setting to allow a private
 * target: an app behind the household's router is registered by hand.
 *
 * What failed is not asked for again for half a minute (`createFailureMemory()`):
 * the library itself remembers only what worked, and asks twice per request.
 *
 * Own connections: a pooled one would skip the lookup and with it the check.
 *
 * Dependencies: adapter.ts (hash), server/utils/http.js, server/utils/ssrf.js
 */

import http from 'node:http';
import https from 'node:https';
import { isIP } from 'node:net';
import { safeRequest } from '../utils/http.js';
import { createGuardedLookup, isBlockedHostname, normalizeHostname } from '../utils/ssrf.js';
import { hashKey } from './adapter.ts';

export const MAX_DOCUMENT_BYTES = 64 * 1024;
const TIMEOUT_MS = 5_000;
const FAILURE_MS = 30_000;
export const MAX_REMEMBERED_FAILURES = 500;

const guardedLookup = createGuardedLookup();
const agents = { http: new http.Agent({ keepAlive: false }), https: new https.Agent({ keepAlive: false }) };

type Answer = {
  status: number;
  headers: { get(name: string): string | null };
  body: AsyncIterable<Buffer> & { destroy(): unknown };
};
type FetchOptions = { headers?: ConstructorParameters<typeof Headers>[0] };

/** @throws when this address may not be asked at all */
function assertPublicHttps(address: string | URL): URL {
  const url = new URL(address);
  if (url.protocol !== 'https:') throw new Error('Only https addresses are fetched.');
  if (url.username || url.password) throw new Error('An address with user info is not fetched.');
  const host = normalizeHostname(url.hostname);
  if (isIP(host)) throw new Error('An IP address is not fetched.');
  if (isBlockedHostname(host.replace(/\.$/, ''))) throw new Error('An internal name is not fetched.');
  return url;
}

/** `request` and `lookup` are parameters so that a test can answer without the network. */
export function createDocumentFetch({
  request = safeRequest as unknown as (url: string, options: Record<string, unknown>) => Promise<Answer>,
  lookup = guardedLookup as unknown,
} = {}) {
  return async function fetchDocument(address: string | URL, options: FetchOptions = {}): Promise<Response> {
    const url = assertPublicHttps(address);
    const answer = await request(url.href, {
      method: 'GET',
      headers: Object.fromEntries(new Headers(options.headers)),
      lookup,
      agents,
      redirect: 'manual',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (answer.status >= 300 && answer.status < 400) {
      answer.body.destroy();
      throw new Error('A redirect is not followed.');
    }
    const chunks: Buffer[] = [];
    let received = 0;
    for await (const chunk of answer.body) {
      received += chunk.length;
      if (received > MAX_DOCUMENT_BYTES) {
        answer.body.destroy();
        throw new Error('The document is too large.');
      }
      chunks.push(chunk);
    }
    const headers = new Headers();
    // How long the library keeps the document. Nothing else of the answer counts.
    for (const name of ['cache-control', 'expires']) {
      const value = answer.headers.get(name);
      if (value) headers.set(name, value);
    }
    const empty = answer.status === 204 || answer.status === 205;
    return new Response(empty ? null : Buffer.concat(chunks), { status: answer.status, headers });
  };
}

/**
 * Addresses that failed in the last half minute, the oldest dropped first when
 * there are too many. Compared as written, not normalised: another spelling of
 * a good address fails, and must not shut the good one out.
 */
export function createFailureMemory() {
  const until = new Map<string, number>();
  return {
    has(address: string): boolean {
      const key = hashKey(address);
      const end = until.get(key);
      if (end !== undefined && end <= Date.now()) until.delete(key);
      return until.has(key);
    },
    add(address: string): void {
      const key = hashKey(address);
      until.delete(key);
      until.set(key, Date.now() + FAILURE_MS);
      if (until.size > MAX_REMEMBERED_FAILURES) until.delete(until.keys().next().value as string);
    },
  };
}

/** The same fetch, which refuses an address that failed or did not answer 200 a moment ago. */
export function rememberFailures(fetchDocument: ReturnType<typeof createDocumentFetch>): ReturnType<typeof createDocumentFetch> {
  const failures = createFailureMemory();
  return async (address, options) => {
    if (failures.has(String(address))) throw new Error('This address failed a moment ago.');
    try {
      const answer = await fetchDocument(address, options);
      if (answer.status !== 200) failures.add(String(address));
      return answer;
    } catch (error) {
      failures.add(String(address));
      throw error;
    }
  };
}
