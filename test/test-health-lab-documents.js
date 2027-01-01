/**
 * Test: Dokument-Verknuepfungen an Laborbefunden (#2885)
 * Zweck: End-to-End ueber den echten Health-Router, nach dem Muster von
 *        test-inventory-item-documents.js. Kern ist wieder nicht das
 *        Verknuepfen selbst (das leistet der geteilte Service
 *        server/services/document-links.js), sondern dass
 *          - GET liefert Belege je Laborbefund (Liste batched, Einzelabruf einzeln)
 *          - POST/PATCH nehmen `attachment_document_ids` an
 *          - die Sichtbarkeit des Dokuments (Dokumente-Modul) und die des
 *            Laborbefunds (Health: private/family) unabhaengig voneinander gelten
 *          - eine unbekannte/unsichtbare ID wird still verworfen, nicht 400
 *          - PATCH ohne das Feld laesst Belege unangetastet
 *          - Cascade in beide Richtungen (Laborbefund weg / Dokument weg)
 *          - ohne Dokumentenrecht kommen keine Belege, und Verknuepfen ist 403 (#1358)
 * Ausfuehren: node --test test/test-health-lab-documents.js
 */

process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret';
process.env.DB_PATH = ':memory:';

import test from 'node:test';
import assert from 'node:assert/strict';
import { createHealthApp } from './health-app.js';

const dbmod = await import('../server/db.js');
const db = dbmod.get();

const A = Number(db.prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES ('a','A','x','member')").run().lastInsertRowid);
const B = Number(db.prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES ('b','B','x','member')").run().lastInsertRowid);

/** @typedef {{ id: number, moduleAccess?: Record<string, string> | null, authMethod?: string, authScopes?: string[] | null }} Actor */

/** @type {Actor} */
let actor = { id: A };
const app = await createHealthApp({
  auth: (req, _res, next) => {
    req.authUserId = actor.id;
    req.session = { userId: actor.id };
    req.sessionModuleAccess = actor.moduleAccess ?? null;
    req.authMethod = actor.authMethod;
    req.authScopes = actor.authScopes ?? null;
    next();
  },
});
const server = app.listen(0, '127.0.0.1');
const baseUrl = await new Promise((r) => server.on('listening', () => r(`http://127.0.0.1:${server.address().port}`)));
test.after(() => server.close());

/**
 * @param {string} method
 * @param {string} path
 * @param {{ as?: Actor, body?: unknown }} [options]
 * @returns {Promise<{ status: number, body: any }>}
 */
async function call(method, path, { as = { id: A }, body } = {}) {
  actor = as;
  const res = await fetch(`${baseUrl}/api/v1/health${path}`, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  /** @type {any} */
  let json = null;
  try { json = await res.json(); } catch { /* 204/leer */ }
  return { status: res.status, body: json };
}

/**
 * Dokument-Fixture. visibility 'family' = fuer alle sichtbar, 'private' = nur Ersteller.
 * @param {{ name: string, createdBy?: number, visibility?: string }} options
 * @returns {number}
 */
function insertDocument({ name, createdBy = A, visibility = 'family' }) {
  return Number(db.prepare(`
    INSERT INTO family_documents
      (name, category, visibility, original_name, mime_type, file_size, content_data, created_by)
    VALUES (?, 'medical', ?, ?, 'application/pdf', 1234, 'data:application/pdf;base64,AA==', ?)
  `).run(name, visibility, `${name}.pdf`, createdBy).lastInsertRowid);
}

/** @param {number} reportId @returns {number[]} */
function linkedDocumentIds(reportId) {
  return db.prepare('SELECT document_id FROM health_lab_report_documents WHERE report_id = ? ORDER BY document_id')
    .all(reportId).map((/** @type {any} */ r) => r.document_id);
}

/**
 * @param {Record<string, unknown>} fields
 * @param {{ as?: Actor }} [options]
 * @returns {Promise<any>}
 */
async function createReport(fields, options = {}) {
  const res = await call('POST', '/labs', { body: { report_date: '2026-11-05', ...fields }, ...options });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.data;
}

// ── POST ────────────────────────────────────────────────────────────────────────

test('POST /labs: verknuepft uebergebene Dokumente und liefert sie zurueck', async () => {
  const doc = insertDocument({ name: 'Laborbericht' });
  const report = await createReport({ attachment_document_ids: [doc] });

  assert.equal(report.attachments.length, 1);
  assert.equal(report.attachments[0].document_id, doc);
  assert.equal(report.attachments[0].name, 'Laborbericht');
  assert.deepEqual(linkedDocumentIds(report.id), [doc]);
});

test('POST /labs: ohne das Feld bleibt der Befund ohne Belege', async () => {
  const report = await createReport({});
  assert.deepEqual(report.attachments, []);
});

test('POST /labs: unbekannte und fremde private IDs werden still verworfen', async () => {
  const fremd = insertDocument({ name: 'Privatsache', createdBy: B, visibility: 'private' });
  const report = await createReport({ attachment_document_ids: [999999, fremd] });
  assert.deepEqual(report.attachments, []);
  assert.deepEqual(linkedDocumentIds(report.id), []);
});

// ── GET ─────────────────────────────────────────────────────────────────────────

test('GET /labs: liefert Belege je Befund der Liste (batched)', async () => {
  const doc = insertDocument({ name: 'Bildgebung' });
  const mit = await createReport({ report_date: '2026-11-01', attachment_document_ids: [doc] });
  await createReport({ report_date: '2026-11-02' });

  const res = await call('GET', '/labs');
  assert.equal(res.status, 200);
  const rowMit = res.body.data.find((/** @type {any} */ r) => r.id === mit.id);
  const rowOhne = res.body.data.find((/** @type {any} */ r) => r.report_date === '2026-11-02');
  assert.equal(rowMit.attachments.length, 1);
  assert.equal(rowMit.attachments[0].name, 'Bildgebung');
  assert.deepEqual(rowOhne.attachments, []);
});

test('GET /labs/:id: liefert Belege einzeln, sichtbarkeitsgefiltert', async () => {
  const doc = insertDocument({ name: 'Einzelbeleg' });
  const report = await createReport({ attachment_document_ids: [doc] });

  const res = await call('GET', `/labs/${report.id}`);
  assert.equal(res.status, 200);
  assert.equal(res.body.data.attachments.length, 1);
});

test('GET /labs: privater Beleg einer anderen Person bleibt verborgen, der Befund selbst folgt seiner eigenen Sichtbarkeit', async () => {
  // Die Sichtbarkeit des Dokuments und die des Laborbefunds sind unabhaengige
  // Achsen (#1358 Regel 3): ein family-sichtbarer Befund mit privatem Beleg
  // zeigt B den Befund, aber nicht den Beleg.
  const privat = insertDocument({ name: 'Nur fuer A', createdBy: A, visibility: 'private' });
  const report = await createReport({ visibility: 'family', attachment_document_ids: [privat] });

  const fuerA = await call('GET', `/labs/${report.id}`, { as: { id: A } });
  assert.equal(fuerA.body.data.attachments.length, 1);

  const fuerB = await call('GET', `/labs/${report.id}`, { as: { id: B } });
  assert.equal(fuerB.status, 200); // Der Befund selbst bleibt sichtbar (family) ...
  assert.deepEqual(fuerB.body.data.attachments, []); // ... der private Beleg nicht.
});

// ── PATCH ───────────────────────────────────────────────────────────────────────

test('PATCH /labs/:id: ersetzt die Beleg-Liste, wenn das Feld genannt wird', async () => {
  const alt = insertDocument({ name: 'Alt' });
  const neu = insertDocument({ name: 'Neu' });
  const report = await createReport({ attachment_document_ids: [alt] });

  const res = await call('PATCH', `/labs/${report.id}`, { body: { attachment_document_ids: [neu] } });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.data.attachments.map((/** @type {any} */ a) => a.document_id), [neu]);
  assert.deepEqual(linkedDocumentIds(report.id), [neu]);
});

test('PATCH /labs/:id: leeres Array entfernt alle eigenen Belege', async () => {
  const doc = insertDocument({ name: 'Weg damit' });
  const report = await createReport({ attachment_document_ids: [doc] });

  const res = await call('PATCH', `/labs/${report.id}`, { body: { attachment_document_ids: [] } });
  assert.deepEqual(res.body.data.attachments, []);
  assert.deepEqual(linkedDocumentIds(report.id), []);
  // Das Dokument selbst bleibt - es lebt im Dokumente-Modul weiter.
  assert.ok(db.prepare('SELECT id FROM family_documents WHERE id = ?').get(doc));
});

test('PATCH /labs/:id: ohne das Feld bleiben Belege unangetastet', async () => {
  const doc = insertDocument({ name: 'Bleibt' });
  const report = await createReport({ attachment_document_ids: [doc] });

  const res = await call('PATCH', `/labs/${report.id}`, { body: { note: 'x' } });
  assert.equal(res.body.data.note, 'x');
  assert.deepEqual(res.body.data.attachments.map((/** @type {any} */ a) => a.document_id), [doc]);
});

// ── Cascade ─────────────────────────────────────────────────────────────────────

test('DELETE /labs/:id: loescht die Verknuepfung, nicht das Dokument', async () => {
  const doc = insertDocument({ name: 'Ueberlebt' });
  const report = await createReport({ attachment_document_ids: [doc] });

  const res = await call('DELETE', `/labs/${report.id}`);
  assert.equal(res.status, 204);
  assert.deepEqual(linkedDocumentIds(report.id), []);
  assert.ok(db.prepare('SELECT id FROM family_documents WHERE id = ?').get(doc));
});

test('geloeschtes Dokument nimmt seine Verknuepfung mit', async () => {
  const doc = insertDocument({ name: 'Verschwindet' });
  const report = await createReport({ attachment_document_ids: [doc] });

  db.prepare('DELETE FROM family_documents WHERE id = ?').run(doc);
  assert.deepEqual(linkedDocumentIds(report.id), []);
  // Der Laborbefund selbst bleibt bestehen.
  assert.ok(db.prepare('SELECT id FROM health_lab_reports WHERE id = ?').get(report.id));
});

// ── Dokumentenrecht (#1358) ─────────────────────────────────────────────────────

/** @type {Actor} */
const NONE = { id: A, moduleAccess: { documents: 'none' } };
/** @type {Actor} */
const TOKEN = { id: A, authMethod: 'api_token', authScopes: ['health:write'] };
/** @type {Actor} */
const TOKEN_DOCS = { id: A, authMethod: 'api_token', authScopes: ['health:write', 'documents:read'] };

test('Dokumentenrecht: ohne documents-Lesen kommen keine Belege und keine Anzahl - Liste und Einzelabruf (#1358)', async () => {
  const doc = insertDocument({ name: 'Garantie Recht' });
  const report = await createReport({ attachment_document_ids: [doc] });
  /** @param {Actor} as */
  const seen = async (as) => {
    const list = await call('GET', '/labs', { as });
    const one = await call('GET', `/labs/${report.id}`, { as });
    assert.equal(list.status, 200);
    assert.equal(one.status, 200);
    return {
      list: list.body.data.find((/** @type {any} */ r) => r.id === report.id).attachments,
      one: one.body.data.attachments,
    };
  };
  assert.deepEqual((await seen({ id: A })).one.length, 1);
  assert.deepEqual(await seen(NONE), { list: null, one: null }, 'documents: none sieht keinen Beleg, auch nicht ihre Anzahl');
  assert.deepEqual(await seen(TOKEN), { list: null, one: null }, 'ein Token ohne documents-Scope ebenso');
  const withDocs = await seen(TOKEN_DOCS);
  assert.equal(withDocs.one.length, 1);
});

test('Dokumentenrecht: ohne documents-Lesen verknuepft POST/PATCH nichts, jede ID antwortet gleich (#1358)', async () => {
  const doc = insertDocument({ name: 'Garantie Schreiben' });
  const other = insertDocument({ name: 'Garantie Anders' });
  const report = await createReport({ attachment_document_ids: [doc] });
  const count = () => db.prepare('SELECT COUNT(*) AS n FROM health_lab_reports').get().n;
  /** @type {[string, Actor][]} */
  const cases = [['documents: none', NONE], ['Token ohne documents-Scope', TOKEN]];
  for (const [label, as] of cases) {
    const before = count();
    /** @param {number[]} ids */
    const post = (ids) => call('POST', '/labs', { as, body: { report_date: '2026-11-09', attachment_document_ids: ids } });
    const valid = await post([other]);
    assert.equal(valid.status, 403, `${label}: POST mit Beleg ist 403`);
    assert.equal(valid.body.code, 403);
    const invalid = await post([987654]);
    assert.deepEqual({ status: invalid.status, body: invalid.body }, { status: 403, body: valid.body }, `${label}: POST gleich`);
    assert.equal(count(), before, `${label}: kein Befund angelegt`);

    /** @param {number[]} ids */
    const patch = (ids) => call('PATCH', `/labs/${report.id}`, { as, body: { attachment_document_ids: ids } });
    for (const ids of [[other], [doc], [987654]]) {
      const res = await patch(ids);
      assert.deepEqual({ status: res.status, body: res.body }, { status: 403, body: valid.body }, `${label}: PATCH ${ids}`);
    }
    assert.deepEqual(linkedDocumentIds(report.id), [doc]);
    const kept = await patch([]);
    assert.equal(kept.status, 200, `${label}: leere Liste ist kein Verknuepfen`);
    assert.deepEqual(linkedDocumentIds(report.id), [doc], `${label}: und loest nichts`);
  }
  const readable = await call('PATCH', `/labs/${report.id}`, { as: TOKEN_DOCS, body: { attachment_document_ids: [other] } });
  assert.equal(readable.status, 200);
  assert.deepEqual(linkedDocumentIds(report.id), [other]);
});
