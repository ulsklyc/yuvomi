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
 * Own connections: a pooled one would skip the lookup and with it the check.
 *
 * Dependencies: server/utils/http.js, server/utils/ssrf.js
 */

import http from 'node:http';
import https from 'node:https';
import { isIP } from 'node:net';
import { safeRequest } from '../utils/http.js';
import { createGuardedLookup, isBlockedHostname, normalizeHostname } from '../utils/ssrf.js';

export const MAX_DOCUMENT_BYTES = 64 * 1024;
const TIMEOUT_MS = 5_000;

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
