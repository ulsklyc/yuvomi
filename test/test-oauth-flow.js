/**
 * Tests: the OAuth server for AI app connections, from the first address to the
 *        token (#4175)
 * Focus: consent every time and for the right person, one use per code and
 *        refresh token (also at the same moment), addresses only from BASE_URL,
 *        the scopes that come out, and what stands in the database file.
 * Run: npm run test:oauth-flow
 */

import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { freshTestDbPath } from './tmp-db.js';

const dbPath = freshTestDbPath('oauth-flow');
process.env.SESSION_SECRET = 'oauth-flow-test-secret-32-characters';
process.env.LOG_LEVEL = 'error';
process.env.DB_ENCRYPTION_AUTO_KEY = 'false';

const { get } = await import('../server/db.js');
const { createOAuthServer } = await import('../server/oauth/http.ts');
const { createClient } = await import('../server/oauth/clients.ts');
const { ALL, bothInside, createBrowser, duringTheAnswer, household, ORIGIN, pkce, RESOURCE, send, startOAuthApp } = await import('./helpers/oauth-app.js');

const db = get();
const people = household(db);
const oauth = createOAuthServer({ connection: () => /** @type {any} */ (get()) });
const app = await startOAuthApp(oauth);
after(() => app.close());

process.env.BASE_URL = ORIGIN;
people.setSwitch(true);
const admin = people.addUser('admin');
const anna = people.addUser();
const ben = people.addUser();
const REDIRECT = 'https://app.example.net/callback';
const publicClient = /** @type {any} */ (createClient(/** @type {any} */ (db), { name: 'Some app', redirectUris: [REDIRECT], authMethod: 'none', createdBy: admin }));
const app1 = { clientId: publicClient.clientId, redirectUri: REDIRECT };

beforeEach(() => { process.env.BASE_URL = ORIGIN; people.setSwitch(true); });

/** @param {string} refreshToken */
const refresh = (refreshToken) => app.token({ grant_type: 'refresh_token', refresh_token: refreshToken, client_id: app1.clientId });
const connectionRow = () => /** @type {any} */ (db.prepare('SELECT * FROM oauth_connections ORDER BY id DESC LIMIT 1').get());

test('a consent leads to a token for the chosen modules, and the connection stands in the table', async () => {
  const browser = createBrowser();
  const { verifier, challenge } = pkce();
  const { answer, id } = await app.open(browser, { ...app1, challenge, extra: { scope: 'tasks:write shopping:read health:read unknown' } });
  assert.equal(answer.status, 303);
  assert.match(String(id), /^[A-Za-z0-9_-]{16,64}$/);
  const cookies = answer.headers['set-cookie'] ?? [];
  const cookie = (/** @type {string} */ name) => String(cookies.find((c) => c.startsWith(`${name}=`)));
  assert.match(cookie('yuvomi_oauth_request'), /; path=\/;/, 'the page asks under another path');
  assert.ok(cookie('yuvomi_oauth_resume').includes(`; path=/oauth/authorize/${id};`));
  for (const c of cookies) assert.match(c, /; secure.*; httponly/i);
  assert.deepEqual(await app.read(browser, id), {
    id, clientName: 'Some app', clientHost: null, redirectHost: 'app.example.net', loopback: false,
    modules: { tasks: 'write', shopping: 'read' },
  });
  // Chosen beyond what was asked for, and below it.
  const decided = await app.decide(browser, { id, userId: anna, modules: { tasks: 'read', shopping: 'write', meals: 'write', health: 'read' } });
  assert.deepEqual(decided, { status: 'approved', redirectTo: `/oauth/authorize/${id}` });
  const { back, code } = await app.resume(browser, decided.redirectTo);
  assert.equal(`${back?.origin}${back?.pathname}`, REDIRECT);
  assert.equal(back?.searchParams.get('state'), 'st');
  assert.equal(back?.searchParams.get('iss'), ORIGIN);
  const answered = await app.token({
    grant_type: 'authorization_code', code: String(code), redirect_uri: REDIRECT, code_verifier: verifier, client_id: app1.clientId,
  });
  assert.equal(answered.status, 200, answered.text);
  assert.equal(answered.headers['cache-control'], 'no-store');
  assert.equal(answered.json.scope, 'tasks:read shopping:read');
  assert.equal(answered.json.expires_in, 3600);
  assert.equal(answered.json.token_type, 'Bearer');
  assert.ok(answered.json.refresh_token);
  assert.equal(answered.json.id_token, undefined);
  const row = connectionRow();
  assert.equal(row.user_id, anna);
  assert.equal(row.client_name, 'Some app');
  assert.equal(row.redirect_host, 'app.example.net');
  assert.deepEqual(JSON.parse(row.scopes), ['shopping:read', 'tasks:read']);
  assert.ok(row.last_used_at);
});

test('two people, one browser: every start asks, and the code belongs to the person who agreed', async () => {
  const browser = createBrowser();
  for (const person of [anna, ben, anna]) {
    const { form } = await app.code({ ...app1, userId: person, browser });
    const answered = await app.token(form);
    assert.equal(answered.status, 200, answered.text);
    assert.equal(connectionRow().user_id, person);
    // The next start in the same browser, before anybody answered: no code.
    const again = await app.open(browser, { ...app1, challenge: pkce().challenge });
    assert.ok(again.id, 'the second start has to ask again');
    const silent = await app.open(browser, { ...app1, challenge: pkce().challenge, extra: { prompt: 'none' } });
    assert.equal(silent.id, null);
    assert.equal(new URL(String(silent.answer.headers.location)).searchParams.get('error'), 'consent_required');
  }
});

test('no session of the library is stored, and a session cookie of an earlier answer changes nothing', async () => {
  const { browser } = await app.code({ ...app1, userId: anna });
  assert.equal(/** @type {any} */ (db.prepare("SELECT COUNT(*) AS n FROM oauth_records WHERE kind = 'Session'").get()).n, 0);
  const { id } = await app.open(browser, { ...app1, challenge: pkce().challenge });
  assert.ok(id);
});

test('the request belongs to the browser it was opened in, and is answered once', async () => {
  const browser = createBrowser();
  const { id } = await app.open(browser, { ...app1, challenge: pkce().challenge });
  const stranger = createBrowser();
  assert.equal(await app.read(stranger, id), null);
  assert.deepEqual(await app.decide(stranger, { id, userId: ben, modules: ALL }), { status: 'not_found' });
  // The cookie of another request of one's own does not open it either.
  await app.open(stranger, { ...app1, challenge: pkce().challenge });
  assert.deepEqual(await app.decide(stranger, { id, userId: ben, modules: ALL }), { status: 'not_found' });
  // A forged cookie without its signature.
  stranger.jar.set('yuvomi_oauth_request', String(id));
  assert.deepEqual(await app.decide(stranger, { id, userId: ben, modules: ALL }), { status: 'not_found' });
  for (const bad of ['', 'x', '../token', 'a'.repeat(65), null]) assert.equal(await app.read(browser, /** @type {any} */ (bad)), null);

  const before = /** @type {any} */ (db.prepare('SELECT COUNT(*) AS n FROM oauth_connections').get()).n;
  const answers = await Promise.all([anna, anna].map((userId) => app.decide(browser, { id, userId, modules: ALL })));
  assert.deepEqual(answers.map((a) => a.status).sort(), ['approved', 'not_found']);
  assert.equal(await app.read(browser, id), null);
  assert.equal(/** @type {any} */ (db.prepare('SELECT COUNT(*) AS n FROM oauth_connections').get()).n, before + 1);
  assert.equal(/** @type {any} */ (db.prepare("SELECT COUNT(*) AS n FROM oauth_records WHERE kind = 'Grant' AND connection_id IS NULL").get()).n, 0);
});

test('a refusal goes back to the app and makes no connection', async () => {
  const browser = createBrowser();
  const { id } = await app.open(browser, { ...app1, challenge: pkce().challenge });
  const before = connectionRow()?.id;
  const decided = await app.decide(browser, { id, userId: anna, modules: null });
  assert.equal(decided.status, 'refused');
  const { error, code } = await app.resume(browser, decided.redirectTo);
  assert.equal(error, 'access_denied');
  assert.equal(code, null);
  assert.equal(connectionRow()?.id, before);
});

test('going on without an answer asks again', async () => {
  const browser = createBrowser();
  const { id } = await app.open(browser, { ...app1, challenge: pkce().challenge });
  const { answer, code } = await app.resume(browser, `/oauth/authorize/${id}`);
  assert.equal(code, null);
  assert.match(String(answer.headers.location), /^\/connect\?request=/);
});

test('only what the person may do is granted, and only while they may use AI apps', async () => {
  const child = people.addUser('member', 'child');
  db.prepare(`INSERT INTO access_permissions (subject_type, subject_id, resource_type, resource_key, access)
    VALUES ('user', ?, 'module', 'tasks', 'read'), ('user', ?, 'module', 'calendar', 'none')`).run(String(child), String(child));
  await app.token((await app.code({ ...app1, userId: child, extra: { scope: 'tasks:write calendar:read' } })).form);
  assert.deepEqual(JSON.parse(connectionRow().scopes), ['tasks:read']);

  const browser = createBrowser();
  const only = await app.open(browser, { ...app1, challenge: pkce().challenge, extra: { scope: 'calendar:write' } });
  assert.deepEqual(await app.decide(browser, { id: only.id, userId: child, modules: ALL }), { status: 'nothing_granted' });

  // Taken away: at the answer, at the exchange, at the refresh.
  const { form } = await app.code({ ...app1, userId: child });
  const used = await app.token((await app.code({ ...app1, userId: child })).form);
  people.allow(child, 'none');
  assert.deepEqual(await app.decide(browser, { id: only.id, userId: child, modules: ALL }), { status: 'not_allowed' });
  assert.equal((await app.token(form)).status, 400);
  const refused = await refresh(used.json.refresh_token);
  assert.equal(refused.status, 400);
  assert.equal(refused.json.error, 'invalid_grant');
});

test('a right or the permission taken away while the answer is stored: no connection', async () => {
  const person = people.addUser();
  const loses = {
    'the permission': () => people.allow(person, 'none'),
    'a module': () => db.prepare(`INSERT INTO access_permissions (subject_type, subject_id, resource_type, resource_key, access)
      VALUES ('user', ?, 'module', 'tasks', 'read')`).run(String(person)),
    'the account': () => db.prepare('UPDATE users SET deactivated_at = ? WHERE id = ?').run(new Date().toISOString(), person),
  };
  for (const [name, take] of Object.entries(loses)) {
    people.allow(person);
    const browser = createBrowser();
    const { id } = await app.open(browser, { ...app1, challenge: pkce().challenge });
    const decided = await duringTheAnswer(await oauth.currentProvider(), take, () => app.decide(browser, { id, userId: person, modules: { tasks: 'write' } }));
    assert.deepEqual(decided, { status: 'not_allowed' }, name);
  }
  assert.equal(/** @type {any} */ (db.prepare('SELECT COUNT(*) AS n FROM oauth_connections WHERE user_id = ?').get(person)).n, 0);
  assert.equal(/** @type {any} */ (db.prepare("SELECT COUNT(*) AS n FROM oauth_records WHERE kind = 'Grant' AND connection_id IS NULL").get()).n, 0);
});

/**
 * Two requests that have both read the row when the first of them writes.
 * @param {'AuthorizationCode' | 'RefreshToken'} kind @param {() => Promise<any[]>} run
 */
const bothAtOnce = async (kind, run) => bothInside((await oauth.currentProvider())[kind], 'consume', run);

test('a code at the same moment twice: one token, one refusal; later once more ends everything', async () => {
  const { form } = await app.code({ ...app1, userId: anna });
  const answers = await bothAtOnce('AuthorizationCode', () => Promise.all([app.token(form), app.token(form)]));
  assert.deepEqual(answers.map((/** @type {any} */ a) => a.status).sort(), [200, 400]);
  assert.equal(answers.find((/** @type {any} */ a) => a.status === 400).json.error, 'invalid_grant');
  const { refresh_token: token } = answers.find((/** @type {any} */ a) => a.status === 200).json;
  const renewed = await refresh(token);
  assert.equal(renewed.status, 200, 'the winner keeps working');

  const connection = connectionRow();
  assert.equal(connection.revoked_at, null);
  assert.equal((await app.token(form)).status, 400);
  assert.ok(connectionRow().revoked_at, 'a used code ends the connection');
  assert.equal((await refresh(renewed.json.refresh_token)).status, 400);
  assert.equal(/** @type {any} */ (db.prepare('SELECT COUNT(*) AS n FROM oauth_records WHERE connection_id = ?').get(connection.id)).n, 0);
});

test('an answer picked up twice at the same moment gives one code', async () => {
  const browser = createBrowser();
  const { id } = await app.open(browser, { ...app1, challenge: pkce().challenge });
  const { redirectTo } = await app.decide(browser, { id, userId: anna, modules: ALL });
  const headers = browser.headers();
  const { Interaction } = /** @type {any} */ (await oauth.currentProvider());
  const answers = await bothInside(Interaction, 'destroy', () => Promise.all([1, 2].map(() => send(app.port, 'GET', redirectTo, { headers }))));
  assert.deepEqual(answers.map((/** @type {any} */ a) => a.status).sort(), [303, 400]);
  assert.equal(answers.find((/** @type {any} */ a) => a.status === 400).json.error, 'invalid_request');
  assert.ok(new URL(answers.find((/** @type {any} */ a) => a.status === 303).headers.location).searchParams.get('code'));
});

test('a refresh token at the same moment twice: one token, one refusal; later once more ends everything', async () => {
  const first = await app.token((await app.code({ ...app1, userId: anna })).form);
  const answers = await bothAtOnce('RefreshToken', () => Promise.all([refresh(first.json.refresh_token), refresh(first.json.refresh_token)]));
  assert.deepEqual(answers.map((/** @type {any} */ a) => a.status).sort(), [200, 400]);
  const winner = answers.find((/** @type {any} */ a) => a.status === 200).json;
  assert.notEqual(winner.refresh_token, first.json.refresh_token);
  assert.equal(connectionRow().revoked_at, null);
  assert.equal((await refresh(first.json.refresh_token)).status, 400);
  assert.ok(connectionRow().revoked_at);
  assert.equal((await refresh(winner.refresh_token)).status, 400);
});

test('revoking a token at the revocation address ends the connection', async () => {
  const tokens = (await app.token((await app.code({ ...app1, userId: anna })).form)).json;
  const revoke = (/** @type {string} */ clientId) => send(app.port, 'POST', '/oauth/revoke', { form: { token: tokens.access_token, client_id: clientId } });
  const other = /** @type {any} */ (createClient(/** @type {any} */ (db), { name: 'Other', redirectUris: [REDIRECT], authMethod: 'none', createdBy: admin }));
  assert.equal((await revoke(other.clientId)).status, 200);
  assert.equal(connectionRow().revoked_at, null, 'another app cannot end it');
  assert.equal((await revoke(app1.clientId)).status, 200);
  assert.ok(connectionRow().revoked_at);
  assert.equal((await refresh(tokens.refresh_token)).status, 400);
});

test('no address follows Host or X-Forwarded-Host', async () => {
  const foreign = { Host: 'evil.example', 'X-Forwarded-Host': 'evil.example', 'X-Forwarded-Proto': 'http', Forwarded: 'host=evil.example;proto=http' };
  const server = await send(app.port, 'GET', '/.well-known/oauth-authorization-server', { headers: foreign });
  assert.equal(server.status, 200);
  assert.deepEqual(server.json, {
    issuer: ORIGIN,
    authorization_endpoint: `${ORIGIN}/oauth/authorize`,
    token_endpoint: `${ORIGIN}/oauth/token`,
    revocation_endpoint: `${ORIGIN}/oauth/revoke`,
    jwks_uri: `${ORIGIN}/oauth/jwks`,
    scopes_supported: [
      'tasks:read', 'tasks:write', 'shopping:read', 'shopping:write', 'calendar:read', 'calendar:write', 'meals:read', 'meals:write', 'offline_access',
    ],
    response_types_supported: ['code'],
    response_modes_supported: ['query'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none', 'client_secret_basic', 'client_secret_post', 'private_key_jwt'],
    token_endpoint_auth_signing_alg_values_supported: ['RS256', 'PS256', 'ES256', 'Ed25519', 'EdDSA'],
    authorization_response_iss_parameter_supported: true,
    client_id_metadata_document_supported: true,
  });
  for (const path of ['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp']) {
    const resource = await send(app.port, 'GET', path, { headers: foreign });
    assert.equal(resource.json.resource, RESOURCE);
    assert.deepEqual(resource.json.authorization_servers, [ORIGIN]);
    assert.ok(!resource.json.scopes_supported.includes('offline_access'));
  }
  const keys = await send(app.port, 'GET', '/oauth/jwks', { headers: foreign });
  assert.equal(keys.status, 200);
  assert.equal(keys.headers['cache-control'], 'no-store');
  assert.equal(keys.json.keys.length, 1);
  assert.equal(keys.json.keys[0].d, undefined, 'the private part stays here');
  const { answer } = await app.open(createBrowser(), { ...app1, challenge: pkce().challenge });
  assert.ok(!JSON.stringify(answer.headers).includes('evil'));
});

test('only the listed addresses, in exactly this spelling and with their methods', async () => {
  for (const path of [
    '/oauth', '/oauth/', '/oauth/token/', '/oauth/TOKEN', '/OAuth/token', '/oauth/%74oken', '/oauth/session/end', '/oauth/session/end/confirm',
    '/oauth/me', '/oauth/reg', '/oauth/request', '/oauth/authorize/x', '/oauth/authorize/', '/session/end/confirm',
    '/.well-known/openid-configuration', '/.well-known/oauth-authorization-server/', '/.well-known/OAuth-authorization-server',
    '/.well-known/oauth-protected-resource/other',
  ]) {
    for (const method of ['GET', 'POST']) assert.equal((await send(app.port, method, path)).status, 404, `${method} ${path}`);
  }
  assert.equal((await send(app.port, 'GET', '/oauth/token')).status, 405);
  assert.equal((await send(app.port, 'POST', '/oauth/authorize')).status, 405);
  assert.equal((await send(app.port, 'OPTIONS', '/oauth/token', { headers: { Origin: 'https://x.example', 'Access-Control-Request-Method': 'POST' } })).status, 204);
});

test('PKCE with S256, the one resource and a code answer in the query are required', async () => {
  const errorOf = async (/** @type {Record<string, string>} */ extra, challenge = pkce().challenge) => {
    const { answer, id } = await app.open(createBrowser(), { ...app1, challenge, extra });
    assert.equal(id, null, JSON.stringify(extra));
    return answer.headers.location ? new URL(answer.headers.location).searchParams.get('error') : answer.json.error;
  };
  assert.equal(await errorOf({ code_challenge_method: 'plain' }), 'invalid_request');
  assert.equal(await errorOf({ resource: 'https://other.example/mcp' }), 'invalid_target');
  assert.equal(await errorOf({ resource: ORIGIN }), 'invalid_target');
  assert.equal(await errorOf({ response_mode: 'form_post' }), 'invalid_request');
  assert.equal(await errorOf({ response_mode: 'fragment' }), 'invalid_request');
  assert.equal(await errorOf({ state: 'x'.repeat(5000) }), 'invalid_request');
  assert.equal(await errorOf({ redirect_uri: 'https://app.example.net/callback/other' }), 'invalid_redirect_uri');
  const query = new URLSearchParams({ response_type: 'code', client_id: app1.clientId, redirect_uri: REDIRECT, state: 'st' });
  const bare = await send(app.port, 'GET', `/oauth/authorize?${query}`);
  assert.equal(new URL(String(bare.headers.location)).searchParams.get('error'), 'invalid_request');
  // A wrong verifier does not spend the code.
  const { form } = await app.code({ ...app1, userId: anna });
  assert.equal((await app.token({ ...form, code_verifier: pkce().verifier })).status, 400);
  assert.equal((await app.token(form)).status, 200);
});

test('an app that names no module, no resource or OpenID parameters gets the same question', async () => {
  const browser = createBrowser();
  const query = new URLSearchParams({
    response_type: 'code', client_id: app1.clientId, redirect_uri: REDIRECT, code_challenge: pkce().challenge, code_challenge_method: 'S256',
    scope: 'openid profile offline_access', nonce: 'n', prompt: 'login', max_age: '0',
  });
  const answer = browser.keep(await send(app.port, 'GET', `/oauth/authorize?${query}`));
  const id = String(answer.headers.location).split('=')[1];
  assert.deepEqual((await app.read(browser, id)).modules, { tasks: 'read', shopping: 'read', calendar: 'read', meals: 'read' });
});

test('the whole database file holds no token, code, secret, request or cookie value in clear', async () => {
  const confidential = /** @type {any} */ (createClient(/** @type {any} */ (db), { name: 'With secret', redirectUris: [REDIRECT], authMethod: 'client_secret_post', createdBy: admin }));
  const { form, code, id, browser } = await app.code({ clientId: confidential.clientId, redirectUri: REDIRECT, userId: anna });
  const tokens = (await app.token({ ...form, client_secret: confidential.clientSecret })).json;
  const open = await app.code({ ...app1, userId: anna });
  const waiting = createBrowser();
  const { id: waitingId } = await app.open(waiting, { ...app1, challenge: pkce().challenge });
  const secrets = {
    accessToken: tokens.access_token, refreshToken: tokens.refresh_token, usedCode: code, openCode: open.code,
    clientSecret: confidential.clientSecret, request: id, openRequest: waitingId,
    ...Object.fromEntries([...browser.jar, ...waiting.jar].map(([name, value], i) => [`cookie ${name} ${i}`, value])),
  };
  const files = [dbPath, `${dbPath}-wal`].filter(existsSync).map((file) => readFileSync(file));
  assert.ok(files.some((file) => file.includes(confidential.clientId)), 'the search sees what is there');
  for (const [name, value] of Object.entries(secrets)) {
    assert.ok(String(value).length > 15, name);
    for (const file of files) assert.ok(!file.includes(String(value)), `${name} stands in the file`);
  }
});
