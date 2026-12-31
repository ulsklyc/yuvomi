/**
 * Tests: the routes behind the consent page and the list of connected AI apps,
 *        inside the real app (#4196)
 * Focus: 1. Switched off, without an https origin or with a base path the
 *           requests and the registered apps answer like an unknown address,
 *           for administrators too. Seeing and ending connections goes on.
 *        2. Only a browser session with CSRF: no API token, no signed-in
 *           device, no wall display, no guest.
 *        3. Two accounts in one browser: nothing is decided for the other one.
 *        4. Who sees and who ends which connection.
 *        5. The secret of a registered app is in one answer and nowhere else.
 *        6. The reason AI apps are blocked, and how many connections work.
 * Run: npm run test:oauth-routes
 */

import { test, after, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { startInternet } from './helpers/oauth-internet.js';
import { startTestServer } from './server-ready.js';

const { close: closeInternet, internet, pages } = await startInternet();
after(closeInternet);
const { server, dbPath } = await startTestServer({
  name: 'oauth-routes',
  env: { SESSION_SECRET: 'oauth-routes-test-secret-32-characters', TRUST_PROXY: 'loopback', LOG_LEVEL: 'debug' },
});
const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
const db = /** @type {any} */ ((await import('../server/db.js')).get());
const { hashPassword } = await import('../server/utils/password.js');
const { invalidateUserSessions } = await import('../server/auth/users-shared.ts');
const { DISPLAY_COOKIE } = await import('../server/services/display-accounts.js');
const { setRestoreRunning } = await import('../server/utils/restore-state.js');
const { connectApp, createBrowser, household, ORIGIN, PAGE, pkce, send } = await import('./helpers/oauth-app.js');

const people = household(db);
const HASH = await hashPassword('person-pass-123');
const BASE = '/api/v1/oauth';
const REDIRECT = 'https://app.example.net/callback';

/** @typedef {{ id: number, username: string }} Person */
/** @param {string} [role] @param {string} [familyRole] @returns {Person} */
function person(role, familyRole) {
  const id = people.addUser(role, familyRole);
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(HASH, id);
  return { id, username: db.prepare('SELECT username FROM users WHERE id = ?').get(id).username };
}
const admin = person('admin');
const anna = person();
const ben = person();

let address = 0;
/** One browser with the page of the app open in it. */
function tab(jar = createBrowser()) {
  let csrf = '';
  const own = () => { address += 1; return `10.41.${Math.floor(address / 250)}.${(address % 250) + 1}`; };
  return {
    jar,
    /** @param {Person} who */
    async signIn(who) {
      const answer = jar.keep(await send(port, 'POST', '/api/v1/auth/login', { headers: { ...jar.headers(), 'X-Forwarded-For': own() }, json: { username: who.username, password: 'person-pass-123' } }));
      assert.equal(answer.status, 200, answer.text);
      csrf = answer.json.csrfToken;
      return this;
    },
    /** The token public/api.js would fetch after a refusal. */
    async freshCsrf() { csrf = String((await send(port, 'GET', '/api/v1/auth/me', { headers: jar.headers() })).json.csrfToken); },
    /** @param {string} method @param {string} path @param {unknown} [json] @param {Record<string, string>} [headers] */
    ask: async (method, path, json, headers = {}) => jar.keep(await send(port, method, /^\/(oauth|api)/.test(path) ? path : `${BASE}${path}`, {
      headers: { ...jar.headers(), 'X-Forwarded-For': own(), ...(method === 'GET' ? {} : { 'X-CSRF-Token': csrf }), ...headers }, json,
    })),
    /** An app sends the person here. @param {string} clientId @param {string} [scope] @param {string} [redirectUri] */
    async open(clientId, scope = 'tasks:write calendar:read', redirectUri = REDIRECT) {
      const query = new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: redirectUri, state: 'st', code_challenge: pkce().challenge, code_challenge_method: 'S256', scope });
      const answer = await this.ask('GET', `/oauth/authorize?${query}`, undefined, PAGE);
      return String(answer.headers.location?.match(/^\/connect\?request=(?!error-)([\w-]+)$/)?.[1]);
    },
  };
}
const connections = () => db.prepare('SELECT * FROM oauth_connections ORDER BY id').all();
const last = () => connections().at(-1);

process.env.BASE_URL = ORIGIN;
people.setSwitch(true);
const boss = await tab().signIn(admin);
const registered = (await boss.ask('POST', '/clients', { name: 'Registered', redirect_uris: [REDIRECT], auth_method: 'none' })).json?.data;
const clientId = String(registered?.client_id);

beforeEach(() => { process.env.BASE_URL = ORIGIN; people.setSwitch(true); setRestoreRunning(false); });

/** Every route, with an input the schema refuses where there is one. @type {[string, string, unknown?][]} */
const SWITCHED = [
  ['GET', '/requests/x'], ['POST', '/requests/x/decision', { nothing: 1 }], ['GET', `/requests/${'a'.repeat(43)}`],
  ['GET', '/clients'], ['POST', '/clients', { name: 7 }], ['DELETE', '/clients/none'], ['DELETE', '/clients/1'],
];
/** What does not ask the switch: ending has to work without it. @type {[string, string, unknown?][]} */
const ALWAYS = [['GET', '/status'], ['GET', '/connections'], ['DELETE', '/connections/none'], ['DELETE', '/connections/1'], ['DELETE', '/connections']];
const ROUTES = [...SWITCHED, ...ALWAYS];

test('switched off, plain http or a path in BASE_URL: requests and registered apps are unknown addresses, for an administrator too', async () => {
  const MOVING = /^(date|etag|set-cookie|(x-)?ratelimit-.*)$/;
  const headers = (/** @type {Record<string, unknown>} */ all) => Object.fromEntries(Object.entries(all).filter(([name]) => !MOVING.test(name)));
  /** @type {[string, boolean, string | undefined][]} */
  const cases = [['switched off', false, ORIGIN], ['http', true, 'http://home.example.org'], ['a path', true, `${ORIGIN}/yuvomi`], ['no BASE_URL', true, undefined]];
  for (const [name, on, baseUrl] of cases) {
    people.setSwitch(on);
    if (baseUrl === undefined) delete process.env.BASE_URL; else process.env.BASE_URL = baseUrl;
    for (const [method, path, json] of SWITCHED) {
      const answer = await boss.ask(method, path, json);
      const unknown = await boss.ask(method, `/api/v1/xauth${path}`, json); // as long as the real one
      assert.equal(answer.status, 404, `${name}: ${method} ${path} ${answer.text}`);
      assert.equal(answer.text, unknown.text.replaceAll('/xauth', '/oauth'), `${name}: ${method} ${path}`);
      assert.deepEqual(headers(/** @type {any} */ (answer.headers)), headers(/** @type {any} */ (unknown.headers)), `${name}: ${method} ${path}`);
    }
  }
  people.setSwitch(true);
  process.env.BASE_URL = ORIGIN;
  assert.equal((await boss.ask('GET', '/requests/x')).status, 400, 'the schema refuses it only when the address exists');
});

test('an API token, a signed-in device, a wall display, a guest and a request without CSRF are refused', async () => {
  const hash = (/** @type {string} */ value) => createHash('sha256').update(value).digest('hex');
  const [token, device, tablet] = ['yuvomi_oauth_routes_full', 'yuvomi_oauth_routes_device', 'tablet-of-the-kitchen'];
  for (const [value, kind] of [[token, 'integration'], [device, 'device']]) {
    db.prepare('INSERT INTO api_tokens (name, token_hash, token_prefix, created_by, subject_user_id, kind) VALUES (?, ?, ?, ?, ?, ?)')
      .run(kind, hash(value), value.slice(0, 12), admin.id, admin.id, kind);
  }
  const display = person();
  db.prepare('INSERT INTO display_accounts (user_id, created_by) VALUES (?, ?)').run(display.id, admin.id);
  db.prepare('INSERT INTO display_devices (user_id, token_hash) VALUES (?, ?)').run(display.id, hash(tablet));
  const guest = person();
  db.prepare('INSERT INTO split_expense_guest_users (user_id, group_id, created_by) VALUES (?, NULL, ?)').run(guest.id, admin.id);
  const guestTab = await tab().signIn(guest);
  for (const [on, routes] of /** @type {const} */ ([[true, ROUTES], [false, ALWAYS]])) for (const [method, path, json] of routes) {
    people.setSwitch(on);
    for (const [name, bearer] of [['token', token], ['device', device]]) {
      const answer = await send(port, method, `${BASE}${path}`, { headers: { Authorization: `Bearer ${bearer}` }, json });
      assert.equal(answer.status, 403, `${name}: ${method} ${path} ${answer.text}`);
      assert.equal(answer.json.reason, 'browser_session_required', `${name}: ${method} ${path}`);
    }
    assert.equal((await send(port, method, `${BASE}${path}`, { headers: { Cookie: `${DISPLAY_COOKIE}=${tablet}` }, json })).status, 403, `display: ${method} ${path}`);
    assert.equal((await guestTab.ask(method, path, json)).status, 403, `guest: ${method} ${path}`);
    assert.equal((await send(port, method, `${BASE}${path}`, { json })).status, 401, `nobody: ${method} ${path}`);
    if (method === 'GET') continue;
    const forged = await boss.ask(method, path, json, { 'X-CSRF-Token': 'wrong' });
    assert.equal(forged.status, 403);
    assert.equal(forged.json.reason, 'csrf_invalid', `${method} ${path}`);
  }
});

test('a request is read, agreed to and shows up as a connection', async () => {
  const annas = await tab().signIn(anna);
  const id = await annas.open(clientId);
  const { status, json: { data } } = await annas.ask('GET', `/requests/${id}`);
  assert.equal(status, 200);
  assert.deepEqual(data, {
    id, app: { name: 'Registered', host: null }, redirect_host: 'app.example.net', loopback: false,
    requested: { tasks: 'write', calendar: 'read' }, grantable: { tasks: 'write', calendar: 'read' },
    person: { id: anna.id, name: db.prepare('SELECT display_name FROM users WHERE id = ?').get(anna.id).display_name },
  });
  const decided = await annas.ask('POST', `/requests/${id}/decision`, { decision: 'approve', person_id: anna.id, modules: { tasks: 'read' } });
  assert.deepEqual(decided.json, { data: { status: 'approved', redirect_to: `/oauth/authorize/${id}` } });
  const back = await annas.ask('GET', decided.json.data.redirect_to, undefined, PAGE);
  assert.ok(new URL(String(back.headers.location)).searchParams.get('code'));
  assert.equal(last().user_id, anna.id);
  assert.deepEqual(JSON.parse(last().scopes), ['tasks:read']);

  // Answered, another browser, nonsense: all the same answer.
  assert.equal((await annas.ask('GET', `/requests/${id}`)).json.reason, 'ai_request_not_found');
  const open = await annas.open(clientId);
  const bens = await tab().signIn(ben);
  for (const answer of [
    await bens.ask('GET', `/requests/${open}`), await bens.ask('GET', `/requests/${'a'.repeat(43)}`),
    await bens.ask('POST', `/requests/${open}/decision`, { decision: 'approve', person_id: ben.id, modules: { tasks: 'read' } }),
  ]) {
    assert.equal(answer.status, 404);
    assert.equal(answer.json.reason, 'ai_request_not_found');
  }
  // Half an hour later it is over.
  mock.timers.enable({ apis: ['Date'], now: Date.now() + 31 * 60_000 });
  const late = await annas.ask('GET', `/requests/${open}`);
  mock.timers.reset();
  assert.equal(late.status, 404);
});

test('two accounts in one browser: the page of the first decides nothing for the second', async () => {
  const shared = createBrowser();
  const first = await tab(shared).signIn(anna);
  const id = await first.open(clientId);
  const shown = (await first.ask('GET', `/requests/${id}`)).json.data;
  assert.equal(shown.person.id, anna.id);
  await tab(shared).signIn(ben);
  await first.freshCsrf(); // what the page does by itself after the refused token
  const before = connections().length;
  for (const decision of ['approve', 'refuse']) {
    const answer = await first.ask('POST', `/requests/${id}/decision`, { decision, person_id: shown.person.id, modules: { tasks: 'read' } });
    assert.equal(answer.status, 409, answer.text);
    assert.equal(answer.json.reason, 'ai_connect_account_changed');
  }
  assert.equal(connections().length, before);
  // The resume address gives nothing either: it asks again.
  const resumed = await first.ask('GET', `/oauth/authorize/${id}`, undefined, PAGE);
  assert.match(String(resumed.headers.location), /^\/connect\?request=(?!error-)/);
  // Read again the page shows the second account, and its answer counts for that one.
  const again = String(resumed.headers.location).split('=')[1];
  assert.equal((await first.ask('GET', `/requests/${again}`)).json.data.person.id, ben.id);
  assert.equal((await first.ask('POST', `/requests/${again}/decision`, { decision: 'approve', person_id: ben.id, modules: { tasks: 'read' } })).status, 200);
  assert.equal(last().user_id, ben.id);
});

test('who may not use AI apps hears that, can still refuse, and nothing outside the rights is offered', async () => {
  const child = person('member', 'child');
  people.allow(child.id, 'none');
  const childs = await tab().signIn(child);
  const id = await childs.open(clientId);
  for (const answer of [
    await childs.ask('GET', `/requests/${id}`),
    await childs.ask('POST', `/requests/${id}/decision`, { decision: 'approve', person_id: child.id, modules: { tasks: 'read' } }),
  ]) {
    assert.equal(answer.status, 403);
    assert.equal(answer.json.reason, 'ai_connect_not_allowed');
  }
  // The permission is asked before the id is: neither a lost nor a malformed one is heard about first.
  for (const other of ['request-of-nobody-at-all-0001', 'short']) {
    const answer = await childs.ask('GET', `/requests/${other}`);
    assert.deepEqual([answer.status, answer.json.reason], [403, 'ai_connect_not_allowed'], other);
  }
  const refused = await childs.ask('POST', `/requests/${id}/decision`, { decision: 'refuse', person_id: child.id });
  assert.equal(refused.json.data.status, 'refused');
  assert.equal(new URL(String((await childs.ask('GET', refused.json.data.redirect_to, undefined, PAGE)).headers.location)).searchParams.get('error'), 'access_denied');

  people.allow(child.id);
  db.prepare(`INSERT INTO access_permissions (subject_type, subject_id, resource_type, resource_key, access)
    VALUES ('user', ?, 'module', 'tasks', 'read'), ('user', ?, 'module', 'calendar', 'none')`).run(String(child.id), String(child.id));
  const next = await childs.open(clientId);
  const { requested, grantable } = (await childs.ask('GET', `/requests/${next}`)).json.data;
  assert.deepEqual(requested, { tasks: 'write', calendar: 'read' });
  assert.deepEqual(grantable, { tasks: 'read' });
  for (const modules of [undefined, {}, { calendar: 'read' }]) {
    const answer = await childs.ask('POST', `/requests/${next}/decision`, { decision: 'approve', person_id: child.id, modules });
    assert.equal(answer.status, 409);
    assert.equal(answer.json.reason, 'ai_connect_nothing_granted');
  }
  for (const body of [
    { decision: 'approve', modules: { tasks: 'read' } }, { decision: 'maybe', person_id: child.id }, { decision: 'approve', person_id: child.id, modules: { health: 'read' } },
    { decision: 'approve', person_id: child.id, modules: { tasks: 'all' } }, { decision: 'approve', person_id: child.id, user_id: anna.id },
  ]) assert.equal((await childs.ask('POST', `/requests/${next}/decision`, body)).status, 400, JSON.stringify(body));
});

test('an app that cannot be reached is an answer of its own, and the request stays open', async () => {
  const documented = 'https://documented.example.net/c.json';
  internet.set(documented, { body: { client_id: documented, client_name: 'Yuvomi', redirect_uris: [REDIRECT], grant_types: ['authorization_code'], response_types: ['code'], token_endpoint_auth_method: 'none' } });
  const annas = await tab().signIn(anna);
  const id = await annas.open(documented);
  assert.deepEqual((await annas.ask('GET', `/requests/${id}`)).json.data.app, { name: 'Yuvomi', host: 'documented.example.net' });
  pages.delete(documented);
  mock.timers.enable({ apis: ['Date'], now: Date.now() + 2 * 60_000 });
  const answer = await annas.ask('POST', `/requests/${id}/decision`, { decision: 'approve', person_id: anna.id, modules: { tasks: 'read' } });
  const still = await annas.ask('GET', `/requests/${id}`);
  mock.timers.reset();
  assert.equal(answer.status, 409, answer.text);
  assert.equal(answer.json.reason, 'ai_connect_app_unreachable');
  assert.equal(still.status, 200);
});

test('signed out while the answer is on its way: no connection, and the request stays open for the next sign-in', async () => {
  const document = (/** @type {string} */ slow) => ({ client_id: slow, client_name: 'Slow', redirect_uris: [REDIRECT], grant_types: ['authorization_code'], response_types: ['code'], token_endpoint_auth_method: 'none' });
  const carla = person();
  // The document is loaded again for the answer; whatever happens to the session then is what the app could wait for.
  const during = async (/** @type {string} */ slow, /** @type {(sid: string) => unknown} */ meanwhile) => {
    const body = document(slow);
    internet.set(slow, { body });
    const page = await tab().signIn(carla);
    const { sid } = db.prepare("SELECT sid FROM sessions WHERE json_extract(sess, '$.userId') = ? ORDER BY rowid DESC LIMIT 1").get(carla.id);
    const id = await page.open(slow);
    let ran = 0;
    pages.set(slow, { answer: (res) => { ran += 1; meanwhile(sid); res.writeHead(200); res.end(JSON.stringify(body)); } });
    const before = connections().length;
    mock.timers.enable({ apis: ['Date'], now: Date.now() + 2 * 60_000 });
    const answer = await page.ask('POST', `/requests/${id}/decision`, { decision: 'approve', person_id: carla.id, modules: { tasks: 'read' } });
    mock.timers.reset();
    assert.equal(ran, 1, 'it happened during the wait');
    return { answer, added: connections().length - before, page, id };
  };
  const everywhere = await during('https://slow.example.net/1.json', () => invalidateUserSessions(carla.id, ''));
  assert.equal(everywhere.answer.status, 401, everywhere.answer.text);
  assert.equal(everywhere.added, 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM oauth_records WHERE kind = 'Grant' AND connection_id IS NULL").get().n, 0);
  assert.equal((await (await everywhere.page.signIn(carla)).ask('GET', `/requests/${everywhere.id}`)).status, 200);
  // The session that changed the password stays, and so does its answer.
  const others = await during('https://slow.example.net/2.json', (sid) => invalidateUserSessions(carla.id, sid));
  assert.equal(others.answer.status, 200, others.answer.text);
  assert.equal(others.added, 1);
});

test('everybody sees their own connections, of the others only person and app, and ends only their own', async () => {
  db.prepare('UPDATE oauth_connections SET revoked_at = ?').run(new Date().toISOString());
  const connect = async (/** @type {Person} */ who) => {
    const page = await tab().signIn(who);
    const id = await page.open(clientId);
    const decided = await page.ask('POST', `/requests/${id}/decision`, { decision: 'approve', person_id: who.id, modules: { tasks: 'write', calendar: 'read' } });
    assert.equal(decided.status, 200);
    await page.ask('GET', decided.json.data.redirect_to, undefined, PAGE); // the code is on its way to the app
    return { page, row: last() };
  };
  const a = await connect(anna);
  const b = await connect(ben);
  const name = (/** @type {Person} */ who) => db.prepare('SELECT display_name FROM users WHERE id = ?').get(who.id).display_name;
  const seen = (await a.page.ask('GET', '/connections')).json.data;
  assert.deepEqual(seen, {
    own: [{
      id: a.row.id, app: { name: 'Registered', host: null }, redirect_host: 'app.example.net', scopes: ['calendar:read', 'tasks:read', 'tasks:write'],
      created_at: a.row.created_at, last_used_at: null,
    }],
    others: [{ person: { id: ben.id, name: name(ben) }, app: { name: 'Registered', host: null } }],
    may_connect: true, paused: false, mcp_url: `${ORIGIN}/mcp`,
  });
  const all = (await boss.ask('GET', '/connections')).json.data;
  assert.deepEqual(all.own, []);
  assert.deepEqual(new Set(all.others.map((/** @type {any} */ other) => other.id)), new Set([a.row.id, b.row.id]));
  assert.ok(!JSON.stringify(all).includes('tasks'), 'not even an administrator reads what the others allowed');

  // Two apps can carry one name: the address of the one that describes itself stands with it, for the others as well.
  const known = b.row.client_id;
  db.prepare('UPDATE oauth_connections SET client_id = ? WHERE id = ?').run('https://documented.example.net/app', b.row.id);
  assert.deepEqual((await a.page.ask('GET', '/connections')).json.data.others[0].app, { name: 'Registered', host: 'documented.example.net' });
  db.prepare('UPDATE oauth_connections SET client_id = ? WHERE id = ?').run(known, b.row.id);

  // Household help has an account and sees nothing.
  const help = person();
  const helps = await tab().signIn(help);
  db.prepare('INSERT INTO housekeeping_workers (user_id) VALUES (?)').run(help.id);
  assert.deepEqual((await helps.ask('GET', '/connections')).json.data, { own: [], others: [], may_connect: false, paused: false, mcp_url: `${ORIGIN}/mcp` });

  // Somebody else's looks like none; the own one ends; an administrator ends any.
  const foreign = await a.page.ask('DELETE', `/connections/${b.row.id}`);
  const none = await a.page.ask('DELETE', '/connections/999999');
  assert.deepEqual([foreign.status, foreign.json], [none.status, none.json]);
  assert.equal(foreign.status, 404);
  assert.equal(connections().find((/** @type {any} */ row) => row.id === b.row.id).revoked_at, null);
  assert.equal((await a.page.ask('DELETE', `/connections/${a.row.id}`)).status, 200);
  assert.equal((await a.page.ask('DELETE', `/connections/${a.row.id}`)).status, 404, 'it ended before');
  assert.equal((await boss.ask('DELETE', `/connections/${b.row.id}`)).status, 200);
  assert.ok(connections().every((/** @type {any} */ row) => row.revoked_at));
  assert.deepEqual((await boss.ask('GET', '/connections')).json.data.others, [], 'ended ones are gone');

  // Over without anybody ending it: 90 days without use, 365 days after the consent.
  const c = await connect(anna);
  const ago = (/** @type {number} */ days) => new Date(Date.now() - days * 86_400_000).toISOString();
  for (const [created, used, listed] of [[ago(89), null, 1], [ago(91), null, 0], [ago(300), ago(1), 1], [ago(366), ago(1), 0]]) {
    db.prepare('UPDATE oauth_connections SET created_at = ?, last_used_at = ? WHERE id = ?').run(created, used, c.row.id);
    assert.equal((await c.page.ask('GET', '/connections')).json.data.own.length, listed, `${created} ${used}`);
  }
});

/** An app of this person that fetched its token. @param {Person} who @param {Record<string, string>} [modules] */
const connected = (who, modules = { tasks: 'write' }) => connectApp({ port, clientId, redirectUri: REDIRECT, userId: who.id, modules });
const endAll = () => db.prepare('UPDATE oauth_connections SET revoked_at = ? WHERE revoked_at IS NULL').run(new Date().toISOString());
const status = async () => (await boss.ask('GET', '/status')).json.data;
const listed = async (/** @type {any} */ page) => (await page.ask('GET', '/connections')).json.data;

test('switched off or blocked, connections are still seen and ended, and the household hears no reason', async () => {
  endAll();
  const annas = await tab().signIn(anna);
  const bens = await tab().signIn(ben);
  /** @type {[string, boolean, string | undefined, string | null][]} */
  const cases = [
    ['switched off', false, ORIGIN, null], ['http', true, 'http://home.example.org', 'base_url_not_https'],
    ['a path', true, `${ORIGIN}/yuvomi`, 'base_url_not_origin'], ['no BASE_URL', true, undefined, 'base_url_missing'],
  ];
  for (const [name, on, baseUrl, reason] of cases) {
    people.setSwitch(true);
    process.env.BASE_URL = ORIGIN;
    const [own, other] = [await connected(anna), await connected(ben)];
    people.setSwitch(on);
    if (baseUrl === undefined) delete process.env.BASE_URL; else process.env.BASE_URL = baseUrl;
    const seen = await listed(annas);
    assert.deepEqual([seen.own[0].id, seen.others.length], [own.id, 1], name);
    assert.deepEqual([seen.may_connect, seen.paused, seen.mcp_url], [false, true, null], name);
    assert.ok(!JSON.stringify(seen).includes('base_url'), 'a member does not hear why');
    assert.deepEqual(await status(), { enabled: on, blocked_reason: reason, active_connections: 2 }, name);
    assert.equal((await bens.ask('DELETE', `/connections/${own.id}`)).status, 404, `${name}: not the one of somebody else`);
    assert.equal((await annas.ask('DELETE', `/connections/${own.id}`)).status, 200, name);
    assert.deepEqual((await boss.ask('DELETE', '/connections')).json, { data: { ended: 1 } }, name);
    assert.ok(connections().find((/** @type {any} */ row) => row.id === other.id).revoked_at, name);
    assert.equal((await status()).active_connections, 0, name);
  }
});

test('the state and ending everything belong to administrators; registered apps stay', async () => {
  const annas = await tab().signIn(anna);
  for (const [method, path] of [['GET', '/status'], ['DELETE', '/connections']]) {
    const answer = await annas.ask(method, path);
    assert.deepEqual([answer.status, answer.json.reason], [403, 'admin_required'], `${method} ${path}`);
  }
  const { bearer } = await connected(anna);
  const before = (await boss.ask('GET', '/clients')).json.data;
  assert.equal((await boss.ask('DELETE', '/connections')).status, 200);
  assert.deepEqual((await boss.ask('GET', '/clients')).json.data, before);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM oauth_records WHERE kind IN ('AccessToken', 'RefreshToken', 'Grant')").get().n, 0);
  assert.equal((await send(port, 'POST', '/mcp', { headers: bearer, json: { jsonrpc: '2.0', id: 1, method: 'ping' } })).status, 401);
  assert.deepEqual((await boss.ask('DELETE', '/connections')).json, { data: { ended: 0 } });
});

test('active counts what works with the switch on: the person, the permission, a shared area that is left', async () => {
  endAll();
  const child = person('member', 'child');
  const dora = person();
  await connected(child);
  await connected(dora, { tasks: 'read' });
  const active = async () => (await status()).active_connections;
  assert.equal(await active(), 2);
  db.prepare("DELETE FROM access_permissions WHERE subject_id = ? AND resource_key = 'ai_connect'").run(String(child.id));
  db.prepare(`INSERT INTO access_permissions (subject_type, subject_id, resource_type, resource_key, access) VALUES ('role', 'child', 'capability', 'ai_connect', 'allow')`).run();
  assert.equal(await active(), 1, 'the role profile alone is not enough for a child');
  db.prepare("DELETE FROM access_permissions WHERE subject_type = 'role'").run();
  people.allow(child.id);
  assert.equal(await active(), 2);
  db.prepare(`INSERT INTO access_permissions (subject_type, subject_id, resource_type, resource_key, access) VALUES ('user', ?, 'module', 'tasks', 'none')`).run(String(dora.id));
  assert.equal(await active(), 1, 'the only shared area is gone');
  assert.equal((await listed(await tab().signIn(dora))).own.length, 1, 'still listed, so that it can be ended');
  people.allow(child.id, 'none');
  assert.equal(await active(), 0);
  people.allow(child.id);
  db.prepare('UPDATE oauth_connections SET last_used_at = ? WHERE user_id = ?').run(new Date(Date.now() - 91 * 86_400_000).toISOString(), child.id);
  assert.equal(await active(), 0, 'over');
});

test('a connection that can do nothing any more is neither listed nor counted, and can still be ended', async () => {
  endAll();
  const erik = person();
  const page = await tab().signIn(erik);
  /** @returns {Promise<[number, number, number]>} own, for the administrator, counted */
  const seen = async () => [(await listed(page)).own.length, (await listed(boss)).others.length, (await status()).active_connections];
  const later = async (/** @type {number} */ seconds) => {
    db.prepare('UPDATE oauth_records SET expires_at = expires_at - ?').run(seconds);
    return seen();
  };
  // Agreed to, but the app never fetched its token.
  const id = await page.open(clientId);
  const decided = await page.ask('POST', `/requests/${id}/decision`, { decision: 'approve', person_id: erik.id, modules: { tasks: 'read' } });
  await page.ask('GET', decided.json.data.redirect_to, undefined, PAGE);
  const never = last();
  assert.equal(never.last_used_at, null);
  assert.deepEqual(await seen(), [1, 1, 1], 'the code can still be exchanged');
  assert.deepEqual(await later(61), [0, 0, 0], 'the code is over');
  assert.equal((await page.ask('DELETE', `/connections/${never.id}`)).status, 200, 'its id still ends it');

  // Without a refresh token (an app that does not ask for that kind) everything is over with the access token.
  await connected(erik, { tasks: 'read' });
  db.prepare("DELETE FROM oauth_records WHERE kind = 'RefreshToken'").run();
  assert.deepEqual(await seen(), [1, 1, 1]);
  assert.deepEqual(await later(3601), [0, 0, 0]);
  // With one it goes on, until that one is used up.
  endAll();
  await connected(erik, { tasks: 'read' });
  assert.deepEqual(await later(3601), [1, 1, 1]);
  db.prepare("UPDATE oauth_records SET consumed_at = 1 WHERE kind = 'RefreshToken'").run();
  assert.deepEqual(await seen(), [0, 0, 0]);
});

test('who sees the AI apps sheet: a member while it works, and as long as a connection of their own is open', async () => {
  endAll();
  const visible = async (/** @type {any} */ page) => (await page.ask('GET', '/api/v1/preferences')).json.data.ai_apps_visible;
  const frida = person();
  people.allow(frida.id, 'none');
  const fridas = await tab().signIn(frida);
  const annas = await tab().signIn(anna);
  assert.equal(await visible(fridas), true, 'without the permission too: the sheet says who can give it');
  people.setSwitch(false);
  assert.equal(await visible(fridas), false);
  people.setSwitch(true);
  await connected(anna);
  people.setSwitch(false);
  assert.deepEqual([await visible(annas), await visible(fridas)], [true, false]);
  await annas.ask('DELETE', `/connections/${last().id}`);
  assert.equal(await visible(annas), false);
  people.setSwitch(true);
  const help = person();
  const helps = await tab().signIn(help);
  db.prepare('INSERT INTO housekeeping_workers (user_id) VALUES (?)').run(help.id);
  assert.equal(await visible(helps), false);
});

test('apps are registered by administrators only, and the secret is in one answer and nowhere else', async () => {
  const annas = await tab().signIn(anna);
  for (const [method, path, json] of /** @type {[string, string, unknown?][]} */ ([['GET', '/clients'], ['POST', '/clients', {}], ['DELETE', '/clients/x']])) {
    const answer = await annas.ask(method, path, json);
    assert.equal(answer.status, 403, `${method} ${path}`);
    assert.equal(answer.json.reason, 'admin_required', 'before a 400 about the input');
  }
  const input = { name: 'With secret', redirect_uris: [REDIRECT], auth_method: 'client_secret_post' };
  /** @type {string[]} */
  const said = [];
  for (const kind of /** @type {const} */ (['log', 'info', 'warn', 'error', 'debug'])) mock.method(console, kind, (/** @type {unknown[]} */ ...parts) => { said.push(parts.map(String).join(' ')); });
  const headers = { 'Idempotency-Key': 'register-once' };
  const first = await boss.ask('POST', '/clients', input, headers);
  const second = await boss.ask('POST', '/clients', input, headers);
  mock.restoreAll();
  assert.equal(first.status, 201, first.text);
  assert.equal(first.headers['cache-control'], 'no-store');
  assert.match(String(first.headers['content-type']), /application\/json/);
  const secret = first.json.data.client_secret;
  assert.ok(secret.length > 30);
  assert.equal(second.status, 201);
  assert.notEqual(second.json.data.client_secret, secret, 'a repeat is a second app, not the stored secret');
  assert.ok(!said.join('\n').includes(secret));
  const files = [dbPath, `${dbPath}-wal`].filter(existsSync).map((file) => readFileSync(file));
  assert.ok(files.some((file) => file.includes(first.json.data.client_id)), 'the search sees what is there');
  for (const one of [secret, second.json.data.client_secret]) assert.ok(files.every((file) => !file.includes(one)), 'the secret stands in the database file');

  const listed = (await boss.ask('GET', '/clients')).json.data.find((/** @type {any} */ client) => client.id === first.json.data.id);
  assert.deepEqual(Object.keys(listed).sort(), ['auth_method', 'client_id', 'created_at', 'created_by', 'id', 'name', 'redirect_uris', 'revoked_at']);
  assert.equal((await boss.ask('POST', '/clients', { ...input, redirect_uris: ['http://app.example.net/cb'] })).json.reason, 'ai_client_redirect_uri_invalid');
  assert.equal((await boss.ask('POST', '/clients', { ...input, name: '   ' })).json.reason, 'ai_client_name_required');
  assert.equal((await boss.ask('POST', '/clients', { ...input, auth_method: 'private_key_jwt' })).status, 400);
  assert.equal((await boss.ask('DELETE', `/clients/${first.json.data.id}`)).status, 200);
  assert.equal((await boss.ask('DELETE', `/clients/${first.json.data.id}`)).json.reason, 'ai_client_not_found');
});

test('during a restore no request is read', async () => {
  const annas = await tab().signIn(anna);
  const id = await annas.open(clientId);
  setRestoreRunning(true);
  const answer = await annas.ask('GET', `/requests/${id}`);
  setRestoreRunning(false);
  assert.equal(answer.status, 503);
});

test('no other page can put the consent page into a frame', async () => {
  const page = await send(port, 'GET', `/connect?request=${'a'.repeat(43)}`, { headers: PAGE });
  assert.equal(page.status, 200);
  assert.match(String(page.headers['content-security-policy']), /(^|;)\s*frame-ancestors '(self|none)'(;|$)/);
  assert.match(String(page.headers['x-frame-options']), /^(SAMEORIGIN|DENY)$/i);
});
