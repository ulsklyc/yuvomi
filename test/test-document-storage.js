/**
 * Modul: Dokument-Storage-Migrationstest
 * Zweck: storage_backend-Datenmigration und Provider-/Backend-Invarianten prüfen.
 * Ausführen: npm run test:document-storage
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import nodePath from 'node:path';
import http from 'node:http';
import { Readable } from 'node:stream';
import test from 'node:test';
import Database from 'better-sqlite3-multiple-ciphers';
import express from 'express';
import { SHAREABLE_MIME } from '../public/utils/web-share.ts';

process.env.DB_PATH = ':memory:';
process.env.SESSION_SECRET = 'document-storage-test-secret';
const {
  MIGRATIONS,
  get,
  _setTestDatabase,
} = await import('../server/db.js');
const storage = await import('../server/services/document-storage.js');
const { __setPersistenceProbeForTests: setPersistenceProbe } = await import('../server/utils/container-persistence.js');
const googleDriveStorage = await import('../server/services/google-drive-storage.js');
const {
  default: documentsRouter,
  _setDmsAdapterFactory,
} = await import('../server/routes/documents/index.ts');
const { defaultEmptyBody } = await import('../server/middleware/empty-body.js');
const { createErrorHandler } = await import('../server/middleware/error-handler.js');
const { default: calendarRouter } = await import('../server/routes/calendar.js');

const moduleDatabase = get();
const suiteDatabase = buildMigratedDatabase(MIGRATIONS);
_setTestDatabase(suiteDatabase);
moduleDatabase.close();

test('route and service tests use an injected in-memory database', () => {
  assert.equal(get().name, ':memory:');
});

const STORAGE_ENV_KEYS = [
  'DOCUMENT_STORAGE_WEBDAV_ENABLED',
  'DOCUMENT_STORAGE_WEBDAV_URL',
  'DOCUMENT_STORAGE_WEBDAV_USERNAME',
  'DOCUMENT_STORAGE_WEBDAV_PASSWORD',
  'DOCUMENT_STORAGE_WEBDAV_PATH',
  'DOCUMENT_STORAGE_WEBDAV_ALLOW_PRIVATE_NETWORK',
  'DOCUMENT_STORAGE_LOCAL_ENABLED',
  'DOCUMENT_STORAGE_LOCAL_PATH',
];

function clearStorageConfig() {
  get().prepare("DELETE FROM sync_config WHERE key LIKE 'document_storage_webdav_%'").run();
  get().prepare("DELETE FROM sync_config WHERE key LIKE 'document_storage_google_drive_%'").run();
  get().prepare("DELETE FROM sync_config WHERE key = 'document_storage_selected_backend'").run();
  for (const key of STORAGE_ENV_KEYS) delete process.env[key];
  delete process.env.GOOGLE_DRIVE_CLIENT_ID;
  delete process.env.GOOGLE_DRIVE_CLIENT_SECRET;
  delete process.env.GOOGLE_DRIVE_REDIRECT_URI;
}

test.after(() => {
  clearStorageConfig();
  suiteDatabase.close();
});

test.afterEach(() => {
  clearStorageConfig();
  storage.__setRequestTimeoutForTests?.();
  storage.__setPrivateNetworkAccessForTests?.();
  storage.__setHostnameLookupForTests?.();
  googleDriveStorage.__setGoogleApiFactoryForTests();
  _setDmsAdapterFactory();
});

test.beforeEach(() => {
  storage.__setPrivateNetworkAccessForTests?.(true);
});

function createRouteHarness({ userId = 1, role = 'admin' } = {}) {
  let auth = { userId, role };
  const app = express();
  app.use(express.json());
  app.use(defaultEmptyBody);
  app.use((req, _res, next) => {
    req.authUserId = auth.userId;
    req.authRole = auth.role;
    req.session = { userId: auth.userId, role: auth.role };
    next();
  });
  app.use('/api/v1/documents', documentsRouter);
  app.use('/api/v1/calendar', calendarRouter);
  // The central error handler answers the 400 of validateRequest() as JSON (#2810).
  app.use(createErrorHandler({ warn: () => {}, error: () => {} }));
  const server = http.createServer(app);

  return {
    app,
    server,
    setAuth(nextAuth) {
      auth = { ...auth, ...nextAuth };
    },
    async start() {
      if (!server.listening) {
        await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
      }
      return `http://127.0.0.1:${server.address().port}`;
    },
    async close() {
      if (!server.listening) return;
      await new Promise((resolve, reject) => {
        server.close((err) => {
          if (err) reject(err);
          else resolve();
        });
      });
    },
  };
}

async function routeCall(harness, method, pathname, body) {
  const baseUrl = await harness.start();
  const response = await fetch(`${baseUrl}/api/v1/documents${pathname}`, {
    method,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const responseBody = await response.text();
  return {
    response,
    body: responseBody ? JSON.parse(responseBody) : null,
  };
}

async function calendarRouteCall(harness, method, pathname, body) {
  const baseUrl = await harness.start();
  const response = await fetch(`${baseUrl}/api/v1/calendar${pathname}`, {
    method,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const responseBody = await response.text();
  return {
    response,
    body: responseBody ? JSON.parse(responseBody) : null,
  };
}

function createRouteUser() {
  return get().prepare(`
    INSERT INTO users (username, display_name, password_hash, role)
    VALUES (?, ?, 'hash', 'admin')
  `).run(`storage-admin-${randomUUID()}`, 'Storage Admin').lastInsertRowid;
}

function uploadBody(overrides = {}) {
  const bytes = Buffer.from(overrides.bytes ?? 'document bytes');
  return {
    name: overrides.name ?? 'Storage document',
    original_name: overrides.original_name ?? 'document.txt',
    category: overrides.category ?? 'other',
    visibility: overrides.visibility ?? 'family',
    content_data: `data:text/plain;base64,${bytes.toString('base64')}`,
    ...(overrides.allowed_member_ids === undefined
      ? {}
      : { allowed_member_ids: overrides.allowed_member_ids }),
  };
}

function calendarEventBody(overrides = {}) {
  const attachmentBytes = overrides.attachmentBytes ?? 'calendar attachment';
  const attachmentData = Object.hasOwn(overrides, 'attachment_data')
    ? overrides.attachment_data
    : `data:text/plain;base64,${Buffer.from(attachmentBytes).toString('base64')}`;
  return {
    title: overrides.title ?? `Calendar event ${randomUUID()}`,
    start_datetime: overrides.start_datetime ?? '2026-06-10T10:00:00.000Z',
    attachment_name: overrides.attachment_name ?? 'agenda.txt',
    attachment_data: attachmentData,
    ...(overrides.extra ?? {}),
  };
}

function insertRouteDocument(userId, overrides = {}) {
  const values = {
    name: 'Stored document',
    originalName: 'stored.txt',
    mimeType: 'text/plain',
    fileSize: 6,
    contentData: Buffer.from('stored').toString('base64'),
    storageProvider: 'local',
    storageBackend: 'local',
    storageKey: null,
    dmsAccountId: null,
    ...overrides,
  };
  return get().prepare(`
    INSERT INTO family_documents (
      name, category, visibility, original_name, mime_type, file_size,
      content_data, storage_provider, storage_backend, storage_key,
      dms_account_id, created_by
    ) VALUES (
      @name, 'other', 'family', @originalName, @mimeType, @fileSize,
      @contentData, @storageProvider, @storageBackend, @storageKey,
      @dmsAccountId, @userId
    )
  `).run({ ...values, userId }).lastInsertRowid;
}

function applyMigration(db, migration) {
  if (migration.foreignKeysOff) db.pragma('foreign_keys = OFF');
  try {
    const run = db.transaction(() => {
      if (typeof migration.up === 'function') {
        migration.up(db);
      } else {
        db.exec(migration.up);
      }
      if (typeof migration.afterUp === 'function') {
        migration.afterUp(db);
      }
      if (migration.foreignKeysOff) {
        assert.deepEqual(db.pragma('foreign_key_check'), []);
      }
      db.prepare('INSERT INTO schema_migrations (version, description) VALUES (?, ?)')
        .run(migration.version, migration.description);
    });
    run();
  } finally {
    if (migration.foreignKeysOff) db.pragma('foreign_keys = ON');
  }
}

function buildMigratedDatabase(migrations) {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  db.exec(`
    CREATE TABLE schema_migrations (
      version INTEGER PRIMARY KEY,
      description TEXT NOT NULL,
      applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    )
  `);
  for (const migration of migrations) applyMigration(db, migration);
  return db;
}

function buildV50Database(t) {
  const db = buildMigratedDatabase(
    MIGRATIONS.filter(({ version }) => version <= 50)
  );
  t.after(() => db.close());
  return db;
}

function seedUpgradeDocuments(db) {
  const userId = db.prepare(`
    INSERT INTO users (username, display_name, password_hash, role)
    VALUES ('admin', 'Admin', 'hash', 'admin')
  `).run().lastInsertRowid;
  const accountId = db.prepare(`
    INSERT INTO dms_accounts (name, base_url, api_token)
    VALUES ('Paperless', 'https://paperless.example.test', 'token')
  `).run().lastInsertRowid;
  const insert = db.prepare(`
    INSERT INTO family_documents (
      name, original_name, mime_type, file_size, content_data,
      storage_provider, storage_key, dms_account_id, created_by
    ) VALUES (?, ?, 'application/pdf', 1, '', ?, ?, ?, ?)
  `);

  const localId = insert.run(
    'Local', 'local.pdf', 'local', 'local-key', null, userId
  ).lastInsertRowid;
  const inconsistentLocalId = insert.run(
    'Inconsistent local', 'inconsistent.pdf', 'local', 'local-key-2', accountId, userId
  ).lastInsertRowid;
  const dmsId = insert.run(
    'DMS', 'dms.pdf', 'external', '42', accountId, userId
  ).lastInsertRowid;
  const orphanId = insert.run(
    'Orphan', 'orphan.pdf', 'external', '99', null, userId
  ).lastInsertRowid;

  return { userId, accountId, localId, inconsistentLocalId, dmsId, orphanId };
}

function insertDocument(db, userId, overrides = {}) {
  const {
    storageProvider = 'local',
    storageBackend = 'local',
    dmsAccountId = null,
  } = overrides;
  return db.prepare(`
    INSERT INTO family_documents (
      name, original_name, mime_type, file_size, content_data,
      storage_provider, storage_backend, dms_account_id, created_by
    ) VALUES ('Test', 'test.pdf', 'application/pdf', 1, '',
      @storageProvider, @storageBackend, @dmsAccountId, @userId)
  `).run({ storageProvider, storageBackend, dmsAccountId, userId });
}

function setConfig(values) {
  const statement = get().prepare(`
    INSERT INTO sync_config (key, value)
    VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `);
  for (const [key, value] of Object.entries(values)) {
    statement.run(`document_storage_webdav_${key}`, String(value));
  }
}

function configureFakeDriveStorage() {
  process.env.GOOGLE_DRIVE_CLIENT_ID = 'drive-client';
  process.env.GOOGLE_DRIVE_CLIENT_SECRET = 'drive-secret';
  process.env.GOOGLE_DRIVE_REDIRECT_URI = 'https://example.test/api/v1/documents/storage/google-drive/callback';
  const statement = get().prepare(`
    INSERT INTO sync_config (key, value) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `);
  for (const [key, value] of Object.entries({
    refresh_token: 'refresh',
    account_id: 'account',
    folder_id: 'drive-folder',
    folder_name: 'Yuvomi/Documents',
  })) statement.run(`document_storage_google_drive_${key}`, value);

  const mediaReads = [];
  const files = new Map([
    ['drive-folder', {
      id: 'drive-folder',
      name: 'Documents',
      mimeType: 'application/vnd.google-apps.folder',
      trashed: false,
    }],
  ]);
  googleDriveStorage.__setGoogleApiFactoryForTests({
    createOAuth2: () => ({ setCredentials() {}, on() {} }),
    createDrive: () => ({
      files: {
        async get({ fileId, alt }) {
          const file = files.get(fileId);
          if (!file) {
            const error = new Error('not found');
            error.code = 404;
            throw error;
          }
          if (alt === 'media') {
            mediaReads.push(fileId);
            return { data: Readable.from(file.content) };
          }
          return { data: { ...file, content: undefined, size: file.content?.length ?? null } };
        },
        async create({ requestBody, media }) {
          const chunks = [];
          for await (const chunk of media.body) chunks.push(Buffer.from(chunk));
          const id = `drive-${randomUUID()}`;
          files.set(id, {
            id,
            name: requestBody.name,
            parents: requestBody.parents,
            mimeType: media.mimeType,
            content: Buffer.concat(chunks),
            trashed: false,
          });
          return { data: { id } };
        },
        async delete({ fileId }) {
          if (!files.delete(fileId)) {
            const error = new Error('not found');
            error.code = 404;
            throw error;
          }
        },
      },
    }),
  });
  return { files, mediaReads };
}

function clearWebdavDocuments() {
  get().prepare("DELETE FROM family_documents WHERE storage_backend = 'webdav'").run();
}

/**
 * @param {any} t
 * @param {{
 *   username?: string,
 *   password?: string,
 *   handler?: (req: any, res: any, request: any, files: Map<string, Buffer>) => boolean | Promise<boolean>,
 * }} [options]
 */
async function createWebdavServer(t, {
  username = 'alice',
  password = 'secret',
  handler,
} = {}) {
  const requests = [];
  const files = new Map();
  const expectedAuth = `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`;
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    const request = {
      method: req.method,
      url: req.url,
      authorization: req.headers.authorization,
      body,
    };
    requests.push(request);

    if (handler && await handler(req, res, request, files)) return;
    if (req.headers.authorization !== expectedAuth) {
      res.writeHead(401);
      res.end();
      return;
    }
    if (req.method === 'MKCOL') {
      res.writeHead(201);
      res.end();
      return;
    }
    if (req.method === 'PUT') {
      files.set(req.url, body);
      res.writeHead(201);
      res.end();
      return;
    }
    if (req.method === 'GET') {
      const value = files.get(req.url);
      if (!value) {
        res.writeHead(404);
        res.end();
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Length': value.length,
      });
      res.end(value);
      return;
    }
    if (req.method === 'DELETE') {
      if (!files.has(req.url)) {
        res.writeHead(404);
        res.end();
        return;
      }
      files.delete(req.url);
      res.writeHead(204);
      res.end();
      return;
    }
    res.writeHead(405);
    res.end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    if (!server.listening) return;
    await new Promise((resolve) => server.close(resolve));
  });
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    requests,
    files,
  };
}

function assertStorageError(error, storageCode) {
  assert.ok(error instanceof storage.StorageError);
  assert.equal(error.storageCode, storageCode);
  return true;
}

test('migration v51 adds storage_backend and migrates all existing documents', (t) => {
  const db = buildV50Database(t);
  const ids = seedUpgradeDocuments(db);
  const migration = MIGRATIONS.find(({ version }) => version === 51);

  assert.ok(migration, 'migration v51 must exist');
  applyMigration(db, migration);

  const columns = db.prepare('PRAGMA table_info(family_documents)').all();
  const storageBackend = columns.find(({ name }) => name === 'storage_backend');
  assert.ok(storageBackend);
  assert.equal(storageBackend.notnull, 1);
  assert.equal(storageBackend.dflt_value, "'local'");

  const rows = db.prepare(`
    SELECT id, storage_provider, storage_backend, dms_account_id
    FROM family_documents
    ORDER BY id
  `).all();
  assert.deepEqual(rows, [
    { id: ids.localId, storage_provider: 'local', storage_backend: 'local', dms_account_id: null },
    {
      id: ids.inconsistentLocalId,
      storage_provider: 'local',
      storage_backend: 'local',
      dms_account_id: null,
    },
    { id: ids.dmsId, storage_provider: 'external', storage_backend: 'dms', dms_account_id: ids.accountId },
    { id: ids.orphanId, storage_provider: 'external', storage_backend: 'dms', dms_account_id: null },
  ]);
});

test('migration v51 permits only the supported provider/backend pairs', (t) => {
  const db = buildV50Database(t);
  const { userId } = seedUpgradeDocuments(db);
  applyMigration(db, MIGRATIONS.find(({ version }) => version === 51));

  assert.doesNotThrow(() => insertDocument(db, userId));
  assert.doesNotThrow(() => insertDocument(db, userId, {
    storageProvider: 'external',
    storageBackend: 'webdav',
  }));
  assert.doesNotThrow(() => insertDocument(db, userId, {
    storageProvider: 'external',
    storageBackend: 'dms',
  }));

  for (const [storageProvider, storageBackend] of [
    ['local', 'webdav'],
    ['local', 'dms'],
    ['external', 'local'],
  ]) {
    assert.throws(
      () => insertDocument(db, userId, { storageProvider, storageBackend }),
      /invalid document storage provider\/backend combination/
    );
  }
  assert.throws(
    () => insertDocument(db, userId, { storageBackend: 'invalid' }),
    /invalid document storage provider\/backend combination|CHECK constraint failed/
  );
});

test('migration v51 rejects dms_account_id outside the dms backend on insert and update', (t) => {
  const db = buildV50Database(t);
  const { userId, accountId } = seedUpgradeDocuments(db);
  applyMigration(db, MIGRATIONS.find(({ version }) => version === 51));

  assert.throws(
    () => insertDocument(db, userId, { dmsAccountId: accountId }),
    /dms_account_id requires dms storage backend/
  );
  assert.throws(
    () => insertDocument(db, userId, {
      storageProvider: 'external',
      storageBackend: 'webdav',
      dmsAccountId: accountId,
    }),
    /dms_account_id requires dms storage backend/
  );

  const localId = insertDocument(db, userId).lastInsertRowid;
  assert.throws(
    () => db.prepare(`
      UPDATE family_documents
      SET storage_provider = 'external'
      WHERE id = ?
    `).run(localId),
    /invalid document storage provider\/backend combination/
  );
  assert.doesNotThrow(() => db.prepare(`
    UPDATE family_documents
    SET storage_provider = 'external', storage_backend = 'dms'
    WHERE id = ?
  `).run(localId));

  const dmsId = insertDocument(db, userId, {
    storageProvider: 'external',
    storageBackend: 'dms',
    dmsAccountId: accountId,
  }).lastInsertRowid;
  assert.throws(
    () => db.prepare(`
      UPDATE family_documents
      SET storage_backend = 'webdav'
      WHERE id = ?
    `).run(dmsId),
    /dms_account_id requires dms storage backend/
  );
});

test('migration v98 backfills calendar attachment ACLs and preserves linked rows safely', (t) => {
  const database = buildMigratedDatabase(MIGRATIONS.filter(({ version }) => version <= 95));
  t.after(() => database.close());
  const userId = database.prepare(`
    INSERT INTO users (username, display_name, password_hash, role)
    VALUES ('migration-admin', 'Migration Admin', 'hash', 'admin')
  `).run().lastInsertRowid;
  const memberId = database.prepare(`
    INSERT INTO users (username, display_name, password_hash, role)
    VALUES ('migration-member', 'Migration Member', 'hash', 'member')
  `).run().lastInsertRowid;
  const unrelatedId = database.prepare(`
    INSERT INTO users (username, display_name, password_hash, role)
    VALUES ('migration-unrelated', 'Migration Unrelated', 'hash', 'member')
  `).run().lastInsertRowid;
  const insertAttachmentDocument = database.prepare(`
    INSERT INTO family_documents (
      name, original_name, mime_type, file_size, content_data,
      storage_provider, storage_backend, created_by
    ) VALUES (?, ?, 'text/plain', 6, X'73746F726564', 'local', 'local', ?)
  `);
  const restrictedDocumentId = insertAttachmentDocument
    .run('Restricted linked', 'restricted.txt', userId).lastInsertRowid;
  const privateDocumentId = insertAttachmentDocument
    .run('Private linked', 'private.txt', userId).lastInsertRowid;
  const familyDocumentId = insertAttachmentDocument
    .run('Family linked', 'family.txt', userId).lastInsertRowid;
  const insertAccess = database.prepare(`
    INSERT INTO family_document_access (document_id, user_id)
    VALUES (?, ?)
  `);
  insertAccess.run(restrictedDocumentId, unrelatedId);
  insertAccess.run(privateDocumentId, memberId);
  insertAccess.run(familyDocumentId, unrelatedId);
  const insertEvent = database.prepare(`
    INSERT INTO calendar_events (
      title, start_datetime, attachment_document_id, created_by, visibility
    ) VALUES (?, '2026-07-22T10:00:00.000Z', ?, ?, ?)
  `);
  const restrictedEventId = insertEvent
    .run('Restricted linked event', restrictedDocumentId, userId, 'assignees')
    .lastInsertRowid;
  const privateEventId = insertEvent
    .run('Private linked event', privateDocumentId, userId, 'private')
    .lastInsertRowid;
  const familyEventId = insertEvent
    .run('Family linked event', familyDocumentId, userId, 'all')
    .lastInsertRowid;
  database.prepare(`
    INSERT INTO event_assignments (event_id, user_id)
    VALUES (?, ?)
  `).run(restrictedEventId, memberId);
  const taskId = database.prepare(`
    INSERT INTO tasks (title, category, priority, status, created_by, visibility)
    VALUES ('Linked task', 'misc', 'none', 'open', ?, 'all')
  `).run(userId).lastInsertRowid;
  database.prepare(`
    INSERT INTO task_documents (task_id, document_id, created_by)
    VALUES (?, ?, ?)
  `).run(taskId, restrictedDocumentId, userId);

  const migration = MIGRATIONS.find(({ version }) => version === 98);
  assert.equal(migration.foreignKeysOff, true);
  applyMigration(database, migration);

  assert.deepEqual(database.pragma('foreign_key_check'), []);
  assert.equal(database.pragma('foreign_keys', { simple: true }), 1);
  assert.deepEqual(
    database.prepare(`
      SELECT id, visibility
      FROM family_documents
      WHERE id IN (?, ?, ?)
      ORDER BY id
    `).all(restrictedDocumentId, privateDocumentId, familyDocumentId),
    [
      { id: restrictedDocumentId, visibility: 'restricted' },
      { id: privateDocumentId, visibility: 'private' },
      { id: familyDocumentId, visibility: 'family' },
    ]
  );
  assert.deepEqual(
    database.prepare(`
      SELECT document_id, user_id
      FROM family_document_access
      WHERE document_id IN (?, ?, ?)
      ORDER BY document_id, user_id
    `).all(restrictedDocumentId, privateDocumentId, familyDocumentId),
    [{ document_id: restrictedDocumentId, user_id: memberId }]
  );
  assert.deepEqual(
    database.prepare(`
      SELECT id, attachment_document_id
      FROM calendar_events
      WHERE id IN (?, ?, ?)
      ORDER BY id
    `).all(restrictedEventId, privateEventId, familyEventId),
    [
      { id: restrictedEventId, attachment_document_id: restrictedDocumentId },
      { id: privateEventId, attachment_document_id: privateDocumentId },
      { id: familyEventId, attachment_document_id: familyDocumentId },
    ]
  );
  assert.equal(
    database.prepare('SELECT document_id FROM task_documents WHERE task_id = ?')
      .get(taskId).document_id,
    restrictedDocumentId
  );
  assert.deepEqual(
    database.prepare(`
      SELECT name FROM sqlite_master
      WHERE tbl_name = 'family_documents' AND type IN ('index', 'trigger')
      ORDER BY name
    `).all().map(({ name }) => name),
    [
      'idx_family_documents_category',
      'idx_family_documents_created_by',
      'idx_family_documents_dms',
      'idx_family_documents_folder',
      'idx_family_documents_status',
      'trg_family_documents_storage_insert',
      'trg_family_documents_storage_update',
      'trg_family_documents_updated_at',
    ]
  );

  assert.doesNotThrow(() => insertDocument(database, userId, {
    storageProvider: 'external',
    storageBackend: 'google_drive',
  }));
  for (const [storageProvider, storageBackend] of [
    ['local', 'google_drive'],
    ['external', 'local'],
  ]) {
    assert.throws(
      () => insertDocument(database, userId, { storageProvider, storageBackend }),
      /invalid document storage provider\/backend combination/
    );
  }
  const nextId = insertDocument(database, userId).lastInsertRowid;
  assert.ok(nextId > familyDocumentId);
});

test('Drive remains inactive until selected and shared storage dispatches opaque file IDs', async () => {
  const { files } = configureFakeDriveStorage();
  assert.equal(storage.getSelectedUploadBackend(get()), 'local');
  assert.equal(storage.getActiveUploadBackend(get()), 'local');

  storage.setSelectedUploadBackend(get(), 'google_drive');
  assert.equal(storage.getSelectedUploadBackend(get()), 'google_drive');
  assert.equal(storage.getActiveUploadBackend(get()), 'google_drive');
  const staged = await storage.stageDocumentUpload(get(), {
    buffer: Buffer.from('shared Drive bytes'),
    mime: 'text/plain',
    category: 'other',
    originalName: 'shared.txt',
  });
  assert.deepEqual(
    {
      storage_backend: staged.storage_backend,
      storage_provider: staged.storage_provider,
      content_data: staged.content_data,
    },
    { storage_backend: 'google_drive', storage_provider: 'external', content_data: '' }
  );
  assert.match(staged.storage_key, /^drive-/);
  const read = await storage.readDocumentContent(get(), {
    ...staged,
    mime_type: 'text/plain',
  });
  assert.deepEqual(read.buffer, Buffer.from('shared Drive bytes'));
  await storage.cleanupStagedUpload(get(), staged);
  assert.equal(files.has(staged.storage_key), false);
});

test('local folder remains the effective override when Google Drive is selected', () => {
  configureFakeDriveStorage();
  storage.setSelectedUploadBackend(get(), 'google_drive');
  process.env.DOCUMENT_STORAGE_LOCAL_ENABLED = 'true';
  process.env.DOCUMENT_STORAGE_LOCAL_PATH = '/tmp/yuvomi-drive-override';
  assert.equal(storage.getSelectedUploadBackend(get()), 'google_drive');
  assert.equal(storage.getActiveUploadBackend(get()), 'local_folder');
});

test('getConfig applies dynamic nonempty per-field env overrides and reports control', () => {
  setConfig({
    enabled: '0',
    url: 'https://db.example.test/dav',
    username: 'db-user',
    password: 'db-pass',
    path: 'db/documents',
    last_test: '2026-06-10T10:00:00.000Z',
    last_error: 'old error',
  });

  process.env.DOCUMENT_STORAGE_WEBDAV_ENABLED = ' true ';
  process.env.DOCUMENT_STORAGE_WEBDAV_URL = ' https://env.example.test/dav ';
  process.env.DOCUMENT_STORAGE_WEBDAV_USERNAME = '   ';
  process.env.DOCUMENT_STORAGE_WEBDAV_PASSWORD = '';
  process.env.DOCUMENT_STORAGE_WEBDAV_PATH = 'env/documents';

  assert.deepEqual(storage.getConfig(get()), {
    enabled: true,
    url: 'https://env.example.test/dav',
    username: 'db-user',
    password: 'db-pass',
    basePath: 'env/documents',
    lastTest: '2026-06-10T10:00:00.000Z',
    lastError: 'old error',
    envControlled: {
      enabled: true,
      url: true,
      username: false,
      password: false,
      path: true,
    },
  });

  process.env.DOCUMENT_STORAGE_WEBDAV_ENABLED = '0';
  process.env.DOCUMENT_STORAGE_WEBDAV_URL = 'http://changed.example.test';
  const changed = storage.getConfig(get());
  assert.equal(changed.enabled, false);
  assert.equal(changed.url, 'http://changed.example.test');
});

test('getConfig defaults and normalizes safe paths while rejecting invalid config', async () => {
  setConfig({
    enabled: '1',
    url: 'ftp://files.example.test',
    username: 'user',
    password: 'pass',
  });
  assert.equal(storage.getConfig(get()).basePath, 'yuvomi-documents');
  await assert.rejects(
    storage.stageDocumentUpload(get(), {
      buffer: Buffer.from('x'),
      mime: 'text/plain',
      category: 'notes',
      originalName: 'note.txt',
    }),
    (error) => assertStorageError(error, 'DOCUMENT_STORAGE_INVALID_CONFIG')
  );

  for (const unsafePath of [
    '../documents',
    'documents/./private',
    'documents/%2e%2e/private',
    'documents?token=x',
    'documents#fragment',
    'documents/\u0000private',
    'https://evil.example/path',
  ]) {
    assert.throws(
      () => storage.saveConfig(get(), { path: unsafePath }),
      (error) => assertStorageError(error, 'DOCUMENT_STORAGE_INVALID_CONFIG'),
      unsafePath
    );
  }

  storage.saveConfig(get(), { path: '/family//documents/' });
  assert.equal(storage.getConfig(get()).basePath, 'family/documents');
});

test('config update rejects literal private WebDAV targets before persistence', async (t) => {
  storage.__setPrivateNetworkAccessForTests?.(false);
  setConfig({
    enabled: '0',
    url: 'https://files.example.test/dav',
    username: 'alice',
    password: 'secret',
    path: 'documents',
  });
  const userId = createRouteUser();
  const harness = createRouteHarness({ userId });
  t.after(() => harness.close());

  const result = await routeCall(harness, 'PUT', '/storage/config', {
    url: 'http://127.0.0.1:8080/webdav',
  });

  assert.equal(result.response.status, 400);
  assert.equal(result.body.storage_code, 'DOCUMENT_STORAGE_INVALID_CONFIG');
  assert.equal(storage.getConfig(get()).url, 'https://files.example.test/dav');
});

test('config update rejects WebDAV hostnames that resolve to private addresses', async (t) => {
  storage.__setPrivateNetworkAccessForTests?.(false);
  storage.__setHostnameLookupForTests?.(async () => [
    { address: '10.0.0.8', family: 4 },
  ]);
  setConfig({
    enabled: '0',
    url: 'https://files.example.test/dav',
    username: 'alice',
    password: 'secret',
    path: 'documents',
  });
  const userId = createRouteUser();
  const harness = createRouteHarness({ userId });
  t.after(() => harness.close());

  const result = await routeCall(harness, 'PUT', '/storage/config', {
    url: 'https://webdav.example.test/dav',
  });

  assert.equal(result.response.status, 400);
  assert.equal(result.body.storage_code, 'DOCUMENT_STORAGE_INVALID_CONFIG');
  assert.equal(storage.getConfig(get()).url, 'https://files.example.test/dav');
});

test('protected config changes reject DNS rebinding before the WebDAV request', async (t) => {
  storage.__setPrivateNetworkAccessForTests?.(false);
  let lookupCount = 0;
  storage.__setHostnameLookupForTests?.(async () => {
    lookupCount += 1;
    return lookupCount === 1
      ? [{ address: '93.184.216.34', family: 4 }]
      : [{ address: '127.0.0.1', family: 4 }];
  });
  const current = await createWebdavServer(t);
  const privateTarget = await createWebdavServer(t);
  setConfig({
    enabled: '1',
    url: current.url,
    username: 'alice',
    password: 'secret',
    path: 'documents',
  });
  const userId = createRouteUser();
  insertRouteDocument(userId, {
    contentData: '',
    storageProvider: 'external',
    storageBackend: 'webdav',
    storageKey: 'protected.txt',
  });
  const harness = createRouteHarness({ userId });
  t.after(() => harness.close());

  const result = await routeCall(harness, 'PUT', '/storage/config', {
    url: `http://webdav.example.test:${new URL(privateTarget.url).port}`,
    confirm_existing_access: true,
  });

  assert.equal(result.response.status, 409);
  assert.equal(result.body.storage_code, 'DOCUMENT_STORAGE_CONFIG_PROTECTED');
  assert.equal(lookupCount, 2);
  assert.equal(privateTarget.requests.length, 0);
  assert.equal(storage.getConfig(get()).url, current.url);
});

test('trusted environment WebDAV targets may use private network addresses', async (t) => {
  storage.__setPrivateNetworkAccessForTests?.(false);
  const webdav = await createWebdavServer(t);
  storage.__setHostnameLookupForTests?.(async () => [
    { address: '127.0.0.1', family: 4 },
  ]);
  process.env.DOCUMENT_STORAGE_WEBDAV_ENABLED = 'true';
  process.env.DOCUMENT_STORAGE_WEBDAV_URL =
    `http://nas.local:${new URL(webdav.url).port}`;
  process.env.DOCUMENT_STORAGE_WEBDAV_USERNAME = 'alice';
  process.env.DOCUMENT_STORAGE_WEBDAV_PASSWORD = 'secret';
  process.env.DOCUMENT_STORAGE_WEBDAV_PATH = 'documents';

  const result = await storage.testConnection(get());

  assert.deepEqual(result, { ok: true });
  assert.deepEqual(
    webdav.requests.map(({ method }) => method),
    ['MKCOL', 'PUT', 'GET', 'DELETE']
  );
});

test('DOCUMENT_STORAGE_WEBDAV_ALLOW_PRIVATE_NETWORK opt-in allows UI-configured private targets', async (t) => {
  storage.__setPrivateNetworkAccessForTests?.(false);
  const webdav = await createWebdavServer(t);
  // Resolve nas.local to 127.0.0.1 so the HTTP agent actually reaches the test server,
  // while the SSRF guard (which would normally block 127.x) must be bypassed by the flag.
  storage.__setHostnameLookupForTests?.(async () => [
    { address: '127.0.0.1', family: 4 },
  ]);
  process.env.DOCUMENT_STORAGE_WEBDAV_ALLOW_PRIVATE_NETWORK = 'true';
  setConfig({
    enabled: '1',
    url: `http://nas.local:${new URL(webdav.url).port}`,
    username: 'alice',
    password: 'secret',
    path: 'documents',
  });

  const result = await storage.testConnection(get());

  assert.deepEqual(result, { ok: true });
  assert.equal(storage.getStatus(get()).allowPrivateNetwork, true);
});

test('DOCUMENT_STORAGE_WEBDAV_ALLOW_PRIVATE_NETWORK=false keeps SSRF protection active', async (t) => {
  storage.__setPrivateNetworkAccessForTests?.(false);
  storage.__setHostnameLookupForTests?.(async () => [
    { address: '192.168.1.50', family: 4 },
  ]);
  process.env.DOCUMENT_STORAGE_WEBDAV_ALLOW_PRIVATE_NETWORK = 'false';
  setConfig({
    enabled: '0',
    url: 'https://files.example.test/dav',
    username: 'alice',
    password: 'secret',
    path: 'documents',
  });
  const userId = createRouteUser();
  const harness = createRouteHarness({ userId });
  t.after(() => harness.close());

  const result = await routeCall(harness, 'PUT', '/storage/config', {
    url: 'https://webdav.example.test/dav',
  });

  assert.equal(result.response.status, 400);
  assert.equal(result.body.storage_code, 'DOCUMENT_STORAGE_INVALID_CONFIG');
  assert.equal(storage.getStatus(get()).allowPrivateNetwork, false);
});

test('saveConfig persists values and isWebdavUploadEnabled fails closed on incomplete config', async () => {
  storage.saveConfig(get(), {
    enabled: true,
    url: 'https://files.example.test/dav',
    username: 'alice',
    password: 'secret',
    path: 'family/documents',
  });
  assert.equal(storage.isWebdavUploadEnabled(get()), true);
  assert.equal(storage.getStatus(get()).configured, true);

  storage.saveConfig(get(), { url: '' });
  assert.equal(storage.isWebdavUploadEnabled(get()), true);
  assert.equal(storage.getStatus(get()).configured, false);
  await assert.rejects(
    storage.stageDocumentUpload(get(), {
      buffer: Buffer.from('no fallback'),
      mime: 'text/plain',
      category: 'notes',
      originalName: 'note.txt',
    }),
    (error) => assertStorageError(error, 'DOCUMENT_STORAGE_NOT_CONFIGURED')
  );
});

test('buildStorageKey uses UUIDs and preserves sanitized category, name and extension', () => {
  const first = storage.buildStorageKey({
    category: 'Family Photos',
    originalName: '../Summer 2026.JPG',
  });
  const second = storage.buildStorageKey({
    category: 'Family Photos',
    originalName: '../Summer 2026.JPG',
  });

  assert.match(
    first,
    /^family-photos\/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}-summer-2026\.jpg$/i
  );
  assert.notEqual(first, second);
  assert.equal(first.includes('..'), false);
});

test('buildStorageKey trims separators the same way for typical and hostile names', () => {
  const key = (category, originalName) =>
    storage.buildStorageKey({ category, originalName }).replace(/[0-9a-f-]{36}-/, '');

  assert.equal(key('--Family  Photos!!', '__Summer 2026__.JPG'), 'family-photos/summer-2026.jpg');
  assert.equal(key(' Über Größe! ', '  Rechnung #12 .pdf'), 'uber-gro-e/rechnung-12.pdf');
  assert.equal(key('', ''), 'documents/document');
  assert.equal(key('!!!', '!!!.pdf'), 'documents/document.pdf');
  assert.equal(key('-', '-a-.txt'), 'documents/a.txt');
});

test('each name of UI_LOCKING_ENV_KEYS locks exactly one field of the settings (envControlled)', () => {
  // The deploy descriptors leave these names empty (test:installer-schema); here the other
  // side: each one really takes its field out of the settings UI, and no other name does.
  const locked = () => Object.entries(storage.getConfig(get()).envControlled).filter(([, on]) => on).map(([field]) => field);
  assert.deepEqual(locked(), []);
  for (const key of storage.UI_LOCKING_ENV_KEYS) {
    const before = process.env[key];
    process.env[key] = key.endsWith('_ENABLED') ? 'false' : 'x';
    try {
      assert.equal(locked().length, 1, `${key} locks one field`);
    } finally {
      if (before === undefined) delete process.env[key];
      else process.env[key] = before;
    }
  }
  assert.equal(storage.UI_LOCKING_ENV_KEYS.length, Object.keys(storage.getConfig(get()).envControlled).length);
});

test('buildStorageKey handles long separator runs in linear time (CodeQL js/polynomial-redos)', () => {
  const started = performance.now();
  assert.equal(
    storage.buildStorageKey({ category: '-'.repeat(50000) + 'a!', originalName: 'x.pdf' })
      .split('/')[0],
    'a'
  );
  assert.match(
    storage.buildStorageKey({ category: 'docs', originalName: 'a' + '-'.repeat(100000) + '!.pdf' }),
    /-a\.pdf$/
  );
  assert.ok(performance.now() - started < 200, 'slug must not backtrack on long dash runs');
});

test('stageDocumentUpload returns local data when disabled', async () => {
  const result = await storage.stageDocumentUpload(get(), {
    buffer: Buffer.from('local bytes'),
    mime: 'text/plain',
    category: 'notes',
    originalName: 'note.txt',
  });
  assert.deepEqual(result, {
    storage_backend: 'local',
    storage_provider: 'local',
    storage_key: null,
    content_data: Buffer.from('local bytes'),
  });
});

test('migration 67 converts legacy base64 content_data to a binary BLOB (#332)', () => {
  const db = buildMigratedDatabase(MIGRATIONS.filter(({ version }) => version <= 66));
  const userId = db.prepare(`
    INSERT INTO users (username, display_name, password_hash, role)
    VALUES ('m67', 'M67', 'hash', 'admin')
  `).run().lastInsertRowid;
  const insert = db.prepare(`
    INSERT INTO family_documents (
      name, category, visibility, original_name, mime_type, file_size,
      content_data, storage_provider, storage_backend, storage_key, created_by
    ) VALUES (?, 'other', 'family', ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const bytes = Buffer.from('legacy pdf payload');
  const localId = insert.run(
    'Legacy local', 'legacy.pdf', 'application/pdf', bytes.length,
    bytes.toString('base64'), 'local', 'local', null, userId
  ).lastInsertRowid;
  const webdavId = insert.run(
    'Remote', 'remote.pdf', 'application/pdf', 0,
    '', 'external', 'webdav', 'archive/remote.pdf', userId
  ).lastInsertRowid;

  // Vor der Migration ist der Wert ein base64-TEXT-String.
  assert.equal(typeof db.prepare('SELECT content_data FROM family_documents WHERE id = ?').get(localId).content_data, 'string');

  const migration = MIGRATIONS.find(({ version }) => version === 67);
  applyMigration(db, migration);

  const local = db.prepare('SELECT content_data FROM family_documents WHERE id = ?').get(localId).content_data;
  assert.ok(Buffer.isBuffer(local), 'local content_data is stored as a BLOB after migration');
  assert.deepEqual(local, bytes);
  // WebDAV-Zeile (extern, content_data = '') bleibt unberührt.
  assert.equal(db.prepare('SELECT content_data FROM family_documents WHERE id = ?').get(webdavId).content_data, '');

  // Idempotent: erneuter Lauf der up-Logik lässt bereits binäre Werte unverändert.
  migration.up(db);
  assert.deepEqual(db.prepare('SELECT content_data FROM family_documents WHERE id = ?').get(localId).content_data, bytes);
  db.close();
});

test('stageDocumentUpload creates WebDAV collections and uploads with Basic auth', async (t) => {
  const webdav = await createWebdavServer(t);
  setConfig({
    enabled: '1',
    url: webdav.url,
    username: 'alice',
    password: 'secret',
    path: 'family/documents',
  });

  const staged = await storage.stageDocumentUpload(get(), {
    buffer: Buffer.from('remote bytes'),
    mime: 'text/plain',
    category: 'School Notes',
    originalName: 'Math Notes.TXT',
  });

  assert.equal(staged.storage_backend, 'webdav');
  assert.equal(staged.storage_provider, 'external');
  assert.equal(staged.content_data, '');
  assert.match(staged.storage_key, /^school-notes\/.+-math-notes\.txt$/);
  assert.deepEqual(
    webdav.requests.map(({ method, url }) => ({ method, url })),
    [
      { method: 'MKCOL', url: '/family' },
      { method: 'MKCOL', url: '/family/documents' },
      { method: 'MKCOL', url: '/family/documents/school-notes' },
      { method: 'PUT', url: `/family/documents/${staged.storage_key}` },
    ]
  );
  assert.ok(webdav.requests.every(({ authorization }) => authorization ===
    `Basic ${Buffer.from('alice:secret').toString('base64')}`));
  assert.deepEqual(
    webdav.files.get(`/family/documents/${staged.storage_key}`),
    Buffer.from('remote bytes')
  );
});

test('stageDocumentUpload reports upload failures without local fallback', async (t) => {
  const webdav = await createWebdavServer(t, {
    handler(req, res) {
      if (req.method === 'PUT') {
        res.writeHead(503);
        res.end('offline');
        return true;
      }
      return false;
    },
  });
  setConfig({
    enabled: '1',
    url: webdav.url,
    username: 'alice',
    password: 'secret',
    path: 'documents',
  });

  await assert.rejects(
    storage.stageDocumentUpload(get(), {
      buffer: Buffer.from('must stay remote'),
      mime: 'text/plain',
      category: 'notes',
      originalName: 'note.txt',
    }),
    (error) => assertStorageError(error, 'DOCUMENT_STORAGE_UPLOAD_FAILED')
  );
  assert.equal(
    webdav.requests.some(({ method }) => method === 'PUT'),
    true
  );
});

test('stageDocumentUpload never follows cross-origin WebDAV redirects', async (t) => {
  for (const status of [307, 308]) {
    const redirected = await createWebdavServer(t);
    const webdav = await createWebdavServer(t, {
      handler(req, res) {
        if (req.method === 'PUT') {
          res.writeHead(status, { Location: `${redirected.url}/captured` });
          res.end();
          return true;
        }
        return false;
      },
    });
    setConfig({
      enabled: '1',
      url: webdav.url,
      username: 'alice',
      password: 'secret',
      path: `redirect-${status}`,
    });

    await assert.rejects(
      storage.stageDocumentUpload(get(), {
        buffer: Buffer.from(`sensitive document ${status}`),
        mime: 'text/plain',
        category: 'notes',
        originalName: 'private.txt',
      }),
      (error) => assertStorageError(error, 'DOCUMENT_STORAGE_UPLOAD_FAILED')
    );
    assert.deepEqual(redirected.requests, []);
  }
});

test('readDocumentContent branches on storage_backend and reads disabled WebDAV documents', async (t) => {
  const webdav = await createWebdavServer(t);
  setConfig({
    enabled: '0',
    url: webdav.url,
    username: 'alice',
    password: 'secret',
    path: 'documents',
  });
  webdav.files.set('/documents/archive/file.pdf', Buffer.from('webdav pdf'));

  // Binärer BLOB (Regelfall seit Migration 67): better-sqlite3 liefert einen Buffer.
  const local = await storage.readDocumentContent(get(), {
    storage_backend: 'local',
    content_data: Buffer.from('local pdf'),
    mime_type: 'application/pdf',
  });
  assert.deepEqual(local, { buffer: Buffer.from('local pdf'), mime: 'application/pdf' });

  // Alt-Zeile (base64-TEXT vor der Migration) wird weiterhin toleriert.
  const localLegacy = await storage.readDocumentContent(get(), {
    storage_backend: 'local',
    content_data: Buffer.from('local pdf').toString('base64'),
    mime_type: 'application/pdf',
  });
  assert.deepEqual(localLegacy, { buffer: Buffer.from('local pdf'), mime: 'application/pdf' });

  const remote = await storage.readDocumentContent(get(), {
    storage_backend: 'webdav',
    storage_key: 'archive/file.pdf',
    mime_type: 'application/pdf',
  });
  assert.deepEqual(remote, { buffer: Buffer.from('webdav pdf'), mime: 'application/pdf' });

  const dms = await storage.readDocumentContent(get(),
    { storage_backend: 'dms', storage_key: '42', mime_type: 'application/pdf' },
    { dmsResolver: async () => Buffer.from('dms pdf') }
  );
  assert.deepEqual(dms, { buffer: Buffer.from('dms pdf'), mime: 'application/pdf' });
  await assert.rejects(
    storage.readDocumentContent(get(), {
      storage_backend: 'dms',
      storage_key: '42',
      mime_type: 'application/pdf',
    }),
    (error) => assertStorageError(error, 'DOCUMENT_STORAGE_READ_FAILED')
  );
});

test('readDocumentContent rejects oversized responses before and during streaming', async (t) => {
  const oversized = 5 * 1024 * 1024 + 1;
  const webdav = await createWebdavServer(t, {
    handler(req, res) {
      if (req.method !== 'GET') return false;
      if (req.url === '/documents/declared.bin') {
        res.writeHead(200, { 'Content-Length': oversized });
        res.end();
        return true;
      }
      if (req.url === '/documents/streamed.bin') {
        res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
        Readable.from([
          Buffer.alloc(3 * 1024 * 1024),
          Buffer.alloc(3 * 1024 * 1024),
        ]).pipe(res);
        return true;
      }
      return false;
    },
  });
  setConfig({
    enabled: '0',
    url: webdav.url,
    username: 'alice',
    password: 'secret',
    path: 'documents',
  });

  for (const storageKey of ['declared.bin', 'streamed.bin']) {
    await assert.rejects(
      storage.readDocumentContent(get(), {
        storage_backend: 'webdav',
        storage_key: storageKey,
        mime_type: 'application/octet-stream',
      }),
      (error) => assertStorageError(error, 'DOCUMENT_STORAGE_TOO_LARGE')
    );
  }
});

test('WebDAV requests time out with a stable storage error', async (t) => {
  const webdav = await createWebdavServer(t, {
    async handler(req, res) {
      if (req.method !== 'GET') return false;
      await new Promise((resolve) => setTimeout(resolve, 250));
      res.writeHead(200);
      res.end('late');
      return true;
    },
  });
  setConfig({
    enabled: '0',
    url: webdav.url,
    username: 'alice',
    password: 'secret',
    path: 'documents',
  });
  storage.__setRequestTimeoutForTests(30);

  await assert.rejects(
    storage.readDocumentContent(get(), {
      storage_backend: 'webdav',
      storage_key: 'slow.txt',
      mime_type: 'text/plain',
    }),
    (error) => assertStorageError(error, 'DOCUMENT_STORAGE_READ_FAILED')
  );
});

test('cleanup and delete remove only WebDAV content and accept remote 404', async (t) => {
  const webdav = await createWebdavServer(t);
  setConfig({
    enabled: '0',
    url: webdav.url,
    username: 'alice',
    password: 'secret',
    path: 'documents',
  });
  webdav.files.set('/documents/present.txt', Buffer.from('present'));

  await storage.cleanupStagedUpload(get(), {
    storage_backend: 'local',
    storage_key: null,
  });
  await storage.deleteDocumentContent(get(), {
    storage_backend: 'dms',
    storage_key: '42',
  });
  await storage.deleteDocumentContent(get(), {
    storage_backend: 'webdav',
    storage_key: 'missing.txt',
  });
  await storage.cleanupStagedUpload(get(), {
    storage_backend: 'webdav',
    storage_key: 'present.txt',
  });

  assert.equal(webdav.files.has('/documents/present.txt'), false);
  assert.deepEqual(
    webdav.requests.filter(({ method }) => method === 'DELETE').map(({ url }) => url),
    ['/documents/missing.txt', '/documents/present.txt']
  );
});

test('deleteDocumentContent preserves stable failure codes', async (t) => {
  const webdav = await createWebdavServer(t, {
    handler(req, res) {
      if (req.method === 'DELETE') {
        res.writeHead(500);
        res.end();
        return true;
      }
      return false;
    },
  });
  setConfig({
    enabled: '0',
    url: webdav.url,
    username: 'alice',
    password: 'secret',
    path: 'documents',
  });

  await assert.rejects(
    storage.deleteDocumentContent(get(), {
      storage_backend: 'webdav',
      storage_key: 'keep.txt',
    }),
    (error) => assertStorageError(error, 'DOCUMENT_STORAGE_DELETE_FAILED')
  );
});

test('cleanupStagedUpload maps remote failures to a cleanup-specific code', async (t) => {
  const webdav = await createWebdavServer(t, {
    handler(req, res) {
      if (req.method === 'DELETE') {
        res.writeHead(503);
        res.end();
        return true;
      }
      return false;
    },
  });
  setConfig({
    enabled: '0',
    url: webdav.url,
    username: 'alice',
    password: 'secret',
    path: 'documents',
  });

  await assert.rejects(
    storage.cleanupStagedUpload(get(), {
      storage_backend: 'webdav',
      storage_key: 'staged.txt',
    }),
    (error) => assertStorageError(error, 'DOCUMENT_STORAGE_CLEANUP_FAILED')
  );
});

test('document meta keeps provider compatibility and reports the active upload backend', async (t) => {
  const userId = createRouteUser();
  const harness = createRouteHarness({ userId });
  t.after(() => harness.close());

  let result = await routeCall(harness, 'GET', '/meta/options');
  assert.equal(result.response.status, 200);
  assert.deepEqual(result.body.data.storage_providers, ['local', 'external']);
  assert.equal(result.body.data.active_upload_backend, 'local');
  // Was der Client zum Teilen anbietet (Web Share API), muss hochladbar sein: eine Teilmenge der Antwort.
  assert.deepEqual([...SHAREABLE_MIME].filter((mime) => !result.body.data.allowed_mime_types.includes(mime)), []);
  assert.ok([...SHAREABLE_MIME].length > 0);

  setConfig({ enabled: '1' });
  result = await routeCall(harness, 'GET', '/meta/options');
  assert.equal(result.response.status, 200);
  assert.deepEqual(result.body.data.storage_providers, ['local', 'external']);
  assert.equal(result.body.data.active_upload_backend, 'webdav');
});

test('document routes store local uploads and return storage_backend in create, list and update', async (t) => {
  const userId = createRouteUser();
  const harness = createRouteHarness({ userId });
  t.after(() => harness.close());

  const created = await routeCall(harness, 'POST', '/', uploadBody({
    name: 'Local route upload',
    bytes: 'local route bytes',
  }));
  assert.equal(created.response.status, 201);
  assert.equal(created.body.data.storage_provider, 'local');
  assert.equal(created.body.data.storage_backend, 'local');

  const row = get().prepare(`
    SELECT storage_provider, storage_backend, storage_key, content_data
    FROM family_documents
    WHERE id = ?
  `).get(created.body.data.id);
  assert.deepEqual(row, {
    storage_provider: 'local',
    storage_backend: 'local',
    storage_key: null,
    content_data: Buffer.from('local route bytes'),
  });

  const listed = await routeCall(harness, 'GET', '/');
  assert.equal(listed.response.status, 200);
  assert.equal(
    listed.body.data.find(({ id }) => id === created.body.data.id).storage_backend,
    'local'
  );

  const updated = await routeCall(harness, 'PUT', `/${created.body.data.id}`, {
    name: 'Updated local route upload',
    allowed_member_ids: [],
  });
  assert.equal(updated.response.status, 200);
  assert.equal(updated.body.data.storage_backend, 'local');
});

test('document upload stores WebDAV bytes remotely without a SQLite binary copy', async (t) => {
  const webdav = await createWebdavServer(t);
  setConfig({
    enabled: '1',
    url: webdav.url,
    username: 'alice',
    password: 'secret',
    path: 'documents',
  });
  const userId = createRouteUser();
  const harness = createRouteHarness({ userId });
  t.after(() => harness.close());

  const result = await routeCall(harness, 'POST', '/', uploadBody({
    name: 'Remote route upload',
    category: 'school',
    bytes: 'remote route bytes',
  }));
  assert.equal(result.response.status, 201);
  assert.equal(result.body.data.storage_provider, 'external');
  assert.equal(result.body.data.storage_backend, 'webdav');

  const row = get().prepare(`
    SELECT storage_provider, storage_backend, storage_key, content_data
    FROM family_documents
    WHERE id = ?
  `).get(result.body.data.id);
  assert.equal(row.storage_provider, 'external');
  assert.equal(row.storage_backend, 'webdav');
  assert.equal(row.content_data, '');
  assert.deepEqual(
    webdav.files.get(`/documents/${row.storage_key}`),
    Buffer.from('remote route bytes')
  );
});

// #2946, the other direction of the protection: a document uploaded to the
// old WebDAV target while a new one is saved would stand behind a connection
// that no longer holds. The write is refused and the staged file removed
// where it lies.
/** @param {any} t */
async function heldWebdavMove(t) {
  /** @type {PromiseWithResolvers<void>} */
  const started = Promise.withResolvers();
  /** @type {PromiseWithResolvers<void>} */
  const released = Promise.withResolvers();
  const old = await createWebdavServer(t, {
    async handler(req) {
      if (req.method === 'PUT') {
        started.resolve();
        await released.promise;
      }
      return false;
    },
  });
  const moved = await createWebdavServer(t);
  setConfig({
    enabled: '1',
    url: old.url,
    username: 'alice',
    password: 'secret',
    path: 'documents',
  });
  return {
    old,
    moved,
    // Waits until the upload is held at the old target, saves the new one,
    // and lets the upload go on.
    async moveDuringUpload() {
      await started.promise;
      setConfig({ url: moved.url });
      released.resolve();
    },
  };
}

test('a WebDAV target saved during a document upload refuses the document and removes the file', async (t) => {
  const { old, moved, moveDuringUpload } = await heldWebdavMove(t);
  const userId = createRouteUser();
  const harness = createRouteHarness({ userId });
  t.after(() => harness.close());

  const pending = routeCall(harness, 'POST', '/', uploadBody({
    name: 'Uploaded during a move',
    bytes: 'moved bytes',
  }));
  await moveDuringUpload();
  const result = await pending;

  assert.equal(result.response.status, 409);
  assert.equal(result.body.storage_code, 'DOCUMENT_STORAGE_CONFIG_CHANGED');
  assert.equal(get().prepare(
    "SELECT COUNT(*) AS count FROM family_documents WHERE name = 'Uploaded during a move'"
  ).get().count, 0);
  assert.deepEqual(old.requests.map(({ method }) => method).filter((m) => m !== 'MKCOL'), ['PUT', 'DELETE']);
  assert.equal(old.files.size, 0);
  assert.equal(moved.requests.length, 0);
});

test('a WebDAV target saved during a calendar attachment upload refuses the event and removes the file', async (t) => {
  const { old, moved, moveDuringUpload } = await heldWebdavMove(t);
  const userId = createRouteUser();
  const harness = createRouteHarness({ userId });
  t.after(() => harness.close());
  const body = calendarEventBody({ attachmentBytes: 'moved attachment' });
  const documentCount = () => get().prepare('SELECT COUNT(*) AS count FROM family_documents').get().count;
  const documentsBefore = documentCount();

  const pending = calendarRouteCall(harness, 'POST', '/', body);
  await moveDuringUpload();
  const result = await pending;

  assert.equal(result.response.status, 409);
  assert.equal(result.body.storage_code, 'DOCUMENT_STORAGE_CONFIG_CHANGED');
  assert.equal(get().prepare('SELECT COUNT(*) AS count FROM calendar_events WHERE title = ?')
    .get(body.title).count, 0);
  assert.equal(documentCount(), documentsBefore);
  assert.deepEqual(old.requests.map(({ method }) => method).filter((m) => m !== 'MKCOL'), ['PUT', 'DELETE']);
  assert.equal(old.files.size, 0);
  assert.equal(moved.requests.length, 0);
});

// #2946 for Google Drive: another account connected while a document is
// uploaded. The upload is refused and the file removed through the account
// it went to; the old client never writes its token over the new account's.
test('a Drive account connected during a document upload refuses the document and removes the file from the old account', async (t) => {
  configureFakeDriveStorage();
  get().prepare(`
    INSERT INTO sync_config (key, value) VALUES ('document_storage_selected_backend', 'google_drive')
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `).run();
  /** @type {PromiseWithResolvers<void>} */
  const started = Promise.withResolvers();
  /** @type {PromiseWithResolvers<void>} */
  const released = Promise.withResolvers();
  /** @type {Array<{ call: string, grant: string, fileId?: string }>} */
  const calls = [];
  /** @type {any[]} */
  const clients = [];
  const folder = { id: 'drive-folder', mimeType: 'application/vnd.google-apps.folder', trashed: false };
  googleDriveStorage.__setGoogleApiFactoryForTests({
    createOAuth2: () => {
      const client = {
        /** @type {any} */ credentials: null,
        /** @type {Map<string, any>} */ listeners: new Map(),
        setCredentials(/** @type {any} */ credentials) { this.credentials = credentials; },
        on(/** @type {string} */ event, /** @type {any} */ listener) { this.listeners.set(event, listener); },
      };
      clients.push(client);
      return client;
    },
    createDrive: (/** @type {any} */ client) => ({
      files: {
        async get() { return { data: folder }; },
        async create() {
          calls.push({ call: 'create', grant: client.credentials.refresh_token });
          started.resolve();
          await released.promise;
          return { data: { id: 'uploaded-file' } };
        },
        async delete(/** @type {any} */ { fileId }) {
          calls.push({ call: 'delete', grant: client.credentials.refresh_token, fileId });
        },
      },
    }),
  });
  const userId = createRouteUser();
  const harness = createRouteHarness({ userId });
  t.after(() => harness.close());

  const pending = routeCall(harness, 'POST', '/', uploadBody({
    name: 'Uploaded during an account change',
    bytes: 'drive bytes',
  }));
  await started.promise;
  const setDrive = get().prepare(`
    INSERT INTO sync_config (key, value) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `);
  setDrive.run('document_storage_google_drive_refresh_token', 'refresh-b');
  setDrive.run('document_storage_google_drive_access_token', 'access-b');
  setDrive.run('document_storage_google_drive_account_id', 'account-b');
  released.resolve();
  const result = await pending;

  assert.equal(result.response.status, 409);
  assert.equal(result.body.storage_code, 'DOCUMENT_STORAGE_CONFIG_CHANGED');
  assert.equal(get().prepare(
    "SELECT COUNT(*) AS count FROM family_documents WHERE name = 'Uploaded during an account change'"
  ).get().count, 0);
  assert.deepEqual(calls, [
    { call: 'create', grant: 'refresh' },
    { call: 'delete', grant: 'refresh', fileId: 'uploaded-file' },
  ]);
  // A token refresh of the old client arrives after the new account is stored.
  clients[0].listeners.get('tokens')?.({ access_token: 'access-a-refreshed', expiry_date: 1 });
  assert.equal(get().prepare(
    "SELECT value FROM sync_config WHERE key = 'document_storage_google_drive_access_token'"
  ).get().value, 'access-b');
});

// #2946, the copy of an inherited attachment when a series is split: the copy
// is uploaded before the write like a new attachment and checked the same way.
test('a WebDAV target saved during the attachment copy of a split refuses the split and removes the copy', async (t) => {
  /** @type {PromiseWithResolvers<void>} */
  const started = Promise.withResolvers();
  /** @type {PromiseWithResolvers<void>} */
  const released = Promise.withResolvers();
  let hold = false;
  const old = await createWebdavServer(t, {
    async handler(req) {
      if (hold && req.method === 'PUT') {
        started.resolve();
        await released.promise;
      }
      return false;
    },
  });
  const moved = await createWebdavServer(t);
  setConfig({
    enabled: '1',
    url: old.url,
    username: 'alice',
    password: 'secret',
    path: 'documents',
  });
  const userId = createRouteUser();
  const harness = createRouteHarness({ userId });
  t.after(() => harness.close());
  const series = await calendarRouteCall(harness, 'POST', '/', calendarEventBody({
    start_datetime: '2026-11-19T08:00',
    attachmentBytes: 'series attachment',
    extra: { end_datetime: '2026-11-19T09:00', recurrence_rule: 'FREQ=DAILY;COUNT=5' },
  }));
  assert.equal(series.response.status, 201);
  const seriesId = series.body.data.id;
  const filesBefore = [...old.files.keys()];
  assert.equal(filesBefore.length, 1);
  const count = (/** @type {string} */ table) => get().prepare(`SELECT COUNT(*) AS count FROM ${table}`).get().count;
  const eventsBefore = count('calendar_events');
  const documentsBefore = count('family_documents');

  hold = true;
  const pending = calendarRouteCall(
    harness,
    'PUT',
    `/${seriesId}/occurrences/2026-11-21T08:00:00/following`,
    { title: 'Split during a move' }
  );
  await started.promise;
  setConfig({ url: moved.url });
  released.resolve();
  const result = await pending;

  assert.equal(result.response.status, 409);
  assert.equal(result.body.storage_code, 'DOCUMENT_STORAGE_CONFIG_CHANGED');
  assert.equal(count('calendar_events'), eventsBefore);
  assert.equal(count('family_documents'), documentsBefore);
  assert.deepEqual([...old.files.keys()], filesBefore);
  assert.equal(old.requests.filter(({ method }) => method === 'DELETE').length, 1);
  assert.equal(moved.requests.length, 0);
});

test('enabled WebDAV upload failures return a stable error and never create a local row', async (t) => {
  const webdav = await createWebdavServer(t, {
    handler(req, res) {
      if (req.method !== 'PUT') return false;
      res.writeHead(503);
      res.end();
      return true;
    },
  });
  setConfig({
    enabled: '1',
    url: webdav.url,
    username: 'alice',
    password: 'secret',
    path: 'documents',
  });
  const userId = createRouteUser();
  const harness = createRouteHarness({ userId });
  t.after(() => harness.close());

  const result = await routeCall(harness, 'POST', '/', uploadBody({
    name: 'Rejected remote upload',
  }));
  assert.equal(result.response.status, 502);
  assert.equal(result.body.code, 502);
  assert.equal(result.body.storage_code, 'DOCUMENT_STORAGE_UPLOAD_FAILED');
  assert.equal(
    get().prepare('SELECT COUNT(*) AS count FROM family_documents WHERE name = ?')
      .get('Rejected remote upload').count,
    0
  );
});

test('document upload removes staged WebDAV content when the database transaction fails', async (t) => {
  const webdav = await createWebdavServer(t);
  setConfig({
    enabled: '1',
    url: webdav.url,
    username: 'alice',
    password: 'secret',
    path: 'documents',
  });
  const userId = createRouteUser();
  const harness = createRouteHarness({ userId });
  t.after(() => harness.close());

  // The insert fails inside the transaction, after the content was staged.
  // Until #2810 an access id without an account did it (the foreign key); the
  // route refuses that id before staging now, so a trigger stands in.
  get().exec(`CREATE TEMP TRIGGER fail_compensated_upload BEFORE INSERT ON family_documents
    WHEN NEW.name = 'Compensated upload' BEGIN SELECT RAISE(ABORT, 'test: the insert fails'); END`);
  t.after(() => get().exec('DROP TRIGGER IF EXISTS fail_compensated_upload'));
  const result = await routeCall(harness, 'POST', '/', uploadBody({
    name: 'Compensated upload',
  }));
  assert.equal(result.response.status, 500);
  assert.equal(
    get().prepare('SELECT COUNT(*) AS count FROM family_documents WHERE name = ?')
      .get('Compensated upload').count,
    0
  );
  assert.equal(webdav.files.size, 0);
  assert.equal(webdav.requests.some(({ method }) => method === 'DELETE'), true);
});

test('document upload surfaces cleanup failure after a failed database transaction', async (t) => {
  const webdav = await createWebdavServer(t, {
    handler(req, res) {
      if (req.method !== 'DELETE') return false;
      res.writeHead(503);
      res.end();
      return true;
    },
  });
  setConfig({
    enabled: '1',
    url: webdav.url,
    username: 'alice',
    password: 'secret',
    path: 'documents',
  });
  const userId = createRouteUser();
  const harness = createRouteHarness({ userId });
  t.after(() => harness.close());

  // The insert fails inside the transaction, after the content was staged.
  // Until #2810 an access id without an account did it (the foreign key); the
  // route refuses that id before staging now, so a trigger stands in.
  get().exec(`CREATE TEMP TRIGGER fail_cleanup_upload BEFORE INSERT ON family_documents
    WHEN NEW.name = 'Cleanup failure upload' BEGIN SELECT RAISE(ABORT, 'test: the insert fails'); END`);
  t.after(() => get().exec('DROP TRIGGER IF EXISTS fail_cleanup_upload'));
  const result = await routeCall(harness, 'POST', '/', uploadBody({
    name: 'Cleanup failure upload',
  }));
  assert.equal(result.response.status, 502);
  assert.equal(result.body.storage_code, 'DOCUMENT_STORAGE_CLEANUP_FAILED');
  assert.equal(
    get().prepare('SELECT COUNT(*) AS count FROM family_documents WHERE name = ?')
      .get('Cleanup failure upload').count,
    0
  );
  assert.equal(webdav.files.size, 1);
});

test('preview and download read WebDAV documents through the shared storage service', async (t) => {
  const webdav = await createWebdavServer(t);
  setConfig({
    enabled: '0',
    url: webdav.url,
    username: 'alice',
    password: 'secret',
    path: 'documents',
  });
  const userId = createRouteUser();
  const documentId = insertRouteDocument(userId, {
    originalName: 'remote.txt',
    fileSize: 12,
    contentData: '',
    storageProvider: 'external',
    storageBackend: 'webdav',
    storageKey: 'archive/remote.txt',
  });
  webdav.files.set('/documents/archive/remote.txt', Buffer.from('remote bytes'));
  const harness = createRouteHarness({ userId });
  const baseUrl = await harness.start();
  t.after(() => harness.close());

  for (const endpoint of ['preview', 'download']) {
    const response = await fetch(
      `${baseUrl}/api/v1/documents/${documentId}/${endpoint}`
    );
    assert.equal(response.status, 200);
    assert.equal(await response.text(), 'remote bytes');
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  }
  assert.equal(
    webdav.requests.filter(({ method }) => method === 'GET').length,
    2
  );
});

test('deleting WebDAV documents removes remote content before deleting the database row', async (t) => {
  const webdav = await createWebdavServer(t);
  setConfig({
    enabled: '0',
    url: webdav.url,
    username: 'alice',
    password: 'secret',
    path: 'documents',
  });
  const userId = createRouteUser();
  const documentId = insertRouteDocument(userId, {
    contentData: '',
    storageProvider: 'external',
    storageBackend: 'webdav',
    storageKey: 'delete/present.txt',
  });
  webdav.files.set('/documents/delete/present.txt', Buffer.from('delete me'));
  const harness = createRouteHarness({ userId });
  t.after(() => harness.close());

  const result = await routeCall(harness, 'DELETE', `/${documentId}`);
  assert.equal(result.response.status, 204);
  assert.equal(webdav.files.has('/documents/delete/present.txt'), false);
  assert.equal(
    get().prepare('SELECT id FROM family_documents WHERE id = ?').get(documentId),
    undefined
  );
});

test('deleting a WebDAV document accepts remote 404 and deletes the database row', async (t) => {
  const webdav = await createWebdavServer(t);
  setConfig({
    enabled: '0',
    url: webdav.url,
    username: 'alice',
    password: 'secret',
    path: 'documents',
  });
  const userId = createRouteUser();
  const documentId = insertRouteDocument(userId, {
    contentData: '',
    storageProvider: 'external',
    storageBackend: 'webdav',
    storageKey: 'delete/missing.txt',
  });
  const harness = createRouteHarness({ userId });
  t.after(() => harness.close());

  const result = await routeCall(harness, 'DELETE', `/${documentId}`);
  assert.equal(result.response.status, 204);
  assert.equal(
    get().prepare('SELECT id FROM family_documents WHERE id = ?').get(documentId),
    undefined
  );
});

test('failed WebDAV delete returns a stable error and preserves the database row', async (t) => {
  const webdav = await createWebdavServer(t, {
    handler(req, res) {
      if (req.method !== 'DELETE') return false;
      res.writeHead(503);
      res.end();
      return true;
    },
  });
  setConfig({
    enabled: '0',
    url: webdav.url,
    username: 'alice',
    password: 'secret',
    path: 'documents',
  });
  const userId = createRouteUser();
  const documentId = insertRouteDocument(userId, {
    contentData: '',
    storageProvider: 'external',
    storageBackend: 'webdav',
    storageKey: 'delete/keep.txt',
  });
  const harness = createRouteHarness({ userId });
  t.after(() => harness.close());

  const result = await routeCall(harness, 'DELETE', `/${documentId}`);
  assert.equal(result.response.status, 502);
  assert.equal(result.body.storage_code, 'DOCUMENT_STORAGE_DELETE_FAILED');
  // #2622: the class in `detail` is for the admin's storage settings (test
  // and config); a member deleting, uploading or previewing gets the case only.
  assert.equal(result.body.reason, 'documents_storage_failed');
  assert.equal(result.body.detail, undefined, JSON.stringify(result.body));
  assert.equal(
    get().prepare('SELECT id FROM family_documents WHERE id = ?').get(documentId).id,
    documentId
  );
});

test('orphaned DMS documents are never resolved as WebDAV content', async (t) => {
  const webdav = await createWebdavServer(t);
  setConfig({
    enabled: '0',
    url: webdav.url,
    username: 'alice',
    password: 'secret',
    path: 'documents',
  });
  const userId = createRouteUser();
  const documentId = insertRouteDocument(userId, {
    contentData: '',
    storageProvider: 'external',
    storageBackend: 'dms',
    storageKey: 'orphan-id',
  });
  const harness = createRouteHarness({ userId });
  t.after(() => harness.close());

  const result = await routeCall(harness, 'GET', `/${documentId}/preview`);
  assert.equal(result.response.status, 404);
  assert.equal(
    webdav.requests.some(({ method }) => method === 'GET'),
    false
  );
});

test('calendar stores a new local attachment once in document storage', async (t) => {
  const userId = createRouteUser();
  const harness = createRouteHarness({ userId });
  t.after(() => harness.close());

  const result = await calendarRouteCall(
    harness,
    'POST',
    '/',
    calendarEventBody({ attachmentBytes: 'local calendar bytes' })
  );

  assert.equal(result.response.status, 201);
  assert.equal(result.body.data.attachment_data, null);
  assert.ok(result.body.data.attachment_document_id);
  assert.equal(
    result.body.data.attachment_preview_url,
    `/api/v1/documents/${result.body.data.attachment_document_id}/preview`
  );
  assert.equal(
    result.body.data.attachment_download_url,
    `/api/v1/documents/${result.body.data.attachment_document_id}/download`
  );

  const event = get().prepare(`
    SELECT attachment_data, attachment_document_id
    FROM calendar_events
    WHERE id = ?
  `).get(result.body.data.id);
  assert.equal(event.attachment_data, null);
  const document = get().prepare(`
    SELECT storage_provider, storage_backend, storage_key, content_data
    FROM family_documents
    WHERE id = ?
  `).get(event.attachment_document_id);
  assert.deepEqual(document, {
    storage_provider: 'local',
    storage_backend: 'local',
    storage_key: null,
    content_data: Buffer.from('local calendar bytes'),
  });
});

test('calendar stores a new WebDAV attachment remotely without a SQLite binary copy', async (t) => {
  const webdav = await createWebdavServer(t);
  setConfig({
    enabled: '1',
    url: webdav.url,
    username: 'alice',
    password: 'secret',
    path: 'documents',
  });
  const userId = createRouteUser();
  const harness = createRouteHarness({ userId });
  t.after(() => harness.close());

  const result = await calendarRouteCall(
    harness,
    'POST',
    '/',
    calendarEventBody({ attachmentBytes: 'remote calendar bytes' })
  );

  assert.equal(result.response.status, 201);
  const event = get().prepare(`
    SELECT attachment_data, attachment_document_id
    FROM calendar_events
    WHERE id = ?
  `).get(result.body.data.id);
  assert.equal(event.attachment_data, null);
  const document = get().prepare(`
    SELECT storage_provider, storage_backend, storage_key, content_data
    FROM family_documents
    WHERE id = ?
  `).get(event.attachment_document_id);
  assert.equal(document.storage_provider, 'external');
  assert.equal(document.storage_backend, 'webdav');
  assert.equal(document.content_data, '');
  assert.deepEqual(
    webdav.files.get(`/documents/${document.storage_key}`),
    Buffer.from('remote calendar bytes')
  );
});

test('calendar rejects failed WebDAV attachment uploads with a stable storage code', async (t) => {
  const webdav = await createWebdavServer(t, {
    handler(req, res) {
      if (req.method !== 'PUT') return false;
      res.writeHead(503);
      res.end();
      return true;
    },
  });
  setConfig({
    enabled: '1',
    url: webdav.url,
    username: 'alice',
    password: 'secret',
    path: 'documents',
  });
  const userId = createRouteUser();
  const harness = createRouteHarness({ userId });
  t.after(() => harness.close());

  const result = await calendarRouteCall(
    harness,
    'POST',
    '/',
    calendarEventBody({ title: 'Rejected calendar upload' })
  );

  assert.equal(result.response.status, 502);
  assert.equal(result.body.code, 502);
  assert.equal(result.body.storage_code, 'DOCUMENT_STORAGE_UPLOAD_FAILED');
  assert.equal(
    get().prepare('SELECT COUNT(*) AS count FROM calendar_events WHERE title = ?')
      .get('Rejected calendar upload').count,
    0
  );
});

test('calendar edit without attachment fields does not upload or replace the document', async (t) => {
  const webdav = await createWebdavServer(t);
  setConfig({
    enabled: '1',
    url: webdav.url,
    username: 'alice',
    password: 'secret',
    path: 'documents',
  });
  const userId = createRouteUser();
  const harness = createRouteHarness({ userId });
  t.after(() => harness.close());

  const created = await calendarRouteCall(
    harness,
    'POST',
    '/',
    calendarEventBody({ attachmentBytes: 'unchanged bytes' })
  );
  assert.equal(created.response.status, 201);
  const originalDocumentId = created.body.data.attachment_document_id;
  const putCount = webdav.requests.filter(({ method }) => method === 'PUT').length;

  const updated = await calendarRouteCall(
    harness,
    'PUT',
    `/${created.body.data.id}`,
    { title: 'Updated without attachment payload' }
  );

  assert.equal(updated.response.status, 200);
  assert.equal(updated.body.data.attachment_document_id, originalDocumentId);
  assert.equal(updated.body.data.attachment_data, null);
  assert.equal(
    webdav.requests.filter(({ method }) => method === 'PUT').length,
    putCount
  );
  assert.equal(
    get().prepare('SELECT COUNT(*) AS count FROM family_documents WHERE id = ?')
      .get(originalDocumentId).count,
    1
  );
});

test('calendar attachment replacement links a new document and preserves the old one', async (t) => {
  const userId = createRouteUser();
  const harness = createRouteHarness({ userId });
  t.after(() => harness.close());

  const created = await calendarRouteCall(
    harness,
    'POST',
    '/',
    calendarEventBody({ attachmentBytes: 'first calendar bytes' })
  );
  assert.equal(created.response.status, 201);
  const originalDocumentId = created.body.data.attachment_document_id;

  const updated = await calendarRouteCall(
    harness,
    'PUT',
    `/${created.body.data.id}`,
    {
      attachment_name: 'replacement.txt',
      attachment_data: `data:text/plain;base64,${Buffer.from('replacement bytes').toString('base64')}`,
    }
  );

  assert.equal(updated.response.status, 200);
  assert.notEqual(updated.body.data.attachment_document_id, originalDocumentId);
  assert.equal(updated.body.data.attachment_data, null);
  const documents = get().prepare(`
    SELECT id, content_data
    FROM family_documents
    WHERE id IN (?, ?)
    ORDER BY id
  `).all(originalDocumentId, updated.body.data.attachment_document_id);
  assert.equal(documents.length, 2);
  assert.deepEqual(
    documents.find(({ id }) => id === originalDocumentId).content_data,
    Buffer.from('first calendar bytes')
  );
  assert.deepEqual(
    documents.find(({ id }) => id === updated.body.data.attachment_document_id).content_data,
    Buffer.from('replacement bytes')
  );
});

test('calendar attachment removal unlinks the event without deleting the document', async (t) => {
  const userId = createRouteUser();
  const harness = createRouteHarness({ userId });
  t.after(() => harness.close());

  const created = await calendarRouteCall(
    harness,
    'POST',
    '/',
    calendarEventBody({ attachmentBytes: 'keep document bytes' })
  );
  assert.equal(created.response.status, 201);
  const documentId = created.body.data.attachment_document_id;

  const removed = await calendarRouteCall(
    harness,
    'PUT',
    `/${created.body.data.id}`,
    { remove_attachment: true }
  );

  assert.equal(removed.response.status, 200);
  assert.equal(removed.body.data.attachment_document_id, null);
  assert.equal(removed.body.data.attachment_name, null);
  assert.equal(removed.body.data.attachment_mime, null);
  assert.equal(removed.body.data.attachment_size, null);
  assert.equal(removed.body.data.attachment_data, null);
  assert.equal(removed.body.data.attachment_preview_url, null);
  assert.equal(removed.body.data.attachment_download_url, null);
  assert.equal(
    get().prepare('SELECT COUNT(*) AS count FROM family_documents WHERE id = ?')
      .get(documentId).count,
    1
  );

  const deleted = await calendarRouteCall(
    harness,
    'DELETE',
    `/${created.body.data.id}`
  );
  assert.equal(deleted.response.status, 204);
  assert.equal(
    get().prepare('SELECT COUNT(*) AS count FROM family_documents WHERE id = ?')
      .get(documentId).count,
    1
  );
});

test('calendar explicit null attachment data unlinks without deleting the document', async (t) => {
  const userId = createRouteUser();
  const harness = createRouteHarness({ userId });
  t.after(() => harness.close());

  const created = await calendarRouteCall(
    harness,
    'POST',
    '/',
    calendarEventBody({ attachmentBytes: 'null unlink bytes' })
  );
  const documentId = created.body.data.attachment_document_id;

  const removed = await calendarRouteCall(
    harness,
    'PUT',
    `/${created.body.data.id}`,
    { attachment_data: null }
  );

  assert.equal(removed.response.status, 200);
  assert.equal(removed.body.data.attachment_document_id, null);
  assert.equal(
    get().prepare('SELECT COUNT(*) AS count FROM family_documents WHERE id = ?')
      .get(documentId).count,
    1
  );
});

test('calendar keeps legacy attachment blobs readable as data URLs', async (t) => {
  const userId = createRouteUser();
  const eventId = get().prepare(`
    INSERT INTO calendar_events (
      title, start_datetime, created_by,
      attachment_name, attachment_mime, attachment_size, attachment_data
    ) VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(
    'Legacy attachment event',
    '2026-06-10T10:00:00.000Z',
    userId,
    'legacy.txt',
    'text/plain',
    12,
    Buffer.from('legacy bytes').toString('base64')
  ).lastInsertRowid;
  const harness = createRouteHarness({ userId });
  t.after(() => harness.close());

  const result = await calendarRouteCall(harness, 'GET', `/${eventId}`);

  assert.equal(result.response.status, 200);
  assert.equal(
    result.body.data.attachment_data,
    `data:text/plain;base64,${Buffer.from('legacy bytes').toString('base64')}`
  );
  assert.equal(result.body.data.attachment_document_id, null);
  assert.equal(result.body.data.attachment_preview_url, null);
  assert.equal(result.body.data.attachment_download_url, null);
});

test('calendar cleans up staged WebDAV content when its database transaction fails', async (t) => {
  const webdav = await createWebdavServer(t);
  setConfig({
    enabled: '1',
    url: webdav.url,
    username: 'alice',
    password: 'secret',
    path: 'documents',
  });
  const userId = createRouteUser();
  const harness = createRouteHarness({ userId });
  t.after(() => harness.close());
  get().exec(`
    CREATE TRIGGER fail_calendar_attachment_event
    BEFORE INSERT ON calendar_events
    WHEN NEW.title = 'Force calendar DB failure'
    BEGIN
      SELECT RAISE(ABORT, 'forced calendar transaction failure');
    END;
  `);
  t.after(() => {
    get().exec('DROP TRIGGER IF EXISTS fail_calendar_attachment_event');
  });

  const result = await calendarRouteCall(
    harness,
    'POST',
    '/',
    calendarEventBody({
      title: 'Force calendar DB failure',
      extra: { document_name: 'Failure cleanup document' },
    })
  );

  assert.equal(result.response.status, 500);
  assert.equal(
    get().prepare('SELECT COUNT(*) AS count FROM family_documents WHERE name = ?')
      .get('Failure cleanup document').count,
    0
  );
  assert.equal(webdav.files.size, 0);
  assert.equal(
    webdav.requests.some(({ method }) => method === 'DELETE'),
    true
  );
});

test('document storage configuration endpoints are admin-only', async (t) => {
  const userId = createRouteUser();
  const harness = createRouteHarness({ userId, role: 'member' });
  t.after(() => harness.close());

  for (const [method, pathname, body] of [
    ['GET', '/storage/config', undefined],
    ['PUT', '/storage/config', { enabled: false }],
    ['POST', '/storage/test', {}],
  ]) {
    const result = await routeCall(harness, method, pathname, body);
    assert.equal(result.response.status, 403, `${method} ${pathname}`);
    assert.equal(result.body.code, 403);
  }
});

test('document storage config status masks passwords and reports effective env control', async (t) => {
  clearWebdavDocuments();
  const webdav = await createWebdavServer(t);
  setConfig({
    enabled: '0',
    url: 'https://db.example.test/dav',
    username: 'db-user',
    password: 'db-secret',
    path: 'db/documents',
    last_test: '2026-06-10T12:00:00.000Z',
    last_error: 'previous failure',
  });
  process.env.DOCUMENT_STORAGE_WEBDAV_ENABLED = '1';
  process.env.DOCUMENT_STORAGE_WEBDAV_URL = webdav.url;
  process.env.DOCUMENT_STORAGE_WEBDAV_PATH = 'env/documents';
  const userId = createRouteUser();
  insertRouteDocument(userId, {
    contentData: '',
    storageProvider: 'external',
    storageBackend: 'webdav',
    storageKey: 'status/file.txt',
  });
  const harness = createRouteHarness({ userId });
  t.after(() => harness.close());

  const result = await routeCall(harness, 'GET', '/storage/config');

  assert.equal(result.response.status, 200);
  assert.deepEqual(result.body.data, {
    enabled: true,
    configured: true,
    selected_upload_backend: 'webdav',
    active_upload_backend: 'webdav',
    effective_target: `${webdav.url}/env/documents`,
    local_enabled: false,
    local_path: '/documents',
    webdav_document_count: 1,
    google_drive_document_count: 0,
    google_drive: {
      configured: false,
      connected: false,
      account_email: null,
      account_name: null,
      folder_name: 'Yuvomi/Documents',
      document_count: 0,
      last_test: null,
      last_error: null,
      can_disconnect: true,
    },
    last_test: '2026-06-10T12:00:00.000Z',
    last_error: 'previous failure',
    url: webdav.url,
    username: 'db-user',
    base_path: 'env/documents',
    password_configured: true,
    env_controlled: {
      enabled: true,
      url: true,
      username: false,
      password: false,
      path: true,
    },
  });
  assert.equal('password' in result.body.data, false);
});

test('disabling WebDAV with existing documents changes only future uploads', async (t) => {
  clearWebdavDocuments();
  const webdav = await createWebdavServer(t);
  setConfig({
    enabled: '1',
    url: webdav.url,
    username: 'alice',
    password: 'secret',
    path: 'documents',
  });
  const userId = createRouteUser();
  insertRouteDocument(userId, {
    contentData: '',
    storageProvider: 'external',
    storageBackend: 'webdav',
    storageKey: 'existing.txt',
  });
  const harness = createRouteHarness({ userId });
  t.after(() => harness.close());

  const result = await routeCall(harness, 'PUT', '/storage/config', {
    enabled: false,
  });

  assert.equal(result.response.status, 200);
  assert.equal(result.body.data.enabled, false);
  assert.equal(result.body.data.active_upload_backend, 'local');
  assert.equal(result.body.data.webdav_document_count, 1);
  assert.equal(webdav.requests.length, 0);
  assert.equal(storage.getConfig(get()).url, webdav.url);
  assert.equal(storage.getConfig(get()).password, 'secret');
});

test('existing WebDAV documents prevent required connection data deletion', async (t) => {
  clearWebdavDocuments();
  const webdav = await createWebdavServer(t);
  setConfig({
    enabled: '1',
    url: webdav.url,
    username: 'alice',
    password: 'secret',
    path: 'documents',
  });
  const userId = createRouteUser();
  insertRouteDocument(userId, {
    contentData: '',
    storageProvider: 'external',
    storageBackend: 'webdav',
    storageKey: 'protected.txt',
  });
  const harness = createRouteHarness({ userId });
  t.after(() => harness.close());

  for (const body of [
    { url: '', confirm_existing_access: true },
    { username: '', confirm_existing_access: true },
    { clear_password: true, confirm_existing_access: true },
    { path: '', confirm_existing_access: true },
  ]) {
    const result = await routeCall(harness, 'PUT', '/storage/config', body);
    assert.equal(result.response.status, 409);
    assert.equal(result.body.storage_code, 'DOCUMENT_STORAGE_CONFIG_PROTECTED');
  }
  assert.equal(storage.getConfig(get()).url, webdav.url);
  assert.equal(storage.getConfig(get()).username, 'alice');
  assert.equal(storage.getConfig(get()).password, 'secret');
  assert.equal(storage.getConfig(get()).basePath, 'documents');
  assert.equal(webdav.requests.length, 0);
});

test('protected effective connection changes require explicit confirmation', async (t) => {
  clearWebdavDocuments();
  const current = await createWebdavServer(t);
  const proposed = await createWebdavServer(t);
  setConfig({
    enabled: '1',
    url: current.url,
    username: 'alice',
    password: 'secret',
    path: 'documents',
  });
  const userId = createRouteUser();
  insertRouteDocument(userId, {
    contentData: '',
    storageProvider: 'external',
    storageBackend: 'webdav',
    storageKey: 'protected.txt',
  });
  const harness = createRouteHarness({ userId });
  t.after(() => harness.close());

  const result = await routeCall(harness, 'PUT', '/storage/config', {
    url: proposed.url,
  });

  assert.equal(result.response.status, 409);
  assert.equal(result.body.storage_code, 'DOCUMENT_STORAGE_CONFIG_PROTECTED');
  assert.equal(storage.getConfig(get()).url, current.url);
  assert.equal(proposed.requests.length, 0);
});

// #2946: the protection is decided on the documents as they are at the
// write, not as they were before the target check went to the network.
test('a WebDAV document stored during the target check protects the configuration', async (t) => {
  clearWebdavDocuments();
  t.after(() => clearWebdavDocuments());
  const current = await createWebdavServer(t);
  setConfig({
    enabled: '1',
    url: current.url,
    username: 'alice',
    password: 'secret',
    path: 'documents',
  });
  storage.__setPrivateNetworkAccessForTests(false);
  /** @type {PromiseWithResolvers<void>} */
  const started = Promise.withResolvers();
  /** @type {PromiseWithResolvers<void>} */
  const released = Promise.withResolvers();
  storage.__setHostnameLookupForTests(async () => {
    started.resolve();
    await released.promise;
    return [{ address: '93.184.216.34', family: 4 }];
  });
  const userId = createRouteUser();
  const harness = createRouteHarness({ userId });
  t.after(() => harness.close());

  const pending = routeCall(harness, 'PUT', '/storage/config', {
    url: 'https://webdav.example.test/dav',
  });
  await started.promise;
  insertRouteDocument(userId, {
    contentData: '',
    storageProvider: 'external',
    storageBackend: 'webdav',
    storageKey: 'arrived-meanwhile.txt',
  });
  released.resolve();
  const result = await pending;

  assert.equal(result.response.status, 409);
  assert.equal(result.body.storage_code, 'DOCUMENT_STORAGE_CONFIG_PROTECTED');
  assert.equal(storage.getConfig(get()).url, current.url);
});

// #2946: two confirmed changes that overlap are each verified against the
// configuration they started from; the one that writes second must not
// store a merge of both that no request ever verified.
test('overlapping confirmed WebDAV changes do not store an unverified merge', async (t) => {
  clearWebdavDocuments();
  t.after(() => clearWebdavDocuments());
  const current = await createWebdavServer(t, {
    handler(req, res) {
      if (req.method !== 'GET') return false;
      res.writeHead(200, { 'Content-Length': 2 });
      res.end('ok');
      return true;
    },
  });
  /** @type {PromiseWithResolvers<void>} */
  const started = Promise.withResolvers();
  /** @type {PromiseWithResolvers<void>} */
  const released = Promise.withResolvers();
  const moved = await createWebdavServer(t, {
    async handler(/** @type {any} */ req) {
      if (req.method === 'GET') {
        started.resolve();
        await released.promise;
      }
      return false;
    },
  });
  moved.files.set('/documents/protected.txt', Buffer.from('ok'));
  setConfig({
    enabled: '1',
    url: current.url,
    username: 'alice',
    password: 'secret',
    path: 'documents',
  });
  const userId = createRouteUser();
  insertRouteDocument(userId, {
    contentData: '',
    storageProvider: 'external',
    storageBackend: 'webdav',
    storageKey: 'protected.txt',
  });
  const harness = createRouteHarness({ userId });
  t.after(() => harness.close());

  const moveTarget = routeCall(harness, 'PUT', '/storage/config', {
    url: moved.url,
    confirm_existing_access: true,
  });
  await started.promise;
  const changeAccount = await routeCall(harness, 'PUT', '/storage/config', {
    username: 'bob',
    password: 'other-secret',
    confirm_existing_access: true,
  });
  assert.equal(changeAccount.response.status, 200);
  released.resolve();
  const result = await moveTarget;

  assert.equal(result.response.status, 409);
  assert.equal(result.body.storage_code, 'DOCUMENT_STORAGE_CONFIG_PROTECTED');
  assert.equal(storage.getConfig(get()).url, current.url);
  assert.equal(storage.getConfig(get()).username, 'bob');
  assert.equal(storage.getConfig(get()).password, 'other-secret');
});

// #2946: what counts as a change is measured against the configuration
// stored at the write. A change saved while the target check waits turns an
// unchanged connection into one that needs the admin's confirmation.
test('a WebDAV change saved during the target check is compared at the write', async (t) => {
  clearWebdavDocuments();
  t.after(() => clearWebdavDocuments());
  setConfig({
    enabled: '1',
    url: 'https://files.example.test/dav',
    username: 'alice',
    password: 'secret',
    path: 'documents',
  });
  storage.__setPrivateNetworkAccessForTests(false);
  /** @type {PromiseWithResolvers<void>} */
  const started = Promise.withResolvers();
  /** @type {PromiseWithResolvers<void>} */
  const released = Promise.withResolvers();
  storage.__setHostnameLookupForTests(async () => {
    started.resolve();
    await released.promise;
    return [{ address: '93.184.216.34', family: 4 }];
  });
  const userId = createRouteUser();
  insertRouteDocument(userId, {
    contentData: '',
    storageProvider: 'external',
    storageBackend: 'webdav',
    storageKey: 'protected.txt',
  });
  const harness = createRouteHarness({ userId });
  t.after(() => harness.close());

  const pending = routeCall(harness, 'PUT', '/storage/config', {
    url: 'https://files.example.test/dav',
    username: 'alice',
    password: 'secret',
  });
  await started.promise;
  setConfig({ username: 'bob', password: 'other-secret' });
  released.resolve();
  const result = await pending;

  assert.equal(result.response.status, 409);
  assert.equal(result.body.storage_code, 'DOCUMENT_STORAGE_CONFIG_PROTECTED');
  assert.equal(storage.getConfig(get()).username, 'bob');
  assert.equal(storage.getConfig(get()).password, 'other-secret');
});

test('equivalent normalized WebDAV targets do not require confirmation', async (t) => {
  clearWebdavDocuments();
  const webdav = await createWebdavServer(t);
  setConfig({
    enabled: '1',
    url: `${webdav.url}/`,
    username: 'alice',
    password: 'secret',
    path: '/documents/',
  });
  const userId = createRouteUser();
  insertRouteDocument(userId, {
    contentData: '',
    storageProvider: 'external',
    storageBackend: 'webdav',
    storageKey: 'same-target.txt',
  });
  const harness = createRouteHarness({ userId });
  t.after(() => harness.close());

  const result = await routeCall(harness, 'PUT', '/storage/config', {
    url: webdav.url,
    path: 'documents',
  });

  assert.equal(result.response.status, 200);
  assert.equal(result.body.data.effective_target, `${webdav.url}/documents`);
  assert.equal(webdav.requests.length, 0);
});

test('confirmed protected changes are rejected when an existing object is unavailable or oversized', async (t) => {
  clearWebdavDocuments();
  const current = await createWebdavServer(t);
  const proposed = await createWebdavServer(t, {
    handler(req, res) {
      if (req.method === 'GET' && req.url === '/moved/oversized.txt') {
        res.writeHead(200, { 'Content-Length': 5 * 1024 * 1024 + 1 });
        res.end();
        return true;
      }
      return false;
    },
  });
  setConfig({
    enabled: '1',
    url: current.url,
    username: 'alice',
    password: 'secret',
    path: 'documents',
  });
  const userId = createRouteUser();
  insertRouteDocument(userId, {
    contentData: '',
    storageProvider: 'external',
    storageBackend: 'webdav',
    storageKey: 'oversized.txt',
  });
  const harness = createRouteHarness({ userId });
  t.after(() => harness.close());

  const result = await routeCall(harness, 'PUT', '/storage/config', {
    url: proposed.url,
    path: 'moved',
    confirm_existing_access: true,
  });

  assert.equal(result.response.status, 409);
  assert.equal(result.body.storage_code, 'DOCUMENT_STORAGE_CONFIG_PROTECTED');
  assert.equal(storage.getConfig(get()).url, current.url);
  assert.equal(storage.getConfig(get()).basePath, 'documents');
  assert.deepEqual(
    proposed.requests.map(({ method, url }) => ({ method, url })),
    [{ method: 'GET', url: '/moved/oversized.txt' }]
  );
});

test('confirmed protected changes verify an existing object before persistence', async (t) => {
  clearWebdavDocuments();
  const current = await createWebdavServer(t);
  const proposed = await createWebdavServer(t);
  setConfig({
    enabled: '1',
    url: current.url,
    username: 'alice',
    password: 'secret',
    path: 'documents',
  });
  const userId = createRouteUser();
  insertRouteDocument(userId, {
    contentData: '',
    storageProvider: 'external',
    storageBackend: 'webdav',
    storageKey: 'archive/existing.txt',
  });
  proposed.files.set('/moved/archive/existing.txt', Buffer.from('existing bytes'));
  const harness = createRouteHarness({ userId });
  t.after(() => harness.close());

  const result = await routeCall(harness, 'PUT', '/storage/config', {
    url: proposed.url,
    path: 'moved',
    password: '****',
    confirm_existing_access: true,
  });

  assert.equal(result.response.status, 200);
  assert.equal(result.body.data.url, proposed.url);
  assert.equal(result.body.data.base_path, 'moved');
  assert.equal(result.body.data.password_configured, true);
  assert.equal(storage.getConfig(get()).password, 'secret');
  assert.deepEqual(
    proposed.requests.map(({ method, url }) => ({ method, url })),
    [{ method: 'GET', url: '/moved/archive/existing.txt' }]
  );
});

test('env-controlled config fields ignore writes without triggering protected changes', async (t) => {
  clearWebdavDocuments();
  const envTarget = await createWebdavServer(t);
  setConfig({
    enabled: '1',
    url: 'https://db.example.test/dav',
    username: 'db-user',
    password: 'db-secret',
    path: 'db/documents',
  });
  process.env.DOCUMENT_STORAGE_WEBDAV_URL = envTarget.url;
  process.env.DOCUMENT_STORAGE_WEBDAV_USERNAME = 'env-user';
  const userId = createRouteUser();
  insertRouteDocument(userId, {
    contentData: '',
    storageProvider: 'external',
    storageBackend: 'webdav',
    storageKey: 'env-controlled.txt',
  });
  const harness = createRouteHarness({ userId });
  t.after(() => harness.close());

  const result = await routeCall(harness, 'PUT', '/storage/config', {
    url: 'https://ignored.example.test/dav',
    username: 'ignored-user',
  });

  assert.equal(result.response.status, 200);
  assert.equal(result.body.data.url, envTarget.url);
  assert.equal(result.body.data.username, 'env-user');
  assert.equal(result.body.data.env_controlled.url, true);
  assert.equal(result.body.data.env_controlled.username, true);
  assert.equal(envTarget.requests.length, 0);
});

test('password masks and empty values preserve the stored password unless explicitly cleared', async (t) => {
  clearWebdavDocuments();
  const webdav = await createWebdavServer(t);
  setConfig({
    enabled: '0',
    url: webdav.url,
    username: 'alice',
    password: 'secret',
    path: 'documents',
  });
  const userId = createRouteUser();
  const harness = createRouteHarness({ userId });
  t.after(() => harness.close());

  for (const password of [undefined, '', '****', '••••••••']) {
    const body = password === undefined ? { enabled: false } : { password };
    const result = await routeCall(harness, 'PUT', '/storage/config', body);
    assert.equal(result.response.status, 200);
    assert.equal(storage.getConfig(get()).password, 'secret');
  }

  const cleared = await routeCall(harness, 'PUT', '/storage/config', {
    clear_password: true,
  });
  assert.equal(cleared.response.status, 200);
  assert.equal(cleared.body.data.password_configured, false);
  assert.equal(storage.getConfig(get()).password, null);
});

test('connection test uses hybrid overrides without persisting connection fields', async (t) => {
  clearWebdavDocuments();
  const webdav = await createWebdavServer(t);
  setConfig({
    enabled: '0',
    url: 'https://stored.example.test/dav',
    username: 'stored-user',
    password: 'stored-secret',
    path: 'stored/documents',
  });
  process.env.DOCUMENT_STORAGE_WEBDAV_USERNAME = 'alice';
  const userId = createRouteUser();
  const harness = createRouteHarness({ userId });
  t.after(() => harness.close());

  const result = await routeCall(harness, 'POST', '/storage/test', {
    url: webdav.url,
    username: 'ignored-by-env',
    password: 'secret',
    path: 'test/documents',
  });

  assert.equal(result.response.status, 200);
  assert.deepEqual(result.body.data, { ok: true });
  assert.deepEqual(
    webdav.requests.map(({ method }) => method),
    ['MKCOL', 'MKCOL', 'PUT', 'GET', 'DELETE']
  );
  assert.ok(webdav.requests.every(({ authorization }) => authorization ===
    `Basic ${Buffer.from('alice:secret').toString('base64')}`));
  const config = storage.getConfig(get());
  assert.equal(config.url, 'https://stored.example.test/dav');
  assert.equal(config.username, 'alice');
  assert.equal(config.password, 'stored-secret');
  assert.equal(config.basePath, 'stored/documents');
  assert.match(/** @type {string} */ (config.lastTest), /^\d{4}-\d{2}-\d{2}T/);
});

// Phase 0, section H: the connection test wrote the server's answer into its
// message ("WebDAV connection test failed: PUT failed with status 507 ...") and
// the route sent that text. Now the answer carries the class in `detail`.
test('connection test: a refusing server answers with its class, never its text', async (t) => {
  clearWebdavDocuments();
  const webdav = await createWebdavServer(t, {
    handler: async (req, res) => {
      if (req.method !== 'PUT') return false;
      res.writeHead(507, 'Quota exceeded on dav-internal.lan:8443 for /srv/dav/documents');
      res.end();
      return true;
    },
  });
  const userId = createRouteUser();
  const harness = createRouteHarness({ userId });
  t.after(() => harness.close());

  const result = await routeCall(harness, 'POST', '/storage/test', {
    url: webdav.url, username: 'alice', password: 'secret', path: 'test/documents',
  });

  assert.equal(result.response.status, 502, JSON.stringify(result.body));
  assert.equal(result.body.reason, 'documents_storage_failed');
  assert.equal(result.body.detail, 'HTTP 507');
  assert.doesNotMatch(JSON.stringify(result.body), /dav-internal|\/srv\/dav|Quota|PUT failed/);
  assert.ok(!JSON.stringify(result.body).includes(webdav.url), 'the answer does not repeat the address');
  // The stored last error, shown in the settings, carries the class as well.
  assert.equal(storage.getStatus(get()).lastError, 'WebDAV connection test failed: HTTP 507');
});

// The first request of the test is MKCOL, so a wrong password fails there. Its
// error carried no status, and the answer lost the class the admin needs most.
test('connection test: a refused first request (MKCOL) still answers with its class', async (t) => {
  clearWebdavDocuments();
  const webdav = await createWebdavServer(t, {
    handler: async (req, res) => {
      if (req.method !== 'MKCOL') return false;
      res.writeHead(401, 'Unauthorized for alice on dav-internal.lan');
      res.end();
      return true;
    },
  });
  const userId = createRouteUser();
  const harness = createRouteHarness({ userId });
  t.after(() => harness.close());

  const result = await routeCall(harness, 'POST', '/storage/test', {
    url: webdav.url, username: 'alice', password: 'wrong', path: 'test/documents',
  });

  assert.equal(result.response.status, 502, JSON.stringify(result.body));
  assert.equal(result.body.reason, 'documents_storage_failed');
  assert.equal(result.body.detail, 'HTTP 401');
  assert.doesNotMatch(JSON.stringify(result.body), /dav-internal|MKCOL failed/);
});

test('connection test returns stable storage codes for invalid overrides', async (t) => {
  clearWebdavDocuments();
  const userId = createRouteUser();
  const harness = createRouteHarness({ userId });
  t.after(() => harness.close());

  const result = await routeCall(harness, 'POST', '/storage/test', {
    url: 'ftp://files.example.test',
    username: 'alice',
    password: 'secret',
    path: 'documents',
  });

  assert.equal(result.response.status, 400);
  assert.equal(result.body.storage_code, 'DOCUMENT_STORAGE_INVALID_CONFIG');
});

test('config update rejects invalid URLs before persistence', async (t) => {
  clearWebdavDocuments();
  setConfig({
    enabled: '0',
    url: 'https://valid.example.test/dav',
    username: 'alice',
    password: 'secret',
    path: 'documents',
  });
  const userId = createRouteUser();
  const harness = createRouteHarness({ userId });
  t.after(() => harness.close());

  const result = await routeCall(harness, 'PUT', '/storage/config', {
    url: 'ftp://invalid.example.test',
  });

  assert.equal(result.response.status, 400);
  assert.equal(result.body.storage_code, 'DOCUMENT_STORAGE_INVALID_CONFIG');
  assert.equal(storage.getConfig(get()).url, 'https://valid.example.test/dav');
});

test('testConnection performs and verifies a temporary PUT GET DELETE roundtrip', async (t) => {
  const webdav = await createWebdavServer(t);
  storage.saveConfig(get(), {
    enabled: true,
    url: webdav.url,
    username: 'alice',
    password: 'secret',
    path: 'family/documents',
  });

  const result = await storage.testConnection(get());
  assert.deepEqual(result, { ok: true });

  const methods = webdav.requests.map(({ method }) => method);
  assert.deepEqual(methods, ['MKCOL', 'MKCOL', 'PUT', 'GET', 'DELETE']);
  const temporaryUrl = webdav.requests.find(({ method }) => method === 'PUT').url;
  assert.match(temporaryUrl, /^\/family\/documents\/\.connection-test-[0-9a-f-]+\.bin$/);
  assert.equal(webdav.files.has(temporaryUrl), false);

  const status = storage.getStatus(get());
  assert.match(/** @type {string} */ (status.lastTest), /^\d{4}-\d{2}-\d{2}T/);
  assert.equal(status.lastError, null);
});

test('testConnection deletes its temporary file and persists a stable failure', async (t) => {
  const previousSuccessfulTest = '2026-06-09T08:30:00.000Z';
  const webdav = await createWebdavServer(t, {
    handler(req, res) {
      if (req.method === 'GET') {
        res.writeHead(200);
        res.end('wrong bytes');
        return true;
      }
      return false;
    },
  });
  storage.saveConfig(get(), {
    enabled: true,
    url: webdav.url,
    username: 'alice',
    password: 'secret',
    path: 'documents',
  });
  setConfig({ last_test: previousSuccessfulTest });

  await assert.rejects(
    storage.testConnection(get()),
    (error) => assertStorageError(error, 'DOCUMENT_STORAGE_CONNECTION_TEST_FAILED')
  );
  assert.equal(webdav.requests.some(({ method }) => method === 'DELETE'), true);
  const status = storage.getStatus(get());
  assert.equal(status.lastTest, previousSuccessfulTest);
  assert.match(/** @type {string} */ (status.lastError), /verification/i);
});

// --- Folder-backed local storage (DOCUMENT_STORAGE_LOCAL_* env opt-in) -------

const LOCAL_ENV_KEYS = [
  'DOCUMENT_STORAGE_LOCAL_ENABLED',
  'DOCUMENT_STORAGE_LOCAL_PATH',
];

function withLocalStorage(fn) {
  const dir = mkdtempSync(nodePath.join(tmpdir(), 'yuvomi-docs-'));
  const previous = Object.fromEntries(LOCAL_ENV_KEYS.map((k) => [k, process.env[k]]));
  process.env.DOCUMENT_STORAGE_LOCAL_ENABLED = 'true';
  process.env.DOCUMENT_STORAGE_LOCAL_PATH = dir;
  return {
    dir,
    async run() {
      try {
        await fn(dir);
      } finally {
        for (const key of LOCAL_ENV_KEYS) {
          if (previous[key] === undefined) delete process.env[key];
          else process.env[key] = previous[key];
        }
        rmSync(dir, { recursive: true, force: true });
      }
    },
  };
}

test('getLocalStorageConfig is disabled with a default base path unless env opts in', () => {
  for (const key of LOCAL_ENV_KEYS) delete process.env[key];
  const off = storage.getLocalStorageConfig();
  assert.equal(off.enabled, false);
  assert.equal(off.basePath, '/documents');

  process.env.DOCUMENT_STORAGE_LOCAL_ENABLED = '1';
  process.env.DOCUMENT_STORAGE_LOCAL_PATH = '/srv/docs';
  const on = storage.getLocalStorageConfig();
  assert.equal(on.enabled, true);
  assert.equal(on.basePath, '/srv/docs');
  for (const key of LOCAL_ENV_KEYS) delete process.env[key];
});

test('local storage: upload writes to the folder and round-trips through read/delete', () =>
  withLocalStorage(async (dir) => {
    const content = Buffer.from('hello local folder');
    const staged = await storage.stageDocumentUpload(get(), {
      buffer: content,
      mime: 'application/pdf',
      category: 'invoices',
      originalName: 'bill.pdf',
    });

    assert.equal(staged.storage_backend, 'local');
    assert.equal(staged.storage_provider, 'local');
    assert.equal(staged.content_data, '');
    assert.ok(staged.storage_key && !staged.storage_key.startsWith('/'));
    assert.ok(!staged.storage_key.includes('__abs__'), 'no absolute-path marker');

    const onDisk = nodePath.join(dir, staged.storage_key);
    assert.ok(existsSync(onDisk), 'file exists under the configured base path');
    assert.deepEqual(readFileSync(onDisk), content);

    const doc = {
      storage_backend: 'local',
      storage_key: staged.storage_key,
      mime_type: 'application/pdf',
    };
    const read = await storage.readDocumentContent(get(), doc);
    assert.deepEqual(read.buffer, content);
    assert.equal(read.mime, 'application/pdf');

    await storage.deleteDocumentContent(get(), doc);
    assert.equal(existsSync(onDisk), false, 'file removed on delete');
  }).run());

test('local storage takes precedence over a configured WebDAV backend', () =>
  withLocalStorage(async (dir) => {
    setConfig({
      enabled: 'true',
      url: 'http://127.0.0.1:1/dav',
      username: 'alice',
      password: 'secret',
      path: 'documents',
    });
    const staged = await storage.stageDocumentUpload(get(), {
      buffer: Buffer.from('x'),
      category: 'misc',
      originalName: 'a.txt',
    });
    assert.equal(staged.storage_backend, 'local');
    assert.ok(existsSync(nodePath.join(dir, staged.storage_key)));
  }).run());

test('local storage: a write failure surfaces loudly without a silent fallback', () =>
  withLocalStorage(async (dir) => {
    // Point the base path at a location whose parent is a regular file so the
    // mkdir/writeFile fails; the old fallback to /data/documents is gone.
    const blocker = nodePath.join(dir, 'blocker');
    writeFileSync(blocker, '');
    process.env.DOCUMENT_STORAGE_LOCAL_PATH = nodePath.join(blocker, 'nested');

    await assert.rejects(
      storage.stageDocumentUpload(get(), {
        buffer: Buffer.from('x'),
        category: 'misc',
        originalName: 'a.txt',
      }),
      (error) => assertStorageError(error, 'DOCUMENT_STORAGE_UPLOAD_FAILED')
    );
  }).run());

test('local storage: read rejects a traversal storage_key', () =>
  withLocalStorage(async () => {
    await assert.rejects(
      storage.readDocumentContent(get(), {
        storage_backend: 'local',
        storage_key: '../../etc/passwd',
        mime_type: 'text/plain',
      }),
      (error) => assertStorageError(error, 'DOCUMENT_STORAGE_INVALID_CONFIG')
    );
  }).run());

test('local storage: read enforces the maximum readable size', () =>
  withLocalStorage(async (dir) => {
    const relKey = 'big/file.bin';
    const full = nodePath.join(dir, relKey);
    mkdirSync(nodePath.dirname(full), { recursive: true });
    writeFileSync(full, '');
    truncateSync(full, 5 * 1024 * 1024 + 1); // sparse file just over MAX_READ_BYTES

    await assert.rejects(
      storage.readDocumentContent(get(), {
        storage_backend: 'local',
        storage_key: relKey,
        mime_type: 'application/octet-stream',
      }),
      (error) => assertStorageError(error, 'DOCUMENT_STORAGE_READ_FAILED')
    );
    assert.ok(statSync(full).size > 5 * 1024 * 1024);
  }).run());

test('local storage: delete ignores an already-missing file', () =>
  withLocalStorage(async () => {
    await storage.deleteDocumentContent(get(), {
      storage_backend: 'local',
      storage_key: 'gone/missing.bin',
      mime_type: 'application/octet-stream',
    });
  }).run());

test('legacy local rows without a storage_key still read from the DB BLOB', async () => {
  for (const key of LOCAL_ENV_KEYS) delete process.env[key];
  const read = await storage.readDocumentContent(get(), {
    storage_backend: 'local',
    storage_key: null,
    content_data: Buffer.from('legacy blob'),
    mime_type: 'text/plain',
  });
  assert.deepEqual(read.buffer, Buffer.from('legacy blob'));
});

test('document routes: local folder upload lands on disk and status reports local_folder', async (t) => {
  const dir = mkdtempSync(nodePath.join(tmpdir(), 'yuvomi-docs-route-'));
  const previous = Object.fromEntries(LOCAL_ENV_KEYS.map((k) => [k, process.env[k]]));
  process.env.DOCUMENT_STORAGE_LOCAL_ENABLED = 'true';
  process.env.DOCUMENT_STORAGE_LOCAL_PATH = dir;
  const userId = createRouteUser();
  const harness = createRouteHarness({ userId });
  t.after(() => {
    harness.close();
    for (const key of LOCAL_ENV_KEYS) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
    rmSync(dir, { recursive: true, force: true });
  });

  // Both status surfaces report the local folder as the active upload backend.
  const meta = await routeCall(harness, 'GET', '/meta/options');
  assert.equal(meta.body.data.active_upload_backend, 'local_folder');

  const status = await routeCall(harness, 'GET', '/storage/config');
  assert.equal(status.response.status, 200);
  assert.equal(status.body.data.active_upload_backend, 'local_folder');
  assert.equal(status.body.data.local_enabled, true);
  assert.equal(status.body.data.local_path, dir);
  assert.equal(status.body.data.effective_target, dir);

  // The upload is written to the folder, not the in-DB BLOB.
  const created = await routeCall(harness, 'POST', '/', uploadBody({
    name: 'Folder route upload',
    bytes: 'folder route bytes',
  }));
  assert.equal(created.response.status, 201);
  assert.equal(created.body.data.storage_backend, 'local');

  const row = get().prepare(
    'SELECT storage_backend, storage_key, content_data FROM family_documents WHERE id = ?'
  ).get(created.body.data.id);
  assert.equal(row.storage_backend, 'local');
  assert.ok(row.storage_key && !row.storage_key.startsWith('/'), 'relative storage_key stored');
  assert.equal(Buffer.from(row.content_data ?? '').length, 0, 'no BLOB copy in the DB');

  const onDisk = nodePath.join(dir, row.storage_key);
  assert.ok(existsSync(onDisk), 'uploaded file exists in the configured folder');
  assert.deepEqual(readFileSync(onDisk), Buffer.from('folder route bytes'));

  // Download round-trips the bytes back from disk.
  const baseUrl = await harness.start();
  const dl = await fetch(`${baseUrl}/api/v1/documents/${created.body.data.id}/download`);
  assert.equal(dl.status, 200);
  assert.deepEqual(Buffer.from(await dl.arrayBuffer()), Buffer.from('folder route bytes'));
});


test('document storage status handles partial Drive credentials without throwing', async (t) => {
  process.env.GOOGLE_DRIVE_CLIENT_ID = 'partial-drive-client';
  delete process.env.GOOGLE_DRIVE_CLIENT_SECRET;
  const userId = createRouteUser();
  const harness = createRouteHarness({ userId });
  t.after(() => harness.close());

  const result = await routeCall(harness, 'GET', '/storage/config');

  assert.equal(result.response.status, 200);
  assert.equal(result.body.data.google_drive.configured, false);
  assert.equal(result.body.data.google_drive.connected, false);
  assert.equal(
    result.body.data.google_drive.last_error,
    'GOOGLE_DRIVE_CLIENT_ID and GOOGLE_DRIVE_CLIENT_SECRET must both be set or both be empty.'
  );
});

test('calendar attachment ACLs protect recorded Drive content and follow event updates', async (t) => {
  const { mediaReads } = configureFakeDriveStorage();
  storage.setSelectedUploadBackend(get(), 'google_drive');
  const ownerId = createRouteUser();
  const assignedId = createRouteUser();
  const unrelatedId = createRouteUser();
  const harness = createRouteHarness({ userId: ownerId });
  t.after(() => harness.close());
  const baseUrl = await harness.start();
  const auth = (userId, role = 'member') => harness.setAuth({ userId, role });
  const listIds = async (userId) => {
    auth(userId);
    const result = await routeCall(harness, 'GET', '/');
    assert.equal(result.response.status, 200);
    return result.body.data.map(({ id }) => id);
  };
  const fetchDocument = async (userId, documentId, endpoint) => {
    auth(userId);
    return fetch(`${baseUrl}/api/v1/documents/${documentId}/${endpoint}`);
  };
  const accessIds = (documentId) => get().prepare(`
    SELECT user_id
    FROM family_document_access
    WHERE document_id = ?
    ORDER BY user_id
  `).all(documentId).map(({ user_id }) => user_id);
  const documentAcl = (documentId) => get().prepare(`
    SELECT visibility, storage_backend
    FROM family_documents
    WHERE id = ?
  `).get(documentId);

  auth(ownerId, 'admin');
  const created = await calendarRouteCall(
    harness,
    'POST',
    '/',
    calendarEventBody({
      attachmentBytes: 'private Drive attachment',
      extra: { visibility: 'private', assigned_to: [assignedId] },
    })
  );
  assert.equal(created.response.status, 201);
  const eventId = created.body.data.id;
  const originalDocumentId = created.body.data.attachment_document_id;
  assert.deepEqual(documentAcl(originalDocumentId), {
    visibility: 'private',
    storage_backend: 'google_drive',
  });
  assert.deepEqual(accessIds(originalDocumentId), []);
  assert.equal((await listIds(unrelatedId)).includes(originalDocumentId), false);
  for (const endpoint of ['preview', 'download']) {
    assert.equal(
      (await fetchDocument(unrelatedId, originalDocumentId, endpoint)).status,
      404
    );
  }
  assert.deepEqual(mediaReads, [], 'denied requests never reach Google Drive');

  auth(ownerId, 'admin');
  const restricted = await calendarRouteCall(harness, 'PUT', `/${eventId}`, {
    visibility: 'assignees',
    assigned_to: [assignedId],
  });
  assert.equal(restricted.response.status, 200);
  assert.equal(restricted.body.data.attachment_document_id, originalDocumentId);
  assert.deepEqual(documentAcl(originalDocumentId), {
    visibility: 'restricted',
    storage_backend: 'google_drive',
  });
  assert.deepEqual(accessIds(originalDocumentId), [assignedId]);
  assert.equal((await listIds(unrelatedId)).includes(originalDocumentId), false);
  for (const endpoint of ['preview', 'download']) {
    assert.equal(
      (await fetchDocument(unrelatedId, originalDocumentId, endpoint)).status,
      404
    );
  }
  assert.deepEqual(mediaReads, [], 'restricted denial still avoids remote reads');
  assert.equal((await listIds(assignedId)).includes(originalDocumentId), true);
  for (const endpoint of ['preview', 'download']) {
    const response = await fetchDocument(assignedId, originalDocumentId, endpoint);
    assert.equal(response.status, 200);
    assert.equal(await response.text(), 'private Drive attachment');
  }
  assert.equal(mediaReads.length, 2);

  auth(ownerId, 'admin');
  const reassigned = await calendarRouteCall(harness, 'PUT', `/${eventId}`, {
    assigned_to: [unrelatedId],
  });
  assert.equal(reassigned.response.status, 200);
  assert.equal(reassigned.body.data.attachment_document_id, originalDocumentId);
  assert.deepEqual(accessIds(originalDocumentId), [unrelatedId]);
  assert.equal((await listIds(assignedId)).includes(originalDocumentId), false);
  for (const endpoint of ['preview', 'download']) {
    assert.equal(
      (await fetchDocument(assignedId, originalDocumentId, endpoint)).status,
      404
    );
  }
  assert.equal(mediaReads.length, 2, 'revoked users do not reach Google Drive');
  assert.equal((await listIds(unrelatedId)).includes(originalDocumentId), true);
  for (const endpoint of ['preview', 'download']) {
    const response = await fetchDocument(unrelatedId, originalDocumentId, endpoint);
    assert.equal(response.status, 200);
    assert.equal(await response.text(), 'private Drive attachment');
  }
  assert.equal(mediaReads.length, 4);

  auth(ownerId, 'admin');
  const replaced = await calendarRouteCall(harness, 'PUT', `/${eventId}`, {
    visibility: 'private',
    attachment_name: 'replacement.txt',
    attachment_data: `data:text/plain;base64,${Buffer.from('private replacement').toString('base64')}`,
  });
  assert.equal(replaced.response.status, 200);
  const replacementDocumentId = replaced.body.data.attachment_document_id;
  assert.notEqual(replacementDocumentId, originalDocumentId);
  assert.deepEqual(documentAcl(replacementDocumentId), {
    visibility: 'private',
    storage_backend: 'google_drive',
  });
  assert.deepEqual(accessIds(replacementDocumentId), []);
  assert.equal((await listIds(unrelatedId)).includes(replacementDocumentId), false);
  for (const endpoint of ['preview', 'download']) {
    assert.equal(
      (await fetchDocument(unrelatedId, replacementDocumentId, endpoint)).status,
      404
    );
  }
  assert.equal(mediaReads.length, 4, 'private replacement denial avoids remote reads');

  auth(ownerId, 'admin');
  const shared = await calendarRouteCall(harness, 'PUT', `/${eventId}`, {
    visibility: 'all',
  });
  assert.equal(shared.response.status, 200);
  assert.equal(shared.body.data.attachment_document_id, replacementDocumentId);
  assert.deepEqual(documentAcl(replacementDocumentId), {
    visibility: 'family',
    storage_backend: 'google_drive',
  });
  assert.deepEqual(accessIds(replacementDocumentId), []);
  assert.equal((await listIds(unrelatedId)).includes(replacementDocumentId), true);
  const sharedPreview = await fetchDocument(unrelatedId, replacementDocumentId, 'preview');
  assert.equal(sharedPreview.status, 200);
  assert.equal(await sharedPreview.text(), 'private replacement');
  assert.equal(mediaReads.length, 5);
});

// --------------------------------------------------------------------------
// #751: Der Mount-Check beim Start. Der Schaden an dieser Stelle ist das
// GELINGEN: zeigt DOCUMENT_STORAGE_LOCAL_PATH auf einen ungemounteten Pfad,
// legt der Schreibpfad ihn per mkdir(recursive) in der Overlay-Schicht an, der
// Upload klappt, und die Datei ist nach dem naechsten Update weg, waehrend die
// Datenbank sie weiter fuehrt. Deshalb prueft der Check die EXISTENZ.
// --------------------------------------------------------------------------

function collectingLogger() {
  const messages = [];
  return { messages, warn: (m) => messages.push(m) };
}

/**
 * Eine Mounttabelle im Format von /proc/self/mountinfo, je Eintrag [Mountpunkt, Dateisystem].
 * Leerzeichen im Pfad stehen dort oktal als \040 - genau wie der Kernel sie schreibt.
 */
function mountInfo(...mounts) {
  return mounts.map(([mountPoint, fsType], i) => {
    const escaped = mountPoint.replace(/ /g, '\\040');
    return `${20 + i} 1 0:${30 + i} / ${escaped} rw,relatime shared:${i + 1} - ${fsType} ${fsType} rw`;
  }).join('\n') + '\n';
}

test('mount check: schweigt, solange die lokale Ablage nicht eingeschaltet ist (#751)', async () => {
  for (const key of LOCAL_ENV_KEYS) delete process.env[key];
  const log = collectingLogger();
  assert.equal(await storage.checkLocalStorageMount(log), 'disabled');
  assert.deepEqual(log.messages, [], 'ohne Opt-in gibt es nichts zu warnen');
});

test('mount check: meldet einen fehlenden Ordner als fehlenden Mount (#751)', async () => {
  // Der Melderfall: Mount auf /cosmos-storage/documents, Pfad auf /documents.
  const missing = nodePath.join(tmpdir(), `yuvomi-nomount-${randomUUID()}`);
  process.env.DOCUMENT_STORAGE_LOCAL_ENABLED = '1';
  process.env.DOCUMENT_STORAGE_LOCAL_PATH = missing;
  try {
    const log = collectingLogger();
    assert.equal(await storage.checkLocalStorageMount(log), 'missing');
    assert.equal(log.messages.length, 1);
    // Die Warnung muss die Folge benennen, nicht nur den Zustand - sonst liest
    // sie sich wie eine Marginalie und wird ueberblaettert.
    assert.match(log.messages[0], /lost on the next update/);
    assert.match(log.messages[0], /DOCUMENT_STORAGE_LOCAL_DIR/, 'beide Enden des Mounts benennen');
    assert.ok(log.messages[0].includes(missing), 'der gepruefte Pfad gehoert in die Meldung');
  } finally {
    for (const key of LOCAL_ENV_KEYS) delete process.env[key];
  }
});

test('mount check: schweigt bei einem vorhandenen, beschreibbaren Ordner (#751)', async () => {
  const dir = mkdtempSync(nodePath.join(tmpdir(), 'yuvomi-mounted-'));
  try {
    // Die Mounttabelle ist fest vorgegeben: wer die Suite in einem Container laufen
    // laesst, haette sonst ein Overlay-Root und ein ungemountetes tmpdir.
    const { result, log } = await checkWithMounts(dir, mountInfo(['/', 'overlay'], [realpathSync(dir), 'ext4']));
    assert.equal(result, 'ok');
    assert.deepEqual(log.messages, [], 'eine korrekte Einrichtung darf nicht warnen');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('mount check: meldet eine Datei am Ziel statt eines Ordners (#751)', async () => {
  const dir = mkdtempSync(nodePath.join(tmpdir(), 'yuvomi-notdir-'));
  const file = nodePath.join(dir, 'documents');
  writeFileSync(file, 'kein Ordner');
  process.env.DOCUMENT_STORAGE_LOCAL_ENABLED = '1';
  process.env.DOCUMENT_STORAGE_LOCAL_PATH = file;
  try {
    const log = collectingLogger();
    assert.equal(await storage.checkLocalStorageMount(log), 'not-writable');
    assert.match(log.messages[0], /not a directory/);
  } finally {
    for (const key of LOCAL_ENV_KEYS) delete process.env[key];
    rmSync(dir, { recursive: true, force: true });
  }
});

// Die Existenz allein beweist im Container nichts: das Dockerfile legt /documents
// selbst an (`mkdir -p ... /documents`), der Ordner ist also auch ohne jeden Mount
// da. Ohne Mount liegt er auf dem Overlay-Root des Containers - genau der #751-Schaden,
// nur auf dem Standardpfad, wo der Existenz-Check nie anschlug. Ein Portainer-Git-Stack
// zum Beispiel kann den auskommentierten Dokument-Mount gar nicht einkommentieren.
// Die Regel teilt der Check mit der Modulseite (server/utils/container-persistence.js);
// die /proc-Dateien sind injiziert, so laeuft dieselbe Tabelle auf jedem Host.
async function checkWithMounts(dir, text, overrides = {}) {
  const procDir = mkdtempSync(nodePath.join(tmpdir(), 'yuvomi-proc-'));
  const marker = nodePath.join(procDir, 'dockerenv');
  const noFile = nodePath.join(procDir, 'does-not-exist');
  const mountinfoPath = nodePath.join(procDir, 'mountinfo');
  writeFileSync(marker, '');
  if (text !== undefined) writeFileSync(mountinfoPath, text);
  const restore = setPersistenceProbe({
    platform: 'linux',
    containerMarkers: [marker],
    cgroupPath: noFile,
    mountinfoPath: text === undefined ? noFile : mountinfoPath,
    ...overrides,
  });
  process.env.DOCUMENT_STORAGE_LOCAL_ENABLED = '1';
  process.env.DOCUMENT_STORAGE_LOCAL_PATH = dir;
  const log = collectingLogger();
  try {
    return { result: await storage.checkLocalStorageMount(log), log, procDir };
  } finally {
    restore();
    for (const key of LOCAL_ENV_KEYS) delete process.env[key];
    rmSync(procDir, { recursive: true, force: true });
  }
}

test('mount check: meldet einen vorhandenen Ordner auf dem Overlay-Root des Containers', async () => {
  const dir = mkdtempSync(nodePath.join(tmpdir(), 'yuvomi-imagedir-'));
  try {
    const { result, log } = await checkWithMounts(dir, mountInfo(['/', 'overlay']));
    assert.equal(result, 'not-mounted');
    assert.equal(log.messages.length, 1);
    assert.match(log.messages[0], /lost on the next update/);
    assert.match(log.messages[0], /DOCUMENT_STORAGE_LOCAL_DIR/, 'beide Enden des Mounts benennen');
    assert.ok(log.messages[0].includes(nodePath.resolve(dir)), 'der gepruefte Pfad gehoert in die Meldung');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('mount check: erkennt auch rootless Podman (fuse-overlayfs, Marker /run/.containerenv)', async () => {
  const dir = mkdtempSync(nodePath.join(tmpdir(), 'yuvomi-fuseoverlay-'));
  try {
    const { result } = await checkWithMounts(dir, mountInfo(['/', 'fuse.fuse-overlayfs']));
    assert.equal(result, 'not-mounted');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('mount check: schweigt, wenn ein Volume auf dem Pfad oder einem Elternordner liegt', async () => {
  const dir = mkdtempSync(nodePath.join(tmpdir(), 'yuvomi volume-'));
  try {
    const real = realpathSync(dir);
    // Genau auf dem Pfad gemountet, mit Leerzeichen im Namen (\040 in der Tabelle).
    let check = await checkWithMounts(dir, mountInfo(['/', 'overlay'], [real, 'ext4']));
    assert.equal(check.result, 'ok');
    assert.deepEqual(check.log.messages, []);
    // Der Pfad liegt UNTER einem Mount, etwa DOCUMENT_STORAGE_LOCAL_PATH=/data/documents.
    check = await checkWithMounts(dir, mountInfo(['/', 'overlay'], [nodePath.dirname(real), 'ext4']));
    assert.equal(check.result, 'ok');
    // Ein Mountpunkt, der nur mit demselben Text BEGINNT, ist kein Elternordner.
    check = await checkWithMounts(dir, mountInfo(['/', 'overlay'], [real.slice(0, -2), 'ext4']));
    assert.equal(check.result, 'not-mounted');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('mount check: schweigt ohne Container und wo die Regel nichts weiss', async () => {
  const dir = mkdtempSync(nodePath.join(tmpdir(), 'yuvomi-baremetal-'));
  try {
    // Bare-Metal-Linux: kein Marker, kein cgroup-Hinweis, das Root ist ein echtes Dateisystem.
    let check = await checkWithMounts(dir, mountInfo(['/', 'ext4']), { containerMarkers: [] });
    assert.equal(check.result, 'ok');
    assert.deepEqual(check.log.messages, [], 'auf Bare-Metal darf es keinen Fehlalarm geben');
    // macOS, Windows, BSD.
    check = await checkWithMounts(dir, mountInfo(['/', 'overlay']), { platform: 'darwin' });
    assert.equal(check.result, 'ok');
    // Im Container, aber die Mounttabelle ist unlesbar: unbekannt heisst still.
    check = await checkWithMounts(dir, undefined);
    assert.equal(check.result, 'ok');
    assert.deepEqual(check.log.messages, []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
