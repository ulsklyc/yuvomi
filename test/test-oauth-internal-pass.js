/**
 * Tests: the one-time pass of an internal call (#4197)
 * Focus: 1. Good for exactly one request: method, path, query, 30 seconds, once.
 *        2. A request that carries it is judged by it alone, whatever cookie or
 *           token stands next to it, and at every address of the app.
 *        3. What it opens is read when it is redeemed: scopes, rights, account.
 *        4. What `calendar` and `meals` make readable behind it.
 * Run: npm run test:oauth-internal-pass
 */

import { test, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { startTestServer } from './server-ready.js';

const { server } = await startTestServer({
  name: 'oauth-internal-pass',
  env: { SESSION_SECRET: 'oauth-internal-pass-secret-32-character', TRUST_PROXY: 'loopback', LOG_LEVEL: 'error' },
});
const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
const { get } = await import('../server/db.js');
const { createClient } = await import('../server/oauth/clients.ts');
const { dropInternalPass, INTERNAL_PASS_HEADER, issueInternalPass, takeInternalPass, TooManyPassesError } = await import('../server/oauth/internal-pass.ts');
const { revokeConnections } = await import('../server/oauth/revoke.ts');
const { hashKey } = await import('../server/oauth/adapter.ts');
const { hashApiToken } = await import('../server/auth/tokens.ts');
const { ALL, connectApp, createBrowser, household, ORIGIN, send } = await import('./helpers/oauth-app.js');

const db = /** @type {any} */ (get());
const people = household(db);
const PASSWORD = 'a-long-password-123';
await send(port, 'POST', '/api/v1/auth/setup', { json: { username: 'first', display_name: 'First', password: PASSWORD } });
const admin = people.addUser('admin');
const REDIRECT = 'https://app.example.net/callback';
const { clientId } = /** @type {any} */ (createClient(db, { name: 'App', redirectUris: [REDIRECT], authMethod: 'none', createdBy: admin }));
beforeEach(() => { process.env.BASE_URL = ORIGIN; people.setSwitch(true); });

/** @param {number} userId @param {Record<string, string>} [modules] */
async function connection(userId, modules = ALL) {
  const { token, id } = await connectApp({ port, clientId, redirectUri: REDIRECT, userId, modules });
  return { tokenHash: hashKey(token), connectionId: id };
}
/** @param {string} secret @param {string} method @param {string} path @param {{ headers?: Record<string, string>, json?: unknown }} [options] */
const redeem = (secret, method, path, { headers = {}, json } = {}) => send(port, method, path, { headers: { ...headers, [INTERNAL_PASS_HEADER]: secret }, json });
/** Issue and send at once. @param {{ tokenHash: string, connectionId: number }} who @param {string} method @param {string} path @param {{ headers?: Record<string, string>, json?: unknown }} [options] */
const pass = (who, method, path, options = {}) => redeem(issueInternalPass(who, method, path), method, path, options);

test('good once, and only for its method, path and query', async () => {
  const who = await connection(people.addUser());
  const path = '/api/v1/tasks?status=open';
  const secret = issueInternalPass(who, 'GET', path);
  assert.match(secret, /^[\w-]{43}$/);
  assert.equal((await redeem(secret, 'GET', path)).status, 200);
  assert.equal((await redeem(secret, 'GET', path)).status, 401, 'twice');

  for (const [method, other] of [['GET', '/api/v1/tasks'], ['GET', '/api/v1/tasks?status=done'], ['GET', '/api/v1/tasks?status=open&a=1'], ['GET', '/api/v1/shopping?status=open'],
    ['GET', '/api/v1/tasks/?status=open'], ['GET', '/API/v1/tasks?status=open'], ['POST', path], ['HEAD', path]]) {
    const next = issueInternalPass(who, 'GET', path);
    assert.equal((await redeem(next, method, other)).status, 401, `${method} ${other}`);
    assert.equal((await redeem(next, 'GET', path)).status, 401, `${method} ${other}: the first look uses it up`);
  }
});

test('gone after 30 seconds, and when the sender drops it', async () => {
  const who = { tokenHash: 'x', connectionId: 1 };
  const req = (/** @type {string} */ secret) => ({ headers: { [INTERNAL_PASS_HEADER]: secret }, method: 'GET', originalUrl: '/api/v1/tasks' });
  mock.timers.enable({ apis: ['Date'], now: Date.now() });
  try {
    const good = issueInternalPass(who, 'GET', '/api/v1/tasks');
    const late = issueInternalPass(who, 'GET', '/api/v1/tasks');
    mock.timers.tick(29_999);
    assert.equal(takeInternalPass(req(good))?.connectionId, 1);
    mock.timers.tick(1);
    assert.equal(takeInternalPass(req(late)), null);
  } finally {
    mock.timers.reset();
  }
  const dropped = issueInternalPass(who, 'GET', '/api/v1/tasks');
  dropInternalPass(dropped);
  assert.equal(takeInternalPass(req(dropped)), null);
});

test('not issued for an address outside the modules of an app', () => {
  const who = { tokenHash: 'x', connectionId: 1 };
  for (const path of ['/api/v1/notes', '/api/v1/auth/me', '/api/v1/version', '/api/v1/openapi.json', '/api/v1/displays', '/api/v1/preferences', '/api/v1/dashboard', '/api/v1/budget',
    '/api/v1/kitchen', '/api/v1', '/api/v1/', '/mcp', '/oauth/token', '/docs', '/', '', '/api/v1/searching', '/api/v1/search/x', '/feed/x', '/api/v2/tasks']) {
    assert.throws(() => issueInternalPass(who, 'GET', path), /No internal pass/, path);
  }
});

test('the store is capped per connection and as a whole, makes room for expired ones, and refuses instead of growing', () => {
  /** @type {string[]} */
  const open = [];
  const issue = (/** @type {number} */ connectionId) => {
    open.push(issueInternalPass({ tokenHash: 'x', connectionId }, 'GET', '/api/v1/tasks'));
    return open[open.length - 1];
  };
  /** How many passes until it is refused. @param {(n: number) => number} connectionOf */
  const fill = (connectionOf) => {
    let issued = 0;
    assert.throws(() => { for (; issued < 100_000; issued += 1) issue(connectionOf(issued)); }, TooManyPassesError);
    return issued;
  };
  mock.timers.enable({ apis: ['Date'], now: Date.now() });
  try {
    const one = fill(() => 1);
    assert.ok(one >= 10 && one <= 50, `one connection: ${one}`);
    dropInternalPass(issue(2));
    const all = one + fill((n) => 100 + n);
    assert.ok(all >= 5 * one && all <= 500, `all together: ${all}`);
    mock.timers.tick(30_000);
    dropInternalPass(issue(1));
  } finally {
    for (const secret of open) dropInternalPass(secret);
    mock.timers.reset();
  }
});

test('the limit per address does not count a good pass, and counts everything else that carries the header', async () => {
  const who = await connection(people.addUser());
  const path = '/api/v1/tasks';
  // An address of its own, so that nothing else in this file counts here.
  const headers = { 'X-Forwarded-For': '198.51.100.77' };
  const left = async () => Number((await send(port, 'GET', '/api/v1/version', { headers })).headers['ratelimit-remaining']);
  /** What the request costs beside the one of the second look. @param {() => Promise<unknown>} request */
  const cost = async (request) => { const before = await left(); await request(); return before - await left() - 1; };
  assert.equal(await cost(async () => {}), 0);
  assert.equal(await cost(async () => assert.equal((await pass(who, 'GET', path, { headers })).status, 200, 'looking at it does not use it up')), 0, 'a good pass');
  assert.equal(await cost(() => redeem('a'.repeat(43), 'GET', path, { headers })), 1, 'guessed');
  assert.equal(await cost(() => redeem('', 'GET', path, { headers })), 1, 'empty');
  assert.equal(await cost(() => redeem(issueInternalPass(who, 'GET', path), 'GET', '/api/v1/version', { headers })), 1, 'another address');
  assert.equal(await cost(() => redeem(issueInternalPass(who, 'GET', path), 'HEAD', path, { headers })), 1, 'another method');
  const used = issueInternalPass(who, 'GET', path);
  await redeem(used, 'GET', path, { headers });
  assert.equal(await cost(() => redeem(used, 'GET', path, { headers })), 1, 'used up');
  const dropped = issueInternalPass(who, 'GET', path);
  dropInternalPass(dropped);
  assert.equal(await cost(() => redeem(dropped, 'GET', path, { headers })), 1, 'dropped');
});

test('a request with the header is a 401 unless the pass is good, whatever else it carries', async () => {
  const browser = createBrowser();
  const signedIn = browser.keep(await send(port, 'POST', '/api/v1/auth/login', { json: { username: 'first', password: PASSWORD } }));
  const apiToken = `yuvomi_${crypto.randomBytes(16).toString('hex')}`;
  db.prepare("INSERT INTO api_tokens (name, token_hash, token_prefix, created_by) VALUES ('t', ?, 'yuvomi_', ?)").run(hashApiToken(apiToken), admin);
  const oauth = await connectApp({ port, clientId, redirectUri: REDIRECT, userId: admin, modules: ALL });
  /** @type {[string, Record<string, string>][]} */
  const others = [['session', { ...browser.headers(), 'X-CSRF-Token': signedIn.json.csrfToken }], ['API token', { Authorization: `Bearer ${apiToken}` }], ['API key', { 'X-API-Key': apiToken }]];
  const addresses = [['GET', '/api/v1/tasks'], ['GET', '/api/v1/notes'], ['GET', '/api/v1/auth/me'], ['GET', '/api/v1/version'], ['GET', '/openapi.json'], ['GET', '/api/v1/openapi.json'], ['GET', '/docs']];
  for (const [name, headers] of others) {
    for (const [method, path] of addresses) {
      assert.notEqual((await send(port, method, path, { headers })).status, 401, `${name} ${path}: works on its own`);
      for (const secret of ['a'.repeat(43), '', 'x', 'a'.repeat(5000)]) {
        const answer = await redeem(secret, method, path, { headers });
        assert.equal(answer.status, 401, `${name} ${path} with "${secret.slice(0, 5)}"`);
        assert.ok(!secret || secret.length < 40 || !answer.text.includes(secret));
      }
    }
  }
  const list = { jsonrpc: '2.0', id: 1, method: 'tools/list' };
  for (const headers of [oauth.bearer, others[1][1]]) {
    assert.equal((await send(port, 'POST', '/mcp', { headers, json: list })).status, 200);
    assert.equal((await redeem('a'.repeat(43), 'POST', '/mcp', { headers, json: list })).status, 401);
  }
  // Twice the header arrives as one value with a comma: not a pass.
  assert.equal((await redeem(`${'a'.repeat(43)}, ${'b'.repeat(43)}`, 'GET', '/api/v1/tasks', { headers: others[0][1] })).status, 401);
});

test('a good pass opens no address in front of the sign-in', async () => {
  const who = await connection(people.addUser());
  const account = JSON.stringify(db.prepare('SELECT COUNT(*) AS n FROM users').get());
  for (const [method, path, json] of /** @type {[string, string, any][]} */ ([
    ['POST', '/api/v1/auth/login', { username: 'first', password: PASSWORD }], ['GET', '/api/v1/auth/oidc/config'], ['GET', '/api/v1/auth/passkeys/config'],
    ['GET', '/api/v1/auth/me'], ['POST', '/api/v1/auth/logout', {}], ['GET', '/openapi.json'], ['GET', '/docs'], ['POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/list' }],
  ])) {
    const secret = issueInternalPass(who, 'GET', '/api/v1/tasks');
    const answer = await redeem(secret, method, path, { json });
    assert.equal(answer.status, 401, `${method} ${path}: ${answer.text.slice(0, 100)}`);
    assert.equal(answer.headers['set-cookie']?.some((cookie) => /sid/.test(cookie)) ?? false, false, path);
    assert.equal((await redeem(secret, 'GET', '/api/v1/tasks')).status, 401, `${path}: used up`);
  }
  // Public or with a key of their own in the address: the header changes nothing.
  for (const path of ['/api/v1/version', '/feed/calendar/nothing.ics', '/manifest.webmanifest']) {
    const plain = await send(port, 'GET', path);
    const carried = await redeem(issueInternalPass(who, 'GET', '/api/v1/tasks'), 'GET', path);
    assert.deepEqual([carried.status, carried.text], [plain.status, plain.text], path);
  }
  assert.equal(JSON.stringify(db.prepare('SELECT COUNT(*) AS n FROM users').get()), account);
});

test('scopes, rights and the connection are read when it is redeemed', async () => {
  const user = people.addUser();
  const who = await connection(user, { tasks: 'write' });
  const path = '/api/v1/tasks';
  const held = () => issueInternalPass(who, 'POST', path);
  const create = async (/** @type {string} */ secret) => (await redeem(secret, 'POST', path, { json: { title: 'x' } })).status;
  assert.equal(await create(held()), 201);

  let secret = held();
  db.prepare(`INSERT INTO access_permissions (subject_type, subject_id, resource_type, resource_key, access) VALUES ('user', ?, 'module', 'tasks', 'read')`).run(String(user));
  assert.equal(await create(secret), 403, 'module right');
  db.prepare("DELETE FROM access_permissions WHERE subject_id = ? AND resource_type = 'module'").run(String(user));

  secret = held();
  db.prepare(`UPDATE oauth_connections SET scopes = '["tasks:read"]' WHERE id = ?`).run(who.connectionId);
  assert.equal(await create(secret), 403, 'scope');
  db.prepare(`UPDATE oauth_connections SET scopes = '["tasks:write"]' WHERE id = ?`).run(who.connectionId);

  secret = held();
  people.allow(user, 'none');
  assert.equal(await create(secret), 401, 'permission');
  people.allow(user);

  secret = held();
  people.setSwitch(false);
  assert.equal(await create(secret), 401, 'switch');
  people.setSwitch(true);

  const other = await connection(people.addUser());
  assert.equal(await create(issueInternalPass({ ...who, connectionId: other.connectionId }, 'POST', path)), 401, 'another connection');

  secret = held();
  revokeConnections(db, { connectionId: who.connectionId });
  assert.equal(await create(secret), 401, 'ended');
});

test('the gates of the API see the scopes: a wrong tool reaches no further', async () => {
  const who = await connection(admin, { tasks: 'read' });
  assert.equal((await pass(who, 'GET', '/api/v1/tasks')).status, 200);
  for (const [method, path] of [['POST', '/api/v1/tasks'], ['GET', '/api/v1/shopping'], ['GET', '/api/v1/calendar'], ['GET', '/api/v1/meals'], ['GET', '/api/v1/birthdays'], ['GET', '/api/v1/recipes'],
    ['GET', '/api/v1/shopping/categories']]) {
    const answer = await pass(who, method, path, method === 'GET' ? {} : { json: { title: 'x' } });
    assert.equal(answer.status, 403, `${method} ${path}: ${answer.status} ${answer.text.slice(0, 100)}`);
  }

  // The search opens with a pass for the search only, and is not a scope of the connection.
  db.prepare("INSERT INTO tasks (title, created_by) VALUES ('Quokka', ?)").run(admin);
  db.prepare("INSERT INTO calendar_events (title, start_datetime, created_by) VALUES ('Quokka', '2030-05-05T10:00:00Z', ?)").run(admin);
  const search = await pass(who, 'GET', '/api/v1/search?q=Quokka');
  assert.equal(search.status, 200);
  assert.deepEqual(Object.entries(search.json).filter(([, hits]) => Array.isArray(hits) && hits.length > 0).map(([kind]) => kind), ['tasks']);
});

test('calendar makes birthdays and event reminders readable, meals the recipes and their providers', async () => {
  const user = people.addUser();
  const insert = (/** @type {string} */ sql, /** @type {unknown[]} */ ...values) => Number(db.prepare(sql).run(...values).lastInsertRowid);
  const event = insert("INSERT INTO calendar_events (title, start_datetime, created_by) VALUES ('E', '2030-05-05T10:00:00Z', ?)", user);
  const task = insert("INSERT INTO tasks (title, created_by) VALUES ('T', ?)", user);
  insert("INSERT INTO birthdays (name, birth_date, created_by) VALUES ('Ada', '1990-05-05', ?)", user);
  insert("INSERT INTO recipes (title, created_by) VALUES ('Soup', ?)", user);
  insert("INSERT INTO reminders (entity_type, entity_id, remind_at, created_by) VALUES ('event', ?, '2030-05-05T09:00:00Z', ?)", event, user);
  insert("INSERT INTO reminders (entity_type, entity_id, remind_at, created_by) VALUES ('task', ?, '2030-05-05T09:00:00Z', ?)", task, user);

  const calendar = await connection(user, { calendar: 'read' });
  const meals = await connection(user, { meals: 'read' });
  const eventReminder = `/api/v1/reminders?entity_type=event&entity_id=${event}`;
  const taskReminder = `/api/v1/reminders?entity_type=task&entity_id=${task}`;
  for (const path of ['/api/v1/birthdays', '/api/v1/calendar', eventReminder]) {
    assert.equal((await pass(calendar, 'GET', path)).status, 200, `calendar ${path}`);
    assert.equal((await pass(meals, 'GET', path)).status, 403, `meals ${path}`);
  }
  assert.match((await pass(calendar, 'GET', '/api/v1/birthdays')).text, /Ada/);
  assert.ok((await pass(calendar, 'GET', eventReminder)).json.data, 'the reminder of the event is there');
  const ofTask = await pass(calendar, 'GET', taskReminder);
  assert.deepEqual([ofTask.status, ofTask.json.reason], [403, 'module_access_denied'], 'the reminder of a task belongs to tasks');
  for (const path of ['/api/v1/meals', '/api/v1/recipes', '/api/v1/recipe-providers/status']) {
    assert.equal((await pass(meals, 'GET', path)).status, 200, `meals ${path}`);
    assert.equal((await pass(calendar, 'GET', path)).status, 403, `calendar ${path}`);
  }
  assert.match((await pass(meals, 'GET', '/api/v1/recipes')).text, /Soup/);
  // The accounts behind the providers are for an administrator, and a connection never is one.
  const adminMeals = await connection(admin, { meals: 'write' });
  assert.equal((await pass(adminMeals, 'GET', '/api/v1/recipe-providers/accounts')).status, 403);
});

test('no address lets a connection move the payment of a visit of the household help', async () => {
  const who = await connection(admin);
  /** @param {string} status @param {string | null} paidAt */
  const paymentTask = (status, paidAt) => {
    const id = Number(db.prepare('INSERT INTO tasks (title, status, created_by) VALUES (?, ?, ?)').run('Pay Maria', status, admin).lastInsertRowid);
    db.prepare("INSERT INTO housekeeping_work_sessions (check_in, daily_rate, extras, payment_task_id, paid_at, created_by) VALUES ('2030-01-01T08:00:00Z', 80, 0, ?, ?, ?)").run(id, paidAt, admin);
    return id;
  };
  const PAID = '2030-01-02T08:00:00Z';
  const state = (/** @type {number} */ id) => db.prepare(`SELECT t.title, t.status, t.updated_at, s.paid_at, (SELECT COUNT(*) FROM task_completions c WHERE c.task_id = t.id) AS done
    FROM tasks t JOIN housekeeping_work_sessions s ON s.payment_task_id = t.id WHERE t.id = ?`).get(id);
  for (const [from, paidAt, to] of /** @type {[string, string | null, string][]} */ ([
    ['open', null, 'done'], ['open', null, 'in_progress'], ['in_progress', null, 'done'], ['done', PAID, 'open'], ['done', PAID, 'in_progress'],
    // The visit and its task disagree: any write of the status would settle it one way.
    ['done', null, 'done'], ['open', PAID, 'open'],
  ])) {
    const id = paymentTask(from, paidAt);
    const before = state(id);
    for (const [method, path, json] of /** @type {[string, string, any][]} */ ([
      ['PATCH', `/api/v1/tasks/${id}/status`, { status: to }], ['PUT', `/api/v1/tasks/${id}`, { title: 'Changed', status: to }],
    ])) {
      const at = `${method} ${from}/${paidAt} -> ${to}`;
      const answer = await pass(who, method, path, { json });
      assert.deepEqual([answer.status, answer.json?.reason], [403, 'cross_module_access'], `${at}: ${answer.text}`);
      assert.match(answer.json.error, /household help/, at);
      assert.deepEqual(state(id), before, `${at}: nothing is written`);
    }
  }
  // What leaves the payment alone stays possible.
  const id = paymentTask('open', null);
  assert.equal((await pass(who, 'PUT', `/api/v1/tasks/${id}`, { json: { title: 'Pay Maria today' } })).status, 200);
  assert.deepEqual([state(id).title, state(id).status, state(id).paid_at], ['Pay Maria today', 'open', null]);
  assert.equal((await pass(who, 'PATCH', `/api/v1/tasks/${paymentTask('done', PAID)}/status`, { json: { status: 'done' } })).status, 200);
  const plain = Number(db.prepare("INSERT INTO tasks (title, created_by) VALUES ('Plain', ?)").run(admin).lastInsertRowid);
  assert.equal((await pass(who, 'PATCH', `/api/v1/tasks/${plain}/status`, { json: { status: 'done' } })).status, 200);
  // An API token of the same person keeps its way.
  const apiToken = `yuvomi_${crypto.randomBytes(16).toString('hex')}`;
  db.prepare("INSERT INTO api_tokens (name, token_hash, token_prefix, created_by) VALUES ('p', ?, 'yuvomi_', ?)").run(hashApiToken(apiToken), admin);
  const byToken = await send(port, 'PATCH', `/api/v1/tasks/${id}/status`, { headers: { Authorization: `Bearer ${apiToken}` }, json: { status: 'done' } });
  assert.equal(byToken.status, 200, byToken.text);
  assert.ok(state(id).paid_at);
});

test('after an await a connection is read again: ended, switch, permission, scope, right', async () => {
  const { actAsConnection, accessOfToken } = await import('../server/oauth/access.ts');
  const { gateRefusalNow } = await import('../server/middleware/gate-now.js');
  const { mayWriteModule, requestAsOfNow } = await import('../server/authorize/index.ts');
  const user = people.addUser('admin');
  const who = await connection(user);
  /** The request as it arrived, with everything still good. */
  const arrive = () => {
    const req = /** @type {any} */ ({ method: 'POST', baseUrl: '/api/v1/calendar', path: '/' });
    actAsConnection(db, req, /** @type {any} */ (accessOfToken(db, who.tokenHash)));
    return req;
  };
  /** @param {any} req @returns {[number, any] | null} */
  const refusal = (req) => {
    const respond = gateRefusalNow(db, req);
    if (!respond) return null;
    /** @type {[number, any]} */
    const sent = [200, null];
    const res = { status(/** @type {number} */ code) { sent[0] = code; return res; }, json(/** @type {any} */ body) { sent[1] = body; return res; } };
    respond(res);
    return sent;
  };
  const good = arrive();
  assert.equal(refusal(good), null);
  const now = /** @type {any} */ (requestAsOfNow(db, good));
  assert.deepEqual([now.authRole, now.authScopes, mayWriteModule(now, 'calendar')], ['member', good.authScopes, true]);
  assert.equal(refusal(now), null, 'read a second time');

  let req = arrive();
  db.prepare(`UPDATE oauth_connections SET scopes = '["calendar:read"]' WHERE id = ?`).run(who.connectionId);
  assert.deepEqual(refusal(req), [403, { error: 'Token scope does not permit this operation.', code: 403 }], 'scope');
  assert.equal(mayWriteModule(/** @type {any} */ (requestAsOfNow(db, req)), 'calendar'), false);
  db.prepare(`UPDATE oauth_connections SET scopes = '["calendar:write"]' WHERE id = ?`).run(who.connectionId);

  req = arrive();
  people.setSwitch(false);
  assert.equal(refusal(req)?.[0], 401, 'switch');
  assert.equal(requestAsOfNow(db, req), null);
  people.setSwitch(true);

  const member = people.addUser();
  const theirs = await connection(member);
  const memberReq = /** @type {any} */ ({ method: 'POST', baseUrl: '/api/v1/calendar', path: '/' });
  actAsConnection(db, memberReq, /** @type {any} */ (accessOfToken(db, theirs.tokenHash)));
  people.allow(member, 'none');
  assert.equal(refusal(memberReq)?.[0], 401, 'permission');

  req = arrive();
  assert.equal(requestAsOfNow(db, { ...req, authConnection: { ...req.authConnection, connectionId: theirs.connectionId } }), null, 'another connection');
  revokeConnections(db, { connectionId: who.connectionId });
  assert.equal(refusal(req)?.[0], 401, 'ended');
  assert.equal(requestAsOfNow(db, req), null);
});
