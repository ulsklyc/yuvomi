/**
 * Test: grid thumbnails of documents stored in Google Drive (#2061)
 * Purpose: `GET /documents/:id/thumbnail` proxies Drive's own `thumbnailLink`
 *          without reading the file, checks the document's visibility on every
 *          call, treats the link as untrusted, and answers WebDAV as before.
 *          Drive is a stub; nothing here reaches Google.
 * Run: npm run test:document-drive-thumbnail
 */
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import http from 'node:http';
import { Readable } from 'node:stream';
import test from 'node:test';
// @ts-expect-error the cipher driver ships no type declarations (TS7016)
import Database from 'better-sqlite3-multiple-ciphers';
import { createShoppingDocumentsApp } from './shopping-documents-app.js';

process.env.DB_PATH = ':memory:';
process.env.SESSION_SECRET = 'drive-thumbnail-test-secret';
process.env.GOOGLE_CLIENT_ID = 'client';
process.env.GOOGLE_CLIENT_SECRET = 'secret';
process.env.GOOGLE_DRIVE_REDIRECT_URI = 'https://example.test/callback';

const { MIGRATIONS, _setTestDatabase } = await import('../server/db.js');
const driveStorage = await import('../server/services/google-drive-storage.js');

const db = new Database(':memory:');
db.pragma('foreign_keys = ON');
db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
  version INTEGER PRIMARY KEY, description TEXT NOT NULL,
  applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')))`);
for (const m of MIGRATIONS) {
  if (typeof m.up === 'function') m.up(db); else db.exec(m.up);
  if (typeof m.afterUp === 'function') m.afterUp(db);
  db.prepare('INSERT INTO schema_migrations (version, description) VALUES (?, ?)').run(m.version, m.description);
}
_setTestDatabase(db);

const addUser = (/** @type {string} */ name, /** @type {string} */ role) => db.prepare(`INSERT INTO users (username, display_name, password_hash, role)
  VALUES (?, ?, '$2b$12$x', ?)`).run(name, name, role).lastInsertRowid;
const adminId = addUser('admin', 'admin');
const bobId = addUser('bob', 'member');
for (const [field, value] of [['refresh_token', 'refresh'], ['access_token', 'drive-token'], ['account_id', 'account-a'], ['folder_id', 'folder']]) {
  db.prepare('INSERT INTO sync_config (key, value) VALUES (?, ?)').run(`document_storage_google_drive_${field}`, value);
}

const addDocument = (/** @type {string} */ key, { backend = 'google_drive', visibility = 'family', mime = 'application/pdf' } = {}) => db.prepare(`
  INSERT INTO family_documents (name, original_name, mime_type, file_size, storage_provider, storage_backend, storage_key, visibility, created_by, content_data)
  VALUES (?, 'a.pdf', ?, 9000000, 'external', ?, ?, ?, ?, '')`).run(key, mime, backend, key, visibility, adminId).lastInsertRowid;

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
const LINK = 'https://lh3.googleusercontent.com/drive-storage/SECRETLINK=s220';

// What the stub of Google answers, and what it was asked.
/** @type {any} */
let drive;
function resetDrive() {
  drive = {
    metadata: () => ({ thumbnailLink: LINK }),
    answer: () => ({ status: 200, type: 'image/png', body: PNG }),
    token: async () => ({ token: 'drive-token' }),
    client: null,
    reads: [],
    requests: [],
  };
}

driveStorage.__setGoogleApiFactoryForTests({
  // An emitter like the client of Google: its `tokens` event stores a renewed token.
  createOAuth2: () => {
    drive.client = Object.assign(new EventEmitter(), { setCredentials() {}, getAccessToken: () => drive.token() });
    return drive.client;
  },
  createDrive: () => ({
    files: {
      async get(/** @type {any} */ args) {
        drive.reads.push(args);
        if (args.alt === 'media') return { data: Readable.from(Buffer.from('%PDF-1.4 full file')) };
        return { data: await drive.metadata(args.fileId) };
      },
    },
  }),
  request: async (/** @type {string} */ url, /** @type {any} */ options) => {
    drive.requests.push({ url, options });
    const { status, type, body, location } = drive.answer(url);
    const headers = /** @type {Record<string, string | undefined>} */ ({ 'content-type': type, location });
    return {
      status,
      ok: status >= 200 && status < 300,
      headers: { get: (/** @type {string} */ name) => headers[name.toLowerCase()] ?? null },
      body: Readable.from(body ? [body] : []),
    };
  },
});

let actor = adminId;
/** @type {string[]} */
const logged = [];
const app = await createShoppingDocumentsApp({
  mount: ['documents'],
  auth: (/** @type {any} */ req, /** @type {any} */ _res, /** @type {() => void} */ next) => {
    req.authUserId = actor;
    req.authRole = actor === adminId ? 'admin' : 'member';
    req.session = { userId: actor, role: req.authRole };
    next();
  },
});
const server = http.createServer(app);
await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)));
const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
const base = `http://127.0.0.1:${port}/api/v1/documents`;
test.after(() => {
  server.close();
  driveStorage.__setGoogleApiFactoryForTests();
  db.close();
});
test.beforeEach(() => {
  resetDrive();
  actor = adminId;
});

const thumbnail = (/** @type {number | bigint} */ id) => fetch(`${base}/${id}/thumbnail`);

test('a Drive folder draws from the thumbnails: no file is read in full', async () => {
  const ids = [addDocument('grid-1'), addDocument('grid-2', { mime: 'image/jpeg' }), addDocument('grid-3')];
  for (const id of ids) {
    const res = await thumbnail(id);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'image/png');
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('cache-control'), 'no-store', 'the picture shows the first page: no copy outlives the sign-out');
    assert.equal(res.headers.get('etag'), null);
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), PNG);
  }
  assert.deepEqual(drive.reads.map((/** @type {any} */ args) => args.alt ?? args.fields), Array(3).fill('thumbnailLink,trashed'));
  assert.deepEqual(drive.requests.map((/** @type {any} */ r) => r.url), Array(3).fill('https://lh3.googleusercontent.com/drive-storage/SECRETLINK=s640'));
  assert.equal(drive.requests[0].options.headers.Authorization, 'Bearer drive-token');
  assert.equal(drive.requests[0].options.redirect, 'manual');

  // The counterpart: the preview of the same document does read the file.
  await (await fetch(`${base}/${ids[0]}/preview`)).arrayBuffer();
  assert.equal(drive.reads.at(-1).alt, 'media');
});

test('a private document is not served to another account', async () => {
  const id = addDocument('private-doc', { visibility: 'private' });
  assert.equal((await thumbnail(id)).status, 200);
  resetDrive();

  actor = bobId;
  assert.equal((await thumbnail(id)).status, 404);
  assert.equal(drive.reads.length + drive.requests.length, 0);
});

test('a link outside Google is never requested, so the token never leaves', async () => {
  const id = addDocument('bad-link');
  for (const link of [
    'http://lh3.googleusercontent.com/x',
    'https://evil.example/x',
    'https://lh3.googleusercontent.com.evil.example/x',
    'https://123.45.67.89.bc.googleusercontent.com/x',
    'https://169.254.169.254/x',
    'https://user@lh3.googleusercontent.com/x',
    'https://lh3.googleusercontent.com:8443/x',
    'not a url',
  ]) {
    drive.metadata = () => ({ thumbnailLink: link });
    assert.equal((await thumbnail(id)).status, 415, link);
  }
  assert.equal(drive.requests.length, 0);
});

test('every redirect is checked before it is followed', async () => {
  const id = addDocument('redirect');
  drive.answer = () => ({ status: 302, location: 'https://evil.example/steal' });
  assert.equal((await thumbnail(id)).status, 415);
  assert.equal(drive.requests.length, 1);

  resetDrive();
  drive.answer = (/** @type {string} */ url) => (url.includes('lh4.')
    ? { status: 200, type: 'image/png', body: PNG }
    : { status: 302, location: 'https://lh4.googleusercontent.com/next' });
  assert.equal((await thumbnail(id)).status, 200);
  assert.equal(drive.requests.length, 2);

  resetDrive();
  drive.answer = () => ({ status: 302, location: '/loop' });
  assert.equal((await thumbnail(id)).status, 415);
  assert.equal(drive.requests.length, 4);
});

test('only a small raster image is passed on', async () => {
  const id = addDocument('types');
  for (const [type, body] of [
    ['image/svg+xml', Buffer.from('<svg/>')],
    ['text/html', Buffer.from('<p>sign in</p>')],
    ['image/png', Buffer.from('<p>sign in</p>')],
    ['image/png', Buffer.concat([PNG, Buffer.alloc(2 * 1024 * 1024)])],
    ['image/png', Buffer.alloc(0)],
  ]) {
    drive.answer = () => ({ status: 200, type, body });
    const res = await thumbnail(id);
    assert.equal(res.status, 415, `${type} ${body.length}`);
    assert.doesNotMatch(res.headers.get('cache-control') ?? '', /private/, 'a failure keeps the API no-store');
  }
});

test('no thumbnail at Google, a revoked grant and a quota answer fail quietly', async () => {
  const id = addDocument('unavailable');
  const config = () => db.prepare('SELECT key, value FROM sync_config ORDER BY key').all();
  const before = config();

  drive.metadata = () => ({});
  assert.equal((await thumbnail(id)).status, 415);
  drive.metadata = () => ({ thumbnailLink: LINK, trashed: true });
  assert.equal((await thumbnail(id)).status, 415);

  const warn = console.warn;
  const error = console.error;
  console.warn = console.error = (/** @type {unknown[]} */ ...args) => logged.push(args.map(String).join(' '));
  try {
    for (const failure of [
      () => { throw Object.assign(new Error('invalid_grant'), { response: { status: 400 }, config: { headers: 'drive-token' } }); },
      () => { throw Object.assign(new Error('quota SECRETLINK'), { code: 429 }); },
    ]) {
      drive.metadata = failure;
      const res = await thumbnail(id);
      assert.equal(res.status, 502);
      assert.doesNotMatch(res.headers.get('cache-control') ?? '', /private/);
    }
    resetDrive();
    drive.answer = () => ({ status: 429 });
    assert.equal((await thumbnail(id)).status, 502);
    drive.answer = () => { throw Object.assign(new TypeError(`Invalid URL ${LINK}`), { input: LINK }); };
    assert.equal((await thumbnail(id)).status, 502);
  } finally {
    console.warn = warn;
    console.error = error;
  }
  assert.equal(logged.length, 4, 'each failure is logged once');
  assert.match(logged[1], /Drive thumbnail of document \d+ failed \(429\)/);
  assert.doesNotMatch(logged.join('\n'), /SECRETLINK|drive-token/);
  assert.deepEqual(config(), before, 'the connection is left as it was');
});

test('#4088: a file that is gone from Drive has no thumbnail, and that is no server error', async () => {
  const id = addDocument('gone');
  const warn = console.warn;
  /** @type {string[]} */
  const warned = [];
  console.warn = (/** @type {unknown[]} */ ...args) => { warned.push(args.map(String).join(' ')); };
  try {
    drive.metadata = () => { throw Object.assign(new Error('File not found'), { code: 404 }); };
    assert.equal((await thumbnail(id)).status, 415, 'the file');
    resetDrive();
    drive.answer = () => ({ status: 404 });
    assert.equal((await thumbnail(id)).status, 415, 'its picture');
  } finally {
    console.warn = warn;
  }
  assert.deepEqual(warned, []);
});

test('#4088: one limit covers the whole call, the renewal of the token included', async () => {
  const never = () => new Promise(() => {});
  /** @returns {Promise<unknown>} */
  const outcome = () => Promise.race([
    driveStorage.fetchThumbnail(db, 'slow', { limitMs: 40 }).then(() => 'answered', (/** @type {any} */ err) => err.code),
    new Promise((resolve) => { setTimeout(resolve, 2000, 'still waiting'); }),
  ]);
  const stored = () => db.prepare("SELECT value FROM sync_config WHERE key = 'document_storage_google_drive_access_token'").get().value;
  drive.token = () => { drive.client.emit('tokens', { access_token: 'drive-token-2' }); return never(); };
  assert.equal(await outcome(), 'ETIMEDOUT', 'the token');
  assert.equal(stored(), 'drive-token-2', 'a token renewed in time is stored');
  drive.client.emit('tokens', { access_token: 'too-late' });
  assert.equal(stored(), 'drive-token-2', 'a later one is not: a restore may be running by then');
  resetDrive();
  drive.metadata = never;
  assert.equal(await outcome(), 'ETIMEDOUT', 'the file, with the renewal its first request starts');
  resetDrive();
  let asked = 0;
  drive.token = async () => { asked += 1; return { token: 'drive-token' }; };
  drive.metadata = () => new Promise((resolve) => { setTimeout(resolve, 80, { thumbnailLink: LINK }); });
  assert.equal(await outcome(), 'ETIMEDOUT');
  await new Promise((resolve) => { setTimeout(resolve, 80); });
  assert.equal(asked, 0, 'an answer after the limit starts no renewal');
});

test('a WebDAV document keeps having no thumbnail', async () => {
  const id = addDocument('dav/a.pdf', { backend: 'webdav' });
  assert.equal((await thumbnail(id)).status, 415);
  assert.equal(drive.reads.length + drive.requests.length, 0);
});
