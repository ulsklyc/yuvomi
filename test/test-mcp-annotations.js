/**
 * Tests: title and annotations of the MCP tools, and `read_api_operation` (#4157)
 * Focus: a client decides from the hints whether a call may run without asking,
 *        so the value table is pinned here, for `tools/list` and for
 *        TOOL_DEFINITIONS. `read_api_operation` promises never to write and
 *        never to start a sign-in: every refusal is measured at a real HTTP
 *        listener standing in for the REST API, which must see no request at all.
 *        Own file because test-mcp.js sits at the oxlint limit (max-lines).
 * Run: npm run test:mcp-annotations
 */

process.env.DB_PATH = ':memory:';
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'mcp-annotations-test-secret';

import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

// After the env lines: server/db.js reads DB_PATH while loading.
const { get } = await import('../server/db.js');
const db = get();
const { handleMcpRequest } = await import('../server/mcp/protocol.js');
const { TOOL_DEFINITIONS, listToolDefinitions, READ_DENIED_PATHS } = await import('../server/mcp/tools.js');
const { buildOpenApiSpec } = await import('../server/openapi.js');

const actor = { kind: 'token', userId: 1, role: 'admin' };

/** @type {{ method?: string, url?: string, headers: http.IncomingHttpHeaders }[]} */
let requests = [];
const api = http.createServer((req, res) => {
  requests.push({ method: req.method, url: req.url, headers: req.headers });
  req.resume();
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify({ data: 'reached' }));
});
await new Promise((resolve) => api.listen(0, '127.0.0.1', () => resolve(null)));
process.env.MCP_INTERNAL_BASE_URL = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (api.address()).port}`;
test.after(() => { api.close(); db.close(); });
beforeEach(() => { requests = []; });

/**
 * @param {string} method
 * @param {object} [params]
 * @param {object} [requestHeaders]
 * @returns {Promise<any>}
 */
async function rpc(method, params, requestHeaders = { authorization: 'Bearer annotations-test' }) {
  /** @type {Error[]} */
  const internal = [];
  const res = await handleMcpRequest(db, actor, { jsonrpc: '2.0', id: 1, method, params }, (err) => internal.push(err), { requestHeaders });
  assert.deepEqual(internal, [], 'a refusal is a message, never an internal error');
  return res;
}

/** @param {object} args @param {object} [headers] */
const read = (args, headers) => rpc('tools/call', { name: 'read_api_operation', arguments: args }, headers);

/**
 * Refused with a message of the tool itself, and nothing reached the API.
 * @param {object} args
 * @param {RegExp} message
 */
async function assertRefused(args, message) {
  requests = [];
  const res = await read(args);
  const where = JSON.stringify(args);
  assert.deepEqual(requests.map((r) => `${r.method} ${r.url}`), [], `${where} must not reach the API`);
  assert.equal(res.result.isError, true, where);
  assert.match(res.result.content[0].text, message, where);
}

/** @returns {Promise<{ operation_key: string, method: string, path: string, path_parameters: string[] }[]>} */
async function operations() {
  const res = await rpc('tools/call', { name: 'list_api_operations', arguments: {} });
  return JSON.parse(res.result.content[0].text).operations;
}

// ── Title and annotations ────────────────────────────────────────────────────

/** @type {Record<string, [string, boolean, boolean, boolean, boolean]>} name -> title, readOnly, destructive, idempotent, openWorld */
const EXPECTED = {
  list_tasks: ['List tasks', true, false, true, false],
  list_shopping_items: ['List shopping items', true, false, true, false],
  list_upcoming_events: ['List upcoming events', true, false, true, false],
  create_task: ['Create task', false, false, false, false],
  add_shopping_item: ['Add shopping item', false, false, false, true],
  create_event: ['Create calendar event', false, false, false, true],
  update_task: ['Update task', false, true, true, true],
  complete_task: ['Complete task', false, false, true, true],
  check_shopping_item: ['Check shopping item', false, false, true, true],
  update_event: ['Update calendar event', false, true, true, true],
  list_meals: ['List planned meals', true, false, true, false],
  plan_meal: ['Plan meal', false, false, false, false],
  search: ['Search', true, false, true, false],
  list_api_operations: ['List API operations', true, false, true, false],
  get_api_operation: ['Get API operation details', true, false, true, false],
  read_api_operation: ['Read from the API', true, false, true, true],
  call_api_operation: ['Call any API operation', false, true, false, true],
};

const SOURCES = /** @type {[string, () => Promise<any[]>][]} */ ([
  ['tools/list', async () => (await rpc('tools/list')).result.tools],
  ['TOOL_DEFINITIONS', async () => TOOL_DEFINITIONS],
]);

for (const [source, load] of SOURCES) {
  test(`${source}: every tool has a title and four booleans, with the agreed values`, async () => {
    const tools = await load();
    assert.deepEqual(tools.map((t) => t.name).sort(), Object.keys(EXPECTED).sort());
    for (const tool of tools) {
      assert.ok(typeof tool.title === 'string' && tool.title.trim(), `${tool.name} needs a title`);
      const { title, ...hints } = tool.annotations ?? {};
      assert.deepEqual(Object.keys(hints).sort(), ['destructiveHint', 'idempotentHint', 'openWorldHint', 'readOnlyHint'], tool.name);
      for (const [hint, value] of Object.entries(hints)) assert.equal(typeof value, 'boolean', `${tool.name}.${hint}`);
      // 2025-06-18 has `title` on the tool, 2025-03-26 only in `annotations`; /mcp speaks both.
      assert.equal(title, tool.title, `${tool.name}: one title in both places`);
      assert.deepEqual(
        [tool.title, hints.readOnlyHint, hints.destructiveHint, hints.idempotentHint, hints.openWorldHint],
        EXPECTED[tool.name],
        tool.name,
      );
    }
  });
}

test('tools/list and TOOL_DEFINITIONS carry the same definitions', () => {
  assert.deepEqual(listToolDefinitions(), TOOL_DEFINITIONS);
});

test('read_api_operation offers no request body', () => {
  const tool = /** @type {any} */ (TOOL_DEFINITIONS.find((t) => t.name === 'read_api_operation'));
  assert.deepEqual(Object.keys(tool.inputSchema.properties).sort(), ['method', 'operation_key', 'path', 'path_params', 'query']);
});

// ── The deny list ────────────────────────────────────────────────────────────

const DENIED = [
  '/api/v1/auth/oidc/start',
  '/api/v1/auth/oidc/callback',
  '/api/v1/auth/oidc/link',
  '/api/v1/calendar/google/auth',
  '/api/v1/calendar/google/callback',
  '/api/v1/calendar/outlook/auth',
  '/api/v1/calendar/outlook/callback',
  '/api/v1/documents/storage/google-drive/auth',
  '/api/v1/documents/storage/google-drive/callback',
  // Answers that carry a credential, and the whole database.
  '/api/v1/backup/database-key',
  '/api/v1/backup/database',
  '/api/v1/calendar/feed',
  '/api/v1/calendar/calendars',
  '/api/v1/calendar/subscriptions',
  '/api/v1/health/cycle/feed',
  '/api/v1/birthdays/feed',
  '/api/v1/inventory/deadlines-feed',
  '/api/v1/meals/feed',
  '/api/v1/schedule/feed',
  '/api/v1/waste/feed',
  '/api/v1/waste/sources',
  '/api/v1/waste/sources/{id}',
  '/api/v1/notifications/channels',
];

test('the deny list is the agreed one, and every entry is a GET operation of the live spec', () => {
  assert.deepEqual([...READ_DENIED_PATHS].sort(), [...DENIED].sort());
  const { paths } = /** @type {{ paths: Record<string, any> }} */ (buildOpenApiSpec(null, 'test'));
  for (const path of READ_DENIED_PATHS) {
    assert.ok(paths[path]?.get, `${path} is no GET operation any more: was the route renamed? Then the deny list has to follow.`);
  }
  // A new `.../feed` route answers with its bearer URL like the seven others.
  const feeds = Object.keys(paths).filter((path) => paths[path].get && /^\/api\/v1\/.*[/-]feed$/.test(path));
  assert.ok(feeds.length >= 7, 'the feed routes are found');
  assert.deepEqual(feeds.filter((path) => !READ_DENIED_PATHS.has(path)), []);
});

test('read_api_operation refuses every deny-list entry, by key and by method and path, without a request', async () => {
  const all = await operations();
  for (const path of DENIED) {
    const operation = all.find((o) => o.method === 'GET' && o.path === path);
    assert.ok(operation, path);
    const path_params = Object.fromEntries(operation.path_parameters.map((name) => [name, '1']));
    await assertRefused({ operation_key: operation.operation_key, path_params }, /not available through read_api_operation/);
    await assertRefused({ method: 'GET', path, path_params }, /not available through read_api_operation/);
    await assertRefused({ method: 'get', path: path.slice(1), path_params }, /not available through read_api_operation/);
    // Express matches these two spellings as well; they are no operation of the spec.
    await assertRefused({ method: 'GET', path: `${path}/`, path_params }, /not found/);
    await assertRefused({ method: 'GET', path: path.toUpperCase(), path_params }, /not found/);
  }
});

test('read_api_operation refuses every GET outside /api/v1 without a request', async () => {
  const outside = (await operations()).filter((o) => o.method === 'GET' && !o.path.startsWith('/api/v1/'));
  for (const path of ['/mcp', '/docs', '/openapi.json', '/feed/calendar/{token}.ics']) {
    assert.ok(outside.some((o) => o.path === path), `${path} belongs to this check`);
  }
  for (const operation of outside) {
    await assertRefused({ operation_key: operation.operation_key, path_params: { token: 't' } }, /only reads operations under \/api\/v1/);
    await assertRefused({ method: 'GET', path: operation.path, path_params: { token: 't' } }, /only reads operations under \/api\/v1/);
  }
});

test('read_api_operation refuses every operation that is not a GET, without a request', async () => {
  const writing = (await operations()).filter((o) => o.method !== 'GET');
  assert.ok(writing.length > 100, 'the live spec has the writing operations');
  for (const operation of writing) {
    const path_params = Object.fromEntries(operation.path_parameters.map((name) => [name, '1']));
    await assertRefused({ operation_key: operation.operation_key, path_params }, /only runs GET operations/);
    await assertRefused({ method: operation.method, path: operation.path, path_params }, /only runs GET operations/);
  }
});

// ── The resolved path, not the template ──────────────────────────────────────

test('read_api_operation requests exactly the route that was checked', async () => {
  for (const id of ['..', '.']) {
    await assertRefused({ method: 'GET', path: '/api/v1/tasks/{id}/documents', path_params: { id } }, /leads to a different route/);
    await assertRefused({ method: 'GET', path: '/api/v1/tasks/{id}/documents', path_params: JSON.stringify({ id }) }, /leads to a different route/);
  }
  await assertRefused({
    method: 'GET', path: '/api/v1/modules/assets/{id}/{assetPath}', path_params: { id: '..', assetPath: '..' },
  }, /leads to a different route/);
});

test('read_api_operation holds the deny list for the resolved path, in every spelling', async () => {
  // MCP_INTERNAL_BASE_URL may be a reverse proxy, and some decode %2F on the way:
  // the slash inside a parameter then becomes a real one.
  // `feed` needs no proxy: Express takes /calendar/feed for the feed route.
  for (const id of ['feed', 'Calendars', '../waste/sources/7', 'google/auth', 'google/auth/', 'Google/AUTH', 'outlook/callback', 'x/../google/auth', '../auth/oidc/start', './google//auth']) {
    await assertRefused({ method: 'GET', path: '/api/v1/calendar/{id}', path_params: { id } }, /not available through read_api_operation|leads to a different route/);
  }
  await assertRefused({ method: 'GET', path: '/api/v1/calendar/{id}', path_params: { id: '../../../mcp' } }, /leads to a different route/);
});

test('read_api_operation refuses `refresh`, which makes a GET store what the other server answers', async () => {
  const { paths } = /** @type {{ paths: Record<string, any> }} */ (buildOpenApiSpec(null, 'test'));
  const refreshing = Object.keys(paths)
    .filter((path) => (paths[path].get?.parameters ?? []).some((/** @type {any} */ p) => p.in === 'query' && p.name === 'refresh'));
  assert.ok(refreshing.length >= 3, 'the refreshing routes are found');
  for (const path of refreshing) {
    const target = { method: 'GET', path, path_params: { id: '1' } };
    for (const query of [
      { refresh: true }, { refresh: 'true' }, { refresh: 1 }, { refresh: false }, { refresh: null }, { refresh: ['true'] }, { refresh: [] },
      { 'refresh[]': 'true' }, { 'refresh[0]': 'true' }, { Refresh: 'true' }, { page: 1, refresh: true }, '{"refresh":true}',
    ]) {
      await assertRefused({ ...target, query }, /does not take "refresh"/);
    }
    // The stored list stays readable.
    requests = [];
    assert.equal((await read(target)).result.isError, false, path);
    assert.equal(requests.length, 1, path);
  }
});

// ── What stays readable ──────────────────────────────────────────────────────

test('read_api_operation passes an allowed GET on, with the credentials and the query', async () => {
  const res = await read(
    { method: 'GET', path: '/api/v1/meals', query: { week: '2026-12-28', tag: ['a b', 'c&d'], none: null } },
    { authorization: 'Bearer secret', 'x-api-key': 'key', cookie: 'yuvomi.sid=abc', 'x-csrf-token': 'csrf' },
  );
  assert.equal(res.result.isError, false, res.result.content?.[0]?.text);
  assert.deepEqual(JSON.parse(res.result.content[0].text), { data: 'reached' });
  assert.equal(requests.length, 1);
  const [request] = requests;
  assert.equal(request.method, 'GET');
  const url = new URL(String(request.url), 'http://x');
  assert.equal(url.pathname, '/api/v1/meals');
  assert.deepEqual([...url.searchParams], [['week', '2026-12-28'], ['tag', 'a b'], ['tag', 'c&d']]);
  assert.equal(request.headers.authorization, 'Bearer secret');
  assert.equal(request.headers['x-api-key'], 'key');
  assert.equal(request.headers.cookie, 'yuvomi.sid=abc');
  assert.equal(request.headers['x-csrf-token'], 'csrf');
});

test('read_api_operation reaches every other GET under /api/v1, exactly once and at its own path', async () => {
  const readable = (await operations())
    .filter((o) => o.method === 'GET' && o.path.startsWith('/api/v1/') && !DENIED.includes(o.path));
  // These derive rows while reading or sit next to a refused route: the list must not grow over them.
  for (const path of ['/api/v1/meals', '/api/v1/birthdays', '/api/v1/budget', '/api/v1/auth/oidc/config',
    '/api/v1/calendar', '/api/v1/calendar/{id}', '/api/v1/backup/status', '/api/v1/waste/sources/{id}/mapping-profile/export']) {
    assert.ok(readable.some((o) => o.path === path), path);
  }
  // One GET has a route below it that is all parameters, so a slash is refused there.
  const below = '/api/v1/preferences/holidays/groups/{countryCode}';
  await assertRefused({ method: 'GET', path: below, path_params: { countryCode: 'a/b c' } }, /leads to a different route/);
  for (const operation of readable) {
    requests = [];
    const value = operation.path === below ? 'b c' : 'a/b c';
    const path_params = Object.fromEntries(operation.path_parameters.map((name) => [name, value]));
    const res = await read({ operation_key: operation.operation_key, path_params });
    assert.equal(res.result.isError, false, `${operation.path}: ${res.result.content?.[0]?.text}`);
    assert.deepEqual(requests.map((r) => `${r.method} ${r.url}`), [`GET ${operation.path.replace(/\{[^}]+\}/g, encodeURIComponent(value))}`]);
  }
});
