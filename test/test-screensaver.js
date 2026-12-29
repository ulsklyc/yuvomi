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
      res.end(JSON.stringify({
        id,
        isImage,
        fileCreatedAt: id.map(() => '2026-01-31T23:30:00.000'),
        localOffsetHours: id.map(() => 5.5),
        city: id.map((one) => (one === IMAGE_B ? null : 'Pune')),
        country: id.map((one) => (one === IMAGE_B ? null : 'India')),
      }));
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
    const photo = (/** @type {string} */ id) => r.body.data.photos.find((/** @type {any} */ p) => p.id === id);
    assert.deepEqual(photo(IMAGE_A), { id: IMAGE_A, takenAt: '2026-02-01T05:00:00.000Z', takenOn: '2026-02-01', city: 'Pune', country: 'India' },
      'the clock time of the place, like localDateTime of the library search');
    assert.deepEqual([photo(IMAGE_B).city, photo(IMAGE_B).country], [null, null]);
  } finally {
    await call('PUT', '/config', { url: '', albumId: '', clearApiKey: true });
    await immich.close();
  }
});

test('the library search names the day at the place of the photo, and none where Immich only gives UTC (#4117)', async () => {
  const immich = await fakeImmich((res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify([
      { id: IMAGE_A, localDateTime: '2026-01-31T23:30:00.000Z', fileCreatedAt: '2026-01-31T22:30:00.000Z' },
      { id: IMAGE_B, fileCreatedAt: '2026-01-31T23:30:00.000Z' },
      { id: NOT_AN_IMAGE, localDateTime: 'yesterday' },
    ]));
  });
  try {
    assert.equal((await call('PUT', '/config', { url: immich.base, apiKey: 'secret' })).status, 200);
    const { photos } = (await call('GET', '/photos')).body.data;
    assert.deepEqual(photos.map((/** @type {any} */ p) => [p.takenAt, p.takenOn]), [
      ['2026-01-31T23:30:00.000Z', '2026-01-31'],
      ['2026-01-31T23:30:00.000Z', null],
      ['yesterday', null],
    ]);
  } finally {
    await call('PUT', '/config', { url: '', albumId: '', clearApiKey: true });
    await immich.close();
  }
});

test('a month without offsets names no day: its times are UTC (#4117)', async () => {
  const immich = await fakeImmich((res, req) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify((req.url ?? '').startsWith('/api/timeline/buckets')
      ? [{ timeBucket: TIME_BUCKET, count: 1 }]
      : { id: [IMAGE_A], isImage: [true], fileCreatedAt: ['2026-01-31T23:30:00.000'] }));
  });
  try {
    assert.equal((await call('PUT', '/config', { url: immich.base, apiKey: 'secret', albumId: ALBUM_ID })).status, 200);
    const [photo] = (await call('GET', '/photos')).body.data.photos;
    assert.deepEqual([photo.takenAt, photo.takenOn], ['2026-01-31T23:30:00.000Z', null]);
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

/**
 * A fake Immich whose album has these months. `answer` may take a month over.
 * @param {{ ids: string[], isImage?: boolean }[]} months
 * @param {(res: any, month: number) => boolean} [answer]
 */
function fakeImmichMonths(months, answer = () => false) {
  const key = (/** @type {number} */ i) => `${2026 - Math.floor(i / 12)}-${String(12 - (i % 12)).padStart(2, '0')}-01`;
  return fakeImmich((res, req) => {
    const wanted = new URL(req.url ?? '', 'http://immich').searchParams.get('timeBucket');
    const month = months.findIndex((_, i) => key(i) === wanted);
    if (month >= 0 && answer(res, month)) return;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    if (month < 0) {
      res.end(JSON.stringify(months.map((one, i) => ({ timeBucket: key(i), count: one.ids.length }))));
      return;
    }
    const { ids, isImage = true } = months[month];
    res.end(JSON.stringify({ id: ids, isImage: ids.map(() => isImage) }));
  });
}

let lastPhoto = 0;
const newIds = (/** @type {number} */ count) => Array.from({ length: count },
  () => `aaaaaaaa-1111-4111-8111-${String(lastPhoto += 1).padStart(12, '0')}`);

/** @param {{ base: string, close: () => Promise<unknown> }} immich @param {() => Promise<void>} run */
async function withAlbum(immich, run) {
  try {
    assert.equal((await call('PUT', '/config', { url: immich.base, apiKey: 'secret', albumId: ALBUM_ID })).status, 200);
    await run();
  } finally {
    await call('PUT', '/config', { url: '', albumId: '', clearApiKey: true });
    await immich.close();
  }
}

test('a long album: every month gets its turn, old ones too, and a start costs a bounded number of requests', async () => {
  const months = Array.from({ length: 24 }, () => ({ ids: newIds(50) }));
  const immich = await fakeImmichMonths(months);
  await withAlbum(immich, async () => {
    const shown = new Set();
    // One start leaves a given month out with 14 in 24; 40 starts in a row with less than 1 in 10^9.
    for (let start = 0; start < 40; start += 1) {
      immich.seen.length = 0;
      const { photos } = (await call('GET', '/photos')).body.data;
      assert.equal(photos.length, 30);
      assert.equal(new Set(photos.map((/** @type {any} */ p) => p.id)).size, 30, 'no photo twice');
      assert.equal(immich.seen.length, 11, 'the list of months and ten of them');
      for (const photo of photos) shown.add(photo.id);
    }
    months.forEach((month, i) => assert.ok(month.ids.some((id) => shown.has(id)), `month ${i} never came up`));
  });
});

test('every photo of a month gets its turn, not only the first ones', async () => {
  const months = Array.from({ length: 12 }, () => ({ ids: newIds(10) }));
  await withAlbum(await fakeImmichMonths(months), async () => {
    const shown = new Set();
    // One photo stays out of a start with 3 in 4; of 100 starts in a row with less than 1 in 10^12.
    for (let start = 0; start < 100; start += 1) {
      for (const photo of (await call('GET', '/photos')).body.data.photos) shown.add(photo.id);
    }
    assert.equal(shown.size, 120);
  });
});

test('an album of up to ten months gives every photo the same chance, wherever it stands', async () => {
  const months = [{ ids: newIds(10) }, { ids: newIds(100) }, { ids: newIds(40) }];
  await withAlbum(await fakeImmichMonths(months), async () => {
    const count = new Map();
    const starts = 600;
    for (let start = 0; start < starts; start += 1) {
      const { photos } = (await call('GET', '/photos')).body.data;
      assert.equal(new Set(photos.map((/** @type {any} */ p) => p.id)).size, 30);
      for (const { id } of photos) count.set(id, (count.get(id) || 0) + 1);
    }
    // 30 of 150 are drawn, so each group of ten gets a fifth of its 6000 chances: 1200, give or
    // take 29. Seven times that is far outside chance.
    const all = months.flatMap((month) => month.ids);
    for (let i = 0; i < all.length; i += 10) {
      const got = all.slice(i, i + 10).reduce((sum, id) => sum + (count.get(id) || 0), 0);
      assert.ok(Math.abs(got - 1200) < 210, `photos ${i} to ${i + 9}: ${got} instead of about 1200`);
    }
  });
});

test('a month with many photos comes up more often than one with a single photo', async () => {
  const large = newIds(500);
  const months = [...Array.from({ length: 40 }, () => ({ ids: newIds(1) })), { ids: large }];
  await withAlbum(await fakeImmichMonths(months), async () => {
    for (let start = 0; start < 20; start += 1) {
      const { photos } = (await call('GET', '/photos')).body.data;
      assert.ok(photos.some((/** @type {any} */ p) => large.includes(p.id)), `start ${start} left the large month out`);
    }
  });
});

test('an album of mostly videos still shows its photos, and reads a bounded number of months', async () => {
  const immich = await fakeImmichMonths([
    ...Array.from({ length: 20 }, () => ({ ids: newIds(500), isImage: false })), ...Array.from({ length: 20 }, () => ({ ids: newIds(2) })),
  ]);
  await withAlbum(immich, async () => {
    for (let start = 0; start < 10; start += 1) {
      immich.seen.length = 0;
      const { photos } = (await call('GET', '/photos')).body.data;
      // 30 months of 40 are read, so at least ten hold photos.
      assert.ok(photos.length >= 20, `only ${photos.length} photos`);
      assert.ok(immich.seen.length <= 31, `${immich.seen.length} requests`);
    }
  });
});

test('months with only videos leave no gap', async () => {
  const immich = await fakeImmichMonths([
    ...Array.from({ length: 9 }, () => ({ ids: newIds(1), isImage: false })), { ids: newIds(500) }, { ids: newIds(500) },
  ]);
  await withAlbum(immich, async () => {
    assert.equal((await call('GET', '/photos')).body.data.photos.length, 30);
  });
});

test('a month that is too large to read is left out, and only an album of nothing else is an error', async () => {
  const large = (/** @type {any} */ res, /** @type {number} */ month) => {
    if (month !== 0) return false;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(' '.repeat(16 * 1024 * 1024 + 1));
    return true;
  };
  const small = newIds(2);
  await withAlbum(await fakeImmichMonths([{ ids: newIds(1) }, { ids: small }], large), async () => {
    const r = await call('GET', '/photos');
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.data.photos.map((/** @type {any} */ p) => p.id).sort(), small);
  });
  await withAlbum(await fakeImmichMonths([{ ids: newIds(1) }], large), async () => {
    assert.equal((await call('GET', '/photos')).status, 502);
  });
});

test('/test reports a refusal that only comes with the month itself', async () => {
  for (const [status, reason] of /** @type {[number, string][]} */ ([[403, 'immich_api_key_rejected'], [500, 'immich_http_status']])) {
    const immich = await fakeImmichMonths([{ ids: newIds(1) }], (res) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end('{}');
      return true;
    });
    await withAlbum(immich, async () => {
      const r = await call('POST', '/test');
      assert.equal(r.status, 502);
      assert.equal(r.body.reason, reason);
      assert.equal((await call('GET', '/photos')).status, 502);
    });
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
