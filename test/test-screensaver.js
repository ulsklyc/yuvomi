/**
 * Test: Immich-Bildschirmschoner (#693)
 * Zweck: Die Route holt Fotos von einem fremden Server und reicht sie an jeden
 *        angemeldeten Browser weiter. Getestet wird deshalb, was OHNE Immich
 *        passieren muss: die Konfigurations-Endpunkte bleiben Admins
 *        vorbehalten, ein unkonfigurierter Server antwortet ruhig statt zu
 *        scheitern, und beide Ids (Album wie Asset) muessen eine UUID sein,
 *        bevor sie in einen ausgehenden Request geraten.
 *        Keine Suite darf Immich wirklich erreichen - jeder Pfad hier endet
 *        vor dem ersten ausgehenden Request.
 * Ausfuehren: node --test test/test-screensaver.js
 */

process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret';
// server/db.js initializes on import; select an isolated database before the
// dynamic route import so this suite can never touch a developer installation.
process.env.DB_PATH = ':memory:';

import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';

const { __test, default: screensaverRouter } = await import('../server/routes/screensaver.js');
const { defaultEmptyBody } = await import('../server/middleware/empty-body.js');
const { createErrorHandler } = await import('../server/middleware/error-handler.js');

let actor = { id: 1, role: 'admin' };
const app = express();
app.use(express.json());
app.use(defaultEmptyBody);
app.use((req, _res, next) => {
  req.authUserId = actor.id;
  req.authRole = actor.role;
  next();
});
// At its real prefix: validateRequest() reads the operation from the mount (#2810).
app.use('/api/v1/screensaver', screensaverRouter);
app.use(createErrorHandler({ warn: () => {}, error: () => {} }));
const server = app.listen(0, '127.0.0.1');
const baseUrl = await new Promise((r) => server.on('listening', () => r(`http://127.0.0.1:${server.address().port}`)));
test.after(() => server.close());

async function call(method, path, body) {
  const res = await fetch(`${baseUrl}/api/v1/screensaver${path}`, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try { json = await res.json(); } catch { /* leerer Body */ }
  return { status: res.status, body: json };
}

function withoutImmichEnv(fn) {
  const previous = {
    IMMICH_URL: process.env.IMMICH_URL,
    IMMICH_API_KEY: process.env.IMMICH_API_KEY,
    IMMICH_SCREENSAVER_ALBUM_ID: process.env.IMMICH_SCREENSAVER_ALBUM_ID,
  };
  for (const key of Object.keys(previous)) delete process.env[key];
  try {
    return fn();
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
}

test('Immich URL accepts server roots and URLs ending in /api', () => {
  assert.equal(__test.immichUrl('https://photos.example', '/search/random'), 'https://photos.example/api/search/random');
  assert.equal(__test.immichUrl('https://photos.example/api', '/search/random'), 'https://photos.example/api/search/random');
});

test('screensaver is disabled unless URL and API key are both configured', () => {
  withoutImmichEnv(() => {
    assert.equal(__test.config().enabled, false);
    process.env.IMMICH_URL = 'https://photos.example';
    assert.equal(__test.config().enabled, false);
    process.env.IMMICH_API_KEY = 'secret';
    assert.equal(__test.config().enabled, true);
  });
});

test('nur Admins sehen und aendern die Immich-Konfiguration', async () => {
  actor = { id: 2, role: 'member' };
  try {
    assert.equal((await call('GET', '/config')).status, 403);
    assert.equal((await call('PUT', '/config', { url: 'https://evil.example' })).status, 403);
    assert.equal((await call('POST', '/test')).status, 403);
  } finally {
    actor = { id: 1, role: 'admin' };
  }
});

test('ohne Konfiguration antwortet /photos ruhig statt zu scheitern', async () => {
  const r = await withoutImmichEnv(() => call('GET', '/photos'));
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.data, { enabled: false, photos: [] });
});

test('der Thumbnail-Proxy nimmt nur UUIDs an', async () => {
  // Seit #2810 prueft validateRequest() die Id vor dem 404 "nicht eingerichtet"
  // (test:validate-small-modules-b); hier der Weg mit Konfiguration.
  process.env.IMMICH_URL = 'https://photos.example';
  process.env.IMMICH_API_KEY = 'secret';
  try {
    // Ein Pfadsegment, das Immichs URL verlassen koennte, darf gar nicht erst
    // in den ausgehenden Request geraten.
    assert.equal((await call('GET', '/photos/..%2F..%2Fadmin')).status, 400);
    assert.equal((await call('GET', '/photos/not-a-uuid')).status, 400);
  } finally {
    delete process.env.IMMICH_URL;
    delete process.env.IMMICH_API_KEY;
  }
});

test('ein Foto aus Immich landet nicht im HTTP-Cache des Geraets', async () => {
  // Ein lokaler Schein-Immich statt des echten Servers: die Suite erreicht
  // weiterhin kein fremdes Netz, prueft aber den Weg bis zur Antwort.
  const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
  const fake = (await import('node:http')).createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'image/jpeg' });
    res.end(JPEG);
  });
  await new Promise((r) => fake.listen(0, '127.0.0.1', r));
  process.env.IMMICH_URL = `http://127.0.0.1:${fake.address().port}`;
  process.env.IMMICH_API_KEY = 'secret';
  try {
    const res = await fetch(`${baseUrl}/api/v1/screensaver/photos/0b4f5b2e-6f1a-4c3d-9e8f-1a2b3c4d5e6f`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'image/jpeg');
    // Familienfotos gehoeren nicht als Kopie in den Browser-Cache eines
    // Wandtablets, das jeder im Haushalt bedient.
    assert.equal(res.headers.get('cache-control'), 'no-store');
  } finally {
    delete process.env.IMMICH_URL;
    delete process.env.IMMICH_API_KEY;
    await new Promise((r) => fake.close(r));
  }
});

test('eine Album-Id, die keine UUID ist, wird verworfen statt weitergereicht', async () => {
  const invalid = await call('PUT', '/config', { albumId: 'alle-fotos' });
  assert.equal(invalid.status, 400);
  // Auch aus der Datenbank gelesen bleibt nur eine UUID stehen: der Wert geht
  // in den Body des Immich-Requests.
  assert.equal(__test.config().albumId, '');
});

// #1909: die Einstellungsseite sagt zu jedem Fall ihren eigenen Satz und liest
// dafuer nur den `reason`, nie den englischen `error`.
test('die abgewiesenen Eingaben beim Speichern nennen ihren Fall (#1909)', async () => {
  const url = await call('PUT', '/config', { url: 'photos.example' });
  assert.equal(url.status, 400);
  assert.equal(url.body.reason, 'immich_url_invalid');
  const album = await call('PUT', '/config', { albumId: 'alle-fotos' });
  assert.equal(album.status, 400);
  assert.equal(album.body.reason, 'immich_album_id_invalid');
  const key = await call('PUT', '/config', { apiKey: 'x'.repeat(1001) });
  assert.equal(key.status, 400);
  assert.equal(key.body.reason, 'immich_api_key_invalid');
});

test('der Verbindungstest nennt, warum er scheitert (#1909)', async () => {
  const unconfigured = await call('POST', '/test');
  assert.equal(unconfigured.status, 400);
  assert.equal(unconfigured.body.reason, 'immich_not_configured');

  // Ein lokaler Schein-Immich, der der Reihe nach antwortet.
  let status = 401;
  const fake = (await import('node:http')).createServer((_req, res) => {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end('{"message":"Invalid API key"}');
  });
  await new Promise((r) => fake.listen(0, '127.0.0.1', r));
  const port = fake.address().port;
  process.env.IMMICH_URL = `http://127.0.0.1:${port}`;
  process.env.IMMICH_API_KEY = 'secret';
  try {
    const refused = await call('POST', '/test');
    assert.equal(refused.status, 502);
    assert.equal(refused.body.reason, 'immich_api_key_rejected');
    status = 403;
    assert.equal((await call('POST', '/test')).body.reason, 'immich_api_key_rejected');

    status = 500;
    const failed = await call('POST', '/test');
    assert.equal(failed.status, 502);
    assert.equal(failed.body.reason, 'immich_http_status');
    assert.deepEqual(failed.body.params, { status: 500 });

    await new Promise((r) => fake.close(r));
    const unreachable = await call('POST', '/test');
    assert.equal(unreachable.status, 502);
    assert.equal(unreachable.body.reason, 'immich_unreachable');
  } finally {
    delete process.env.IMMICH_URL;
    delete process.env.IMMICH_API_KEY;
    if (fake.listening) await new Promise((r) => fake.close(r));
  }
});

// ── Wohin die Anfrage mit dem API-Schluessel gehen darf ─────────────────────

const PHOTO_ID = '0b4f5b2e-6f1a-4c3d-9e8f-1a2b3c4d5e6f';

/**
 * Ein lokaler Schein-Immich, der jede Anfrage aufschreibt.
 * @param {(res: import('node:http').ServerResponse, req: import('node:http').IncomingMessage) => void} answer
 */
async function fakeImmich(answer) {
  /** @type {{ url: string | undefined, key: string | string[] | undefined }[]} */
  const seen = [];
  const fake = (await import('node:http')).createServer((req, res) => {
    seen.push({ url: req.url, key: req.headers['x-api-key'] });
    answer(res, req);
  });
  await new Promise((r) => { fake.listen(0, '127.0.0.1', () => r(undefined)); });
  const { port } = /** @type {import('node:net').AddressInfo} */ (fake.address());
  return {
    seen,
    base: `http://127.0.0.1:${port}`,
    close: () => { fake.closeAllConnections(); return new Promise((r) => fake.close(r)); },
  };
}

test('mit gesperrtem Heimnetz erreicht eine in den Einstellungen gesetzte Adresse das Netz nicht', async () => {
  const immich = await fakeImmich((res) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('[]'); });
  try {
    assert.equal((await call('PUT', '/config', { url: immich.base, apiKey: 'secret' })).status, 200);
    assert.equal((await call('POST', '/test')).status, 200, 'ab Werk steht das Heimnetz offen');
    assert.equal(immich.seen.length, 1);

    process.env.IMMICH_ALLOW_PRIVATE_NETWORK = 'false';
    const blocked = await call('POST', '/test');
    assert.equal(blocked.status, 502);
    assert.equal(blocked.body.reason, 'immich_unreachable');
    assert.equal((await call('GET', '/photos')).status, 502);
    assert.equal((await call('GET', `/photos/${PHOTO_ID}`)).status, 502);
    assert.equal(immich.seen.length, 1, 'die Adresse darf keine Anfrage mehr sehen');

    // IMMICH_URL setzt der Betreiber, wie den Schalter: sie gilt weiter.
    process.env.IMMICH_URL = immich.base;
    assert.equal((await call('POST', '/test')).status, 200);
  } finally {
    delete process.env.IMMICH_ALLOW_PRIVATE_NETWORK;
    delete process.env.IMMICH_URL;
    await call('PUT', '/config', { url: '', clearApiKey: true });
    await immich.close();
  }
});

test('eine Weiterleitung traegt den API-Schluessel nicht zu einem anderen Server', async () => {
  const foreign = await fakeImmich((res) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('[]'); });
  const immich = await fakeImmich((res, req) => { res.writeHead(308, { Location: `${foreign.base}${req.url}` }); res.end(); });
  process.env.IMMICH_URL = immich.base;
  process.env.IMMICH_API_KEY = 'secret';
  try {
    const r = await call('POST', '/test');
    assert.equal(r.status, 502);
    assert.equal(r.body.reason, 'immich_http_status');
    assert.deepEqual(r.body.params, { status: 308 });
    assert.deepEqual(foreign.seen, []);
  } finally {
    delete process.env.IMMICH_URL;
    delete process.env.IMMICH_API_KEY;
    await immich.close();
    await foreign.close();
  }
});

test('ein API-Schluessel mit unzulaessigem Zeichen scheitert im Verbindungstest, nicht im Server', async () => {
  process.env.IMMICH_URL = 'http://127.0.0.1:2';
  process.env.IMMICH_API_KEY = 'schluessel\u{1F600}';
  try {
    const r = await call('POST', '/test');
    assert.equal(r.status, 502);
    assert.equal(r.body.reason, 'immich_unreachable');
  } finally {
    delete process.env.IMMICH_URL;
    delete process.env.IMMICH_API_KEY;
  }
});

test('der Wechsel von http auf https desselben Servers bleibt erlaubt', () => {
  const may = (/** @type {string} */ from, /** @type {string} */ to) => __test.staysOnServer(new URL(from), new URL(to));
  assert.equal(may('http://photos.example/api', 'https://photos.example/api'), true);
  assert.equal(may('https://photos.example/a', 'https://photos.example/b'), true);
  assert.equal(may('http://photos.example/api', 'https://photos.evil/api'), false);
  assert.equal(may('http://photos.example:2283/api', 'https://photos.example/api'), false, 'ein anderer Port ist ein anderer Dienst');
  assert.equal(may('https://photos.example/api', 'http://photos.example/api'), false);
});

// ── Shared album: every participant's photos, not just the key owner's (#2968) ──

const ALBUM_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const IMAGE_A = 'aaaaaaaa-1111-4111-8111-111111111111';
const IMAGE_B = 'bbbbbbbb-2222-4222-8222-222222222222';
const NOT_AN_IMAGE = 'cccccccc-3333-4333-8333-333333333333';

const TIME_BUCKET = '2026-01-01T00:00:00.000Z';

/**
 * A fake Immich that answers the two-step timeline (GET /timeline/buckets then
 * GET /timeline/bucket) with one bucket holding the given parallel arrays.
 * @param {string[]} id
 * @param {boolean[]} isImage
 */
function fakeImmichTimeline(id, isImage) {
  return fakeImmich((res, req) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    if ((req.url ?? '').startsWith('/api/timeline/buckets')) {
      res.end(JSON.stringify([{ timeBucket: TIME_BUCKET, count: id.length }]));
    } else {
      res.end(JSON.stringify({ id, isImage }));
    }
  });
}

test('mit einer Album-Id liest /photos die Zeitleiste des Albums, nicht die auf den Schluessel beschraenkte Zufallssuche', async () => {
  const immich = await fakeImmichTimeline([IMAGE_A, NOT_AN_IMAGE, IMAGE_B], [true, false, true]);
  try {
    assert.equal((await call('PUT', '/config', { url: immich.base, apiKey: 'secret', albumId: ALBUM_ID })).status, 200);
    const r = await call('GET', '/photos');
    assert.equal(r.status, 200);
    assert.equal(immich.seen.length, 2, 'die Eimer-Liste, dann der eine Eimer');
    assert.match(immich.seen[0].url ?? '', new RegExp(`^/api/timeline/buckets\\?albumId=${ALBUM_ID}$`));
    assert.match(immich.seen[1].url ?? '', new RegExp(`^/api/timeline/bucket\\?albumId=${ALBUM_ID}&timeBucket=`));
    assert.equal(immich.seen[1].key, 'secret');
    const ids = r.body.data.photos.map((/** @type {any} */ p) => p.id).sort();
    assert.deepEqual(ids, [IMAGE_A, IMAGE_B], 'the non-image entry is left out, not just the broken id check');
    const photo = r.body.data.photos.find((/** @type {any} */ p) => p.id === IMAGE_B);
    assert.deepEqual([photo.takenAt, photo.city, photo.country], [null, null, null], 'the timeline carries no date or place');
  } finally {
    await call('PUT', '/config', { url: '', albumId: '', clearApiKey: true });
    await immich.close();
  }
});

test('mit einer Album-Id prueft /test gegen den ersten Eimer der Zeitleiste', async () => {
  const immich = await fakeImmichTimeline([IMAGE_A, NOT_AN_IMAGE], [true, false]);
  try {
    assert.equal((await call('PUT', '/config', { url: immich.base, apiKey: 'secret', albumId: ALBUM_ID })).status, 200);
    const r = await call('POST', '/test');
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.data, { ok: true, photoCount: 1 });
    assert.equal(immich.seen.length, 2);
    assert.match(immich.seen[0].url ?? '', new RegExp(`^/api/timeline/buckets\\?albumId=${ALBUM_ID}$`));
  } finally {
    await call('PUT', '/config', { url: '', albumId: '', clearApiKey: true });
    await immich.close();
  }
});

test('eine leere Zeitleiste meldet keine Fotos, ohne den zweiten Eimer-Aufruf', async () => {
  const immich = await fakeImmich((res, req) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end((req.url ?? '').startsWith('/api/timeline/buckets') ? '[]' : '{}');
  });
  try {
    assert.equal((await call('PUT', '/config', { url: immich.base, apiKey: 'secret', albumId: ALBUM_ID })).status, 200);
    const r = await call('POST', '/test');
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.data, { ok: true, photoCount: 0 });
    assert.equal(immich.seen.length, 1, 'kein leerer Eimer vorhanden, der abgerufen werden koennte');
    assert.deepEqual((await call('GET', '/photos')).body.data, { enabled: true, photos: [] });
  } finally {
    await call('PUT', '/config', { url: '', albumId: '', clearApiKey: true });
    await immich.close();
  }
});

test('eine Album-Id, die der Server ablehnt, meldet denselben Fehler wie die Zufallssuche (#1909)', async () => {
  const immich = await fakeImmich((res) => { res.writeHead(401, { 'Content-Type': 'application/json' }); res.end('{}'); });
  try {
    assert.equal((await call('PUT', '/config', { url: immich.base, apiKey: 'secret', albumId: ALBUM_ID })).status, 200);
    const r = await call('POST', '/test');
    assert.equal(r.status, 502);
    assert.equal(r.body.reason, 'immich_api_key_rejected');
    assert.equal((await call('GET', '/photos')).status, 502);
  } finally {
    await call('PUT', '/config', { url: '', albumId: '', clearApiKey: true });
    await immich.close();
  }
});

test('ohne Album-Id bleibt /photos bei der Zufallssuche ueber die ganze Bibliothek', async () => {
  const immich = await fakeImmich((res) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('[]'); });
  try {
    assert.equal((await call('PUT', '/config', { url: immich.base, apiKey: 'secret' })).status, 200);
    assert.equal((await call('GET', '/photos')).status, 200);
    assert.equal(immich.seen.length, 1);
    assert.equal(immich.seen[0].url, '/api/search/random');
  } finally {
    await call('PUT', '/config', { url: '', clearApiKey: true });
    await immich.close();
  }
});
