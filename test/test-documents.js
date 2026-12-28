/**
 * Modul: Family-Documents-Test
 * Zweck: Validiert die Content-Security-Policy am Preview-Endpunkt — PDFs benötigen
 *        eine gelockerte Policy, damit Chromiums interner PDF-Viewer rendert
 *        (Issue #328: "This page was blocked by Chrome"), nicht-PDFs bleiben strikt.
 * Ausführen: node test/test-documents.js
 */

import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { createShoppingDocumentsApp } from './shopping-documents-app.js';
import Database from 'better-sqlite3-multiple-ciphers';

process.env.DB_PATH = ':memory:';
const { ODT, ODS, ODP, openDocument, zip, dataUrl } = await import('./opendocument-fixtures.js');
const { ATTACHMENT_MIME, parseAttachment } = await import('../server/routes/calendar/helpers.js');
const {
  MIGRATIONS,
  get,
  _resetTestDatabase,
  _setTestDatabase,
} = await import('../server/db.js');

function buildTestDb() {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version INTEGER PRIMARY KEY,
    description TEXT NOT NULL,
    applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
  )`);
  for (const m of MIGRATIONS) {
    if (typeof m.up === 'function') m.up(db); else db.exec(m.up);
    if (typeof m.afterUp === 'function') m.afterUp(db);
    db.prepare('INSERT INTO schema_migrations (version, description) VALUES (?, ?)').run(m.version, m.description);
  }
  return db;
}

const db = buildTestDb();
_setTestDatabase(db);

const userId = db.prepare(`
  INSERT INTO users (username, display_name, password_hash, role)
  VALUES ('docuser', 'Doc User', '$2b$12$test', 'member')
`).run().lastInsertRowid;

function seedDoc(mime, original) {
  const content = Buffer.from('hello').toString('base64');
  return db.prepare(`
    INSERT INTO family_documents
      (name, category, visibility, original_name, mime_type, file_size, content_data, created_by)
    VALUES (?, 'other', 'family', ?, ?, ?, ?, ?)
  `).run(original, original, mime, 5, content, userId).lastInsertRowid;
}

const pdfId = seedDoc('application/pdf', 'doc.pdf');
const pngId = seedDoc('image/png', 'pic.png');

// Express-App mit injizierter Session, der Router an seinem echten Praefix mit
// dem zentralen Fehlerhandler (#2810)
const app = await createShoppingDocumentsApp({
  mount: ['documents'],
  auth: (req, _res, next) => {
    req.authUserId = userId;
    req.authRole = 'member';
    req.session = { userId, role: 'member' };
    next();
  },
});

const server = http.createServer(app);
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;

function fetchPreview(id) {
  return fetch(`http://127.0.0.1:${port}/api/v1/documents/${id}/preview`);
}

test('preview CSP: PDF wird mit gelockerter Policy ausgeliefert (Issue #328)', async () => {
  const res = await fetchPreview(pdfId);
  assert.equal(res.status, 200);
  const csp = res.headers.get('content-security-policy');
  assert.ok(!csp.includes("default-src 'none'"), 'PDF darf nicht default-src none erhalten');
  assert.ok(csp.includes("default-src 'self'"), 'PDF braucht default-src self für den Viewer');
  // nosniff bleibt als Defense-in-Depth bestehen
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
});

test('preview CSP: Nicht-PDFs behalten strikte default-src none Policy', async () => {
  const res = await fetchPreview(pngId);
  assert.equal(res.status, 200);
  const csp = res.headers.get('content-security-policy');
  assert.ok(csp.includes("default-src 'none'"), 'Bilder müssen strikt bleiben');
});

// Der Viewer zeigt Arztbriefe, Ausweise und Steuerbescheide. Eine Vorschau darf
// deshalb nicht im HTTP-Cache des Geraets liegen bleiben - auch nicht fuer fuenf
// Minuten, und auch nicht nach dem Abmelden, das den Browser-Cache nicht leert.
test('preview: Dokumente landen nicht im HTTP-Cache des Geraets', async () => {
  for (const id of [pdfId, pngId]) {
    const res = await fetchPreview(id);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), 'no-store', `Dokument ${id}`);
  }
});

/** @param {string} originalName @param {string} sentType @param {Buffer} bytes */
function upload(originalName, sentType, bytes) {
  return fetch(`http://127.0.0.1:${port}/api/v1/documents`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: originalName, original_name: originalName, content_data: dataUrl(sentType, bytes) }),
  });
}

test('OpenDocument: upload and download return the same bytes, as a download and never inline (#3797)', async () => {
  const cases = [
    ['Übersicht "2026".odt', ODT, ODT],
    ['Haushalt.ods', 'application/zip', ODS],
    ['Folien.odp', 'application/octet-stream', ODP],
  ];
  for (const [name, sent, type] of cases) {
    const bytes = openDocument(type);
    const created = await upload(name, sent, bytes);
    assert.equal(created.status, 201, name);
    const { data } = await created.json();
    assert.equal(data.mime_type, type);

    const res = await fetch(`http://127.0.0.1:${port}/api/v1/documents/${data.id}/download`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), type);
    assert.equal(res.headers.get('content-disposition'), `attachment; filename="${encodeURIComponent(name)}"`);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), bytes);
    assert.equal((await fetchPreview(data.id)).status, 415);
  }
});

test('OpenDocument: a renamed ZIP and a template are refused and nothing is stored (#3797)', async () => {
  const count = () => db.prepare('SELECT COUNT(*) AS n FROM family_documents').get().n;
  const before = count();
  const renamed = await upload('Fotos.odt', ODT, zip([{ name: 'a.txt', data: 'made up' }]));
  assert.equal(renamed.status, 400);
  assert.equal((await renamed.json()).reason, 'documents_file_content_mismatch');
  const template = await upload('Vorlage.ott', `${ODT}-template`, openDocument(`${ODT}-template`));
  assert.equal(template.status, 400);
  assert.equal((await template.json()).reason, 'documents_file_type_not_allowed');
  assert.equal(count(), before);
});

test('OpenDocument: a calendar attachment takes the three formats too (#3797)', () => {
  for (const [ext, type] of [['odt', ODT], ['ods', ODS], ['odp', ODP]]) {
    assert.ok(ATTACHMENT_MIME.has(type), type);
    const read = parseAttachment(dataUrl('application/octet-stream', openDocument(type)), `plan.${ext}`);
    assert.equal(read.error, null, ext);
    assert.equal(read.value.mime, type);
  }
});

test.after(async () => {
  await new Promise((resolve, reject) => {
    server.close((err) => {
      if (err) reject(err);
      else resolve();
    });
  });
  db.close();
  _resetTestDatabase();
  get().close();
});
