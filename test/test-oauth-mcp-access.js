/**
 * Tests: /mcp with the token of an AI app connection (#4197)
 * Focus: the real server/index.js and a token from the real exchange.
 *        1. The token opens /mcp and nothing else.
 *        2. Everything unreadable, ended or not meant for us is a 401.
 *        3. Scopes, the rights of the person and the account count at every
 *           call, always as those of a member.
 *        4. Other credentials keep their answers, also with the switch on.
 *        5. The answers of MCP 2025-11-25: `WWW-Authenticate` with 401 and 403.
 * Run: npm run test:oauth-mcp-access
 */

import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { startTestServer } from './server-ready.js';

const { server } = await startTestServer({
  name: 'oauth-mcp-access',
  env: { SESSION_SECRET: 'oauth-mcp-access-secret-32-characters', TRUST_PROXY: 'loopback', LOG_LEVEL: 'error' },
});
const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
// No MCP_INTERNAL_BASE_URL: that the tools work at all proves that BASE_URL, which leads nowhere here, is not used.
process.env.PORT = String(port);
const { get } = await import('../server/db.js');
const { invalidateUserSessions } = await import('../server/auth/users-shared.ts');
const { createClient, listClients, revokeClient } = await import('../server/oauth/clients.ts');
const { revokeAllForRestore, revokeConnections } = await import('../server/oauth/revoke.ts');
const { removeUser } = await import('../server/services/user-removal.js');
const { setRestoreRunning } = await import('../server/utils/restore-state.js');
const { ALL, connectApp, createBrowser, household, ORIGIN, send } = await import('./helpers/oauth-app.js');

const db = /** @type {any} */ (get());
const people = household(db);
const PASSWORD = 'a-long-password-123';
assert.equal((await send(port, 'POST', '/api/v1/auth/setup', { json: { username: 'first', display_name: 'First', password: PASSWORD } })).status, 201);
const admin = people.addUser('admin');
const HASH = db.prepare("SELECT password_hash FROM users WHERE username = 'first'").get().password_hash;
const REDIRECT = 'https://app.example.net/callback';
const newClient = () => /** @type {any} */ (createClient(db, { name: 'App', redirectUris: [REDIRECT], authMethod: 'none', createdBy: admin })).clientId;
let clientId = newClient();

const METADATA = `resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource/mcp"`;
const NOT_VALID = `Bearer error="invalid_token", ${METADATA}`;

/** Every internal call of a tool: this process sends them, and nothing else here uses fetch. @type {{ url: string, method: string, headers: Record<string, string>, redirect?: string }[]} */
const internal = [];
const realFetch = globalThis.fetch;
globalThis.fetch = (url, options = {}) => {
  internal.push({ url: String(url), method: String(options.method), headers: /** @type {any} */ (options.headers), redirect: options.redirect });
  return realFetch(url, options);
};

let address = 0;
beforeEach(() => {
  process.env.BASE_URL = ORIGIN;
  people.setSwitch(true);
  setRestoreRunning(false);
  internal.length = 0;
  address += 1;
});

/** @param {number} userId @param {Record<string, string>} [modules] @param {string} [scope] */
const connect = (userId, modules = ALL, scope = undefined) => connectApp({ port, clientId, redirectUri: REDIRECT, userId, modules, scope });
/** @param {Record<string, string>} headers @param {string} method @param {object} [params] */
const rpc = (headers, method, params = {}) => send(port, 'POST', '/mcp', {
  // An address of its own per test: the limiter counts per address.
  headers: { 'X-Forwarded-For': `192.0.2.${address}`, ...headers }, json: { jsonrpc: '2.0', id: 7, method, params },
});
/** @param {Record<string, string>} headers @returns {Promise<string[]>} */
async function toolsOf(headers) {
  const answer = await rpc(headers, 'tools/list');
  assert.equal(answer.status, 200, answer.text);
  return answer.json.result.tools.map((/** @type {any} */ tool) => tool.name);
}
/** The answer of a tool that has to work. @param {Record<string, string>} headers @param {string} name @param {object} [args] */
async function call(headers, name, args = {}) {
  const answer = await rpc(headers, 'tools/call', { name, arguments: args });
  assert.equal(answer.status, 200, `${name}: ${answer.text}`);
  assert.equal(answer.json.result?.isError, false, `${name}: ${answer.text}`);
  return JSON.parse(answer.json.result.content[0].text);
}
/** Refused inside the protocol, as for every caller. @param {Record<string, string>} headers @param {string} name @param {object} [args] */
async function refusedCall(headers, name, args = {}) {
  const answer = await rpc(headers, 'tools/call', { name, arguments: args });
  assert.equal(answer.status, 200, answer.text);
  assert.ok(answer.json.error || answer.json.result.isError, `${name} must be refused: ${answer.text}`);
}
/** @param {Record<string, string>} headers @param {string} [why] */
async function closed(headers, why = '') {
  const answer = await rpc(headers, 'tools/list');
  assert.equal(answer.status, 401, `${why}: ${answer.text}`);
  assert.deepEqual(answer.json, { error: 'Not authenticated.', code: 401 }, why);
  assert.equal(answer.headers['www-authenticate'], NOT_VALID, why);
}
/** @param {number} userId @param {string} module @param {string} access */
const rule = (userId, module, access) => db.prepare(`
  INSERT INTO access_permissions (subject_type, subject_id, resource_type, resource_key, access) VALUES ('user', ?, 'module', ?, ?)
  ON CONFLICT(subject_type, subject_id, resource_type, resource_key) DO UPDATE SET access = excluded.access`).run(String(userId), module, access);
/** @param {string} token */
const hashOf = (token) => crypto.createHash('sha256').update(token).digest('hex');
/** @param {number} userId @param {string} title */
const addTask = (userId, title) => Number(db.prepare('INSERT INTO tasks (title, created_by) VALUES (?, ?)').run(title, userId).lastInsertRowid);
/** @param {number} userId @param {{ kind?: string, scopes?: string[] | null, revoked?: boolean }} [options] */
function apiToken(userId, { kind = 'integration', scopes = null, revoked = false } = {}) {
  const token = `yuvomi_${crypto.randomBytes(32).toString('base64url')}`;
  db.prepare('INSERT INTO api_tokens (name, token_hash, token_prefix, created_by, subject_user_id, scopes, kind, revoked_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run('t', hashOf(token), 'yuvomi_', userId, userId, scopes && JSON.stringify(scopes), kind, revoked ? new Date().toISOString() : null);
  return { Authorization: `Bearer ${token}` };
}
const TASK_READ = ['list_tasks', 'search'];
const BRIDGE = ['list_api_operations', 'get_api_operation', 'read_api_operation', 'call_api_operation'];

// ── What the token opens ─────────────────────────────────────────────────────

test('a token of the real exchange lists and calls the tools of its scopes, and changes a row', async () => {
  const user = people.addUser();
  const { bearer } = await connect(user, { tasks: 'write', shopping: 'read' });
  assert.deepEqual((await toolsOf(bearer)).sort(), ['complete_task', 'create_task', 'list_shopping_items', 'list_tasks', 'search', 'update_task']);
  const id = addTask(user, 'Water the plants');
  assert.ok((await call(bearer, 'list_tasks')).some((/** @type {any} */ task) => task.id === id));
  await call(bearer, 'update_task', { task_id: id, title: 'Water all plants' });
  assert.equal(db.prepare('SELECT title FROM tasks WHERE id = ?').get(id).title, 'Water all plants');
});

test('the bridge to the whole API is neither listed nor callable', async () => {
  const { bearer } = await connect(admin);
  const names = await toolsOf(bearer);
  for (const name of BRIDGE) {
    assert.ok(!names.includes(name), name);
    await refusedCall(bearer, name, { operation_id: 'listTasks', method: 'GET', path: '/api/v1/tasks' });
  }
  assert.equal(internal.length, 0);
});

test('outside /mcp the token opens nothing', async () => {
  const { bearer } = await connect(admin);
  for (const [method, path] of [
    ['GET', '/api/v1/tasks'], ['POST', '/api/v1/tasks'], ['GET', '/api/v1/search?q=ab'], ['GET', '/api/v1/version'], ['GET', '/api/v1/changelog'],
    ['GET', '/api/v1/openapi.json'], ['GET', '/openapi.json'], ['GET', '/docs'], ['GET', '/api/v1/auth/me'], ['GET', '/api/v1/auth/devices'],
    ['POST', '/api/v1/auth/logout-others'], ['PATCH', '/api/v1/auth/me/password'], ['GET', '/api/v1/auth/api-tokens'], ['GET', '/api/v1/displays'],
  ]) {
    const answer = await send(port, method, path, { headers: bearer, ...(method === 'GET' ? {} : { json: {} }) });
    assert.equal(answer.status, 401, `${method} ${path}: ${answer.text.slice(0, 200)}`);
    assert.equal(answer.headers['www-authenticate'], undefined, path);
  }
  // Nor as an API key, the other header of API tokens; at /mcp it is no bearer token either.
  const key = { 'X-API-Key': bearer.Authorization.slice(7) };
  assert.equal((await send(port, 'GET', '/api/v1/tasks', { headers: key })).status, 401);
  assert.equal((await rpc(key, 'tools/list')).status, 401);
});

// ── The challenge ────────────────────────────────────────────────────────────

test('401 names the metadata, and invalid_token only for a token that was sent', async () => {
  const without = await rpc({}, 'tools/list');
  assert.equal(without.status, 401);
  assert.equal(without.headers['www-authenticate'], `Bearer ${METADATA}`);
  for (const token of ['a'.repeat(43), 'short', `yuvomi_${'a'.repeat(43)}`]) await closed({ Authorization: `Bearer ${token}` }, token);
  const metadata = await send(port, 'GET', '/.well-known/oauth-protected-resource/mcp');
  assert.equal(metadata.json.resource, `${ORIGIN}/mcp`);
});

test('switched off, plain http or a base path: the answer of before, and the token is refused', async () => {
  const { bearer } = await connect(admin);
  /** @type {[string, boolean, string | undefined][]} */
  const cases = [['switched off', false, ORIGIN], ['http', true, 'http://home.example.org'], ['a path', true, `${ORIGIN}/yuvomi`], ['no BASE_URL', true, undefined]];
  for (const [name, on, baseUrl] of cases) {
    people.setSwitch(on);
    if (baseUrl === undefined) delete process.env.BASE_URL; else process.env.BASE_URL = baseUrl;
    for (const headers of [{}, bearer]) {
      const answer = await rpc(headers, 'tools/list');
      assert.equal(answer.status, 401, name);
      assert.equal(answer.text, '{"error":"Not authenticated.","code":401}', name);
      assert.equal(answer.headers['www-authenticate'], undefined, name);
    }
  }
  process.env.BASE_URL = 'https://other.example.org';
  people.setSwitch(true);
  assert.equal((await rpc(bearer, 'tools/list')).status, 401, 'issued for another address');
});

test('a missing scope is a 403 that asks for it and names what is there already', async () => {
  const user = people.addUser();
  const { bearer } = await connect(user, { tasks: 'read', shopping: 'read' });
  const answer = await rpc(bearer, 'tools/call', { name: 'create_task', arguments: { title: 'x' } });
  assert.equal(answer.status, 403);
  assert.equal(answer.headers['www-authenticate'], `Bearer error="insufficient_scope", scope="tasks:read shopping:read tasks:write", ${METADATA}`);
  assert.deepEqual(answer.json, { jsonrpc: '2.0', id: 7, error: { code: -32000, message: 'Forbidden: this tool needs the scope tasks:write.' } });
  assert.equal((await rpc(bearer, 'tools/call', { name: 'list_meals', arguments: {} })).status, 403);

  // Asking again would not help: the person may not do it either, or no app can be given it.
  rule(user, 'tasks', 'read');
  await refusedCall(bearer, 'create_task', { title: 'x' });
  for (const name of [...BRIDGE, 'no_such_tool']) await refusedCall(bearer, name);
  // An API token keeps the answer it had.
  await refusedCall(apiToken(user, { scopes: ['tasks:read'] }), 'create_task', { title: 'x' });
});

// ── What a token has to be ───────────────────────────────────────────────────

test('scopes that are broken, empty or not on the list give nothing', async () => {
  const user = people.addUser();
  const { bearer, id } = await connect(user, { tasks: 'write' });
  const store = (/** @type {string} */ value) => db.prepare('UPDATE oauth_connections SET scopes = ? WHERE id = ?').run(value, id);
  for (const value of ['', ' ', '[]', '{}', 'null', 'true', '0', '"tasks:read"', 'tasks:read', '["tasks:read"', '[null]', '["tasks:read",1]', '[["tasks:read"]]',
    '["tasks:read tasks:write"]', '["tasks"]', '["tasks:*"]', '["*"]', '["TASKS:read"]', '["notes:read"]', '["search:read"]', '{"0":"tasks:read","length":1}']) {
    store(value);
    await closed(bearer, value);
  }
  // A module that is not on the list (any more) is dropped, the rest stays.
  store('["tasks:read","notes:write","budget:read","search:read"]');
  assert.deepEqual((await toolsOf(bearer)).sort(), TASK_READ);
});

test('of token and connection the lower level counts', async () => {
  const user = people.addUser();
  const { bearer, token, id } = await connect(user, { tasks: 'write', meals: 'write' });
  const scopeOfToken = (/** @type {unknown} */ scope) => {
    const row = db.prepare('SELECT payload FROM oauth_records WHERE id_hash = ?').get(hashOf(token));
    db.prepare('UPDATE oauth_records SET payload = ? WHERE id_hash = ?').run(JSON.stringify({ ...JSON.parse(row.payload), scope }), hashOf(token));
  };
  scopeOfToken('tasks:read notes:read');
  assert.deepEqual((await toolsOf(bearer)).sort(), TASK_READ);
  scopeOfToken('tasks:write meals:write shopping:write');
  db.prepare('UPDATE oauth_connections SET scopes = ? WHERE id = ?').run('["tasks:read"]', id);
  assert.deepEqual((await toolsOf(bearer)).sort(), TASK_READ);
  for (const scope of ['', 'notes:read', 'shopping:write', undefined, null, ['tasks:read'], { tasks: 'write' }]) {
    scopeOfToken(scope);
    await closed(bearer, JSON.stringify(scope));
  }
});

test('a record that is not exactly a good access token is refused', async () => {
  const user = people.addUser();
  const { bearer, token } = await connect(user);
  const { bearer: other } = await connect(people.addUser());
  const row = db.prepare('SELECT * FROM oauth_records WHERE id_hash = ?').get(hashOf(token));
  const payload = JSON.parse(row.payload);
  /** @param {Record<string, unknown>} fields */
  const store = (fields) => {
    const next = { ...row, ...fields };
    db.prepare('UPDATE oauth_records SET kind = @kind, payload = @payload, grant_hash = @grant_hash, connection_id = @connection_id, expires_at = @expires_at, consumed_at = @consumed_at WHERE id_hash = @id_hash').run(next);
  };
  /** @type {[string, Record<string, unknown>][]} */
  const cases = [
    ['expired', { expires_at: Math.floor(Date.now() / 1000) - 1 }], ['consumed', { consumed_at: 1 }],
    ['no connection', { connection_id: null }], ['another grant', { grant_hash: 'x' }],
    ['a refresh token', { kind: 'RefreshToken' }], ['unreadable', { payload: '{' }], ['null', { payload: 'null' }],
    ['no audience', { payload: JSON.stringify({ ...payload, aud: undefined }) }],
    ['another audience', { payload: JSON.stringify({ ...payload, aud: 'https://home.example.org/api' }) }],
    ['a list of audiences', { payload: JSON.stringify({ ...payload, aud: [`${ORIGIN}/mcp`] }) }],
    ['another account', { payload: JSON.stringify({ ...payload, accountId: String(admin) }) }],
    ['another app', { payload: JSON.stringify({ ...payload, clientId: 'x' }) }],
  ];
  for (const [name, fields] of cases) {
    store(fields);
    await closed(bearer, name);
    assert.equal((await rpc(other, 'tools/list')).status, 200, 'the neighbour is not touched');
  }
  store({});
  assert.equal((await rpc(bearer, 'tools/list')).status, 200);
});

test('a bad token never falls back to a cookie that came along', async () => {
  const browser = createBrowser();
  browser.keep(await send(port, 'POST', '/api/v1/auth/login', { json: { username: 'first', password: PASSWORD } }));
  assert.equal((await rpc(browser.headers(), 'tools/list')).status, 200, 'the session itself works');
  const { bearer, id } = await connect(admin);
  revokeConnections(db, { connectionId: id });
  await closed({ ...bearer, ...browser.headers() });
});

// ── At the next call ─────────────────────────────────────────────────────────

test('a module right that is taken away counts at the next call, also for an administrator', async () => {
  for (const user of [people.addUser(), people.addUser('admin')]) {
    const { bearer } = await connect(user, { tasks: 'write', shopping: 'read' });
    const id = addTask(user, 'Still there');
    assert.ok((await toolsOf(bearer)).includes('update_task'));
    rule(user, 'tasks', 'read');
    assert.ok(!(await toolsOf(bearer)).includes('update_task'));
    await refusedCall(bearer, 'update_task', { task_id: id, title: 'Changed' });
    rule(user, 'tasks', 'none');
    assert.deepEqual((await toolsOf(bearer)).sort(), ['list_shopping_items', 'search']);
    await refusedCall(bearer, 'list_tasks');
    rule(user, 'shopping', 'none');
    assert.deepEqual(await toolsOf(bearer), []);
    await refusedCall(bearer, 'search', { query: 'Still' });
    assert.equal(db.prepare('SELECT title FROM tasks WHERE id = ?').get(id).title, 'Still there');
  }
});

test('account, permission, connection, app, lifetime and restore count at the next call', async () => {
  /** @type {[string, (user: number, id: number) => void][]} */
  const ends = [
    ['permission withdrawn', (user) => people.allow(user, 'none')],
    ['deactivated', (user) => { db.prepare('UPDATE users SET deactivated_at = ? WHERE id = ?').run(new Date().toISOString(), user); }],
    ['removed', (user) => { addTask(user, 'keeps a trace'); removeUser(db, user); }],
    ['connection ended', (_user, id) => revokeConnections(db, { connectionId: id })],
    ['marked as ended only', (_user, id) => { db.prepare('UPDATE oauth_connections SET revoked_at = ? WHERE id = ?').run(new Date().toISOString(), id); }],
    ['older than a year', (_user, id) => { db.prepare("UPDATE oauth_connections SET created_at = ? WHERE id = ?").run(new Date(Date.now() - 366 * 86_400_000).toISOString(), id); }],
    ['idle for 90 days', (_user, id) => { db.prepare("UPDATE oauth_connections SET created_at = @at, last_used_at = @at WHERE id = @id").run({ at: new Date(Date.now() - 91 * 86_400_000).toISOString(), id }); }],
    ['app revoked', () => { revokeClient(db, /** @type {any} */ (listClients(db).find((client) => client.clientId === clientId)).id); clientId = newClient(); }],
    ['restored backup', () => { revokeAllForRestore(db); clientId = newClient(); }],
  ];
  for (const [name, end] of ends) {
    const user = people.addUser();
    const { bearer, id } = await connect(user);
    assert.equal((await rpc(bearer, 'tools/list')).status, 200, name);
    end(user, id);
    await closed(bearer, name);
  }
});

test('a demoted administrator loses the connection without a permission of their own', async () => {
  const user = people.addUser('admin');
  db.prepare("DELETE FROM access_permissions WHERE subject_id = ? AND resource_type = 'capability'").run(String(user));
  const { bearer } = await connect(user);
  assert.equal((await rpc(bearer, 'tools/list')).status, 200);
  db.prepare("UPDATE users SET role = 'member' WHERE id = ?").run(user);
  await closed(bearer);
});

test('a changed password ends the connections of this person, and only those', async () => {
  const user = people.addUser();
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(HASH, user);
  const username = db.prepare('SELECT username FROM users WHERE id = ?').get(user).username;
  const { bearer } = await connect(user);
  const { bearer: other } = await connect(people.addUser());
  const browser = createBrowser();
  const signedIn = browser.keep(await send(port, 'POST', '/api/v1/auth/login', { json: { username, password: PASSWORD } }));
  assert.equal(signedIn.status, 200, signedIn.text);
  const changed = await send(port, 'PATCH', '/api/v1/auth/me/password', {
    headers: { ...browser.headers(), 'X-CSRF-Token': signedIn.json.csrfToken }, json: { current_password: PASSWORD, new_password: 'another-long-password-9' },
  });
  assert.equal(changed.status, 200, changed.text);
  await closed(bearer);
  assert.equal((await rpc(other, 'tools/list')).status, 200);
});

test('ending the sessions counts connections that still worked, and leaves no record behind', async () => {
  const user = people.addUser();
  const { id: first } = await connect(user);
  await connect(user);
  db.prepare('UPDATE oauth_connections SET created_at = ? WHERE id = ?').run(new Date(Date.now() - 366 * 86_400_000).toISOString(), first);
  assert.equal(invalidateUserSessions(user, ''), 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM oauth_connections WHERE user_id = ? AND revoked_at IS NULL').get(user).n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM oauth_records WHERE connection_id IN (SELECT id FROM oauth_connections WHERE user_id = ?)').get(user).n, 0);
  assert.equal(invalidateUserSessions(user, ''), 0);
});

// ── What the modules make readable ───────────────────────────────────────────

/** One hit for the word in every place the search reads. @param {number} user @param {string} word */
function seedEverywhere(user, word) {
  const insert = (/** @type {string} */ table, /** @type {Record<string, unknown>} */ row) => {
    const keys = Object.keys(row);
    return db.prepare(`INSERT INTO ${table} (${keys.join(', ')}) VALUES (${keys.map((key) => `@${key}`).join(', ')})`).run(row).lastInsertRowid;
  };
  addTask(user, `${word} task`);
  insert('calendar_events', { title: `${word} event`, start_datetime: '2030-05-05T10:00:00Z', created_by: user });
  insert('birthdays', { name: `${word} birthday`, birth_date: '1990-05-05', created_by: user });
  insert('recipes', { title: `${word} recipe`, created_by: user });
  insert('notes', { content: `${word} note`, created_by: user });
  insert('contacts', { name: `${word} contact` });
  const list = insert('shopping_lists', { name: 'List', created_by: user });
  insert('shopping_items', { list_id: list, name: `${word} item` });
}

test('the search finds only what the granted modules hold', async () => {
  const user = people.addUser();
  seedEverywhere(user, 'Quokka');
  // The data is there: an API token without scopes finds all of it.
  const everything = (await send(port, 'GET', '/api/v1/search?q=Quokka', { headers: apiToken(user) })).json;
  for (const bucket of ['tasks', 'events', 'items', 'recipes', 'birthdays', 'notes', 'contacts']) assert.equal(everything[bucket].length, 1, bucket);

  /** @type {[Record<string, string>, string[]][]} */
  const cases = [
    [{ tasks: 'read' }, ['tasks']], [{ calendar: 'read' }, ['birthdays', 'events']], [{ meals: 'read' }, ['recipes']],
    [{ shopping: 'write' }, ['items']], [ALL, ['birthdays', 'events', 'items', 'recipes', 'tasks']],
  ];
  for (const [modules, buckets] of cases) {
    const { bearer } = await connect(user, modules);
    const found = await call(bearer, 'search', { query: 'Quokka' });
    assert.deepEqual(Object.keys(found).sort(), buckets);
    for (const bucket of buckets) assert.equal(found[bucket].length, 1, bucket);
  }
  // The right of the person narrows it further.
  const { bearer } = await connect(user, { tasks: 'read', calendar: 'read' });
  rule(user, 'calendar', 'none');
  assert.deepEqual(Object.keys(await call(bearer, 'search', { query: 'Quokka' })), ['tasks']);
});

// ── Other credentials ────────────────────────────────────────────────────────

test('an API token, a signed-in device and a session have the same tools with the switch on and off', async () => {
  const session = createBrowser();
  session.keep(await send(port, 'POST', '/api/v1/auth/login', { json: { username: 'first', password: PASSWORD } }));
  /** @type {[string, Record<string, string>][]} */
  const credentials = [
    ['API token', apiToken(admin)], ['API token with scopes', apiToken(admin, { scopes: ['tasks:read'] })],
    ['API token as a key', { 'X-API-Key': apiToken(admin).Authorization.slice(7) }],
    ['device', apiToken(admin, { kind: 'device' })], ['session', session.headers()],
  ];
  for (const [name, headers] of credentials) {
    people.setSwitch(false);
    const before = await rpc(headers, 'tools/list');
    people.setSwitch(true);
    const after = await rpc(headers, 'tools/list');
    assert.equal(before.status, 200, name);
    assert.ok(BRIDGE.every((tool) => before.text.includes(`"${tool}"`)), name);
    assert.equal(after.text, before.text, name);
    assert.equal(after.headers['www-authenticate'], undefined, name);
  }
  await closed(apiToken(admin, { revoked: true }), 'a revoked API token');
});

test('an API token in the form of an access token is still an API token', async () => {
  const token = crypto.randomBytes(32).toString('base64url');
  db.prepare("INSERT INTO api_tokens (name, token_hash, token_prefix, created_by) VALUES ('old', ?, 'old', ?)").run(hashOf(token), admin);
  assert.ok((await toolsOf({ Authorization: `Bearer ${token}` })).includes('call_api_operation'));
});

test('a signed-in device whose rights cannot be read reaches no module', async () => {
  const device = apiToken(admin, { kind: 'device' });
  const session = apiToken(admin);
  assert.equal((await send(port, 'GET', '/api/v1/tasks', { headers: device })).status, 200);
  db.exec('ALTER TABLE access_permissions RENAME TO access_permissions_away');
  try {
    for (const path of ['/api/v1/tasks', '/api/v1/dashboard', '/api/v1/search?q=ab']) {
      assert.equal((await send(port, 'GET', path, { headers: device })).status, 403, path);
    }
    assert.equal((await send(port, 'GET', '/api/v1/tasks', { headers: session })).status, 200, 'an administrator is not looked up');
  } finally {
    db.exec('ALTER TABLE access_permissions_away RENAME TO access_permissions');
  }
});

// ── The internal call ────────────────────────────────────────────────────────

test('an internal call carries the pass and nothing of the app, to this machine, without following', async () => {
  const user = people.addUser();
  const { bearer, token } = await connect(user);
  const id = addTask(user, 'Sweep');
  const answer = await rpc({ ...bearer, Cookie: 'yuvomi.sid=x', 'X-API-Key': 'k', 'X-CSRF-Token': 'c' }, 'tools/call', { name: 'complete_task', arguments: { task_id: id } });
  assert.equal(answer.json.result.isError, false, answer.text);
  assert.ok(internal.length > 0);
  for (const request of internal) {
    assert.ok(request.url.startsWith(`http://127.0.0.1:${port}/api/v1/`), request.url);
    assert.equal(request.redirect, 'error');
    const names = Object.keys(request.headers).map((name) => name.toLowerCase());
    assert.ok(names.includes('x-yuvomi-internal-pass'));
    assert.deepEqual(names.filter((name) => !['x-yuvomi-internal-pass', 'content-type', 'accept'].includes(name)), []);
    assert.ok(!JSON.stringify(request).includes(token));
    assert.ok(!answer.text.includes(request.headers['x-yuvomi-internal-pass']));
    // Its one use is over.
    const path = new URL(request.url);
    assert.equal((await send(port, request.method, `${path.pathname}${path.search}`, { headers: { 'x-yuvomi-internal-pass': request.headers['x-yuvomi-internal-pass'] } })).status, 401);
  }
  // An API token still travels as it did, and gets no pass.
  internal.length = 0;
  process.env.MCP_INTERNAL_BASE_URL = `http://127.0.0.1:${port}`;
  try {
    const own = apiToken(user);
    await call(own, 'complete_task', { task_id: addTask(user, 'Mop') });
    assert.ok(internal.every((request) => Object.values(request.headers).includes(own.Authorization) && !('x-yuvomi-internal-pass' in request.headers)));
  } finally {
    delete process.env.MCP_INTERNAL_BASE_URL;
  }
});

test('an idempotency key works, per person', async () => {
  const one = await connect(people.addUser());
  const two = await connect(people.addUser());
  const args = { title: 'Once only', idempotency_key: 'same-key-0001' };
  const first = await call(one.bearer, 'create_task', args);
  assert.deepEqual(await call(one.bearer, 'create_task', args), first);
  await call(two.bearer, 'create_task', args);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM tasks WHERE title = 'Once only'").get().n, 2);
});

test('the same key of two apps of one person, and of their API token, stands for two writes', async () => {
  const user = people.addUser();
  const [one, two] = [await connect(user, { tasks: 'write' }), await connect(user, { tasks: 'write' })];
  const token = apiToken(user);
  /** @param {Record<string, string>} headers @param {string} title @param {string} key */
  const byApp = async (headers, title, key) => (await call(headers, 'create_task', { title, idempotency_key: key })).id;
  /** @param {string} title @param {string} key */
  const byToken = async (title, key) => (await send(port, 'POST', '/api/v1/tasks', { headers: { ...token, 'Idempotency-Key': key }, json: { title } })).json.data?.id;
  for (const key of ['1', 'k'.repeat(255)]) {
    const ids = [await byApp(one.bearer, 'Same title', key), await byApp(two.bearer, 'Same title', key), await byToken('Same title', key)];
    assert.equal(new Set(ids).size, 3, `key of ${key.length} characters: ${ids}`);
    assert.deepEqual([await byApp(one.bearer, 'Same title', key), await byApp(two.bearer, 'Same title', key), await byToken('Same title', key)], ids, 'a repeat answers the first task');
    await refusedCall(two.bearer, 'create_task', { title: 'Another title', idempotency_key: key });
  }
  // The API token keeps the key as it was sent; what is stored for an app is no key anybody can send.
  const keys = db.prepare('SELECT key FROM idempotency_keys WHERE user_id = ?').all(user).map((/** @type {any} */ row) => row.key);
  assert.equal(keys.length, 6);
  assert.deepEqual(keys.filter((/** @type {string} */ key) => /^[\x20-\x7E]*$/.test(key)).sort(), ['1', 'k'.repeat(255)]);
});

// ── Limits ───────────────────────────────────────────────────────────────────

test('one app in a loop reaches its own limit and stops nobody else', async () => {
  const user = people.addUser();
  const loop = await connect(user);
  const sameUser = await connect(user);
  const other = await connect(people.addUser());
  const token = apiToken(user);
  let answered = 0;
  let last;
  // More than one address, as an app in a data centre has: the limit follows the connection.
  for (; answered < 400; answered += 1) {
    last = await rpc({ ...loop.bearer, 'X-Forwarded-For': `203.0.113.${answered % 100}` }, 'tools/call', { name: 'list_meals', arguments: {} });
    if (last.status !== 200) break;
    assert.equal(last.json.result.isError, false, last.text);
  }
  assert.deepEqual([last?.status, last?.json], [429, { error: 'Too many requests. Please wait a moment.', code: 429 }]);
  assert.ok(answered >= 60 && answered <= 200, String(answered));
  assert.ok(Number(last?.headers['retry-after']) > 0);
  for (const headers of [sameUser.bearer, other.bearer]) await call(headers, 'list_meals');
  assert.ok((await toolsOf(token)).length > 0);
});

test('too many calls of one app at once are refused with a sentence, and another app goes on', async () => {
  const user = people.addUser();
  const { token, bearer, id } = await connect(user);
  const other = await connect(user);
  const { dropInternalPass, issueInternalPass } = await import('../server/oauth/internal-pass.ts');
  /** @type {string[]} */
  const open = [];
  try {
    assert.throws(() => { for (;;) open.push(issueInternalPass({ tokenHash: hashOf(token), connectionId: id }, 'GET', '/api/v1/tasks')); });
    const refused = await rpc(bearer, 'tools/call', { name: 'list_meals', arguments: {} });
    assert.equal(refused.json.result?.isError, true, refused.text);
    assert.match(refused.json.result.content[0].text, /^Too many calls of this app are running at the same time\./);
    await call(other.bearer, 'list_meals');
  } finally {
    for (const secret of open) dropInternalPass(secret);
  }
  await call(bearer, 'list_meals');
});

test('a payment task of the household help cannot be completed, and the tool says why', async () => {
  const user = people.addUser('admin');
  const { bearer } = await connect(user, { tasks: 'write' });
  const id = addTask(user, 'Pay Maria');
  db.prepare("INSERT INTO housekeeping_work_sessions (check_in, daily_rate, extras, payment_task_id, created_by) VALUES ('2030-01-01T08:00:00Z', 80, 0, ?, ?)").run(id, user);
  const answer = await rpc(bearer, 'tools/call', { name: 'complete_task', arguments: { task_id: id } });
  assert.equal(answer.json.result?.isError, true, answer.text);
  assert.match(answer.json.result.content[0].text, /^This task pays a visit of the household help\. A connected app cannot change its status; do it in Yuvomi\./);
  assert.deepEqual(db.prepare('SELECT t.status, s.paid_at FROM tasks t JOIN housekeeping_work_sessions s ON s.payment_task_id = t.id WHERE t.id = ?').get(id), { status: 'open', paid_at: null });
  await call(bearer, 'update_task', { task_id: id, title: 'Pay Maria today' });
});

// ── last_used_at and a restore ───────────────────────────────────────────────

test('use is noted, not at every call, and not during a restore', async () => {
  const { bearer, id } = await connect(people.addUser());
  const lastUsed = () => db.prepare('SELECT last_used_at FROM oauth_connections WHERE id = ?').get(id).last_used_at;
  const store = (/** @type {number} */ ago) => {
    const at = new Date(Date.now() - ago).toISOString();
    db.prepare('UPDATE oauth_connections SET last_used_at = ? WHERE id = ?').run(at, id);
    return at;
  };
  const recent = store(10 * 60_000);
  await toolsOf(bearer);
  assert.equal(lastUsed(), recent);
  const old = store(2 * 86_400_000);
  setRestoreRunning(true);
  const during = await rpc(bearer, 'tools/list');
  assert.equal(during.status, 503, during.text);
  assert.equal(lastUsed(), old);
  setRestoreRunning(false);
  await toolsOf(bearer);
  assert.ok(Date.now() - Date.parse(lastUsed()) < 60_000, lastUsed());
});
