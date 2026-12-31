/**
 * Tests: the HTTP side of /mcp for protocol 2025-11-25 (#4165)
 * Focus: everything goes through the real server/index.js and a real socket,
 *        because these are transport rules: the MCP-Protocol-Version header,
 *        the Origin check, 405 with Allow, and the 404 under /.well-known.
 *        node:http instead of fetch: Host, Origin and repeated headers must
 *        reach the server exactly as written here.
 *        Own file because test-mcp.js sits at the oxlint limit (max-lines).
 * Run: npm run test:mcp-transport
 */

import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { startTestServer } from './server-ready.js';

const { server } = await startTestServer({
  name: 'mcp-transport',
  env: { SESSION_SECRET: 'mcp-transport-test-secret', TRUST_PROXY: 'loopback' },
});
const { get } = await import('../server/db.js');
const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
const OWN_HOST = `127.0.0.1:${port}`;

const db = get();
const userId = db.prepare(`
  INSERT INTO users (username, display_name, password_hash, avatar_color, role, family_role)
  VALUES ('mcp-owner', 'Owner', 'hash', '#007AFF', 'admin', 'parent')
`).run().lastInsertRowid;
const TOKEN = `yuvomi_test_transport_${crypto.randomBytes(8).toString('hex')}`;
db.prepare(`
  INSERT INTO api_tokens (name, token_hash, token_prefix, created_by, scopes)
  VALUES ('mcp', ?, 'yuvomi_test', ?, NULL)
`).run(crypto.createHash('sha256').update(TOKEN).digest('hex'), userId);

const PUBLIC_URL = 'https://family.example.com';
beforeEach(() => { process.env.BASE_URL = PUBLIC_URL; });

/**
 * @param {string} method
 * @param {string} path
 * @param {{ headers?: Record<string, string | string[]>, body?: unknown }} [options]
 * @returns {Promise<{ status: number | undefined, headers: http.IncomingHttpHeaders, text: string, json: any }>}
 */
function send(method, path, { headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : JSON.stringify(body);
    const req = http.request({
      host: '127.0.0.1', port, method, path,
      headers: {
        ...(payload === null ? {} : { 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(payload)) }),
        ...headers,
      },
    }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { text += chunk; });
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(text); } catch { /* not JSON: `text` says what it was */ }
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    req.on('error', reject);
    req.end(payload ?? undefined);
  });
}

/** @param {string} method @param {Record<string, string | string[]>} [headers] @param {unknown} [body] */
const mcp = (method, headers = {}, body = undefined) => send(method, '/mcp', { headers: { Authorization: `Bearer ${TOKEN}`, ...headers }, body });
/** @param {string} method @param {object} [params] @param {string | number} [id] */
const rpc = (method, params = {}, id = 1) => ({ jsonrpc: '2.0', id, method, params });

const VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];

// ── Protocol version ─────────────────────────────────────────────────────────

test('initialize agrees on 2025-11-25 and on every older version, unknown ones get the newest', async () => {
  for (const version of VERSIONS) {
    const res = await mcp('POST', {}, rpc('initialize', { protocolVersion: version }));
    assert.equal(res.status, 200);
    assert.equal(res.json.result.protocolVersion, version);
  }
  const unknown = await mcp('POST', {}, rpc('initialize', { protocolVersion: '1999-01-01' }));
  assert.equal(unknown.json.result.protocolVersion, '2025-11-25');
});

test('a supported version header and a missing one are both let through', async () => {
  for (const version of VERSIONS) {
    const res = await mcp('POST', { 'MCP-Protocol-Version': version }, rpc('tools/list'));
    assert.equal(res.status, 200, version);
    assert.ok(res.json.result.tools.length > 0, version);
  }
  const missing = await mcp('POST', {}, rpc('tools/list'));
  assert.equal(missing.status, 200);
  assert.ok(missing.json.result.tools.length > 0);
});

test('an unsupported version header is a 400 that names the supported versions and the request', async () => {
  const res = await mcp('POST', { 'MCP-Protocol-Version': '1999-01-01' }, rpc('ping', {}, 'req-7'));
  assert.equal(res.status, 400);
  assert.deepEqual(res.json, {
    jsonrpc: '2.0',
    id: 'req-7',
    error: { code: -32000, message: `Bad Request: Unsupported protocol version: 1999-01-01 (supported versions: ${VERSIONS.join(', ')})` },
  });
  // Without a usable id: null, never an invented one.
  for (const body of [{ jsonrpc: '2.0', method: 'notifications/initialized' }, [rpc('ping')], { ...rpc('ping'), id: { a: 1 } }]) {
    const refused = await mcp('POST', { 'MCP-Protocol-Version': '1999-01-01' }, body);
    assert.equal(refused.status, 400, JSON.stringify(body));
    assert.equal(refused.json.id, null, JSON.stringify(body));
  }
  // Holds for GET and DELETE too: "a request with an unsupported version".
  for (const method of ['GET', 'DELETE']) {
    assert.equal((await mcp(method, { 'MCP-Protocol-Version': '1999-01-01' })).status, 400, method);
  }
});

test('repeated, empty and oversized version headers are refused, the echo stays short', async () => {
  const repeated = await mcp('POST', { 'MCP-Protocol-Version': ['2025-11-25', '2025-11-25'] }, rpc('ping'));
  assert.equal(repeated.status, 400);
  assert.match(repeated.json.error.message, /version: 2025-11-25, 2025-11-25 \(/);
  assert.equal((await mcp('POST', { 'MCP-Protocol-Version': '' }, rpc('ping'))).status, 400);
  const long = await mcp('POST', { 'MCP-Protocol-Version': 'x'.repeat(5000) }, rpc('ping'));
  assert.equal(long.status, 400);
  assert.ok(long.json.error.message.length < 250, `${long.json.error.message.length} characters`);
  assert.match(long.json.error.message, /supported versions: 2025-11-25/);
});

test('initialize negotiates in the body, its header is not looked at', async () => {
  const res = await mcp('POST', { 'MCP-Protocol-Version': '2026-07-28' }, rpc('initialize', { protocolVersion: '2025-11-25' }));
  assert.equal(res.status, 200);
  assert.equal(res.json.result.protocolVersion, '2025-11-25');
});

test('the connection sequence of Claude Code 2.1.358 (measured) ends in the tool list', async () => {
  const probe = await mcp('POST', { 'MCP-Protocol-Version': '2026-07-28' }, rpc('server/discover', {}, 0));
  assert.equal(probe.status, 400, 'only the 400 makes the client fall back to initialize');
  assert.equal(probe.json.id, 0);

  const init = await mcp('POST', {}, rpc('initialize', {
    protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'claude-code', version: '2.1.358' },
  }, 0));
  assert.equal(init.status, 200);
  assert.equal(init.json.result.protocolVersion, '2025-11-25');

  const agreed = { 'MCP-Protocol-Version': '2025-11-25' };
  const initialized = await mcp('POST', agreed, { jsonrpc: '2.0', method: 'notifications/initialized' });
  assert.equal(initialized.status, 202);
  assert.equal(initialized.text, '');

  const stream = await mcp('GET', { ...agreed, Accept: 'text/event-stream' });
  assert.equal(stream.status, 405);

  const tools = await mcp('POST', agreed, rpc('tools/list', {}, 1));
  assert.equal(tools.status, 200);
  assert.ok(tools.json.result.tools.some((/** @type {{ name: string }} */ tool) => tool.name === 'list_tasks'));
});

// ── Origin ───────────────────────────────────────────────────────────────────

/** @param {string | string[]} origin @param {string} [host] */
const pingFrom = (origin, host = OWN_HOST) => mcp('POST', { Origin: origin, Host: host }, rpc('ping'));

test('no Origin, the origin of BASE_URL and the host of the request are let through', async () => {
  assert.equal((await mcp('POST', {}, rpc('ping'))).status, 200, 'no Origin');
  assert.equal((await pingFrom(PUBLIC_URL)).status, 200, 'BASE_URL');
  assert.equal((await pingFrom(`http://${OWN_HOST}`)).status, 200, 'request host');
  // Behind a TLS proxy the app sees http; the scheme must not decide.
  assert.equal((await pingFrom('https://yuvomi.lan', 'yuvomi.lan')).status, 200, 'TLS proxy');
  assert.equal((await pingFrom('https://yuvomi.lan', 'yuvomi.lan:443')).status, 200, 'default port in Host');
  assert.equal((await pingFrom('http://yuvomi.lan', 'Yuvomi.LAN:80')).status, 200, 'default port and case');
  assert.equal((await pingFrom('http://192.168.1.5:3000', '192.168.1.5:3000')).status, 200, 'LAN address next to BASE_URL');
  assert.equal((await pingFrom('http://[fd00::5]:3000', '[fd00::5]:3000')).status, 200, 'IPv6');
});

test('BASE_URL may carry a path, and a broken or empty one never throws', async () => {
  process.env.BASE_URL = `${PUBLIC_URL}/yuvomi/`;
  assert.equal((await pingFrom(PUBLIC_URL)).status, 200);
  for (const value of ['not a url', '', 'family.example.com']) {
    process.env.BASE_URL = value;
    assert.equal((await pingFrom(PUBLIC_URL)).status, 403, `BASE_URL=${value}`);
    assert.equal((await pingFrom(`http://${OWN_HOST}`)).status, 200, `BASE_URL=${value}`);
  }
});

test('a foreign origin is a 403 in JSON-RPC form without an id', async () => {
  const res = await pingFrom('https://evil.example');
  assert.equal(res.status, 403);
  assert.equal(res.json.jsonrpc, '2.0');
  assert.equal(res.json.id, null);
  assert.equal(res.json.error.code, -32000);

  for (const origin of [
    'null', '', 'garbage', `${PUBLIC_URL}.evil.example`, 'http://family.example.com', `${PUBLIC_URL}:8443`,
    `${PUBLIC_URL}/`, `${PUBLIC_URL}@evil.example`, `${PUBLIC_URL}, https://evil.example`,
    'chrome-extension://abcdefghijklmnop', `http://127.0.0.1:${port + 1}`,
  ]) {
    assert.equal((await pingFrom(origin)).status, 403, JSON.stringify(origin));
  }
  assert.equal((await pingFrom([PUBLIC_URL, PUBLIC_URL])).status, 403, 'a repeated header is not one origin');
});

test('the origin is checked for every method, before the body and before the version', async () => {
  const foreign = { Origin: 'https://evil.example' };
  for (const method of ['GET', 'DELETE', 'PUT']) assert.equal((await mcp(method, foreign)).status, 403, method);
  assert.equal((await mcp('POST', foreign)).status, 403, 'no body');
  assert.equal((await mcp('POST', { ...foreign, 'MCP-Protocol-Version': '1999-01-01' }, rpc('ping'))).status, 403);
  assert.equal((await mcp('POST', foreign, rpc('initialize'))).status, 403, 'initialize is exempt from the version only');
});

test('X-Forwarded-Host does not make an origin a known one', async () => {
  const res = await mcp('POST', { Origin: 'https://evil.example', 'X-Forwarded-Host': 'evil.example' }, rpc('ping'));
  assert.equal(res.status, 403);
});

test('sign-in stays in front: without a token it is a 401, whatever the headers say', async () => {
  /** @type {Record<string, string>[]} */
  const cases = [{}, { Origin: 'https://evil.example' }, { 'MCP-Protocol-Version': '1999-01-01' }];
  for (const headers of cases) {
    assert.equal((await send('POST', '/mcp', { headers, body: rpc('ping') })).status, 401, JSON.stringify(headers));
  }
});

// ── Methods ──────────────────────────────────────────────────────────────────

test('GET and DELETE are a 405 that names POST', async () => {
  for (const method of ['GET', 'DELETE']) {
    const res = await mcp(method);
    assert.equal(res.status, 405, method);
    assert.equal(res.headers.allow, 'POST', method);
    assert.equal(res.json?.error?.code, -32000, method);
  }
});

// ── /.well-known ─────────────────────────────────────────────────────────────

test('/.well-known without a handler is a JSON 404 for every method, never the app shell', async () => {
  for (const path of ['/.well-known', '/.well-known/x', '/.well-known/oauth-protected-resource/mcp', '/.well-known/openid-configuration', '/.well-known/a.json']) {
    for (const [method, accept] of [['GET', 'text/html'], ['GET', '*/*'], ['POST', 'application/json'], ['DELETE', '*/*']]) {
      const res = await send(method, path, { headers: { Accept: accept } });
      assert.equal(res.status, 404, `${method} ${path} (${accept})`);
      assert.deepEqual(res.json, { error: 'Not found.', code: 404 }, `${method} ${path} (${accept})`);
    }
  }
  // Only this root: another unknown address still belongs to the app.
  assert.notDeepEqual((await send('GET', '/well-known/x', { headers: { Accept: 'text/html' } })).json, { error: 'Not found.', code: 404 });
});
