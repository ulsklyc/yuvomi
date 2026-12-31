/**
 * Module: fetch() for a server entered in the settings
 * Purpose: CalDAV, CardDAV, the older Apple connection and the document servers (Paperless-ngx,
 *          Papra) all speak to an address that an admin entered, and follow where that server
 *          sends them. Node's fetch() checks neither the address of a connection nor a step down
 *          from https. This is fetch() over safeRequest() (./http.js) with the address rules of
 *          ./ssrf.js: the call and the answer (a real Response) are those of fetch(), so tsdav
 *          and the adapters use it unchanged.
 *
 *          The rules, for every connection and every redirect of one entered address:
 *          - Link-local addresses (cloud metadata) are never connected to, entered or not.
 *          - The entered address may be private: such servers normally stand in the home network.
 *            From a public one no way leads to a private address, be it a redirect, an address
 *            the server names in an answer (tsdav asks those itself) or its own name with a new
 *            address. The first answer of the DNS decides for a run where the server stands; its
 *            name is then asked only at addresses of that kind, so one with a public and a
 *            private address is a server at home, asked at the private one.
 *            The limit of this: whoever lets the name of their server resolve to a private
 *            address from the start of a run counts as a server at home. `publicOnly` closes
 *            that, it refuses private addresses altogether. The document servers have a switch
 *            for it (DMS_ALLOW_PRIVATE_NETWORK), CalDAV and CardDAV have none.
 *          - Entered with https: nothing goes out over http. A server behind a proxy that does not
 *            know its own scheme names itself http; the same host is asked over https instead,
 *            another host is refused.
 *          - Authorization, Cookie and Proxy-Authorization end where the origin of a redirect does.
 *
 * Dependencies: ./http.js, ./ssrf.js
 */

import { lookup as dnsLookup } from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import {
  headersForRedirect, resolveRedirect, safeRequest,
} from './http.js';
import {
  BlockedAddressError, createGuardedLookup, isBlockedAddress, isLinkLocalAddress, normalizeHostname, withoutLinkLocal, withoutNat64,
} from './ssrf.js';

// The limits of Node's fetch(), which these integrations ran with before.
const MAX_REDIRECTS = 20;
const CONNECT_TIMEOUT_MS = 10_000;
const IDLE_TIMEOUT_MS = 300_000;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const NULL_BODY_STATUSES = new Set([204, 205, 304]);
const BODY_HEADERS = ['content-encoding', 'content-language', 'content-length', 'content-location', 'content-type'];
// The body of a redirect is read so that its connection can be used again, but not at any length.
const MAX_REDIRECT_BODY_BYTES = 64 * 1024;

/** @typedef {(input: string | URL, init?: RequestInit) => Promise<Response>} RemoteFetch */

/**
 * Reads a body of safeRequest() and stops above `maxBytes`. The parts as they came: joining
 * them would hold a large file twice.
 *
 * @param {import('node:stream').Readable} body
 * @param {number} maxBytes
 * @param {() => Error} tooLarge
 */
async function readParts(body, maxBytes, tooLarge) {
  /** @type {Buffer[]} */
  const chunks = [];
  let total = 0;
  try {
    for await (const value of body) {
      const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value);
      total += chunk.byteLength;
      if (total > maxBytes) {
        body.destroy();
        throw tooLarge();
      }
      chunks.push(chunk);
    }
  } catch (err) {
    // An empty body with `Content-Encoding: gzip` (a 201 behind some proxies) is an empty body.
    if (!(total === 0 && /** @type {any} */ (err)?.code === 'Z_BUF_ERROR')) throw err;
  }
  return chunks;
}

/** The same as one Buffer. @type {(...args: Parameters<typeof readParts>) => Promise<Buffer>} */
export async function readBody(body, maxBytes, tooLarge) {
  return Buffer.concat(await readParts(body, maxBytes, tooLarge));
}

/** The parts as the body of a Response, each let go once it is read. @param {Buffer[]} parts */
function streamOf(parts) {
  let next = 0;
  return new ReadableStream({
    pull(controller) {
      if (next >= parts.length) return controller.close();
      const part = parts[next];
      parts[next] = Buffer.alloc(0);
      next += 1;
      return controller.enqueue(part);
    },
  }, { highWaterMark: 0 });
}

/** The connection would have left https, which the entered address had chosen. */
class RedirectRefusedError extends Error {
  constructor() {
    super('The server leads from https to http');
    this.name = 'RedirectRefusedError';
  }
}

/**
 * Whether the agent sends a request for `url` through the proxy of the environment. NO_PROXY has
 * rules of its own in Node, so Node's own answer is taken. Should it ever be out of reach, every
 * target counts as proxied: that is the stricter side, and a direct connection is checked anyway.
 */
export function usesProxy(/** @type {any} */ agent, /** @type {URL} */ url) {
  const key = Object.getOwnPropertySymbols(agent).find((symbol) => symbol.description === 'kProxyConfig');
  const config = key && agent[key];
  if (config === null) return false;
  if (typeof config?.shouldUseProxy !== 'function') return true;
  return config.shouldUseProxy(url.hostname.replace(/^\[|\]$/g, ''), Number(url.port) || (url.protocol === 'https:' ? 443 : 80));
}

/** Private, reserved or local; an address with an embedded IPv4 (NAT64) is judged by that one. */
const isPrivate = (/** @type {{ address: string }} */ entry) => isBlockedAddress(withoutNat64(entry.address));

/** Not a failure of the connection: the server answered, with more than this caller takes. */
class RemoteAnswerTooLargeError extends Error {
  constructor() {
    super('The answer of the server is too large');
    this.name = 'RemoteAnswerTooLargeError';
  }
}

/** The same path on `origin`. Set, not resolved: a path that begins with `//` would name another host. */
function onOrigin(/** @type {URL} */ url, /** @type {string} */ origin) {
  const moved = new URL(origin);
  moved.pathname = url.pathname;
  moved.search = url.search;
  return moved;
}

/** The refusal as the caller sees it: its class, without the address (the cause of ssrf.js names it). */
function withoutAddress(/** @type {any} */ err) {
  if (err?.name !== 'BlockedAddressError') return err;
  return Object.assign(new Error('The target is not an allowed address'), { name: 'BlockedAddressError' });
}

/** The body as bytes, with the content type fetch() would give it (FormData, URLSearchParams, text). */
async function encodeBody(/** @type {any} */ body, /** @type {Headers} */ headers) {
  if (body === undefined || body === null) return undefined;
  const encoded = new Response(body);
  const type = encoded.headers.get('content-type');
  if (type && !headers.has('content-type')) headers.set('content-type', type);
  return Buffer.from(await encoded.arrayBuffer());
}

/** @param {any} res answer of safeRequest() @param {Buffer[]} parts @param {string} url @param {boolean} redirected */
function toResponse(res, parts, url, redirected) {
  const headers = new Headers();
  for (let i = 0; i < res.rawHeaders.length; i += 2) headers.append(res.rawHeaders[i], res.rawHeaders[i + 1]);
  const empty = NULL_BODY_STATUSES.has(res.status);
  const response = new Response(empty ? null : streamOf(parts), { status: res.status, statusText: res.statusText, headers });
  return withUrl(response, url, redirected);
}

/** A Response built here carries no `url`, and a clone would lose it again. */
function withUrl(/** @type {Response} */ response, /** @type {string} */ url, /** @type {boolean} */ redirected) {
  return Object.defineProperties(response, {
    url: { value: url },
    redirected: { value: redirected },
    clone: { value: () => withUrl(Response.prototype.clone.call(response), url, redirected) },
  });
}

/**
 * The next request of a redirect: as fetch() does it, a POST may turn into a GET, a PROPFIND never.
 * @returns {{ method: string, headers: Record<string, string>, body: any }}
 */
function nextRequest(/** @type {number} */ status, /** @type {string} */ method, /** @type {Record<string, string>} */ headers, /** @type {Buffer | undefined} */ body) {
  const toGet = status === 303 ? !['GET', 'HEAD'].includes(method) : (status < 303 && method === 'POST');
  if (!toGet) return { method, headers, body };
  return { method: 'GET', headers: Object.fromEntries(Object.entries(headers).filter(([name]) => !BODY_HEADERS.includes(name))), body: undefined };
}

/**
 * fetch() for one entered address. The returned function keeps connections of its own, so build
 * it per account and run, not once per process.
 *
 * @param {string} entered the address as it was entered
 * @param {{ publicOnly?: boolean, maxBytes?: number, direct?: boolean }} [options]
 *        `publicOnly`: no private address, the entered one included. `maxBytes`: above it an
 *        answer is refused while it is read. `direct`: the proxy of the environment is not used, for
 *        an address that comes from outside: the connection itself is then what is checked.
 * @returns {RemoteFetch}
 */
export function createRemoteFetch(entered, { publicOnly = false, maxBytes = Infinity, direct = false } = {}) {
  // An operator's proxy (NODE_USE_ENV_PROXY) applies here as it does to fetch().
  const proxyEnv = direct ? undefined : /** @type {any} */ (http.globalAgent).options.proxyEnv;
  const agentOptions = /** @type {any} */ ({ keepAlive: true, scheduling: 'lifo', timeout: 5000, ...(proxyEnv ? { proxyEnv } : {}) });
  const agents = { http: new http.Agent(agentOptions), https: new https.Agent(agentOptions) };
  const goesThroughProxy = (/** @type {URL} */ url) => !!proxyEnv && usesProxy(url.protocol === 'https:' ? agents.https : agents.http, url);
  const homeLookup = withoutLinkLocal();
  const enteredName = normalizeHostname(new URL(entered).hostname);
  const baseLookup = publicOnly ? createGuardedLookup() : homeLookup;

  /** Whether the entered address is one in the private network; decided once. @type {boolean | null} */
  let atHome = null;
  // Behind a proxy we do not see which address of a mixed name it takes: such a name is no home there.
  let beganInside = false;
  const decide = (/** @type {{ address: string }[]} */ addresses) => {
    if (atHome !== null) return;
    beganInside = addresses.some(isPrivate);
    atHome = beganInside && (!goesThroughProxy(new URL(entered)) || addresses.every(isPrivate));
  };
  const askAtHome = (/** @type {(err: any, atHome?: boolean) => void} */ done) => {
    if (atHome !== null) return done(null, atHome);
    return homeLookup(enteredName, { all: true }, (/** @type {any} */ err, /** @type {{ address: string }[]} */ addresses) => {
      if (err) return done(err);
      decide(addresses);
      return done(null, atHome === true);
    });
  };

  /** The lookup of one connection to `target`, checked at the moment it is made. */
  const lookupFor = (/** @type {string} */ target) => (/** @type {string} */ hostname, /** @type {any} */ options, /** @type {any} */ callback) => {
    // Another name than the target's is the operator's proxy; the target was checked before.
    if (proxyEnv && normalizeHostname(hostname) !== target) return dnsLookup(hostname, options, callback);
    return baseLookup(hostname, { ...options, all: true }, (/** @type {any} */ err, /** @type {import('node:dns').LookupAddress[]} */ addresses) => {
      const done = (/** @type {any} */ failure) => {
        if (failure) return callback(withoutAddress(failure));
        return options?.all ? callback(null, usable) : callback(null, usable[0].address, usable[0].family);
      };
      let usable = addresses;
      if (err || addresses.length === 0) return done(err ?? new BlockedAddressError(hostname));
      const isEntered = target === enteredName;
      // The first answer for the entered name decides; a name that turns private later is no home.
      if (isEntered) decide(addresses);
      if (!isEntered && !addresses.some(isPrivate)) return done(null);
      return askAtHome((failure, home) => {
        if (failure) return done(failure);
        // Only addresses of the kind that was decided: else the public half of a mixed name
        // would lead into the home network with the trust of the private one.
        if (!home) usable = addresses.filter((entry) => !isPrivate(entry));
        else if (isEntered) usable = addresses.filter(isPrivate);
        return done(usable.length ? null : new BlockedAddressError(addresses[0].address));
      });
    });
  };

  /** Behind a proxy no lookup of ours sees the target. A name only the proxy knows is the proxy's to judge. */
  const checkBeforeProxy = (/** @type {string} */ target) => new Promise((resolve, reject) => {
    dnsLookup(target, { all: true }, (lookupError, addresses) => {
      if (lookupError) return resolve(undefined);
      const refuse = (/** @type {{ address: string }} */ entry) => reject(withoutAddress(new BlockedAddressError(entry.address)));
      // The proxy looks the name up itself and may take any of its addresses, so leaving the
      // forbidden ones out does not help here: one of them refuses the name.
      const linkLocal = addresses.find((entry) => isLinkLocalAddress(entry.address));
      if (linkLocal) return refuse(linkLocal);
      const isEntered = target === enteredName;
      if (isEntered) decide(addresses);
      const inside = addresses.find(publicOnly ? (entry) => isBlockedAddress(entry.address) : isPrivate);
      if (!inside) return resolve(undefined);
      if (publicOnly) return refuse(inside);
      // A name that had the private address from the start was entered with it, one that gains it was not.
      if (isEntered) return beganInside ? resolve(undefined) : refuse(inside);
      return askAtHome((_failure, home) => (home ? resolve(undefined) : refuse(inside)));
    });
  });

  /** Where a request really goes: an https account never speaks http. */
  const secured = (/** @type {URL} */ url) => {
    const home = new URL(entered);
    if (url.protocol !== 'http:' || home.protocol !== 'https:') return url;
    if (url.hostname !== home.hostname) throw new RedirectRefusedError();
    return onOrigin(url, home.origin);
  };

  /** The target of a redirect. The same host stays on https instead of being refused. */
  const redirectTarget = (/** @type {URL} */ from, /** @type {string} */ header) => {
    // Raw UTF-8 in the header arrives as latin1; fetch() reads it back the same way.
    const location = Buffer.from(header, 'latin1').toString('utf8');
    const next = URL.parse(location, from.href);
    if (next && from.protocol === 'https:' && next.protocol === 'http:') {
      if (next.hostname !== from.hostname) throw new RedirectRefusedError();
      return onOrigin(next, from.origin);
    }
    return secured(resolveRedirect(from, location));
  };

  const followed = async (/** @type {string} */ asked, /** @type {any} */ init, /** @type {AbortSignal | undefined} */ signal) => {
    const headerList = new Headers(init.headers);
    let body = await encodeBody(init.body, headerList);
    // deflate is left out: some servers send it without the zlib header http.js expects.
    if (!headerList.has('accept-encoding')) headerList.set('accept-encoding', 'gzip, br');
    /** @type {Record<string, string>} */
    let headers = Object.fromEntries(headerList);
    let method = String(init.method ?? 'GET');
    let url = secured(new URL(asked));
    for (let hop = 0; ; hop += 1) {
      const target = normalizeHostname(url.hostname);
      if (goesThroughProxy(url)) await checkBeforeProxy(target);
      const res = await safeRequest(url.href, {
        method, headers, body, signal, agents, redirect: 'manual', lookup: lookupFor(target),
        idleTimeout: IDLE_TIMEOUT_MS, connectTimeout: CONNECT_TIMEOUT_MS,
      });
      const location = REDIRECT_STATUSES.has(res.status) ? res.headers.get('location') : null;
      if (location && init.redirect === 'error') { res.body.destroy(); throw new Error('Unexpected redirect'); }
      if (!location || init.redirect === 'manual') {
        const answer = await readParts(res.body, maxBytes, () => new RemoteAnswerTooLargeError());
        return toResponse(res, answer, hop === 0 ? asked : url.href, hop > 0);
      }
      await readParts(res.body, MAX_REDIRECT_BODY_BYTES, () => new RemoteAnswerTooLargeError()).catch(() => {});
      if (hop >= MAX_REDIRECTS) throw new Error('Too many redirects');
      const next = redirectTarget(url, location);
      next.username = '';
      next.password = '';
      ({ method, headers, body } = nextRequest(res.status, method, headers, body));
      headers = /** @type {Record<string, string>} */ (headersForRedirect(headers, url, next));
      url = next;
    }
  };

  return async (input, init = {}) => {
    if (testFetch) return testFetch(input, init);
    const signal = init.signal ?? undefined;
    signal?.throwIfAborted();
    const url = new URL(input);
    // As fetch() does: credentials belong into a header, not into the address.
    if (url.username || url.password) throw new TypeError('Request cannot be constructed from a URL that includes credentials');
    try {
      return await followed(url.href, init, signal);
    } catch (err) {
      if (signal?.aborted) throw signal.reason;
      if (err instanceof RemoteAnswerTooLargeError) throw err;
      // The shape of a failed fetch(), which isNetworkFailure() and remoteFailure() read.
      throw new TypeError('fetch failed', { cause: err });
    }
  };
}

/** @type {RemoteFetch | null} */
let testFetch = null;
/** For tests: what answers in place of the network, or null for the network. @param {((url: any, options?: any) => Promise<any>) | null} fn */
export function _setRemoteFetch(fn) { testFetch = fn; }
