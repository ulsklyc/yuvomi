/**
 * Test: a connection request survives the SSO sign-in (#4166)
 *
 * The real server from `/oidc/start?connect=<id>` through the callback; only `openid-client` is
 * replaced. The id travels in the session: every place the callback leads to carries it, a
 * manipulated one is dropped before it is stored AND when it is read again, and without it each
 * address is what it was. The rule and the other ways: test:connect-return.
 *
 * Run: npm run test:connect-return-sso
 */
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer, cookieHeader } from './server-ready.js';
import { BAD_CONNECT_IDS, CONNECT_ID, OTHER_CONNECT_ID } from './connect-ids.js';

for (const name of ['AUTH_ALLOW_PASSWORD_LOGIN', 'OIDC_ALLOW_SIGNUP', 'OIDC_TRUST_EMAIL_WITHOUT_VERIFIED_CLAIM', 'HOMEASSISTANT_URL']) delete process.env[name];

/** What the provider answers next; `fails` lets the exchange of the code fail, `unreachable` the discovery. */
let idp = { sub: '', fails: false, unreachable: false };
mock.module('openid-client', {
  namedExports: {
    discovery: async () => {
      if (idp.unreachable) throw new Error('fetch failed');
      return { issuer: 'https://idp.example/' };
    },
    ClientSecretBasic: () => () => {},
    randomState: () => 'test-state',
    randomNonce: () => 'test-nonce',
    randomPKCECodeVerifier: () => 'test-verifier',
    calculatePKCECodeChallenge: async () => 'test-challenge',
    buildAuthorizationUrl: (/** @type {unknown} */ _config, /** @type {Record<string, string>} */ params) => new URL(`https://idp.example/authorize?${new URLSearchParams(params)}`),
    authorizationCodeGrant: async () => {
      if (idp.fails) throw new Error('invalid_grant');
      return { access_token: 't', claims: () => ({ iss: 'https://idp.example/', sub: idp.sub }) };
    },
    fetchUserInfo: async () => ({ sub: idp.sub, name: 'Someone' }),
  },
});

const { baseUrl } = await startTestServer({
  name: 'connect-return-sso',
  env: {
    SESSION_SECRET: 'connect-return-secret-connect-return-secret',
    RATE_LIMIT_MAX_ATTEMPTS: '1000',
    OIDC_ISSUER: 'https://idp.example/',
    OIDC_CLIENT_ID: 'yuvomi',
    OIDC_CLIENT_SECRET: 'shh',
    OIDC_REDIRECT_URI: 'http://127.0.0.1/api/v1/auth/oidc/callback',
  },
});
const db = (await import('../server/db.js')).get();
const twoFactor = await import('../server/services/two-factor.js');
const { generateCode } = await import('../server/utils/totp.js');
const { resetClient } = await import('../server/services/oidc.js');

/** @param {string} method @param {string} path @param {{ cookie?: string, csrf?: string, body?: unknown }} [options] */
async function call(method, path, { cookie = '', csrf = '', body } = {}) {
  const res = await fetch(`${baseUrl}/api/v1/auth${path}`, {
    method,
    redirect: 'manual',
    headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(cookie ? { Cookie: cookie } : {}), ...(csrf ? { 'X-CSRF-Token': csrf } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  /** @type {any} */
  let json = null;
  try { json = JSON.parse(text); } catch { /* a redirect has no body */ }
  return { status: res.status, body: json, cookie: cookieHeader(res.headers.get('set-cookie')), location: res.headers.get('location') };
}

const setup = await call('POST', '/setup', { body: { username: 'admin', display_name: 'Admin', password: 'admin-pass-123' } });
assert.equal(setup.status, 201, JSON.stringify(setup.body));
/** @param {string} name @param {boolean} [totp] */
function member(name, totp = false) {
  const id = Number(db.prepare(`INSERT INTO users (username, display_name, password_hash, role, oidc_sub, oidc_provider)
    VALUES (?, ?, 'x', 'member', ?, 'https://idp.example/')`).run(name, name, `sub-${name}`).lastInsertRowid);
  if (!totp) return { id, sub: `sub-${name}`, secret: '' };
  const { secret } = twoFactor.beginSetup(db, { id, username: name });
  twoFactor.confirmSetup(db, id, generateCode(secret, Date.now() - 30_000), { nowMs: Date.now() - 30_000 });
  return { id, sub: `sub-${name}`, secret };
}
const plain = member('plain');
const withCode = member('with-code', true);

/** What the session of `cookie` holds for the run. @param {string} cookie */
function storedRun(cookie) {
  const signed = decodeURIComponent(/yuvomi\.sid=([^;]+)/.exec(cookie)?.[1] ?? '');
  const sid = signed.slice(2, signed.lastIndexOf('.'));
  return {
    run: JSON.parse(db.prepare('SELECT sess FROM sessions WHERE sid = ?').get(sid).sess).oidc,
    write: (/** @type {(sess: any) => void} */ change) => {
      const sess = JSON.parse(db.prepare('SELECT sess FROM sessions WHERE sid = ?').get(sid).sess);
      change(sess);
      db.prepare('UPDATE sessions SET sess = ? WHERE sid = ?').run(JSON.stringify(sess), sid);
    },
  };
}
/** @param {string} query */
async function start(query) {
  const res = await call('GET', `/oidc/start${query}`);
  assert.equal(res.status, 302, `${query}: the browser stands on this address, it must reach the provider (${JSON.stringify(res.body)})`);
  assert.equal(new URL(res.location ?? '').origin, 'https://idp.example', query);
  assert.ok(!res.location?.includes('connect'), 'the provider learns nothing of the request');
  return res.cookie;
}
const back = (/** @type {string} */ cookie) => call('GET', '/oidc/callback?code=c&state=test-state', { cookie });
/** @template T @param {() => Promise<T>} run */
async function quiet(run) {
  const { error, warn } = console;
  console.error = () => {};
  console.warn = () => {};
  try { return await run(); } finally { console.error = error; console.warn = warn; }
}

test.beforeEach(() => { idp = { sub: plain.sub, fails: false, unreachable: false }; delete process.env.OIDC_ALLOW_SIGNUP; });

test('SSO ends at the request, without an id on the start page', async () => {
  const cookie = await start(`?connect=${CONNECT_ID}`);
  assert.equal(storedRun(cookie).run.connect, CONNECT_ID, 'next to state');
  const done = await back(cookie);
  assert.equal(done.location, `/connect?request=${CONNECT_ID}`);
  assert.equal((await call('GET', '/me', { cookie: done.cookie })).status, 200);

  const without = await start('');
  assert.equal('connect' in storedRun(without).run, false);
  assert.equal((await back(without)).location, '/');
});

test('SSO with a second factor: the code step carries the id, and the code still opens the session', async () => {
  idp.sub = withCode.sub;
  const waiting = await back(await start(`?connect=${CONNECT_ID}`));
  assert.equal(waiting.location, `/login?two_factor=1&connect=${CONNECT_ID}`);
  const done = await call('POST', '/2fa/verify', { cookie: waiting.cookie, body: { code: generateCode(withCode.secret) } });
  assert.equal(done.status, 200, JSON.stringify(done.body));

  assert.equal((await back(await start(''))).location, '/login?two_factor=1');
});

test('a manipulated id never answers with JSON: the sign-in starts without it and ends on the start page', async () => {
  const queries = [
    ...BAD_CONNECT_IDS.map(([, bad]) => `?connect=${encodeURIComponent(bad)}`),
    `?connect=${CONNECT_ID}&connect=${CONNECT_ID}`, `?connect=${CONNECT_ID}&connect=${OTHER_CONNECT_ID}`,
    `?connect[]=${CONNECT_ID}`, `?connect[a]=${CONNECT_ID}`, '?connect', '?next=/connect',
  ];
  for (const query of queries) {
    const cookie = await start(query);
    assert.equal('connect' in storedRun(cookie).run, false, `${query}: not stored`);
    assert.equal((await back(cookie)).location, '/', query);
  }
});

test('the id is checked again when it is read', async () => {
  for (const [why, bad] of BAD_CONNECT_IDS) {
    const cookie = await start(`?connect=${CONNECT_ID}`);
    storedRun(cookie).write((sess) => { sess.oidc.connect = bad; });
    assert.equal((await back(cookie)).location, '/', why);
  }
});

test('every refusal of the callback keeps the id for the next try', async () => {
  /** @type {[string, (cookie: string) => void][]} */
  const refusals = [
    ['oidc_failed', () => { idp.fails = true; }],
    ['oidc_signup_disabled', () => { idp.sub = 'nobody'; process.env.OIDC_ALLOW_SIGNUP = 'false'; }],
    ['oidc_state_mismatch', (cookie) => storedRun(cookie).write((sess) => { delete sess.oidc.redirectUri; })],
    ['oidc_state_mismatch', (cookie) => storedRun(cookie).write((sess) => { delete sess.oidc.state; })],
    ['oidc_state_mismatch', (cookie) => storedRun(cookie).write((sess) => { sess.oidc.provider = 'homeassistant'; })],
  ];
  for (const [error, arrange] of refusals) {
    for (const connect of [CONNECT_ID, null]) {
      idp = { sub: plain.sub, fails: false, unreachable: false };
      delete process.env.OIDC_ALLOW_SIGNUP;
      const cookie = await start(connect ? `?connect=${connect}` : '');
      arrange(cookie);
      const refused = await quiet(() => back(cookie));
      assert.equal(refused.location, `/login?error=${error}${connect ? `&connect=${connect}` : ''}`);
      // Used up with the run: a second way back finds neither the state nor the id.
      assert.equal((await quiet(() => back(cookie))).location, '/login?error=oidc_state_mismatch');
    }
  }
});

test('a callback that finds no usable SSO configuration keeps the id, and the run', async (t) => {
  const issuer = process.env.OIDC_ISSUER;
  t.after(() => { process.env.OIDC_ISSUER = issuer; resetClient(); });
  /** @type {[string, string, () => void][]} */
  const cases = [
    ['SSO switched off since the start', 'oidc_not_configured', () => { delete process.env.OIDC_ISSUER; }],
    ['a restart, and the discovery fails', 'oidc_failed', () => { resetClient(); idp.unreachable = true; }],
  ];
  for (const [why, error, arrange] of cases) {
    for (const connect of [CONNECT_ID, null]) {
      const cookie = await start(connect ? `?connect=${connect}` : '');
      arrange();
      assert.equal((await quiet(() => back(cookie))).location, `/login?error=${error}${connect ? `&connect=${connect}` : ''}`, why);
      // Only read, not used up: with the configuration back, the same run still completes.
      process.env.OIDC_ISSUER = issuer;
      idp.unreachable = false;
      assert.equal((await back(cookie)).location, connect ? `/connect?request=${connect}` : '/', why);
    }
  }
});

test('linking an account does not take a request along', async () => {
  const signedIn = await back(await start(''));
  const { csrfToken } = (await call('GET', '/me', { cookie: signedIn.cookie })).body;
  db.prepare('UPDATE users SET oidc_sub = NULL, oidc_provider = NULL WHERE id = ?').run(plain.id);
  const link = await call('POST', `/oidc/link/start?connect=${CONNECT_ID}`, { cookie: signedIn.cookie, csrf: csrfToken, body: {} });
  assert.equal(link.status, 200, JSON.stringify(link.body));
  assert.equal('connect' in storedRun(signedIn.cookie).run, false);
  const done = await back(signedIn.cookie);
  assert.equal(done.location, '/settings/personal/account?oidc_linked=1');
});
