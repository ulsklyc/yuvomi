/**
 * A small app around the OAuth server for its suites (#4175): the parsers of
 * server/index.js, the real handler, and two routes that stand in for the
 * consent page. Requests go over a real socket with node:http, so that Host and
 * X-Forwarded-Host arrive as written.
 *
 * DB_PATH and SESSION_SECRET are the suite's business (test:db-isolation).
 */

import crypto from 'node:crypto';
import http from 'node:http';
import { once } from 'node:events';
import { createRequire } from 'node:module';

/** @type {any} */
const express = createRequire(import.meta.url)('express');

export const ORIGIN = 'https://home.example.org';
export const RESOURCE = `${ORIGIN}/mcp`;
export const ALL = { tasks: 'write', shopping: 'write', calendar: 'write', meals: 'write' };

/** @typedef {{ status: number, headers: http.IncomingHttpHeaders, text: string, json: any }} Answer */

/**
 * @param {number} port
 * @param {string} method
 * @param {string} path
 * @param {{ headers?: Record<string, string>, form?: Record<string, string>, json?: unknown }} [options]
 * @returns {Promise<Answer>}
 */
export function send(port, method, path, { headers = {}, form, json } = {}) {
  return new Promise((resolve, reject) => {
    const body = form ? new URLSearchParams(form).toString() : json === undefined ? null : JSON.stringify(json);
    const req = http.request({
      host: '127.0.0.1', port, method, path, agent: false,
      headers: {
        ...(body === null ? {} : {
          'Content-Type': form ? 'application/x-www-form-urlencoded' : 'application/json',
          'Content-Length': String(Buffer.byteLength(body)),
        }),
        ...headers,
      },
    }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { text += chunk; });
      res.on('end', () => {
        let parsed = null;
        try { parsed = JSON.parse(text); } catch { /* no JSON */ }
        resolve({ status: Number(res.statusCode), headers: res.headers, text, json: parsed });
      });
    });
    req.on('error', reject);
    req.end(body ?? undefined);
  });
}

/** One browser: keeps cookies by name, as far as these paths need it. */
export function createBrowser() {
  /** @type {Map<string, string>} */
  const jar = new Map();
  return {
    jar,
    /** @returns {Record<string, string>} */
    headers: () => (jar.size ? { Cookie: [...jar].map(([name, value]) => `${name}=${value}`).join('; ') } : {}),
    /** @param {Answer} answer */
    keep(answer) {
      for (const cookie of answer.headers['set-cookie'] ?? []) {
        const [pair, ...attributes] = cookie.split(';');
        const at = pair.indexOf('=');
        if (attributes.some((a) => /expires=Thu, 01 Jan 1970/i.test(a))) jar.delete(pair.slice(0, at));
        else jar.set(pair.slice(0, at), pair.slice(at + 1));
      }
      return answer;
    },
  };
}

export function pkce() {
  const verifier = crypto.randomBytes(32).toString('base64url');
  return { verifier, challenge: crypto.createHash('sha256').update(verifier).digest('base64url') };
}

/** What a browser sends when it opens a page. */
export const PAGE = { Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8' };

/**
 * Runs `meanwhile` while the answer of a person waits for the library to store
 * the grant, the one wait between the two checks of `decideRequest()`.
 * @param {any} provider @param {() => void} meanwhile @param {() => Promise<any>} run
 */
export async function duringTheAnswer(provider, meanwhile, run) {
  const { save } = provider.Grant.prototype;
  let ran = 0;
  provider.Grant.prototype.save = async function held(/** @type {unknown[]} */ ...args) {
    const id = await save.apply(this, args);
    ran += 1;
    meanwhile();
    return id;
  };
  try {
    const result = await run();
    if (ran !== 1) throw new Error(`the wait was reached ${ran} times`);
    return result;
  } finally {
    provider.Grant.prototype.save = save;
  }
}

/**
 * Holds a method of the library back until it was called twice, so that both
 * callers have read before the first of them writes.
 * @param {any} model @param {string} method @param {() => Promise<any[]>} run
 */
export async function bothInside(model, method, run) {
  const original = model.prototype[method];
  let waiting = 0;
  /** @type {() => void} */
  let release = () => {};
  const both = new Promise((resolve) => { release = () => resolve(undefined); });
  model.prototype[method] = async function held(/** @type {unknown[]} */ ...args) {
    waiting += 1;
    if (waiting === 2) release();
    await both;
    return original.apply(this, args);
  };
  try {
    return await run();
  } finally {
    model.prototype[method] = original;
  }
}

/**
 * @param {ReturnType<typeof import('../../server/oauth/http.ts').createOAuthServer>} oauth
 */
export async function startOAuthApp(oauth) {
  const app = express();
  app.use(express.json());
  app.use(express.urlencoded({ extended: true }));
  app.post('/page/read', async (/** @type {any} */ req, /** @type {any} */ res) => {
    res.json({ request: await oauth.readRequest(req, res, req.body.id) });
  });
  app.post('/page/decide', async (/** @type {any} */ req, /** @type {any} */ res) => {
    res.json(await oauth.decideRequest(req, res, { ...req.body, stillSignedIn: () => true }));
  });
  app.use('/oauth', oauth.oauthHandler);
  app.use('/.well-known', oauth.oauthHandler);
  app.use((/** @type {any} */ _req, /** @type {any} */ res) => { res.status(404).json({ error: 'fell through' }); });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
  const close = () => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); });

  /**
   * Open /oauth/authorize as an app would send the person there.
   * @param {ReturnType<typeof createBrowser>} browser
   * @param {{ clientId: string, redirectUri: string, challenge: string, extra?: Record<string, string>, headers?: Record<string, string> }} request
   */
  async function open(browser, { clientId, redirectUri, challenge, extra = {}, headers = {} }) {
    const query = new URLSearchParams({
      response_type: 'code', client_id: clientId, redirect_uri: redirectUri, state: 'st',
      code_challenge: challenge, code_challenge_method: 'S256', resource: RESOURCE,
      scope: 'tasks:write shopping:read', ...extra,
    });
    const answer = browser.keep(await send(port, 'GET', `/oauth/authorize?${query}`, { headers: { ...browser.headers(), ...headers } }));
    const id = answer.headers.location?.match(/^\/connect\?request=(?!error-)([\w-]+)$/)?.[1] ?? null;
    return { answer, id };
  }
  /** @param {ReturnType<typeof createBrowser>} browser @param {string | null} id */
  const read = async (browser, id) => (await send(port, 'POST', '/page/read', { headers: browser.headers(), json: { id } })).json.request;
  /** @param {ReturnType<typeof createBrowser>} browser @param {unknown} decision */
  const decide = async (browser, decision) => (await send(port, 'POST', '/page/decide', { headers: browser.headers(), json: decision })).json;
  /**
   * Follow the resume address; what the app gets back.
   * @param {ReturnType<typeof createBrowser>} browser @param {string} path @param {Record<string, string>} [headers]
   */
  async function resume(browser, path, headers = {}) {
    const answer = browser.keep(await send(port, 'GET', path, { headers: { ...browser.headers(), ...headers } }));
    const back = answer.headers.location ? new URL(answer.headers.location, ORIGIN) : null;
    return { answer, back, code: back?.searchParams.get('code') ?? null, error: back?.searchParams.get('error') ?? null };
  }
  /** @param {Record<string, string>} form @param {Record<string, string>} [headers] */
  const token = (form, headers = {}) => send(port, 'POST', '/oauth/token', { form, headers });

  /**
   * The whole way to a code.
   * @param {{ clientId: string, redirectUri: string, userId: number, modules?: unknown, browser?: ReturnType<typeof createBrowser>, extra?: Record<string, string> }} options
   */
  async function code({ clientId, redirectUri, userId, modules = ALL, browser = createBrowser(), extra }) {
    const { verifier, challenge } = pkce();
    const { answer, id } = await open(browser, { clientId, redirectUri, challenge, extra });
    if (!id) throw new Error(`no request was opened: ${answer.status} ${answer.headers.location ?? answer.text}`);
    const decided = await decide(browser, { id, userId, modules });
    if (decided.status !== 'approved') throw new Error(`not approved: ${decided.status}`);
    const done = await resume(browser, decided.redirectTo);
    if (!done.code) throw new Error(`no code: ${done.answer.status} ${done.answer.headers.location ?? done.answer.text}`);
    const form = { grant_type: 'authorization_code', code: done.code, redirect_uri: redirectUri, code_verifier: verifier, client_id: clientId };
    return { code: done.code, form, id, browser };
  }

  return { port, close, open, read, decide, resume, token, code };
}

/**
 * @param {any} db
 * @returns {{ addUser: (role?: string, familyRole?: string) => number, allow: (id: number, access?: string) => void, setSwitch: (on: boolean) => void }}
 */
export function household(db) {
  let seq = 0;
  return {
    addUser(role = 'member', familyRole = 'parent') {
      seq += 1;
      const id = Number(db.prepare(`INSERT INTO users (username, display_name, password_hash, role, family_role)
        VALUES (?, ?, 'x', ?, ?)`).run(`oauth-${seq}`, `Person ${seq}`, role, familyRole).lastInsertRowid);
      this.allow(id);
      return id;
    },
    allow(id, access = 'allow') {
      db.prepare(`INSERT INTO access_permissions (subject_type, subject_id, resource_type, resource_key, access)
        VALUES ('user', ?, 'capability', 'ai_connect', ?)
        ON CONFLICT(subject_type, subject_id, resource_type, resource_key) DO UPDATE SET access = excluded.access`).run(String(id), access);
    },
    setSwitch(on) {
      db.prepare("DELETE FROM sync_config WHERE key = 'ai_connect_enabled'").run();
      if (on) db.prepare("INSERT INTO sync_config (key, value) VALUES ('ai_connect_enabled', '1')").run();
    },
  };
}

let connected = 0;

/**
 * A connection inside the real server/index.js: a real browser way, a real
 * decision, a real exchange. What the consent page will do is done directly.
 * Each comes from an address of its own (the suites run with TRUST_PROXY), so
 * that a long suite does not meet the limit of the OAuth addresses.
 * @param {{ port: number, clientId: string, redirectUri: string, userId: number, modules: Record<string, string>, scope?: string }} options
 * @returns {Promise<{ token: string, bearer: { Authorization: string }, id: number }>}
 */
export async function connectApp({ port, clientId, redirectUri, userId, modules, scope }) {
  const { decideRequest } = await import('../../server/oauth/http.ts');
  const { get } = await import('../../server/db.js');
  const browser = createBrowser();
  connected += 1;
  const from = { 'X-Forwarded-For': `2001:db8:${connected.toString(16)}::1` };
  const { verifier, challenge } = pkce();
  const query = new URLSearchParams({
    response_type: 'code', client_id: clientId, redirect_uri: redirectUri, code_challenge: challenge, code_challenge_method: 'S256',
    scope: scope ?? Object.entries(modules).map(([module, level]) => `${module}:${level}`).join(' '), resource: RESOURCE,
  });
  const opened = browser.keep(await send(port, 'GET', `/oauth/authorize?${query}`, { headers: from }));
  const id = String(opened.headers.location).split('=')[1];
  const req = /** @type {any} */ ({ headers: { cookie: browser.headers().Cookie }, originalUrl: '/connect', socket: {} });
  const res = /** @type {any} */ ({ setHeader() {}, getHeader() {} });
  const decided = /** @type {any} */ (await decideRequest(req, res, { id, userId, modules: /** @type {any} */ (modules), stillSignedIn: () => true }));
  if (decided.status !== 'approved') throw new Error(`not approved: ${decided.status} (${opened.status} ${opened.headers.location ?? opened.text})`);
  const back = browser.keep(await send(port, 'GET', decided.redirectTo, { headers: { ...browser.headers(), ...from } }));
  const code = String(new URL(String(back.headers.location)).searchParams.get('code'));
  const answered = await send(port, 'POST', '/oauth/token', {
    headers: from,
    form: { grant_type: 'authorization_code', code, redirect_uri: redirectUri, code_verifier: verifier, client_id: clientId },
  });
  if (answered.status !== 200) throw new Error(`no token: ${answered.status} ${answered.text}`);
  const token = String(answered.json.access_token);
  const row = /** @type {any} */ (get()).prepare('SELECT id FROM oauth_connections WHERE user_id = ? ORDER BY id DESC').get(userId);
  return { token, bearer: { Authorization: `Bearer ${token}` }, id: Number(row.id) };
}
