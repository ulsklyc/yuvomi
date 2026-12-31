/**
 * Module: fetching the documents of an AI app (#4175)
 * Purpose: the `fetch` hook of the library. It loads two things, a Client ID
 *          Metadata Document and the public keys it names. Both addresses come
 *          from whoever opens /oauth/authorize, so this is a request to a place
 *          a stranger chose.
 *
 * The connection is that of utils/remote-fetch.js, always with `publicOnly` and
 * `direct`: the address comes from outside, so this server connects itself, to
 * public addresses only, and checks that when the socket connects. No setting
 * changes either. At most 64 KB, counted while reading and after decompression. HERE stands what it does not do: only
 * https, only names (an IP address in the URL never reaches a lookup), no
 * internal name, no redirect, five seconds for all of it. There is no setting
 * to allow a private target: an app behind the household's router is registered
 * by hand.
 *
 * What failed is not asked for again for half a minute (`createFailureMemory()`):
 * the library itself remembers only what worked, and asks twice per request.
 *
 * One fetch, one set of connections: a pooled one would skip the check.
 *
 * Its errors carry the cause, which may name an address; provider.ts answers
 * with a fixed sentence and logs none of it.
 *
 * Dependencies: adapter.ts (hash), utils/remote-fetch.js, utils/ssrf.js
 */

import { isIP } from 'node:net';
import { createRemoteFetch } from '../utils/remote-fetch.js';
import { isBlockedHostname, normalizeHostname } from '../utils/ssrf.js';
import { hashKey } from './adapter.ts';

export const MAX_DOCUMENT_BYTES = 64 * 1024;
const TIMEOUT_MS = 5_000;
const FAILURE_MS = 30_000;
export const MAX_REMEMBERED_FAILURES = 500;

type DocumentFetch = (address: string | URL, options?: RequestInit) => Promise<Response>;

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

export const fetchDocument: DocumentFetch = async (address, options = {}) => {
  const url = assertPublicHttps(address);
  const answer = await createRemoteFetch(url.href, { publicOnly: true, direct: true, maxBytes: MAX_DOCUMENT_BYTES })(url.href, {
    headers: options.headers,
    redirect: 'manual',
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (answer.status >= 300 && answer.status < 400) throw new Error('A redirect is not followed.');
  const headers = new Headers();
  // How long the library keeps the document. Nothing else of the answer counts.
  for (const name of ['cache-control', 'expires']) {
    const value = answer.headers.get(name);
    if (value) headers.set(name, value);
  }
  return new Response(answer.body, { status: answer.status, headers });
};

/**
 * The fields of a description that decide something here. The others are left out
 * before the library reads them: it refuses an app for a scope this server does
 * not have, a signature method of ID tokens or an odd logo address, none of
 * which means anything here. `client_secret` and its end stay in because they are a reason
 * to refuse; `keys` because one address may hold the description and the keys.
 */
const MEANINGFUL: ReadonlySet<string> = new Set([
  'client_id', 'client_name', 'application_type', 'redirect_uris', 'grant_types', 'response_types',
  'token_endpoint_auth_method', 'token_endpoint_auth_methods_supported',
  'token_endpoint_auth_signing_alg', 'token_endpoint_auth_signing_alg_values_supported',
  'jwks', 'jwks_uri', 'keys', 'client_secret', 'client_secret_expires_at',
]);

/** The same fetch; a description (an answer that names its own address) comes with the fields that count. */
export function onlyMeaningful(fetchAddress: DocumentFetch): DocumentFetch {
  return async (address, options) => {
    const answer = await fetchAddress(address, options);
    if (answer.status !== 200) return answer;
    const text = await answer.text();
    let body = text;
    try {
      const document = JSON.parse(text);
      if (document?.client_id === String(address)) {
        body = JSON.stringify(Object.fromEntries(Object.entries(document).filter(([name]) => MEANINGFUL.has(name))));
      }
    } catch { /* no JSON: the library refuses it */ }
    return new Response(body, { status: answer.status, headers: answer.headers });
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
export function rememberFailures(fetchAddress: DocumentFetch): DocumentFetch {
  const failures = createFailureMemory();
  return async (address, options) => {
    if (failures.has(String(address))) throw new Error('This address failed a moment ago.');
    try {
      const answer = await fetchAddress(address, options);
      if (answer.status !== 200) failures.add(String(address));
      return answer;
    } catch (error) {
      failures.add(String(address));
      throw error;
    }
  };
}
