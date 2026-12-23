/**
 * Tests: call_api_operation mit DELETE/PATCH/PUT und path_params/query (#2744)
 * Fokus: eigene Datei statt Erweiterung von test-mcp.js, das bereits an der
 *        oxlint-Obergrenze (max-lines) liegt. Nur die generische OpenAPI-
 *        Bruecke ist betroffen - `fetch` bleibt gemockt, ein echter Server
 *        ist dafuer nicht noetig.
 * Ausführen: npm run test:mcp-path-params-write
 */

process.env.DB_PATH = ':memory:';
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'mcp-path-params-write-test-secret';
process.env.MCP_INTERNAL_BASE_URL = 'http://127.0.0.1:1';

import { test } from 'node:test';
import assert from 'node:assert/strict';

const dbmod = await import('../server/db.js');
const db = dbmod.get();
const { handleMcpRequest } = await import('../server/mcp/protocol.js');

const uid = db.prepare(
  `INSERT INTO users (username, display_name, password_hash, avatar_color, role)
   VALUES ('admin', 'Anna', 'x', '#007AFF', 'admin')`
).run().lastInsertRowid;

const actor = { kind: 'token', userId: uid, role: 'admin' };
const LOOPBACK = process.env.MCP_INTERNAL_BASE_URL;

/**
 * @param {string} name
 * @param {any} args
 * @param {any} requestHeaders
 * @returns {Promise<any>}
 */
function toolCallWithHeaders(name, args, requestHeaders) {
  return handleMcpRequest(
    db, actor,
    { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
    () => {},
    { requestHeaders },
  );
}

const realFetch = global.fetch;
/** @param {(url: string, options: any) => any} handler */
function installFetchMock(handler) {
  /** @type {any[]} */
  const calls = [];
  global.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), options });
    return handler(String(url), options);
  };
  return calls;
}
/** @param {any} body */
function jsonResponse(body) {
  return {
    ok: true, status: 200,
    headers: { get: (/** @type {any} */ h) => (String(h).toLowerCase() === 'content-type' ? 'application/json' : null) },
    json: async () => body,
    text: async () => JSON.stringify(body),
    arrayBuffer: async () => Buffer.from(JSON.stringify(body)),
  };
}

// #2744: DELETE/PATCH/PUT mit path_params waren bis hierher nicht abgedeckt
// (der Fehler selbst reproduzierte sich am gebauten Server nicht - siehe
// jsonObjectArg() in server/mcp/tools.js fuer die Typkoerzierung, die ihn
// trotzdem verhindert, falls ein Client path_params als JSON-Text schickt).
for (const c of [
  { method: 'DELETE', operation_key: 'delete_pantry_by_itemid', path_params: { itemId: 45 },
    url: '/api/v1/pantry/45', data: { deleted: true } },
  { method: 'PATCH', operation_key: 'patch_pantry_by_itemid', path_params: { itemId: 45 },
    payload: { quantity: 2 }, url: '/api/v1/pantry/45', data: { id: 45, quantity: 2 } },
  { method: 'PUT', operation_key: 'put_pantry_locations_by_locid', path_params: { locId: 45 },
    payload: { name: 'Keller' }, url: '/api/v1/pantry/locations/45', data: { id: 45 } },
]) {
  test(`call_api_operation ${c.method}: rendert Path-Params in die URL${c.payload ? ' und sendet den Payload' : ''}`, async () => {
    const calls = installFetchMock(() => jsonResponse({ data: c.data }));
    try {
      /** @type {any} */
      const args = { operation_key: c.operation_key, path_params: c.path_params };
      if (c.payload) args.payload = c.payload;
      const res = await toolCallWithHeaders('call_api_operation', args, { authorization: 'Bearer test-token' });
      assert.equal(res.result.isError, false, res.result.content?.[0]?.text);
      assert.equal(calls[0].url, `${LOOPBACK}${c.url}`);
      assert.equal(calls[0].options.method, c.method);
      if (c.payload) assert.deepEqual(JSON.parse(calls[0].options.body), c.payload);
    } finally {
      global.fetch = realFetch;
    }
  });
}

// Dieselbe Typkoerzierung wie beim Payload (#599): ein Client, der jedes
// objektwertige Tool-Argument gleich behandelt, schickt path_params/query sonst
// als JSON-Text, und renderPath() suchte "itemId" auf einem String statt einem
// Objekt - "Missing path parameter", ohne dass path_params wirklich fehlte.
test('call_api_operation DELETE: string-serialisierte path_params werden geparst, nicht als fehlend gemeldet', async () => {
  const calls = installFetchMock(() => jsonResponse({ data: { deleted: true } }));
  try {
    const res = await toolCallWithHeaders(
      'call_api_operation',
      { operation_key: 'delete_pantry_by_itemid', path_params: '{"itemId":45}' },
      { authorization: 'Bearer test-token' },
    );
    assert.equal(res.result.isError, false, res.result.content?.[0]?.text);
    assert.equal(calls[0].url, `${LOOPBACK}/api/v1/pantry/45`);
  } finally {
    global.fetch = realFetch;
  }
});

test('call_api_operation: string-serialisierte query wird geparst', async () => {
  const calls = installFetchMock(() => jsonResponse({ data: { id: 42 } }));
  try {
    const res = await toolCallWithHeaders(
      'call_api_operation',
      { operation_key: 'get_tasks_by_id', path_params: { id: 42 }, query: '{"expand":"subtasks"}' },
      { authorization: 'Bearer test-token' },
    );
    assert.equal(res.result.isError, false, res.result.content?.[0]?.text);
    assert.equal(calls[0].url, `${LOOPBACK}/api/v1/tasks/42?expand=subtasks`);
  } finally {
    global.fetch = realFetch;
  }
});

test('call_api_operation: ungueltiges JSON in path_params meldet sich statt eines Fetches', async () => {
  const calls = installFetchMock(() => jsonResponse({}));
  try {
    const res = await toolCallWithHeaders(
      'call_api_operation',
      { operation_key: 'delete_pantry_by_itemid', path_params: 'not json' },
      { authorization: 'Bearer test-token' },
    );
    assert.equal(res.result.isError, true);
    assert.match(res.result.content[0].text, /path_params must be a JSON object/);
    assert.equal(calls.length, 0);
  } finally {
    global.fetch = realFetch;
  }
});

// Lesbares JSON, das kein Objekt ist, geht ebenso wenig hinaus: ein Array in
// `query` landete sonst als `?0=...` in der Adresse.
for (const field of ['path_params', 'query']) {
  for (const value of ['[1]', '45', 'null', JSON.stringify('{"itemId":45}'), [1]]) {
    test(`call_api_operation: ${field} = ${JSON.stringify(value)} ist kein Objekt und wird abgelehnt`, async () => {
      const calls = installFetchMock(() => jsonResponse({}));
      try {
        const res = await toolCallWithHeaders(
          'call_api_operation',
          { operation_key: 'delete_pantry_by_itemid', path_params: { itemId: 45 }, [field]: value },
          { authorization: 'Bearer test-token' },
        );
        assert.equal(res.result.isError, true);
        assert.match(res.result.content[0].text, new RegExp(`${field} must be a JSON object`));
        assert.equal(calls.length, 0);
      } finally {
        global.fetch = realFetch;
      }
    });
  }
}
