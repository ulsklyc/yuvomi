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
const { buildOpenApiSpec } = await import('../server/openapi.js');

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

test('call_api_operation: a path parameter never changes which route is called', async () => {
  const calls = installFetchMock(() => jsonResponse({ ok: true }));
  try {
    const spec = /** @type {{ paths: Record<string, any> }} */ (buildOpenApiSpec(null, 'test'));
    let checked = 0;
    for (const [path, item] of Object.entries(spec.paths)) {
      const names = [...path.matchAll(/\{([^}]+)\}/g)].map((m) => m[1]);
      for (const method of ['post', 'put', 'patch', 'delete']) {
        if (!item[method] || item[method]['x-mcp-exclude']) continue;
        for (const name of names) {
          for (const value of ['.', '..', '', ['..'], []]) {
            const path_params = { ...Object.fromEntries(names.map((n) => [n, '7'])), [name]: value };
            const args = { method, path, path_params, payload: {} };
            const res = await toolCallWithHeaders('call_api_operation', args, {});
            const where = JSON.stringify(args);
            assert.deepEqual(calls.map((c) => c.url), [], `${where} must not reach the API`);
            assert.equal(res.result.isError, true, where);
            assert.match(res.result.content[0].text, /leads to a different route|Missing path parameter/, where);
            checked += 1;
          }
        }
      }
    }
    assert.ok(checked > 500, `only ${checked} calls checked`);
  } finally {
    global.fetch = realFetch;
  }
});

test('call_api_operation: a value that is the name of a neighbouring route is refused', async () => {
  const calls = installFetchMock(() => jsonResponse({ ok: true }));
  try {
    for (const [method, path, path_params] of /** @type {[string, string, Record<string, unknown>][]} */ ([
      ['DELETE', '/api/v1/calendar/{id}', { id: 'feed' }],
      ['DELETE', '/api/v1/calendar/{id}', { id: 'FEED' }],
      ['DELETE', '/api/v1/meals/{id}', { id: ['feed'] }],
      ['DELETE', '/api/v1/birthdays/{id}', { id: 'feed' }],
      ['DELETE', '/api/v1/auth/devices/{id}', { id: 'current' }],
      ['PUT', '/api/v1/quick-links/{id}', { id: 'order' }],
      ['PUT', '/api/v1/tasks/{id}/documents', { id: 'tags' }],
      ['GET', '/api/v1/calendar/{id}', { id: 'feed' }],
    ])) {
      const res = await toolCallWithHeaders('call_api_operation', { method, path, path_params, payload: {} }, {});
      const where = `${method} ${path} ${JSON.stringify(path_params)}`;
      assert.deepEqual(calls.map((c) => c.url), [], `${where} must not reach the API`);
      assert.match(res.result.content[0].text, /leads to a different route/, where);
    }
    // The same words where the route in front of them is the one that was named.
    for (const [method, path, path_params, url] of /** @type {[string, string, Record<string, unknown>, string][]} */ ([
      ['PUT', '/api/v1/tasks/tags/{tag}', { tag: 'documents' }, '/api/v1/tasks/tags/documents'],
      ['DELETE', '/api/v1/budget/categories/{key}', { key: 'series' }, '/api/v1/budget/categories/series'],
      ['DELETE', '/api/v1/tasks/tags/{tag}', { tag: 'feed' }, '/api/v1/tasks/tags/feed'],
      ['DELETE', '/api/v1/calendar/feed', {}, '/api/v1/calendar/feed'],
    ])) {
      calls.length = 0;
      const res = await toolCallWithHeaders('call_api_operation', { method, path, path_params, payload: {} }, {});
      assert.equal(res.result.isError, false, res.result.content?.[0]?.text);
      assert.deepEqual(calls.map((c) => c.url), [`${LOOPBACK}${url}`]);
    }
  } finally {
    global.fetch = realFetch;
  }
});

test('call_api_operation: dots, slashes and spaces inside a value stay one segment', async () => {
  const calls = installFetchMock(() => jsonResponse({ ok: true }));
  try {
    for (const [value, segment] of [['...', '...'], ['a..b', 'a..b'], ['.hidden', '.hidden'], ['Milch/Käse', 'Milch%2FK%C3%A4se'], ['a/..b/c.', 'a%2F..b%2Fc.'], ['50%', '50%25'], ['a%2Fb', 'a%252Fb'], ["it's (1)!*", "it's%20(1)!*"], [0, '0']]) {
      calls.length = 0;
      const res = await toolCallWithHeaders('call_api_operation', { method: 'DELETE', path: '/api/v1/tasks/tags/{tag}', path_params: { tag: value } }, {});
      assert.equal(res.result.isError, false, res.result.content?.[0]?.text);
      assert.deepEqual(calls.map((c) => c.url), [`${LOOPBACK}/api/v1/tasks/tags/${segment}`]);
    }
  } finally {
    global.fetch = realFetch;
  }
});

test('call_api_operation: no dot segment inside a value, also where a proxy decodes it', async () => {
  // MCP_INTERNAL_BASE_URL or BASE_URL may be a reverse proxy that decodes %2F and resolves "..".
  const calls = installFetchMock(() => jsonResponse({ ok: true }));
  try {
    for (const tag of ['../x', 'x/..', 'a/../b', './x', 'a/.', '/..', '..\\x', 'a\\..\\b', '%2e%2e', '%2E', '.%2e', '%2e%2e%2fx', '..%2Fx', 'a%5c..', 'a%5C%2e%2E%5Cb', ['a/../b'], '/', '//']) {
      const res = await toolCallWithHeaders('call_api_operation', { method: 'DELETE', path: '/api/v1/tasks/tags/{tag}', path_params: { tag } }, {});
      assert.deepEqual(calls.map((c) => c.url), [], `${JSON.stringify(tag)} must not reach the API`);
      assert.match(res.result.content[0].text, /leads to a different route/, JSON.stringify(tag));
    }
  } finally {
    global.fetch = realFetch;
  }
});

test('call_api_operation: a value with a slash never reaches a route below, also where a proxy decodes it', async () => {
  const calls = installFetchMock(() => jsonResponse({ ok: true }));
  try {
    for (const [method, path, path_params] of /** @type {[string, string, Record<string, unknown>][]} */ ([
      ['DELETE', '/api/v1/tasks/{id}', { id: '7/comments/3' }],
      ['DELETE', '/api/v1/tasks/{id}', { id: '7/Comments/3' }],
      ['DELETE', '/api/v1/tasks/{id}', { id: '7//comments/3/' }],
      ['DELETE', '/api/v1/calendar/{id}', { id: '7/occurrences/2027-01-05' }],
      ['PUT', '/api/v1/tasks/{id}', { id: '7/documents' }],
      ['PUT', '/api/v1/tasks/{id}', { id: 'tags/x' }],
      ['GET', '/api/v1/tasks/{id}', { id: '7/documents' }],
      ['GET', '/api/v1/calendar/{id}', { id: 'google/auth' }],
    ])) {
      const res = await toolCallWithHeaders('call_api_operation', { method, path, path_params, payload: {} }, {});
      const where = `${method} ${path} ${JSON.stringify(path_params)}`;
      assert.deepEqual(calls.map((c) => c.url), [], `${where} must not reach the API`);
      assert.match(res.result.content[0].text, /leads to a different route/, where);
    }
  } finally {
    global.fetch = realFetch;
  }
});

test('call_api_operation: a name with a slash is a value on every writing route', async () => {
  const calls = installFetchMock(() => jsonResponse({ ok: true }));
  try {
    const spec = /** @type {{ paths: Record<string, any> }} */ (buildOpenApiSpec(null, 'test'));
    const values = ['Milch/Käse', 'Obst/Gemüse/Bio', 'a/b/c/d', '1/2', 'und/oder', '/x', 'x/'];
    /** @type {string[]} */
    const refused = [];
    let checked = 0;
    /** @type {(method: string, path: string, path_params: Record<string, unknown>) => Promise<void>} */
    const call = async (method, path, path_params) => {
      calls.length = 0;
      await toolCallWithHeaders('call_api_operation', { method, path, path_params, payload: {} }, {});
      if (calls.length !== 1) refused.push(`${method} ${path} ${JSON.stringify(path_params)}`);
      checked += 1;
    };
    for (const [path, item] of Object.entries(spec.paths)) {
      const names = [...path.matchAll(/\{([^}]+)\}/g)].map((m) => m[1]);
      for (const method of ['post', 'put', 'patch', 'delete']) {
        if (!item[method] || item[method]['x-mcp-exclude']) continue;
        for (const name of names) {
          for (const value of values) await call(method, path, { ...Object.fromEntries(names.map((n) => [n, '7'])), [name]: value });
        }
      }
    }
    // Free text next to a route of the same words: a tag may be called this.
    for (const method of ['put', 'delete']) {
      for (const tag of ['comments/x', 'documents/7', 'feed/x']) await call(method, '/api/v1/tasks/tags/{tag}', { tag });
    }
    assert.deepEqual(refused, []);
    assert.ok(checked > 700, `only ${checked} calls checked`);
  } finally {
    global.fetch = realFetch;
  }
});

test('call_api_operation: a value that is no valid text is named, not an internal error', async () => {
  const calls = installFetchMock(() => jsonResponse({ ok: true }));
  try {
    const res = await toolCallWithHeaders('call_api_operation', { method: 'DELETE', path: '/api/v1/tasks/{id}', path_params: { id: '\ud800' } }, {});
    assert.equal(calls.length, 0);
    assert.match(res.result.content[0].text, /Path parameter id is not valid text/);
  } finally {
    global.fetch = realFetch;
  }
});
