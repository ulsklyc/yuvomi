/**
 * Tests: which apps the OAuth server talks to (#4175)
 * Focus: 1. Apps that identify themselves with a document: the published ones
 *           of Claude Code and ChatGPT, frozen under fixtures/oauth-clients/ on
 *           2026-12-29. ChatGPT signs with a test key instead of its own.
 *        2. Apps an administrator registered: the hash is not a secret, the
 *           refresh token stays the same, a revoked app is refused.
 *        3. Fetching such a document: nothing inside, nothing over the limit.
 *        4. What the person saw is what is stored, and an error of such an app
 *           is shown here, never sent to an address its document names (#4189).
 *        No test touches the network: names and addresses come from
 *        helpers/fake-net.js, the documents from a TLS server on this machine,
 *        and everything between is the real connection.
 * Run: npm run test:oauth-clients
 */

import { test, after, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import { execFile } from 'node:child_process';
import http from 'node:http';
import { promisify } from 'node:util';
import { join } from 'node:path';
import zlib from 'node:zlib';
import { PUBLIC, startInternet } from './helpers/oauth-internet.js';
import { tempDir } from './tmp-dir.js';
import { freshTestDbPath } from './tmp-db.js';

freshTestDbPath('oauth-clients');
process.env.SESSION_SECRET = 'oauth-clients-test-secret-32-chars!!';
process.env.LOG_LEVEL = 'error';
process.env.DB_ENCRYPTION_AUTO_KEY = 'false';

const { get } = await import('../server/db.js');
const { createOAuthServer } = await import('../server/oauth/http.ts');
const { createClient, listClients, revokeClient } = await import('../server/oauth/clients.ts');
const { createFailureMemory, fetchDocument, MAX_DOCUMENT_BYTES, MAX_REMEMBERED_FAILURES } = await import('../server/oauth/document-fetch.ts');
const { removeExpired } = await import('../server/oauth/cleanup.ts');
const { bothInside, createBrowser, duringTheAnswer, household, ORIGIN, PAGE, pkce, send, startOAuthApp } = await import('./helpers/oauth-app.js');

const db = /** @type {any} */ (get());
const people = household(db);
process.env.BASE_URL = ORIGIN;
people.setSwitch(true);
const admin = people.addUser('admin');
const anna = people.addUser();

/** @param {string} name */
const fixture = (name) => JSON.parse(readFileSync(new URL(`./fixtures/oauth-clients/${name}.json`, import.meta.url), 'utf8'));
const claudeCode = fixture('claude-code');
const chatgpt = fixture('chatgpt');
const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });

const { asked, certFile, close: closeInternet, internet, net, pages, webPort } = await startInternet();
internet.set(claudeCode.client_id, { body: claudeCode });
internet.set(chatgpt.client_id, { body: chatgpt });
internet.set(chatgpt.jwks_uri, { body: { keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'test', use: 'sig', alg: 'RS256' }] } });
const oauth = createOAuthServer({ connection: () => /** @type {any} */ (get()) });
const app = await startOAuthApp(oauth);
after(async () => { await app.close(); closeInternet(); });
afterEach(() => mock.timers.reset());
const connectionRow = () => db.prepare('SELECT * FROM oauth_connections ORDER BY id DESC LIMIT 1').get();

test('Claude Code connects with its published document, on whatever port it listens', async () => {
  const redirectUri = 'http://localhost:54873/callback';
  const browser = createBrowser();
  const { verifier, challenge } = pkce();
  const { id } = await app.open(browser, { clientId: claudeCode.client_id, redirectUri, challenge });
  const shown = await app.read(browser, id);
  assert.equal(shown.clientName, 'Claude Code');
  assert.equal(shown.clientHost, 'claude.ai');
  assert.equal(shown.redirectHost, 'localhost:54873');
  assert.equal(shown.loopback, true);
  const { redirectTo } = await app.decide(browser, { id, userId: anna, modules: { tasks: 'write' } });
  const { code } = await app.resume(browser, redirectTo);
  const answered = await app.token({
    grant_type: 'authorization_code', code: String(code), redirect_uri: redirectUri, code_verifier: verifier, client_id: claudeCode.client_id,
  });
  assert.equal(answered.status, 200, answered.text);
  // It never asked for offline_access, and its document lists the grant type.
  assert.ok(answered.json.refresh_token);
  const renewed = await app.token({ grant_type: 'refresh_token', refresh_token: answered.json.refresh_token, client_id: claudeCode.client_id });
  assert.equal(renewed.status, 200);
  assert.notEqual(renewed.json.refresh_token, answered.json.refresh_token, 'an app without a secret gets a new one');
  assert.equal(connectionRow().client_id, claudeCode.client_id);
  for (const wrong of ['http://localhost:54873/other', 'http://192.168.0.4/callback', 'https://localhost/callback']) {
    const refused = await app.open(createBrowser(), { clientId: claudeCode.client_id, redirectUri: wrong, challenge });
    assert.equal(refused.id, null, wrong);
    assert.equal(refused.answer.status, 400);
  }
});

/** @param {Record<string, unknown>} [claims] @param {crypto.KeyObject} [key] */
function assertion(claims = {}, key = privateKey) {
  const now = Math.floor(Date.now() / 1000);
  const part = (/** @type {unknown} */ value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const body = `${part({ alg: 'RS256', kid: 'test' })}.${part({
    iss: chatgpt.client_id, sub: chatgpt.client_id, aud: `${ORIGIN}/oauth/token`, jti: crypto.randomUUID(), iat: now, exp: now + 60, ...claims,
  })}`;
  return {
    client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer',
    client_assertion: `${body}.${crypto.sign('sha256', Buffer.from(body), key).toString('base64url')}`,
  };
}

test('ChatGPT connects with its published document and a signed assertion', async () => {
  const redirectUri = chatgpt.redirect_uris[0];
  const { form } = await app.code({ clientId: chatgpt.client_id, redirectUri, userId: anna });
  const stranger = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
  assert.equal((await app.token(form)).status, 401, 'without an assertion');
  assert.equal((await app.token({ ...form, ...assertion({}, stranger) })).status, 401, 'another key');
  assert.equal((await app.token({ ...form, ...assertion({ aud: 'https://evil.example/oauth/token' }) })).status, 401, 'another server');
  const signed = assertion();
  const answered = await app.token({ ...form, ...signed });
  assert.equal(answered.status, 200, answered.text);
  const refresh = { grant_type: 'refresh_token', refresh_token: answered.json.refresh_token, client_id: chatgpt.client_id };
  assert.equal((await app.token({ ...refresh, ...signed })).status, 401, 'an assertion counts once');
  const renewed = await app.token({ ...refresh, ...assertion({ aud: ORIGIN }) });
  assert.equal(renewed.status, 200, renewed.text);
  assert.equal(renewed.json.refresh_token, answered.json.refresh_token, 'an app that proves who it is keeps it');
});

/** An app of a stranger that signs with the test key. @param {string} clientId @param {Record<string, unknown>} [change] */
function signingApp(clientId, change = {}) {
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'test', use: 'sig', alg: 'RS256' };
  const { jwks_uri: _keys, ...document } = chatgpt;
  internet.set(clientId, { body: { ...document, client_id: clientId, jwks: { keys: [jwk] }, ...change } });
  return (/** @type {Record<string, unknown>} */ claims = {}) => app.token({
    grant_type: 'authorization_code', code: 'no-such-code', redirect_uri: chatgpt.redirect_uris[0], code_verifier: 'v'.repeat(43), client_id: clientId,
    ...assertion({ iss: clientId, sub: clientId, ...claims }),
  });
}
const replayRows = () => db.prepare("SELECT payload, expires_at FROM oauth_records WHERE kind = 'ReplayDetection'").all();

test('a signed assertion from anybody leaves a small row that is gone soon', async () => {
  db.prepare("DELETE FROM oauth_records WHERE kind = 'ReplayDetection'").run();
  const clientId = `https://rows.example.net/${'long'.repeat(500)}.json`;
  const ask = signingApp(clientId);
  const now = Math.floor(Date.now() / 1000);
  for (const exp of [32_503_680_000, 1e300, now + 11 * 60]) {
    const answer = await ask({ exp });
    assert.equal(answer.status, 401, `exp ${exp}: ${answer.text}`);
  }
  assert.equal(replayRows().length, 0, 'one that reaches far ahead leaves nothing');

  // Ten minutes ahead is still accepted: the client counts as known, the code does not.
  assert.equal((await ask({ exp: now + 600 })).json.error, 'invalid_grant');
  const [row, ...others] = replayRows();
  assert.equal(others.length, 0);
  assert.deepEqual(Object.keys(JSON.parse(row.payload)).sort(), ['exp', 'iat', 'kind'], 'nothing the sender chose');
  mock.timers.enable({ apis: ['Date'], now: Date.now() + 12 * 60_000 });
  removeExpired(db);
  assert.equal(replayRows().length, 0);
});

test('an assertion counts as long as its row, whatever lifetime is asked for', async () => {
  const provider = /** @type {any} */ (await oauth.currentProvider());
  await provider.ReplayDetection.unique('https://far.example.net/c.json', 'far', 32_503_680_000);
  const longest = Math.max(...replayRows().map((/** @type {any} */ row) => row.expires_at)) - Math.floor(Date.now() / 1000);
  assert.ok(longest <= 15 * 60, `the longest row lives ${longest} s`);
  // The longest accepted one, at the last second the clock tolerance leaves it.
  const clientId = 'https://last-second.example.net/c.json';
  const ask = signingApp(clientId);
  const start = Date.now();
  mock.timers.enable({ apis: ['Date'], now: start });
  const claims = { jti: 'one', exp: Math.floor(start / 1000) + 600 };
  assert.equal((await ask(claims)).json.error, 'invalid_grant');
  mock.timers.setTime(start + 613_000);
  removeExpired(db);
  assert.equal((await ask(claims)).status, 401, 'still known');
  mock.timers.setTime(start + 617_000);
  removeExpired(db);
  assert.equal((await ask(claims)).status, 401, 'expired by itself');
});

test('one assertion in two requests at the same moment counts once', async () => {
  const ask = signingApp('https://twice.example.net/c.json');
  const provider = /** @type {any} */ (await oauth.currentProvider());
  const claims = { jti: 'at-once' };
  const answers = await bothInside(provider.ReplayDetection, 'save', () => Promise.all([ask(claims), ask(claims)]));
  assert.deepEqual(answers.map((/** @type {any} */ a) => a.json.error).sort(), ['invalid_client', 'invalid_grant']);
  assert.equal(answers.find((/** @type {any} */ a) => a.json.error === 'invalid_client').status, 401);
});

test('nothing is fetched from sector_identifier_uri', async () => {
  const clientId = 'https://sector.example.net/c.json';
  internet.set(clientId, { body: { ...claudeCode, client_id: clientId, sector_identifier_uri: 'https://victim.example/list.json' } });
  internet.name('https://victim.example/');
  const before = asked.length;
  const { id } = await app.open(createBrowser(), { clientId, redirectUri: 'http://localhost/callback', challenge: pkce().challenge });
  assert.deepEqual(asked.slice(before), [clientId]);
  assert.ok(id, 'the app itself is fine');
});

test('a document that failed is not asked for again for half a minute, and the answer tells nothing', async () => {
  const start = Date.now();
  mock.timers.enable({ apis: ['Date'], now: start });
  const answers = new Set();
  /** @type {[string, { status?: number, body: unknown } | null][]} */
  const broken = [
    ['gone', null], ['forbidden', { status: 403, body: 'no' }], ['page', { body: '<html>' }], ['list', { body: [] }],
    ['other', { body: { ...claudeCode, client_id: 'https://other.example/c.json' } }],
    ['schema', { body: { ...claudeCode, client_id: 'https://schema.example.net/c.json', response_types: ['a very odd one'] } }],
    ['scheme', { body: { ...claudeCode, client_id: 'https://scheme.example.net/c.json', redirect_uris: ['odd://callback'] } }],
  ];
  for (const [name, page] of broken) {
    const clientId = `https://${name}.example.net/c.json`;
    internet.name(clientId);
    if (page) internet.set(clientId, page);
    const open = async () => {
      const { answer } = await app.open(createBrowser(), { clientId, redirectUri: 'http://localhost/callback', challenge: pkce().challenge });
      assert.equal(answer.status, 400, name);
      const { error, error_description: description } = answer.json;
      answers.add(`${error}: ${description}`);
    };
    const count = () => asked.filter((url) => url === clientId).length;
    await open();
    assert.equal(count(), 1, `${name}: once for one request`);
    await open();
    assert.equal((await app.token({ grant_type: 'refresh_token', refresh_token: 'x', client_id: clientId })).status, 400);
    assert.equal(count(), 1, `${name}: not again for the next ones`);
    mock.timers.setTime(Date.now() + 31_000);
    await open();
    assert.equal(count(), 2, `${name}: again after half a minute`);
  }
  assert.equal(answers.size, 1, [...answers].join('\n'));
  // Another spelling of a good address fails alone and does not shut the good one out.
  const { id: wrong } = await app.open(createBrowser(), { clientId: 'https://CLAUDE.ai/oauth/claude-code-client-metadata', redirectUri: 'http://localhost/callback', challenge: pkce().challenge });
  assert.equal(wrong, null);
  assert.ok((await app.open(createBrowser(), { clientId: claudeCode.client_id, redirectUri: 'http://localhost/callback', challenge: pkce().challenge })).id);
});

test('the memory of failed addresses is bounded', () => {
  const failures = createFailureMemory();
  for (let i = 0; i <= MAX_REMEMBERED_FAILURES; i += 1) failures.add(`https://${i}.example.net/`);
  assert.equal(failures.has('https://0.example.net/'), false, 'the oldest went');
  assert.equal(failures.has('https://1.example.net/'), true);
});

test('a document that names another address, a secret or a foreign scheme is refused', async () => {
  const id = 'https://app.example.net/client.json';
  const good = { ...claudeCode, client_id: id };
  let n = 0;
  for (const change of [
    { client_id: 'https://other.example/client.json' }, { client_secret: 'x' }, { token_endpoint_auth_method: 'client_secret_post' },
    { redirect_uris: ['myapp://callback'] }, { redirect_uris: ['http://192.168.0.4/callback'] },
  ]) {
    n += 1;
    const address = `${id}?${n}`;
    const document = { ...good, client_id: address, ...change };
    internet.set(address, { body: document });
    const { answer, id: opened } = await app.open(createBrowser(), { clientId: address, redirectUri: document.redirect_uris[0], challenge: pkce().challenge });
    assert.equal(opened, null, JSON.stringify(change));
    assert.equal(answer.status, 400);
    assert.equal(answer.headers.location, undefined);
  }
});

test('a name with invisible or direction characters is shown without them', async () => {
  const address = 'https://names.example.net/client.json';
  internet.set(address, { body: { ...claudeCode, client_id: address, client_name: ' \u202EYuvomi\u200B\n ' } });
  const browser = createBrowser();
  const { id } = await app.open(browser, { clientId: address, redirectUri: 'http://localhost/callback', challenge: pkce().challenge });
  assert.equal((await app.read(browser, id)).clientName, 'Yuvomi');
});

/** The same server again, so that these many requests have a limit of their own. */
const second = await startOAuthApp(createOAuthServer({ connection: () => /** @type {any} */ (get()) }));
after(() => second.close());

/** An app with a document of its own, answering for 30 seconds from the library's memory. @param {string} name @param {Record<string, unknown>} [change] */
function documentApp(name, change = {}) {
  const clientId = `https://${name}.example.net/c.json`;
  const redirectUri = 'https://back.example.net/callback';
  internet.set(clientId, { body: { ...claudeCode, client_id: clientId, application_type: 'web', redirect_uris: [redirectUri], ...change } });
  return { clientId, redirectUri };
}
/** Later than the library remembers a document, and what lies at its address then. @param {string} clientId @param {import('./helpers/oauth-internet.js').Page | null} page */
function later(clientId, page) {
  if (page) internet.set(clientId, page); else pages.delete(clientId);
  mock.timers.enable({ apis: ['Date'], now: Date.now() + 5 * 60_000 });
}

test('fields without a meaning here do not lead to a refusal, whatever stands in them', async () => {
  let n = 0;
  for (const change of [
    { scope: 'tasks:read tasks:write calendar:read' }, { scope: 'openid profile something:else' }, { scope: 7 },
    { id_token_signed_response_alg: 'RS256' }, { subject_type: 'pairwise' }, { default_acr_values: ['x'] }, { default_max_age: 'soon' }, { require_auth_time: true },
    { logo_uri: 'http://plain.example/logo.png' }, { tos_uri: 7 }, { policy_uri: '' }, { client_uri: 'about:blank' }, { contacts: ['nobody'] },
    { response_modes: ['form_post'] }, { post_logout_redirect_uris: ['x'] }, { initiate_login_uri: 'http://x.example/' },
    { dpop_bound_access_tokens: true }, { require_pushed_authorization_requests: true }, { authorization_details_types: ['x'] },
  ]) {
    n += 1;
    const one = documentApp(`field-${n}`, change);
    const { form } = await second.code({ ...one, userId: anna, extra: { scope: 'tasks:write' } });
    const answered = await second.token(form);
    assert.equal(answered.status, 200, `${JSON.stringify(change)}: ${answered.text}`);
    assert.equal(answered.json.scope, 'tasks:read tasks:write');
  }
});

test('the name the person saw stands with the connection, whatever the document says later', async () => {
  const one = documentApp('renamed', { client_name: 'First name' });
  const browser = createBrowser();
  const { id } = await second.open(browser, { ...one, challenge: pkce().challenge });
  assert.equal((await second.read(browser, id)).clientName, 'First name');
  later(one.clientId, { body: { ...claudeCode, client_id: one.clientId, redirect_uris: [one.redirectUri], application_type: 'web', client_name: 'Second name' } });
  assert.equal((await second.read(browser, id)).clientName, 'First name');
  assert.equal((await second.decide(browser, { id, userId: anna, modules: { tasks: 'read' } })).status, 'approved');
  assert.equal(connectionRow().client_name, 'First name');
});

test('without its document an app can still be refused, and agreeing says that it cannot be reached', async () => {
  const one = documentApp('unreachable');
  const browser = createBrowser();
  const { id } = await second.open(browser, { ...one, challenge: pkce().challenge });
  later(one.clientId, null);
  const count = () => db.prepare('SELECT COUNT(*) AS n FROM oauth_connections').get().n;
  const before = count();
  assert.equal((await second.read(browser, id))?.clientName, 'Claude Code', 'what is asked can still be read');
  assert.deepEqual(await second.decide(browser, { id, userId: anna, modules: { tasks: 'read' } }), { status: 'app_unreachable' });
  assert.equal(count(), before);
  assert.ok(await second.read(browser, id), 'the request stays open');
  const refused = await second.decide(browser, { id, userId: anna, modules: null });
  assert.deepEqual(refused, { status: 'refused', redirectTo: `/oauth/authorize/${id}` });
  const { answer } = await second.resume(browser, refused.redirectTo, PAGE);
  assert.equal(answer.headers.location, '/connect?request=error-refused-here');
});

test('an agreed app whose document fails on the way back: our own page, and no connection is left', async () => {
  const one = documentApp('fails-late');
  const browser = createBrowser();
  const { id } = await second.open(browser, { ...one, challenge: pkce().challenge });
  const decided = await second.decide(browser, { id, userId: anna, modules: { tasks: 'read' } });
  assert.equal(decided.status, 'approved');
  later(one.clientId, null);
  const { answer } = await second.resume(browser, decided.redirectTo, PAGE);
  assert.equal(answer.status, 303, answer.text);
  assert.equal(answer.headers.location, '/connect?request=error-app-unreachable');
  const row = connectionRow();
  assert.equal(row.client_id, one.clientId);
  assert.ok(row.revoked_at, 'the app never got a code');
  assert.equal((await second.resume(browser, decided.redirectTo, PAGE)).answer.headers.location, '/connect?request=error-request-gone');
});

test('no error leads to the address of an app that only describes itself', async () => {
  const one = documentApp('stranger');
  const opened = async (/** @type {Record<string, string>} */ extra, headers = /** @type {Record<string, string>} */ (PAGE), challenge = pkce().challenge) => (
    await second.open(createBrowser(), { ...one, challenge, extra, headers })).answer;
  /** @type {[string, Record<string, string>][]} */
  const faults = [
    ['prompt=none', { prompt: 'none' }], ['another resource', { resource: 'https://other.example/mcp' }],
    ['plain PKCE', { code_challenge_method: 'plain' }], ['another answer', { response_type: 'token' }],
    ['a request object', { request: 'x.y.z' }], ['a request address', { request_uri: 'https://x.example/r' }], ['a registration', { registration: '{}' }],
    ['a short challenge', { code_challenge: 'x' }],
  ];
  for (const [name, extra] of faults) {
    const answer = await opened(extra);
    assert.equal(answer.status, 303, name);
    assert.equal(answer.headers.location, '/connect?request=error-bad-request', name);
    const plain = await opened(extra, {});
    assert.equal(plain.status, 400, name);
    assert.equal(plain.headers.location, undefined, name);
    assert.ok(plain.json.error, name);
  }
  const bare = new URLSearchParams({ response_type: 'code', client_id: one.clientId, redirect_uri: one.redirectUri, state: 'st' });
  assert.equal((await send(second.port, 'GET', `/oauth/authorize?${bare}`, { headers: PAGE })).headers.location, '/connect?request=error-bad-request', 'no PKCE');
  // An address the document does not name, an app without a usable document, and one that is too long.
  assert.equal((await opened({ redirect_uri: 'https://evil.example/' })).headers.location, '/connect?request=error-bad-request');
  assert.equal((await opened({ state: 'x'.repeat(5000) })).headers.location, '/connect?request=error-bad-request');
  internet.name('https://nobody.example.net/');
  assert.equal((await opened({ client_id: 'https://nobody.example.net/c.json' })).headers.location, '/connect?request=error-app-unreachable');
  assert.equal((await opened({ client_id: 'yuvomi-unknown' })).headers.location, '/connect?request=error-unknown-app');
  assert.equal((await send(second.port, 'GET', `/oauth/authorize/${'a'.repeat(43)}`, { headers: PAGE })).headers.location, '/connect?request=error-request-gone');
});

test('an account that lost the permission after agreeing sees it here, and only a pressed refusal goes back', async () => {
  const one = documentApp('late-loss');
  const ben = people.addUser();
  const browser = createBrowser();
  const { id } = await second.open(browser, { ...one, challenge: pkce().challenge });
  const decided = await second.decide(browser, { id, userId: ben, modules: { tasks: 'read' } });
  people.allow(ben, 'none');
  const { answer } = await second.resume(browser, decided.redirectTo, PAGE);
  assert.equal(answer.headers.location, '/connect?request=error-not-allowed');
  assert.ok(connectionRow().revoked_at);

  const again = await second.open(browser, { ...one, challenge: pkce().challenge });
  const refused = await second.decide(browser, { id: again.id, userId: ben, modules: null });
  const { back, error } = await second.resume(browser, refused.redirectTo, PAGE);
  assert.equal(`${back?.origin}${back?.pathname}`, one.redirectUri);
  assert.equal(error, 'access_denied');
  assert.equal(back?.searchParams.get('state'), 'st');
});

test('an app revoked while the answer is stored gets no connection', async () => {
  const created = /** @type {any} */ (createClient(db, { name: 'Soon gone', redirectUris: ['https://gemini.example.net/callback'], authMethod: 'none', createdBy: admin }));
  const browser = createBrowser();
  const { id } = await app.open(browser, { clientId: created.clientId, redirectUri: 'https://gemini.example.net/callback', challenge: pkce().challenge });
  const decided = await duringTheAnswer(await oauth.currentProvider(), () => { revokeClient(db, created.id); }, () => app.decide(browser, { id, userId: anna, modules: { tasks: 'read' } }));
  assert.deepEqual(decided, { status: 'not_found' });
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM oauth_connections WHERE client_id = ?').get(created.clientId).n, 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM oauth_records WHERE kind = 'Grant' AND connection_id IS NULL").get().n, 0);
});

const REDIRECT = 'https://gemini.example.net/callback';
for (const authMethod of /** @type {const} */ (['client_secret_basic', 'client_secret_post'])) {
  test(`a registered app with ${authMethod}: only the secret opens, and the refresh token stays`, async () => {
    const created = /** @type {any} */ (createClient(db, { name: 'Gemini', redirectUris: [REDIRECT], authMethod, createdBy: admin }));
    assert.equal(created.status, 'created');
    const stored = db.prepare('SELECT secret_hash FROM oauth_clients WHERE id = ?').get(created.id).secret_hash;
    assert.equal(stored, crypto.createHash('sha256').update(created.clientSecret).digest('hex'));
    const as = (/** @type {string} */ secret) => (/** @type {Record<string, string>} */ form) => (authMethod === 'client_secret_post'
      ? app.token({ ...form, client_secret: secret })
      : app.token(form, { Authorization: `Basic ${Buffer.from(`${created.clientId}:${secret}`).toString('base64')}` }));
    const { form: { client_id: _id, ...bare } } = await app.code({ clientId: created.clientId, redirectUri: REDIRECT, userId: anna });
    /** @type {Record<string, string>} */
    const form = authMethod === 'client_secret_post' ? { ...bare, client_id: created.clientId } : bare;
    assert.equal((await as(stored)(form)).status, 401, 'the hash is not the secret');
    assert.equal((await as('wrong')(form)).status, 401);
    const answered = await as(created.clientSecret)(form);
    assert.equal(answered.status, 200, answered.text);
    /** @type {Record<string, string>} */
    const refresh = {
      grant_type: 'refresh_token', refresh_token: answered.json.refresh_token,
      ...(authMethod === 'client_secret_post' ? { client_id: created.clientId } : {}),
    };
    for (let i = 0; i < 2; i += 1) {
      const renewed = await as(created.clientSecret)(refresh);
      assert.equal(renewed.status, 200);
      assert.equal(renewed.json.refresh_token, answered.json.refresh_token);
    }
    assert.equal((await as(stored)(refresh)).status, 401);

    // Revoked: no start, no exchange, no refresh, and its connections end.
    const waiting = createBrowser();
    const opened = await app.open(waiting, { clientId: created.clientId, redirectUri: REDIRECT, challenge: pkce().challenge });
    const { form: late } = await app.code({ clientId: created.clientId, redirectUri: REDIRECT, userId: anna });
    assert.equal(revokeClient(db, created.id), true);
    assert.equal(revokeClient(db, created.id), false);
    assert.equal((await as(created.clientSecret)(refresh)).status, 401);
    assert.equal((await as(created.clientSecret)(late)).status, 401);
    assert.equal((await app.open(createBrowser(), { clientId: created.clientId, redirectUri: REDIRECT, challenge: pkce().challenge })).id, null);
    assert.equal(await app.read(waiting, opened.id), null);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM oauth_connections WHERE client_id = ? AND revoked_at IS NULL').get(created.clientId).n, 0);
  });
}

test('registering: exact addresses over https or to this computer, listed without the hash', async () => {
  const input = { name: 'App', redirectUris: [REDIRECT], authMethod: /** @type {const} */ ('none'), createdBy: admin };
  for (const uri of ['http://app.example.net/cb', 'myapp://cb', `${REDIRECT}#x`, 'https://a:b@app.example.net/cb', 'javascript:alert(1)', 'http://192.168.0.2/cb', '', null]) {
    assert.deepEqual(createClient(db, { ...input, redirectUris: [/** @type {any} */ (uri)] }), { status: 'invalid', reason: 'redirect_uris' }, String(uri));
  }
  assert.deepEqual(createClient(db, { ...input, redirectUris: [] }), { status: 'invalid', reason: 'redirect_uris' });
  assert.deepEqual(createClient(db, { ...input, name: '  ' }), { status: 'invalid', reason: 'name' });
  assert.deepEqual(createClient(db, { ...input, authMethod: /** @type {any} */ ('private_key_jwt') }), { status: 'invalid', reason: 'auth_method' });
  const local = 'http://127.0.0.1:8080/cb';
  const created = /** @type {any} */ (createClient(db, { ...input, redirectUris: [local] }));
  assert.equal(created.clientSecret, null);
  const [first] = listClients(db);
  assert.equal(first.clientId, created.clientId);
  assert.deepEqual(first.redirectUris, [local]);
  assert.ok(listClients(db).some((client) => client.revokedAt));
  assert.ok(!/hash|secret_/i.test(JSON.stringify(Object.keys(first))));
  assert.ok((await app.open(createBrowser(), { clientId: created.clientId, redirectUri: local, challenge: pkce().challenge })).id);
  assert.equal((await app.open(createBrowser(), { clientId: created.clientId, redirectUri: 'http://127.0.0.1:9090/cb', challenge: pkce().challenge })).id, null, 'exact, the port too');
});

test('an address inside, an IP address or anything but https is not asked at all', async () => {
  const [connections, lookups] = [net.connections.length, net.lookups.length];
  for (const url of [
    'http://app.example.net/client.json', 'https://localhost/c.json', 'https://localhost./c.json', 'https://nas.local/c.json', 'https://x.internal/c.json',
    'https://127.0.0.1/c.json', 'https://2130706433/c.json', 'https://0x7f.1/c.json', 'https://169.254.169.254/latest/meta-data', 'https://192.168.1.1/c.json',
    'https://[::1]/c.json', 'https://[::ffff:127.0.0.1]/c.json', 'https://[::ffff:7f00:1]/c.json', 'https://[fe80::1]/c.json',
    'https://8.8.8.8/c.json', 'https://[2606:4700::1111]/c.json', 'https://a:b@app.example.net/c.json', 'file:///etc/passwd',
  ]) await assert.rejects(fetchDocument(url), Error, url);
  const { id, answer } = await app.open(createBrowser(), { clientId: 'https://169.254.169.254/client.json', redirectUri: 'http://localhost/callback', challenge: pkce().challenge });
  assert.equal(id, null);
  assert.equal(answer.status, 400);
  assert.deepEqual([net.connections.length, net.lookups.length], [connections, lookups], 'not even looked up');
});

test('a public name that resolves to an inside address is not connected to, and nobody is told', async () => {
  /** @type {string[]} */
  const said = [];
  for (const name of /** @type {const} */ (['log', 'info', 'warn', 'error', 'debug'])) mock.method(console, name, (/** @type {unknown[]} */ ...parts) => { said.push(parts.map((part) => (part instanceof Error ? part.stack : String(part))).join(' ')); });
  const before = net.connections.length;
  let n = 0;
  for (const addresses of [
    ['127.0.0.1'], ['169.254.169.254'], ['192.168.1.1'], ['::1'], ['::ffff:127.0.0.1'], ['::ffff:a9fe:a9fe'], ['fd00::1'],
    [PUBLIC, '192.168.1.1'], ['192.168.1.1', PUBLIC],
  ]) {
    n += 1;
    const clientId = `https://inside-${n}.example.net/c.json`;
    internet.set(clientId, { body: { ...claudeCode, client_id: clientId } });
    internet.name(clientId, addresses);
    await assert.rejects(fetchDocument(clientId), Error, addresses.join());
    const { id, answer } = await app.open(createBrowser(), { clientId, redirectUri: 'http://localhost/callback', challenge: pkce().challenge });
    assert.equal(id, null);
    assert.deepEqual(answer.json, { error: 'invalid_client', error_description: 'the description of the app could not be used' });
  }
  assert.equal(net.connections.length, before);
  mock.restoreAll();
  assert.doesNotMatch(said.join('\n'), /fetch failed|not an allowed|example\.net|\d+\.\d+\.\d+\.\d+/);
});

test('a redirect, an oversized document and oversized keys all fail', async () => {
  const oversized = 'x'.repeat(MAX_DOCUMENT_BYTES + 1);
  const open = async (/** @type {string} */ clientId) => app.open(createBrowser(), { clientId, redirectUri: 'http://localhost/callback', challenge: pkce().challenge });
  const target = 'https://target.example.net/c.json';
  internet.set(target, { body: claudeCode });
  /** @type {Record<string, import('./helpers/oauth-internet.js').Page>} */
  const bad = {
    'https://big.example.net/c.json': { body: { ...claudeCode, client_id: 'https://big.example.net/c.json', client_name: oversized } },
    'https://missing.example.net/c.json': { status: 404, body: { ...claudeCode, client_id: 'https://missing.example.net/c.json' } },
    ...Object.fromEntries([301, 302, 303, 307, 308].map((status) => [`https://moved-${status}.example.net/c.json`, { status, headers: { location: target }, body: '' }])),
  };
  for (const [id, page] of Object.entries(bad)) {
    internet.set(id, page);
    if (page.status !== 404) await assert.rejects(fetchDocument(id), page.status ? /redirect/ : /too large/, id);
    const { id: opened, answer } = await open(id);
    assert.equal(opened, null, id);
    assert.equal(answer.status, 400);
    assert.equal(answer.json.error, 'invalid_client');
  }
  assert.ok(!asked.includes(target));

  const clientId = 'https://keys.example.net/client.json';
  const jwksUri = 'https://keys.example.net/jwks.json';
  internet.set(clientId, { body: { ...chatgpt, client_id: clientId, jwks_uri: jwksUri } });
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'test', use: 'sig', alg: 'RS256' };
  internet.set(jwksUri, { body: { keys: [jwk], padding: oversized } });
  const { form } = await app.code({ clientId, redirectUri: chatgpt.redirect_uris[0], userId: anna });
  const own = { iss: clientId, sub: clientId };
  const refused = await app.token({ ...form, ...assertion(own) });
  assert.notEqual(refused.status, 200);
  assert.ok(refused.status < 500, String(refused.status));
  internet.set(jwksUri, { body: { keys: [jwk] } });
  mock.timers.enable({ apis: ['Date'], now: Date.now() + 31_000 }); // failed keys are remembered as well
  assert.equal((await app.token({ ...form, ...assertion(own) })).status, 200, 'the same keys without the padding work');
});

test('the size counts what was read after unpacking, and reading stops there', async () => {
  const packed = zlib.gzipSync(Buffer.alloc(20 * 1024 * 1024));
  assert.ok(packed.length < MAX_DOCUMENT_BYTES);
  internet.set('https://packed.example.net/c.json', { headers: { 'content-encoding': 'gzip' }, body: packed });
  await assert.rejects(fetchDocument('https://packed.example.net/c.json'), /too large/);
  internet.set('https://small.example.net/c.json', { headers: { 'content-encoding': 'gzip' }, body: zlib.gzipSync('{"a":1}') });
  assert.equal(await (await fetchDocument('https://small.example.net/c.json')).text(), '{"a":1}');

  /** @type {(value?: unknown) => void} */
  let closed = () => {};
  const ended = new Promise((resolve) => { closed = resolve; });
  internet.set('https://endless.example.net/c.json', { answer: (res) => {
    const more = () => { while (!res.destroyed && res.write(Buffer.alloc(16 * 1024))); };
    res.on('drain', more);
    res.on('close', closed);
    more();
  } });
  await assert.rejects(fetchDocument('https://endless.example.net/c.json'), /too large/);
  await ended;
});

test('an address has five seconds for everything, also when it keeps sending', async () => {
  const real = AbortSignal.timeout;
  /** @type {number[]} */
  const limits = [];
  mock.method(AbortSignal, 'timeout', (/** @type {number} */ ms) => { limits.push(ms); return real(150); });
  internet.set('https://silent.example.net/c.json', { answer: () => {} });
  internet.set('https://drip.example.net/c.json', { answer: (res) => {
    const timer = setInterval(() => res.write(' '), 20);
    res.on('close', () => clearInterval(timer));
  } });
  for (const url of ['https://silent.example.net/c.json', 'https://drip.example.net/c.json']) {
    await assert.rejects(fetchDocument(url), { name: 'TimeoutError' }, url);
  }
  mock.restoreAll();
  assert.deepEqual(limits, [5_000, 5_000]);
});

test('only the status, the body and how long it lasts reach the library', async () => {
  const url = 'https://headers.example.net/c.json';
  internet.set(url, { headers: { 'cache-control': 'max-age=60', expires: 'x', 'set-cookie': 'a=b', 'x-other': '1' }, body: { a: 1 } });
  const answer = await fetchDocument(url);
  assert.deepEqual([...answer.headers], [['cache-control', 'max-age=60'], ['expires', 'x']]);
  assert.deepEqual([answer.status, await answer.json()], [200, { a: 1 }]);
});

/**
 * A process with a proxy in its environment. `hosts` are the names it can
 * resolve; each leads to the pretended web. `run` returns what is reported.
 * @param {Record<string, string[]>} hosts @param {string} run
 * @returns {Promise<{ result: any, connections: string[], throughProxy: string[] }>}
 */
async function behindProxy(hosts, run) {
  /** @type {string[]} */
  const throughProxy = [];
  const proxy = http.createServer((req, res) => { throughProxy.push(String(req.url)); res.writeHead(502); res.end(); });
  proxy.on('connect', (req, socket) => { throughProxy.push(String(req.url)); socket.end('HTTP/1.1 502 Bad Gateway\r\n\r\n'); });
  await new Promise((resolve) => { proxy.listen(0, '127.0.0.1', () => resolve(undefined)); });
  const address = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (proxy.address()).port}`;
  const module = (/** @type {string} */ path) => JSON.stringify(new URL(path, import.meta.url).href);
  const script = `
    const { installFakeNet } = await import(${module('./helpers/fake-net.js')});
    const net = installFakeNet();
    for (const [name, addresses] of Object.entries(${JSON.stringify(hosts)})) net.host(name, addresses, { 443: ${webPort} });
    const result = await (async () => { ${run} })();
    process.stdout.write('\\nRESULT ' + JSON.stringify({ result, connections: net.connections }) + '\\n', () => process.exit(0));
  `;
  try {
    const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '-e', script], {
      timeout: 30_000,
      env: {
        ...process.env, DB_PATH: join(tempDir('oauth-proxy'), 'child.db'), NODE_EXTRA_CA_CERTS: certFile,
        NODE_USE_ENV_PROXY: '1', HTTP_PROXY: address, HTTPS_PROXY: address, NO_PROXY: '',
        // Meant for servers an administrator enters. It must not reach the OAuth server.
        DMS_ALLOW_PRIVATE_NETWORK: 'true',
      },
    });
    const line = stdout.split('\n').find((text) => text.startsWith('RESULT ')) ?? '';
    return { ...JSON.parse(line.slice('RESULT '.length)), throughProxy };
  } finally {
    proxy.closeAllConnections();
    proxy.close();
  }
}
/** The OAuth server itself looks an app up. @param {string} clientId */
const lookUp = (clientId) => `
  const { get } = await import(${JSON.stringify(new URL('../server/db.js', import.meta.url).href)});
  const { createOAuthServer } = await import(${JSON.stringify(new URL('../server/oauth/http.ts', import.meta.url).href)});
  const { Client } = await createOAuthServer({ connection: () => get() }).currentProvider();
  return Client.find(${JSON.stringify(clientId)}).then((client) => client.clientName, (error) => [error.message, error.error_description]);
`;
const REFUSED = ['invalid_client', 'the description of the app could not be used'];

test('with a proxy in the environment the document of an app is fetched directly', async () => {
  const clientId = 'https://direct.example.net/c.json';
  internet.set(clientId, { body: { ...claudeCode, client_id: clientId } });
  const { result, connections, throughProxy } = await behindProxy({ 'direct.example.net': [PUBLIC] }, lookUp(clientId));
  assert.deepEqual(throughProxy, []);
  assert.equal(result, 'Claude Code');
  assert.deepEqual(connections, [`${PUBLIC}:443`]);
});

test('with a proxy in the environment a name with an address inside is refused when connecting', async () => {
  const clientId = 'https://home.example.net/c.json';
  internet.set(clientId, { body: { ...claudeCode, client_id: clientId } });
  const before = asked.length;
  const { result, connections, throughProxy } = await behindProxy({ 'home.example.net': ['192.168.1.1'] }, lookUp(clientId));
  assert.deepEqual([result, connections, throughProxy], [REFUSED, [], []]);
  assert.equal(asked.length, before);
});

test('with a proxy in the environment a name that does not resolve fails', async () => {
  const { result, connections, throughProxy } = await behindProxy({}, lookUp('https://nowhere.example.net/c.json'));
  assert.deepEqual([throughProxy, result, connections], [[], REFUSED, []]);
});

test('without direct the proxy of the environment is used', async () => {
  const { throughProxy, connections } = await behindProxy({ 'direct.example.net': [PUBLIC] }, `
    const { createRemoteFetch } = await import(${JSON.stringify(new URL('../server/utils/remote-fetch.js', import.meta.url).href)});
    await createRemoteFetch('https://direct.example.net/')('https://direct.example.net/').catch(() => {});
  `);
  assert.deepEqual([throughProxy, connections], [['direct.example.net:443'], []]);
});
