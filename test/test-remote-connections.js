/**
 * Module: Connections to servers entered in the settings
 * Purpose: CalDAV, CardDAV, the older Apple connection, Paperless-ngx and Papra through their real
 *          adapters, against real HTTP and TLS servers on this machine: which addresses they
 *          connect to, how they follow a redirect, and what stays as it was with Node's fetch().
 *          Host names and their addresses come from test/helpers/fake-net.js.
 * Run: npm run test:remote-connections
 */
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { createServer as createTcpServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after, afterEach, beforeEach } from 'node:test';
import tls from 'node:tls';
import zlib from 'node:zlib';
import { startFakeDavServer } from './caldav-fake-server.js';
import { installFakeNet } from './helpers/fake-net.js';
import { createCalDAVClient, createCardDAVClient, isNetworkFailure } from '../server/utils/caldav-client.js';
import { remoteFailure } from '../server/utils/http.js';
import { createRemoteFetch, usesProxy } from '../server/utils/remote-fetch.js';
import { PaperlessAdapter } from '../server/services/dms/paperless.js';
import { PapraAdapter } from '../server/services/dms/papra.js';
import { _setHostnameLookup } from '../server/services/dms/guard.js';

// ── Servers ─────────────────────────────────────────────────────────────────
const dir = mkdtempSync(join(tmpdir(), 'yuvomi-remote-'));
const keyFile = join(dir, 'key.pem');
const certFile = join(dir, 'cert.pem');
execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=yuvomi-test',
  '-addext', 'subjectAltName=DNS:*.example.org,DNS:*.example.net,DNS:*.lan,DNS:localhost,IP:127.0.0.1',
  '-keyout', keyFile, '-out', certFile], { stdio: 'ignore' });
const TLS = { key: readFileSync(keyFile), cert: readFileSync(certFile) };
const defaultCas = tls.getCACertificates('default');
tls.setDefaultCACertificates([...defaultCas, TLS.cert.toString()]);

const PUBLIC = '93.184.216.34';
const PUBLIC_2 = '93.184.216.35';
const PRIVATE = '192.168.7.10';
const PRIVATE_2 = '10.9.8.7';
const METADATA = '169.254.169.254';

/** @typedef {{ method: string, url: string, headers: import('node:http').IncomingHttpHeaders, body: Buffer }} Seen */
/** @type {(() => Promise<unknown>)[]} */
const closers = [];
/** A server that keeps what it was asked. @param {(req: Seen, res: import('node:http').ServerResponse) => void} handler */
async function serve(handler, { secure = false } = {}) {
  /** @type {Seen[]} */
  const seen = [];
  const onRequest = (/** @type {any} */ req, /** @type {any} */ res) => {
    /** @type {Buffer[]} */
    const chunks = [];
    req.on('data', (/** @type {Buffer} */ c) => chunks.push(c));
    req.on('end', () => {
      const entry = { method: req.method, url: req.url, headers: req.headers, body: Buffer.concat(chunks) };
      seen.push(entry);
      handler(entry, res);
    });
  };
  const server = secure ? https.createServer(TLS, onRequest) : http.createServer(onRequest);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  closers.push(() => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }));
  return { seen, port: /** @type {import('node:net').AddressInfo} */ (server.address()).port };
}
const redirect = (/** @type {any} */ res, /** @type {number} */ status, /** @type {string} */ location) => { res.writeHead(status, { Location: location }); res.end('moved'); };
const sendJson = (/** @type {any} */ res, /** @type {unknown} */ body) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };

const dav = /** @type {any} */ (await startFakeDavServer());
/** Hands a request on to the DAV server, as a reverse proxy would. */
function toDav(/** @type {Seen} */ req, /** @type {any} */ res, { gzip = false, rewrite = (/** @type {string} */ xml) => xml } = {}) {
  const out = http.request(`${dav.origin}${req.url}`, { method: req.method, headers: { ...req.headers, 'accept-encoding': 'identity' } }, (answer) => {
    /** @type {Buffer[]} */
    const chunks = [];
    answer.on('data', (c) => chunks.push(c));
    answer.on('end', () => {
      const { 'content-length': _length, 'transfer-encoding': _te, ...headers } = answer.headers;
      let body = Buffer.from(rewrite(Buffer.concat(chunks).toString('utf8')));
      if (gzip) { headers['content-encoding'] = 'gzip'; if (body.length) body = zlib.gzipSync(body); }
      // No Content-Length: an empty body that calls itself gzip is what some proxies send.
      res.writeHead(answer.statusCode, headers);
      res.end(body);
    });
  });
  out.end(req.body);
}

const net = installFakeNet();
const metadata = await serve((_req, res) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{"secret":"metadata","results":[]}'); });
const internal = await serve((_req, res) => sendJson(res, { secret: 'internal', results: [] }));
const standing = closers.splice(0);

let calendar = '';
beforeEach(() => {
  net.reset();
  metadata.seen.length = 0;
  internal.seen.length = 0;
  net.host('metadata.lan', [METADATA], { 80: metadata.port });
  net.host('internal.lan', [PRIVATE_2], { 80: internal.port });
  dav.reset();
  calendar = dav.addCollection('family', { name: 'Family' });
  delete process.env.DMS_ALLOW_PRIVATE_NETWORK;
});
/** Ends the servers of a test, and with them every pooled connection to a name the next one reuses. */
async function endServers() {
  await Promise.all(closers.splice(0).map((close) => close()));
  await new Promise((resolve) => setTimeout(resolve, 5));
}
afterEach(async () => { _setHostnameLookup(null); await endServers(); });
after(async () => {
  net.restore();
  await dav.close();
  await Promise.all(standing.map((close) => close()));
  rmSync(dir, { recursive: true, force: true });
});

const paperless = (/** @type {string} */ url) => new PaperlessAdapter({ base_url: url, api_token: 'dms-token' });
const papra = (/** @type {string} */ url) => new PapraAdapter({ base_url: url, api_token: 'dms-token', org_id: 'org' });
const calAccount = (/** @type {string} */ url) => ({ caldav_url: url, username: 'u', password: 'app-pass' });
const basic = `Basic ${Buffer.from('u:app-pass').toString('base64')}`;
/** @param {Promise<unknown>} promise @returns {Promise<any>} */
async function refusal(promise) {
  const err = await promise.then(() => null, (e) => e);
  assert.ok(err, 'the request is refused');
  return err;
}
/** The class the settings show, and no address in any message on the way there. */
function assertBlocked(/** @type {any} */ err) {
  assert.deepEqual(remoteFailure(err), { reason: 'remote_unreachable', detail: 'blocked' });
  assert.equal(isNetworkFailure(err), true, 'a sync run waits, it does not give an entry up');
  for (let e = err; e; e = e.cause) assert.doesNotMatch(String(e.message), /\d+\.\d+\.\d+\.\d+|\[|\.lan/, 'no address in the message');
}

// ── Link-local ──────────────────────────────────────────────────────────────
for (const [name, target] of [['an address', `http://${METADATA}/latest/`], ['a name', 'http://metadata.lan/latest/']]) {
  test(`Paperless: a redirect to a link-local target (${name}) is refused and brings no content back`, async () => {
    const front = await serve((_req, res) => redirect(res, 302, target));
    net.host('dms.lan', [PRIVATE], { 80: front.port });
    assertBlocked(await refusal(paperless('http://dms.lan').fetchContent('1')));
    assertBlocked(await refusal(paperless('http://dms.lan').fetchThumbnail('1')));
    assert.equal(front.seen.length, 2);
    assert.equal(metadata.seen.length, 0, 'the target was never asked');
  });

  test(`Papra: the same for a file and for the connection test (${name})`, async () => {
    const front = await serve((_req, res) => redirect(res, 302, target));
    net.host('dms.lan', [PRIVATE], { 80: front.port });
    assertBlocked(await refusal(papra('http://dms.lan').fetchContent('1')));
    assert.deepEqual(await papra('http://dms.lan').testConnection(),
      { ok: false, status: 0, error: 'The DMS could not be reached.', reason: 'remote_unreachable', detail: 'blocked' });
    assert.equal(metadata.seen.length, 0);
  });
}

test('A link-local address is no target either when it is the one entered', async () => {
  for (const url of [`http://${METADATA}/`, 'http://metadata.lan/', 'http://[fe80::1]/', 'http://[::ffff:a9fe:a9fe]/']) {
    assert.equal((/** @type {any} */ (await paperless(url).testConnection())).detail, 'blocked', url);
    assert.equal((/** @type {any} */ (await papra(url).testConnection())).detail, 'blocked', url);
    assertBlocked(await refusal(createCalDAVClient(calAccount(url))));
    assertBlocked(await refusal(createCardDAVClient({ carddav_url: url, username: 'u', password: 'p' })));
  }
  assert.equal(metadata.seen.length, 0);
  assert.deepEqual(net.connections, []);
});

test('CalDAV and CardDAV: neither the discovery nor a listing follows a redirect to a link-local target', async () => {
  for (const make of [() => createCalDAVClient(calAccount('http://dav.lan/')), () => createCardDAVClient({ carddav_url: 'http://dav.lan/', username: 'u', password: 'p' })]) {
    const front = await serve((_req, res) => redirect(res, 307, `http://${METADATA}/`));
    net.host('dav.lan', [PRIVATE], { 80: front.port });
    assertBlocked(await refusal(make()));
    await endServers();
  }
  let moved = false;
  const front = await serve((req, res) => (moved && req.method === 'PROPFIND' ? redirect(res, 307, `http://${METADATA}/`) : toDav(req, res)));
  net.host('dav.lan', [PRIVATE], { 80: front.port });
  const client = await createCalDAVClient(calAccount('http://dav.lan/'));
  assert.equal((await client.fetchCalendars()).length, 1);
  moved = true;
  await refusal(client.fetchCalendars());
  assert.equal(metadata.seen.length, 0);
});

test('A name that also carries a link-local address keeps working through its other one', async () => {
  const front = await serve(toDav);
  net.host('nas.lan', ['fe80::1', PRIVATE], { 80: front.port });
  const client = await createCalDAVClient(calAccount('http://nas.lan/'));
  assert.equal((await client.fetchCalendars()).length, 1);
  assert.ok(net.connections.every((c) => c === `${PRIVATE}:80`), net.connections.join());
});

// ── From a public server into the home network ─────────────────────────────
test('A public DMS cannot redirect into the home network, a DMS at home can redirect within it', async () => {
  for (const target of ['http://internal.lan/x', `http://${PRIVATE_2}/x`]) {
    const front = await serve((_req, res) => redirect(res, 302, target));
    net.host('dms.example.org', [PUBLIC], { 80: front.port });
    assertBlocked(await refusal(paperless('http://dms.example.org').search('x')));
    assertBlocked(await refusal(papra('http://dms.example.org').search('x')));
    assert.equal(internal.seen.length, 0);

    net.host('dms.lan', [PRIVATE], { 80: front.port });
    assert.deepEqual(await paperless('http://dms.lan').search('x'), []);
    assert.equal(internal.seen.length, 1, 'home to home stays possible');
    internal.seen.length = 0;
    await endServers();
  }
});

test('A public DAV server cannot lead into the home network, by redirect, by /.well-known/ or by an address in its answer', async () => {
  /** @type {(req: Seen, res: any) => void} */
  const redirecting = (_req, res) => redirect(res, 307, 'http://internal.lan/');
  /** @type {(req: Seen, res: any) => void} */
  const wellKnown = (req, res) => (req.url.startsWith('/.well-known/') ? redirect(res, 301, 'http://internal.lan/dav/') : (res.writeHead(404), res.end()));
  /** @type {(req: Seen, res: any) => void} */
  const naming = (req, res) => toDav(req, res, { rewrite: (xml) => xml.replace('/principals/u/', 'http://internal.lan/principals/u/') });
  for (const handler of [redirecting, wellKnown, naming]) {
    const front = await serve(handler);
    net.host('dav.example.org', [PUBLIC], { 80: front.port });
    await refusal(createCalDAVClient(calAccount('http://dav.example.org/')));
    assert.equal(internal.seen.length, 0);
    await endServers();
  }
  const front = await serve(wellKnown);
  const inner = await serve(toDav);
  net.host('dav.lan', [PRIVATE], { 80: front.port });
  net.host('internal.lan', [PRIVATE_2], { 80: inner.port });
  // (/dav/ is not a collection of the fake server; it answers 404, tsdav goes on.)
  await createCalDAVClient(calAccount('http://dav.lan/')).catch(() => null);
  assert.ok(inner.seen.length > 0, 'home to home stays possible');
});

test('DMS_ALLOW_PRIVATE_NETWORK=false holds per connection: for a redirect and for a name that changes its address', async () => {
  process.env.DMS_ALLOW_PRIVATE_NETWORK = 'false';
  _setHostnameLookup(/** @type {any} */ (async () => [{ address: PUBLIC, family: 4 }]));
  const front = await serve((_req, res) => redirect(res, 302, 'http://internal.lan/x'));
  net.host('dms.example.org', [PUBLIC], { 80: front.port });
  assertBlocked(await refusal(paperless('http://dms.example.org').search('x')));
  // The check of the entered address saw a public one, the connection gets a private one.
  net.host('dms.example.org', [PRIVATE_2], { 80: internal.port });
  assertBlocked(await refusal(paperless('http://dms.example.org').search('x')));
  assertBlocked(await refusal(papra('http://dms.example.org').search('x')));
  assert.equal(internal.seen.length, 0);
});

test('An open connection of another account does not carry a request past the check', async () => {
  const shared = await serve((_req, res) => sendJson(res, { results: [] }));
  net.host('internal.lan', [PRIVATE_2], { 80: shared.port });
  await paperless('http://internal.lan').search('x');
  const front = await serve((_req, res) => redirect(res, 302, 'http://internal.lan/x'));
  net.host('dms.example.org', [PUBLIC], { 80: front.port });
  assertBlocked(await refusal(paperless('http://dms.example.org').search('x')));
  assert.equal(shared.seen.length, 1);
});

test('The refusal of the entered DMS address names no address', async () => {
  process.env.DMS_ALLOW_PRIVATE_NETWORK = 'false';
  _setHostnameLookup(/** @type {any} */ (async () => [{ address: PRIVATE, family: 4 }]));
  const result = /** @type {any} */ (await paperless('http://dms.example.org').testConnection());
  assert.match(result.error, /private address/);
  assert.match(result.error, /DMS_ALLOW_PRIVATE_NETWORK=true/);
  assert.ok(!result.error.includes(PRIVATE), result.error);
});

// ── https stays https ───────────────────────────────────────────────────────
test('DAV behind a proxy that names itself http: the account works, and nothing leaves over http', async () => {
  for (const [port, authority] of [[443, 'cloud.example.org'], [8443, 'cloud.example.org:8443']]) {
    for (const [what, handler] of /** @type {[string, (req: Seen, res: any) => void][]} */ ([
      ['/.well-known/', (req, res) => (req.url.startsWith('/.well-known/') ? redirect(res, 301, 'http://cloud.example.org/') : toDav(req, res))],
      ['a redirect', (req, res) => (req.url === '/' ? redirect(res, 301, `http://${authority}/principals/u/`) : toDav(req, res,
        { rewrite: (xml) => xml.replace(/<c:calendar-home-set>/, '<d:current-user-principal><d:href>/principals/u/</d:href></d:current-user-principal><c:calendar-home-set>') }))],
      ['its answers', (req, res) => toDav(req, res, { rewrite: (xml) => xml.replace(/<d:href>\//g, '<d:href>http://cloud.example.org/') })],
    ])) {
      const plain = await serve(toDav);
      const front = await serve(handler, { secure: true });
      net.host('cloud.example.org', [PUBLIC], { [port]: front.port, 80: plain.port });
      const client = await createCalDAVClient(calAccount(`https://${authority}/`));
      const [listed] = await client.fetchCalendars();
      assert.equal(listed?.displayName, 'Family', `${what}, port ${port}`);
      const put = await client.createCalendarObject({ calendar: listed, filename: 'a.ics', iCalString: 'BEGIN:VCALENDAR\r\nEND:VCALENDAR' });
      assert.equal(put.status, 201);
      assert.deepEqual(plain.seen, [], `${what}, port ${port}: nothing went out over http`);
      await endServers();
      dav.reset();
      calendar = dav.addCollection('family', { name: 'Family' });
    }
  }
});

test('DAV and DMS: a step down to http on another host is refused, with the credentials unsent', async () => {
  const other = await serve((_req, res) => sendJson(res, { results: [] }));
  net.host('other.example.net', [PUBLIC_2], { 80: other.port });
  const front = await serve((_req, res) => redirect(res, 302, 'http://other.example.net/x'), { secure: true });
  net.host('cloud.example.org', [PUBLIC], { 443: front.port });
  await refusal(paperless('https://cloud.example.org').search('x'));
  await refusal(papra('https://cloud.example.org').search('x'));
  await refusal(createCalDAVClient(calAccount('https://cloud.example.org/')));
  const err = await refusal(paperless('https://cloud.example.org').fetchContent('1'));
  assert.deepEqual(remoteFailure(err), { reason: 'remote_redirect_refused', detail: 'redirect' });
  assert.equal(other.seen.length, 0);
});

test('DMS: a redirect to http on the same host is followed over https, token included', async () => {
  const plain = await serve((_req, res) => sendJson(res, { results: [] }));
  const front = await serve((req, res) => (req.url === '/moved' ? sendJson(res, { results: [{ id: 4, title: 'Bill' }] }) : redirect(res, 301, 'http://cloud.example.org/moved')), { secure: true });
  net.host('cloud.example.org', [PUBLIC], { 443: front.port, 80: plain.port });
  assert.equal((await paperless('https://cloud.example.org').search('x'))[0].title, 'Bill');
  assert.equal(front.seen[1].headers.authorization, 'Token dms-token');
  assert.equal(plain.seen.length, 0);
});

test('An account entered with http still follows its server to https', async () => {
  const secure = await serve(toDav, { secure: true });
  const front = await serve((req, res) => redirect(res, 301, `https://cloud.example.org${req.url}`));
  net.host('cloud.example.org', [PUBLIC], { 443: secure.port, 80: front.port });
  const client = await createCalDAVClient(calAccount('http://cloud.example.org/'));
  assert.equal((await client.fetchCalendars()).length, 1);
});

// ── What stays as it was with fetch() ───────────────────────────────────────
test('A path that begins with two slashes stays a path of the entered host, named in an answer or by a redirect', async () => {
  const other = await serve((_req, res) => sendJson(res, {}), { secure: true });
  const front = await serve((req, res) => (req.url === '/start' ? redirect(res, 302, 'http://dav.example.org//evil.example.net/x?a=1') : sendJson(res, {})), { secure: true });
  net.host('dav.example.org', [PUBLIC], { 443: front.port });
  net.host('evil.example.net', [PUBLIC_2], { 443: other.port });
  const send = createRemoteFetch('https://dav.example.org/');
  for (const url of ['http://dav.example.org//evil.example.net/x?a=1', 'https://dav.example.org/start']) {
    await send(url, { headers: { Authorization: basic } });
    assert.equal(other.seen.length, 0, url);
    const last = /** @type {Seen} */ (front.seen.at(-1));
    assert.equal(last.url, '//evil.example.net/x?a=1');
    assert.equal(last.headers.authorization, basic, 'the same origin keeps the credentials');
  }
});

test('A server that was public when it was first asked does not become one in the home network', async () => {
  let address = PUBLIC;
  const front = await serve((_req, res) => { res.writeHead(200, { Connection: 'close' }); res.end('{}'); });
  net.host('dav.example.org', () => [address], { 80: front.port });
  const send = createRemoteFetch('http://dav.example.org/');
  await send('http://dav.example.org/a');
  address = PRIVATE;
  assertBlocked(await refusal(send('http://dav.example.org/b')));
  assert.equal(front.seen.length, 1);
  await createRemoteFetch('http://dav.example.org/')('http://dav.example.org/c');
  assert.equal(front.seen.length, 2, 'entered at home, it is asked there');
});

for (const [order, addresses] of /** @type {[string, string[]][]} */ ([['public first', [PUBLIC, PRIVATE]], ['private first', [PRIVATE, PUBLIC]]])) {
  test(`An entered name with a public and a private address is asked only at the private one (${order})`, async () => {
    const outside = await serve((_req, res) => redirect(res, 302, 'http://internal.lan/'));
    const inside = await serve((_req, res) => sendJson(res, { results: [] }));
    net.host('dms.example.org', addresses, { [PUBLIC]: { 80: outside.port }, [PRIVATE]: { 80: inside.port } });
    const answer = await createRemoteFetch('http://dms.example.org/')('http://dms.example.org/');
    assert.deepEqual(await answer.json(), { results: [] });
    assert.deepEqual([outside.seen.length, internal.seen.length], [0, 0], 'the outside server is never asked and leads nowhere');
    assert.deepEqual(net.connections, [`${PRIVATE}:80`]);
  });
}

test('A server that stood at home when it was first asked is not asked at a public address in the same run', async () => {
  let address = PRIVATE;
  const inside = await serve((_req, res) => { res.writeHead(200, { Connection: 'close' }); res.end('{}'); });
  const outside = await serve((_req, res) => redirect(res, 302, 'http://internal.lan/'));
  net.host('dav.example.org', () => [address], { [PRIVATE]: { 80: inside.port }, [PUBLIC]: { 80: outside.port } });
  const send = createRemoteFetch('http://dav.example.org/');
  await send('http://dav.example.org/a');
  address = PUBLIC;
  assertBlocked(await refusal(send('http://dav.example.org/b')));
  assert.deepEqual([outside.seen.length, internal.seen.length], [0, 0]);
});

test('A public server whose name gains a private address keeps being asked at the public one', async () => {
  let addresses = [PUBLIC];
  const outside = await serve((_req, res) => { res.writeHead(200, { Connection: 'close' }); res.end('{}'); });
  net.host('dav.example.org', () => addresses, { [PUBLIC]: { 80: outside.port }, [PRIVATE_2]: { 80: internal.port } });
  const send = createRemoteFetch('http://dav.example.org/');
  await send('http://dav.example.org/a');
  addresses = [PRIVATE_2, PUBLIC];
  await send('http://dav.example.org/b');
  assert.deepEqual([outside.seen.length, internal.seen.length], [2, 0]);
});

test('A NAS with a global IPv6 and a private IPv4 address is a server at home', async () => {
  const GUA = '2a02:8070:1::10';
  const nas = await serve((req, res) => (req.url === '/' ? redirect(res, 302, 'http://internal.lan/') : sendJson(res, {})));
  net.host('nas.example.org', [GUA, PRIVATE], { [PRIVATE]: { 80: nas.port } });
  const answer = await createRemoteFetch('http://nas.example.org/')('http://nas.example.org/');
  assert.equal((/** @type {any} */ (await answer.json())).secret, 'internal', 'it may lead to another server at home');
  assert.deepEqual(net.connections, [`${PRIVATE}:80`, `${PRIVATE_2}:80`]);
});

test('DNS64: an address that carries an IPv4 counts as that IPv4', async () => {
  const PUBLIC_64 = '64:ff9b::5db8:d822'; // 93.184.216.34
  const PRIVATE_64 = '64:ff9b::c0a8:70a'; // 192.168.7.10
  const outside = await serve((req, res) => (req.url === '/ok' ? sendJson(res, {}) : redirect(res, 302, 'http://internal.lan/')));
  net.host('dav.example.org', [PUBLIC_64], { 80: outside.port });
  const send = createRemoteFetch('http://dav.example.org/');
  assert.equal((await send('http://dav.example.org/ok')).status, 200, 'a public server stays usable');
  assertBlocked(await refusal(send('http://dav.example.org/')));
  assert.equal(internal.seen.length, 0, 'and is none at home');
  net.host('nas.example.org', [PRIVATE_64], { 80: outside.port });
  assert.equal((await createRemoteFetch('http://nas.example.org/')('http://nas.example.org/')).status, 200, 'a private one is');
  net.host('cloud.example.org', ['64:ff9b::a9fe:a9fe'], { 80: metadata.port });
  for (const url of ['http://cloud.example.org/', 'http://[64:ff9b::a9fe:a9fe]/', 'http://[64:ff9b::169.254.169.254]/']) {
    assertBlocked(await refusal(createRemoteFetch(url)(url)));
  }
  assert.equal(metadata.seen.length, 0);
});

test('A redirect names its target in raw UTF-8, as fetch() reads it', async () => {
  const front = await serve((req, res) => {
    if (req.url !== '/start') return sendJson(res, {});
    res.writeHead(302, { Location: Buffer.from('/Kalender/Müller/', 'utf8').toString('latin1') });
    res.end();
  });
  net.host('dav.lan', [PRIVATE], { 80: front.port });
  const answer = await createRemoteFetch('http://dav.lan/')('http://dav.lan/start');
  assert.equal(front.seen.at(-1)?.url, '/Kalender/M%C3%BCller/');
  assert.equal(answer.url, 'http://dav.lan/Kalender/M%C3%BCller/');
});

test('A clone keeps the address and the content, and so does its clone', async () => {
  const front = await serve((req, res) => (req.url === '/' ? redirect(res, 302, '/there') : sendJson(res, { a: 1 })));
  net.host('dav.lan', [PRIVATE], { 80: front.port });
  const answer = await createRemoteFetch('http://dav.lan/')('http://dav.lan/');
  const copies = [answer.clone().clone(), answer.clone(), answer];
  for (const copy of copies) {
    assert.deepEqual([copy.url, copy.redirected, copy.status], ['http://dav.lan/there', true, 200]);
    assert.deepEqual(await copy.json(), { a: 1 });
  }
});

test('Credentials stay with their origin when a redirect leaves it', async () => {
  const other = await serve((_req, res) => sendJson(res, { results: [] }), { secure: true });
  net.host('other.example.net', [PUBLIC_2], { 443: other.port });
  const front = await serve((_req, res) => redirect(res, 302, 'https://other.example.net/x'), { secure: true });
  net.host('cloud.example.org', [PUBLIC], { 443: front.port });
  await paperless('https://cloud.example.org').search('x');
  assert.equal(front.seen[0].headers.authorization, 'Token dms-token');
  assert.equal(other.seen.length, 1);
  assert.equal(other.seen[0].headers.authorization, undefined);
  assert.equal(other.seen[0].headers.accept, 'application/json; version=9');
});

test('iCloud shape: the calendars live on another public host than the entered one', async () => {
  const shard = await serve((req, res) => toDav(req, res, { rewrite: (xml) => xml.replace(/<d:href>\/cal/g, '<d:href>https://p1-dav.example.net/cal') }), { secure: true });
  net.host('p1-dav.example.net', [PUBLIC_2], { 443: shard.port });
  const front = await serve((req, res) => toDav(req, res, { rewrite: (xml) => xml.replace('/cal/', 'https://p1-dav.example.net/cal/') }), { secure: true });
  net.host('dav.example.org', [PUBLIC], { 443: front.port });
  const client = await createCalDAVClient(calAccount('https://dav.example.org/'));
  assert.deepEqual((await client.fetchCalendars()).map((/** @type {any} */ c) => c.url), ['https://p1-dav.example.net/cal/family/']);
  assert.ok(shard.seen.every((r) => r.headers.authorization === basic));
});

test('PROPFIND and PUT keep method and body over 301, 302, 307 and 308', async () => {
  for (const status of [301, 302, 307, 308]) {
    const front = await serve((req, res) => (req.url.startsWith('/dav/') ? toDav({ ...req, url: req.url.slice(4) }, res) : redirect(res, status, `/dav${req.url}`)));
    net.host('dav.lan', [PRIVATE], { 80: front.port });
    const client = await createCalDAVClient(calAccount('http://dav.lan/'));
    const [listed] = await client.fetchCalendars();
    assert.equal(listed?.displayName, 'Family', String(status));
    const made = await client.createCalendarObject({ calendar: listed, filename: `m${status}.ics`, iCalString: `BEGIN:VCALENDAR\r\nX-S:${status}\r\nEND:VCALENDAR` });
    assert.equal(made.status, 201);
    assert.ok(made.headers.get('etag'));
    assert.match(dav.getObject(calendar, `m${status}.ics`).data, new RegExp(`X-S:${status}`));
    const objects = await client.fetchCalendarObjects({ calendar: listed });
    assert.equal(objects.length, 1);
    dav.removeObject(calendar, `m${status}.ics`);
    await endServers();
  }
});

test('An upload keeps its form over 307, and a 302 after POST turns into a GET without body', async () => {
  const front = await serve((req, res) => {
    if (req.url === '/target') return sendJson(res, 'task-1');
    return redirect(res, status, '/target');
  });
  net.host('dms.lan', [PRIVATE], { 80: front.port });
  let status = 307;
  const file = /** @type {any} */ ({ buffer: Buffer.from([0, 1, 2, 255]), filename: 'ä bill.pdf', mime: 'application/pdf', title: 'Bill', tags: [3] });
  assert.deepEqual(await paperless('http://dms.lan').upload(file), { taskId: 'task-1' });
  const [first, second] = front.seen;
  assert.match(String(first.headers['content-type']), /^multipart\/form-data; boundary=/);
  assert.equal(Number(first.headers['content-length']), first.body.length);
  assert.equal(second.method, 'POST');
  assert.equal(second.headers['content-type'], first.headers['content-type']);
  assert.deepEqual(second.body, first.body);
  const form = await new Response(new Uint8Array(first.body), { headers: { 'content-type': String(first.headers['content-type']) } }).formData();
  assert.equal(form.get('title'), 'Bill');
  const sent = /** @type {File} */ (form.get('document'));
  assert.equal(sent.name, 'ä bill.pdf');
  assert.deepEqual(Buffer.from(await sent.arrayBuffer()), file.buffer);

  for (status of [301, 302, 303]) {
    front.seen.length = 0;
    await paperless('http://dms.lan').upload(file);
    assert.equal(front.seen[1].method, 'GET', String(status));
    assert.equal(front.seen[1].body.length, 0);
    assert.equal(front.seen[1].headers['content-type'], undefined);
  }
});

test('Digest: a server without Basic is still served', async () => {
  const md5 = (/** @type {string} */ s) => createHash('md5').update(s).digest('hex');
  const front = await serve((req, res) => {
    const sent = /** @type {Record<string, string>} */ (Object.fromEntries([...String(req.headers.authorization ?? '').matchAll(/(\w+)=(?:"([^"]*)"|([^,\s]+))/g)].map((m) => [m[1], m[2] ?? m[3]])));
    const want = md5(`${md5('u:dav:app-pass')}:n0nce:${sent.nc}:${sent.cnonce}:auth:${md5(`${req.method}:${req.url}`)}`);
    if (sent.response !== want) { res.writeHead(401, { 'WWW-Authenticate': 'Digest realm="dav", nonce="n0nce", qop="auth", algorithm=MD5' }); return res.end(); }
    return toDav(req, res);
  });
  net.host('dav.lan', [PRIVATE], { 80: front.port });
  const client = await createCalDAVClient(calAccount('http://dav.lan/'));
  const made = await client.createCalendarObject({ calendar: { url: 'http://dav.lan/cal/family/' }, filename: 'd.ics', iCalString: 'BEGIN:VCALENDAR\r\nEND:VCALENDAR' });
  assert.equal(made.status, 201);
});

test('Compressed answers are read, and an empty 201 or 204 that calls itself gzip is an empty answer', async () => {
  const front = await serve((req, res) => toDav(req, res, { gzip: true }));
  net.host('dav.lan', [PRIVATE], { 80: front.port });
  const client = await createCalDAVClient(calAccount('http://dav.lan/'));
  const [listed] = await client.fetchCalendars();
  const made = await client.createCalendarObject({ calendar: listed, filename: 'z.ics', iCalString: 'BEGIN:VCALENDAR\r\nEND:VCALENDAR' });
  assert.equal(made.status, 201);
  assert.equal(await made.text(), '');
  const [object] = await client.fetchCalendarObjects({ calendar: listed });
  assert.match(object.data, /VCALENDAR/);
  const gone = await client.deleteCalendarObject({ calendarObject: object });
  assert.equal(gone.status, 204);
});

test('The time limit ends a DMS request that hangs before or within its answer', async (t) => {
  const real = AbortSignal.timeout.bind(AbortSignal);
  t.mock.method(AbortSignal, 'timeout', () => real(80));
  const front = await serve((req, res) => { if (req.url.includes('/download/')) { res.writeHead(200, { 'Content-Length': '99' }); res.write('part'); } });
  net.host('dms.lan', [PRIVATE], { 80: front.port });
  assert.equal((/** @type {any} */ (await paperless('http://dms.lan').testConnection())).detail, 'timeout');
  assert.deepEqual(remoteFailure(await refusal(paperless('http://dms.lan').fetchContent('1'))), { reason: 'remote_unreachable', detail: 'timeout' });
});

test('An answer that breaks off is an error, not a short file', async () => {
  const front = await serve((_req, res) => { res.writeHead(200, { 'Content-Length': '99' }); res.write('part'); setTimeout(() => res.destroy(), 20); });
  net.host('dms.lan', [PRIVATE], { 80: front.port });
  const failure = remoteFailure(await refusal(paperless('http://dms.lan').fetchContent('1')));
  assert.equal(failure?.reason, 'remote_unreachable');
});

test('A redirect loop ends', async () => {
  const front = await serve((_req, res) => redirect(res, 302, '/again'));
  net.host('dms.lan', [PRIVATE], { 80: front.port });
  await refusal(paperless('http://dms.lan').search('x'));
  assert.ok(front.seen.length <= 21, String(front.seen.length));
});

test('A DMS file above the limit is refused while it is read', async () => {
  let sent = 0;
  const front = await serve((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/pdf' });
    const chunk = Buffer.alloc(1024 * 1024);
    const more = () => { while (sent < 160 && !res.destroyed) { sent += 1; if (!res.write(chunk)) return void res.once('drain', more); } res.end(); };
    more();
  });
  net.host('dms.lan', [PRIVATE], { 80: front.port });
  for (const adapter of [paperless('http://dms.lan'), papra('http://dms.lan')]) {
    sent = 0;
    const err = await refusal(adapter.fetchContent('1'));
    assert.match(err.message, /too large/);
    assert.ok(sent < 160, `stopped after ${sent} MB`);
  }
});

// ── Certificates and proxy, as the environment of the process sets them ─────
/** The adapters in a process of their own. @param {string} url @param {Record<string, string>} env */
function inChild(url, env, before = '', result = '') {
  const script = `${before}
    import { PaperlessAdapter } from ${JSON.stringify(new URL('../server/services/dms/paperless.js', import.meta.url).href)};
    const adapter = new PaperlessAdapter({ base_url: ${JSON.stringify(url)}, api_token: 't' });
    ${result}
    console.log(JSON.stringify(await adapter.testConnection()));`;
  const file = join(dir, 'child.mjs');
  writeFileSync(file, script);
  return new Promise((resolve, reject) => {
    execFile(process.execPath, [file], { env: { PATH: process.env.PATH, ...env } }, (err, stdout) => {
      if (err) reject(err); else resolve(JSON.parse(stdout));
    });
  });
}

test('NODE_EXTRA_CA_CERTS makes a self-signed server a known one, without it the certificate is refused', async () => {
  const front = await serve((_req, res) => sendJson(res, { results: [] }), { secure: true });
  const url = `https://localhost:${front.port}`;
  assert.deepEqual(await inChild(url, { NODE_EXTRA_CA_CERTS: certFile }), { ok: true, status: 200 });
  const refused = await inChild(url, {});
  assert.equal(refused.detail, 'DEPTH_ZERO_SELF_SIGNED_CERT');
});

test('NODE_USE_ENV_PROXY sends the connections through the proxy, and the target is still checked', async () => {
  /** @type {string[]} */
  const asked = [];
  let answer = (/** @type {any} */ _req, /** @type {any} */ res) => { sendJson(res, { results: [] }); };
  const proxy = http.createServer((req, res) => { asked.push(String(req.url)); answer(req, res); });
  await new Promise((resolve) => proxy.listen(0, '127.0.0.1', () => resolve(undefined)));
  closers.push(() => new Promise((resolve) => { proxy.closeAllConnections(); proxy.close(resolve); }));
  const port = /** @type {import('node:net').AddressInfo} */ (proxy.address()).port;
  // Through localhost: a proxy by name, on a private address of its own.
  const env = { NODE_USE_ENV_PROXY: '1', HTTP_PROXY: `http://localhost:${port}` };
  assert.deepEqual(await inChild('http://dms.example.invalid', env), { ok: true, status: 200 });
  assert.deepEqual(asked.length, 1);
  assert.equal((await inChild(`http://${METADATA}`, env)).detail, 'blocked');
  // By name no connection of ours looks the target up: only the check before the proxy sees it.
  const named = (/** @type {Record<string, string[]>} */ hosts, ports = {}) => `import { installFakeNet } from ${JSON.stringify(new URL('./helpers/fake-net.js', import.meta.url).href)};
    const fake = installFakeNet();
    for (const [name, addresses] of Object.entries(${JSON.stringify(hosts)})) fake.host(name, addresses, ${JSON.stringify(ports)});`;
  assert.equal((await inChild('http://metadata.lan', env, named({ 'metadata.lan': [METADATA] }))).detail, 'blocked');
  assert.equal(asked.length, 1);
  // Which address of a mixed name the proxy takes is not ours to see: it leads nowhere at home.
  answer = (_req, res) => redirect(res, 302, 'http://internal.lan/');
  const mixed = named({ 'dms.example.org': [PUBLIC, PRIVATE], 'internal.lan': [PRIVATE_2], localhost: ['127.0.0.1'] });
  assert.equal((await inChild('http://dms.example.org', env, mixed)).detail, 'blocked');
  assert.equal(asked.length, 2, 'the target of the redirect was never asked for');
  // The proxy looks a name up itself: one private address among public ones is enough to refuse a
  // redirect to it, one link-local address to refuse the name altogether.
  for (const target of [[PUBLIC_2, PRIVATE_2], [PRIVATE_2, PUBLIC_2]]) {
    /** @type {number} */
    const before = asked.length;
    const hosts = named({ 'dms.example.org': [PUBLIC], 'internal.lan': target, localhost: ['127.0.0.1'] });
    assert.equal((await inChild('http://dms.example.org', env, hosts)).detail, 'blocked', target.join());
    assert.equal(asked.length, before + 1, 'only the entered server was asked for');
  }
  // The name of a public server that gains a private address afterwards is refused as well.
  answer = (_req, res) => sendJson(res, { results: [] });
  const gains = named({ 'dms.example.org': [PUBLIC], localhost: ['127.0.0.1'] });
  asked.length = 0;
  const later = `if (!(await adapter.testConnection()).ok) throw new Error('first'); fake.host('dms.example.org', ['${PUBLIC}', '${PRIVATE}'], {});`;
  assert.equal((await inChild('http://dms.example.org', env, gains, later)).detail, 'blocked');
  assert.equal(asked.length, 1);
  const always = named({ 'dms.example.org': [PUBLIC, PRIVATE], localhost: ['127.0.0.1'] });
  assert.equal((await inChild('http://dms.example.org', env, always, `await adapter.testConnection();`)).ok, true, 'one that had it from the start is asked');
  // A name only the proxy can look up: whether it stands at home is unknown, so it does not lead there.
  answer = (_req, res) => redirect(res, 302, 'http://internal.lan/');
  asked.length = 0;
  const unknown = named({ 'internal.lan': [PRIVATE_2], localhost: ['127.0.0.1'] });
  assert.equal((await inChild('http://dms.example.org', env, unknown)).detail, 'blocked');
  assert.equal(asked.length, 1);
  // What NO_PROXY names is asked directly, by the rules of a direct connection.
  const nas = await serve((_req, res) => sendJson(res, { results: [] }));
  const direct = named({ 'nas.lan': ['fe80::1', PRIVATE] }, { 80: nas.port });
  assert.deepEqual(await inChild('http://nas.lan', { ...env, NO_PROXY: 'nas.lan' }, direct), { ok: true, status: 200 });
  const both = named({ 'nas.example.org': [PUBLIC, PRIVATE] }, { [PRIVATE]: { 80: nas.port } });
  assert.deepEqual(await inChild('http://nas.example.org', { ...env, NO_PROXY: '.example.org' }, both), { ok: true, status: 200 });
  assert.equal((await inChild('http://metadata.lan', { ...env, NO_PROXY: '*' }, named({ 'metadata.lan': [METADATA] }))).detail, 'blocked');
  assert.deepEqual([asked.length, nas.seen.length], [1, 2]);

  /** @type {number} */
  const before = asked.length;
  const half = named({ 'dms.example.org': [PUBLIC, METADATA], localhost: ['127.0.0.1'] });
  assert.equal((await inChild('http://dms.example.org', env, half)).detail, 'blocked');
  assert.equal(asked.length, before);
});

// usesProxy() reads Node's own rule from inside the agent. If Node moves it, the answer turns into
// "always the proxy" without an error, so it is held here against where the request really goes.
test('usesProxy() says what Node does, for every form of NO_PROXY', async () => {
  let asked = false;
  const seen = (/** @type {any} */ _req, /** @type {any} */ res) => { asked = true; res.end(); };
  const proxy = http.createServer(seen);
  proxy.on('connect', (_req, socket) => { asked = true; socket.destroy(); });
  const target = createTcpServer((socket) => socket.destroy());
  const ports = [];
  for (const listener of [proxy, target]) {
    await new Promise((resolve) => listener.listen(0, '127.0.0.1', () => resolve(undefined)));
    closers.push(() => new Promise((resolve) => { listener.close(resolve); }));
    ports.push(/** @type {import('node:net').AddressInfo} */ (listener.address()).port);
  }
  const [proxyPort, port] = ports;
  const at = `http://127.0.0.1:${proxyPort}`;
  /** Every name leads to this machine, so that a direct request reaches nobody else. @type {any} */
  const lookup = (/** @type {string} */ _name, /** @type {any} */ options, /** @type {any} */ done) =>
    (options.all ? done(null, [{ address: '127.0.0.1', family: 4 }]) : done(null, '127.0.0.1', 4));

  const answers = new Set();
  for (const noProxy of ['', '*', 'nas.lan', 'NAS.LAN', 'lan', '.lan', '*.lan', 'other.lan, nas.lan', 'other.lan nas.lan',
    `nas.lan:${port}`, 'nas.lan:1', 'nas.lan:80', '127.0.0.1', '127.0.0.1-127.0.0.9', '127.0.0.2-127.0.0.9', '::1', '[::1]']) {
    for (const url of [`http://nas.lan:${port}/`, 'http://nas.lan/', `https://nas.lan:${port}/`, `http://sub.nas.lan:${port}/`,
      `http://xnas.lan:${port}/`, `http://127.0.0.1:${port}/`, `http://[::1]:${port}/`]) {
      const { Agent, request } = url.startsWith('https') ? https : http;
      const agent = new Agent(/** @type {any} */ ({ proxyEnv: { HTTP_PROXY: at, HTTPS_PROXY: at, NO_PROXY: noProxy } }));
      asked = false;
      await new Promise((resolve) => {
        request(url, { agent, lookup }, (res) => { res.resume(); res.on('close', resolve); }).on('error', resolve).end();
      });
      agent.destroy();
      assert.equal(usesProxy(agent, new URL(url)), asked, `NO_PROXY="${noProxy}" ${url}`);
      answers.add(asked);
    }
  }
  assert.equal(answers.size, 2, 'both ways occur, so the comparison says something');
});
