/**
 * Tests: the OAuth server inside the real app (#4175)
 * Focus: 1. Switched off, or without an https origin in BASE_URL, every address
 *           answers like an unknown one and `oidc-provider` is not loaded.
 *        2. During a restore the GETs that write answer 503.
 *        3. A token of the OAuth server opens neither /mcp nor /api/v1 yet.
 *        4. server/openapi.js still loads without any package: the iOS app
 *           reads it that way, and nothing of the OAuth server may get there.
 * Run: npm run test:oauth-mount
 */

import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { registerHooks } from 'node:module';
import { promisify } from 'node:util';
import { startTestServer } from './server-ready.js';

/** Every module that was resolved in this process. @type {Set<string>} */
const loaded = new Set();
registerHooks({
  resolve(specifier, context, next) {
    const result = next(specifier, context);
    loaded.add(result.url);
    return result;
  },
});
const libraryLoaded = () => [...loaded].some((url) => url.includes('/node_modules/oidc-provider/'));

const { server } = await startTestServer({
  name: 'oauth-mount',
  env: { SESSION_SECRET: 'oauth-mount-test-secret-32-characters', TRUST_PROXY: 'loopback', LOG_LEVEL: 'error' },
});
const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
const { get } = await import('../server/db.js');
const { createClient } = await import('../server/oauth/clients.ts');
const { decideRequest, readRequest } = await import('../server/oauth/http.ts');
const { setRestoreRunning } = await import('../server/utils/restore-state.js');
const { createBrowser, household, ORIGIN, pkce, RESOURCE, send } = await import('./helpers/oauth-app.js');

const db = /** @type {any} */ (get());
const people = household(db);
const admin = people.addUser('admin');
const REDIRECT = 'https://app.example.net/callback';
const { clientId } = /** @type {any} */ (createClient(db, { name: 'App', redirectUris: [REDIRECT], authMethod: 'none', createdBy: admin }));

/** @type {[string, string][]} */
const ADDRESSES = [
  ['GET', '/.well-known/oauth-protected-resource'], ['GET', '/.well-known/oauth-protected-resource/mcp'],
  ['GET', '/.well-known/oauth-authorization-server'], ['GET', '/oauth/jwks'],
  ['GET', '/oauth/authorize'], ['GET', `/oauth/authorize/${'a'.repeat(43)}`],
  ['POST', '/oauth/token'], ['POST', '/oauth/revoke'], ['OPTIONS', '/oauth/token'],
];

beforeEach(() => { process.env.BASE_URL = ORIGIN; people.setSwitch(true); setRestoreRunning(false); });

// Runs first: afterwards the library is loaded and stays so.
test('switched off, plain http or a path in BASE_URL: 404 like any unknown address, and no library', async () => {
  /** Everything but the clock. @param {import('node:http').IncomingHttpHeaders} headers */
  const comparable = ({ date: _date, ...headers }) => headers;
  const unknown = async (/** @type {string} */ method, /** @type {string} */ path) => {
    const answer = await send(port, method, path.startsWith('/oauth') ? '/oauth/nothing-here' : '/.well-known/nothing-here');
    assert.equal(answer.status, 404);
    return answer;
  };
  /** @type {[string, boolean, string | undefined][]} */
  const cases = [
    ['switched off', false, ORIGIN], ['http', true, 'http://home.example.org'], ['a path', true, `${ORIGIN}/yuvomi`],
    ['no BASE_URL', true, undefined], ['a query', true, `${ORIGIN}/?a=1`],
  ];
  for (const [name, on, baseUrl] of cases) {
    people.setSwitch(on);
    if (baseUrl === undefined) delete process.env.BASE_URL; else process.env.BASE_URL = baseUrl;
    for (const [method, path] of ADDRESSES) {
      const answer = await send(port, method, path);
      assert.equal(answer.status, 404, `${name}: ${method} ${path}`);
      const other = await unknown(method, path);
      assert.equal(answer.text, other.text);
      assert.deepEqual(comparable(answer.headers), comparable(other.headers), `${name}: ${method} ${path}`);
    }
  }
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM oauth_signing_key').get().n, 0);
  assert.equal(libraryLoaded(), false);
  assert.ok([...loaded].some((url) => url.endsWith('/server/oauth/http.ts')), 'the hook sees what is loaded');

  process.env.BASE_URL = `${ORIGIN}/`;
  people.setSwitch(true);
  assert.equal((await send(port, 'GET', '/oauth/jwks')).status, 200);
  assert.equal(libraryLoaded(), true);
});

test('switched off again it is closed at the next request', async () => {
  assert.equal((await send(port, 'GET', '/oauth/jwks')).status, 200);
  people.setSwitch(false);
  assert.equal((await send(port, 'GET', '/oauth/jwks')).status, 404);
});

test('an unknown address under /oauth is a 404, not the page of the app', async () => {
  for (const path of ['/oauth/anything', '/OAUTH/authorize', '/oauth/session/end/confirm']) {
    const answer = await send(port, 'GET', path, { headers: { Accept: 'text/html' } });
    assert.equal(answer.status, 404, path);
    assert.deepEqual(answer.json, { error: 'Not found.', code: 404 });
  }
});

test('during a restore the addresses answer 503 and write nothing', async () => {
  const count = () => db.prepare('SELECT COUNT(*) AS n FROM oauth_records').get().n;
  const query = new URLSearchParams({
    response_type: 'code', client_id: clientId, redirect_uri: REDIRECT, code_challenge: pkce().challenge, code_challenge_method: 'S256',
  });
  assert.equal((await send(port, 'GET', `/oauth/authorize?${query}`)).status, 303);
  const before = count();
  setRestoreRunning(true);
  for (const [method, path] of [['GET', `/oauth/authorize?${query}`], ['GET', `/oauth/authorize/${'a'.repeat(43)}`], ['POST', '/oauth/token'], ['GET', '/oauth/jwks']]) {
    const answer = await send(port, method, path);
    assert.equal(answer.status, 503, `${method} ${path}`);
    assert.equal(answer.json.reason, 'restore_in_progress');
  }
  assert.equal(count(), before);
});

test('through the real app to a token, which opens neither /mcp nor /api/v1', async () => {
  const browser = createBrowser();
  const { verifier, challenge } = pkce();
  const query = new URLSearchParams({
    response_type: 'code', client_id: clientId, redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: 'S256', scope: 'tasks:write', resource: RESOURCE,
  });
  const opened = browser.keep(await send(port, 'GET', `/oauth/authorize?${query}`));
  const id = String(opened.headers.location).split('=')[1];
  const req = /** @type {any} */ ({ headers: { cookie: browser.headers().Cookie }, originalUrl: '/connect', socket: {} });
  assert.equal((await readRequest(req, /** @type {any} */ ({ setHeader() {}, getHeader() {} }), id))?.clientName, 'App');
  const decided = /** @type {any} */ (await decideRequest(req, /** @type {any} */ ({ setHeader() {}, getHeader() {} }), { id, userId: admin, modules: { tasks: 'write' } }));
  const back = browser.keep(await send(port, 'GET', decided.redirectTo, { headers: browser.headers() }));
  const code = String(new URL(String(back.headers.location)).searchParams.get('code'));
  const answered = await send(port, 'POST', '/oauth/token', {
    form: { grant_type: 'authorization_code', code, redirect_uri: REDIRECT, code_verifier: verifier, client_id: clientId },
  });
  assert.equal(answered.status, 200, answered.text);
  const headers = { Authorization: `Bearer ${answered.json.access_token}` };
  assert.equal((await send(port, 'POST', '/mcp', { headers, json: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })).status, 401);
  assert.equal((await send(port, 'GET', '/api/v1/tasks', { headers })).status, 401);
  assert.equal((await send(port, 'GET', '/api/v1/auth/me', { headers })).status, 401);
});

test('server/openapi.js loads without any package and without the OAuth server', async () => {
  const script = `
    import { registerHooks } from 'node:module';
    const seen = [];
    registerHooks({ resolve(specifier, context, next) {
      if (!/^(node:|\\.|\\/|file:)/.test(specifier)) throw new Error('a package: ' + specifier);
      const result = next(specifier, context);
      seen.push(result.url);
      return result;
    } });
    await import(${JSON.stringify(new URL('../server/openapi.js', import.meta.url).href)});
    console.log(JSON.stringify(seen));
  `;
  const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '-e', script], { maxBuffer: 16 * 1024 * 1024 });
  const seen = /** @type {string[]} */ (JSON.parse(stdout));
  assert.ok(seen.length > 10, String(seen.length));
  assert.deepEqual(seen.filter((url) => url.includes('/server/oauth/') || url.includes('/node_modules/')), []);
});
