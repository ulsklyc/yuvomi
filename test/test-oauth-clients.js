/**
 * Tests: which apps the OAuth server talks to (#4175)
 * Focus: 1. Apps that identify themselves with a document: the published ones
 *           of Claude Code and ChatGPT, frozen under fixtures/oauth-clients/ on
 *           2026-12-29. ChatGPT signs with a test key instead of its own.
 *        2. Apps an administrator registered: the hash is not a secret, the
 *           refresh token stays the same, a revoked app is refused.
 *        3. Fetching such a document: nothing inside, nothing over the limit.
 *        No test touches the network.
 * Run: npm run test:oauth-clients
 */

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import { freshTestDbPath } from './tmp-db.js';

freshTestDbPath('oauth-clients');
process.env.SESSION_SECRET = 'oauth-clients-test-secret-32-chars!!';
process.env.LOG_LEVEL = 'error';
process.env.DB_ENCRYPTION_AUTO_KEY = 'false';

const { get } = await import('../server/db.js');
const { createOAuthServer } = await import('../server/oauth/http.ts');
const { createClient, listClients, revokeClient } = await import('../server/oauth/clients.ts');
const { createDocumentFetch, MAX_DOCUMENT_BYTES } = await import('../server/oauth/document-fetch.ts');
const { createGuardedLookup } = await import('../server/utils/ssrf.js');
const { createBrowser, household, ORIGIN, pkce, startOAuthApp } = await import('./helpers/oauth-app.js');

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

/** What the pretended internet answers, by address. @type {Map<string, { status?: number, headers?: Record<string, string>, body: unknown }>} */
const internet = new Map([
  [claudeCode.client_id, { body: claudeCode }],
  [chatgpt.client_id, { body: chatgpt }],
  [chatgpt.jwks_uri, { body: { keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'test', use: 'sig', alg: 'RS256' }] } }],
]);
/** @type {string[]} */
const asked = [];
const request = async (/** @type {string} */ url, /** @type {any} */ options) => {
  asked.push(url);
  assert.equal(options.redirect, 'manual');
  assert.equal(typeof options.lookup, 'function');
  assert.ok(options.agents.https && options.signal);
  const page = internet.get(url);
  if (!page) throw new Error('no such page');
  const text = typeof page.body === 'string' ? page.body : JSON.stringify(page.body);
  return {
    status: page.status ?? 200,
    headers: { get: (/** @type {string} */ name) => page.headers?.[name] ?? null },
    body: Readable.from([Buffer.from(text)]),
  };
};
const oauth = createOAuthServer({ connection: () => /** @type {any} */ (get()), fetchDocument: createDocumentFetch({ request: /** @type {any} */ (request) }) });
const app = await startOAuthApp(oauth);
after(() => app.close());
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
  const fetchDocument = createDocumentFetch({ request: async () => { throw new Error('it was asked'); } });
  for (const url of [
    'http://app.example.net/client.json', 'https://localhost/c.json', 'https://localhost./c.json', 'https://nas.local/c.json', 'https://x.internal/c.json',
    'https://127.0.0.1/c.json', 'https://2130706433/c.json', 'https://0x7f.1/c.json', 'https://169.254.169.254/latest/meta-data', 'https://192.168.1.1/c.json',
    'https://[::1]/c.json', 'https://[::ffff:127.0.0.1]/c.json', 'https://[::ffff:7f00:1]/c.json', 'https://[fe80::1]/c.json',
    'https://8.8.8.8/c.json', 'https://[2606:4700::1111]/c.json', 'https://a:b@app.example.net/c.json', 'file:///etc/passwd',
  ]) {
    await assert.rejects(fetchDocument(url), (/** @type {Error} */ error) => !/it was asked/.test(error.message), url);
  }
  const before = asked.length;
  const { id, answer } = await app.open(createBrowser(), { clientId: 'https://169.254.169.254/client.json', redirectUri: 'http://localhost/callback', challenge: pkce().challenge });
  assert.equal(id, null);
  assert.equal(answer.status, 400);
  assert.equal(asked.length, before);
});

test('a public name that resolves to an inside address is not connected to', async () => {
  // The real request with the real guard; only the answer of the DNS is ours.
  for (const address of ['127.0.0.1', '169.254.169.254', '192.168.1.1', '::1', '::ffff:127.0.0.1', '::ffff:a9fe:a9fe', 'fd00::1']) {
    const lookup = createGuardedLookup({
      lookup: (_host, _options, callback) => callback(null, [{ address, family: address.includes(':') ? 6 : 4 }]),
    });
    await assert.rejects(createDocumentFetch({ lookup })('https://app.example.net/client.json'), { name: 'BlockedAddressError' }, address);
  }
});

test('a redirect, an oversized document and oversized keys all fail', async () => {
  const oversized = 'x'.repeat(MAX_DOCUMENT_BYTES + 1);
  const open = async (/** @type {string} */ clientId) => app.open(createBrowser(), { clientId, redirectUri: 'http://localhost/callback', challenge: pkce().challenge });
  internet.set('https://moved.example.net/c.json', { status: 302, headers: { location: 'https://127.0.0.1/' }, body: '' });
  internet.set('https://big.example.net/c.json', { body: { ...claudeCode, client_id: 'https://big.example.net/c.json', client_name: oversized } });
  internet.set('https://missing.example.net/c.json', { status: 404, body: { ...claudeCode, client_id: 'https://missing.example.net/c.json' } });
  for (const id of ['https://moved.example.net/c.json', 'https://big.example.net/c.json', 'https://missing.example.net/c.json']) {
    const { id: opened, answer } = await open(id);
    assert.equal(opened, null, id);
    assert.equal(answer.status, 400);
    assert.equal(answer.json.error, 'invalid_client');
  }
  assert.ok(!asked.some((url) => url.includes('127.0.0.1')));
  for (const status of [301, 302, 303, 307, 308]) {
    const redirecting = createDocumentFetch({ request: async () => /** @type {any} */ ({ status, headers: { get: () => 'https://127.0.0.1/' }, body: Readable.from([]) }) });
    await assert.rejects(redirecting('https://moved.example.net/c.json'), /redirect/, String(status));
  }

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
  assert.equal((await app.token({ ...form, ...assertion(own) })).status, 200, 'the same keys without the padding work');
});

test('the size counts what was read, whatever the answer claims, and reading stops there', async () => {
  let sent = 0;
  const body = Readable.from((function* endless() {
    for (;;) { sent += 1024; yield Buffer.alloc(1024); }
  })());
  const fetchDocument = createDocumentFetch({ request: async () => /** @type {any} */ ({ status: 200, headers: { get: (/** @type {string} */ name) => (name === 'content-length' ? '10' : null) }, body }) });
  await assert.rejects(fetchDocument('https://app.example.net/c.json'), /too large/);
  assert.equal(body.destroyed, true);
  assert.ok(sent < MAX_DOCUMENT_BYTES * 3, String(sent));
});
