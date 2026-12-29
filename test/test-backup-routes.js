/**
 * Test: Backup-/Restore-Routen (Härtung)
 * Zweck: End-to-End über den echten Router - die untertestete Routen-Schicht von
 *        server/routes/backup.js. Die dahinterliegenden Services sind separat
 *        abgedeckt (test:backup-scheduler, test:backup-webdav, test:db); hier geht
 *        es um die Handler selbst: das requireAdmin-Gate auf jeder Route
 *        (kein Bypass), Validierung (400), das Größenlimit (413), den echten
 *        Backup->Restore-Roundtrip sowie die WebDAV-Konfig-Validierung/Persistenz.
 *
 *        Zwei bewusste Abweichungen vom :memory:-Standardmuster, weil Backup/Restore
 *        inhärent dateibasiert sind:
 *          - DB_PATH zeigt auf eine isolierte Temp-Datei (restoreFromFile schreibt
 *            fs.copyFile(src, DB_PATH); :memory: wäre eine Datei namens ":memory:").
 *          - WebDAV-Ziele sind ein IN-PROCESS Loopback-Stub (kein externes Netz),
 *            der PROPFIND->207 / PUT->201 beantwortet; die Fehlerpfade (unkonfiguriert)
 *            decken die catch-Zweige ohne Netz ab.
 * Ausführen: node --test test/test-backup-routes.js
 */

import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import http from 'node:http';

// ── Isolierte Temp-Umgebung VOR den dynamischen Imports einrichten ──────────────
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'yuvomi-backup-routes-'));
const DB_DIR = path.join(TMP_ROOT, 'db');
const BACKUP_DIR = path.join(TMP_ROOT, 'backups');
fs.mkdirSync(DB_DIR, { recursive: true });
fs.mkdirSync(BACKUP_DIR, { recursive: true });

process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret';
process.env.DB_PATH = path.join(DB_DIR, 'oikos.db');
process.env.BACKUP_DIR = BACKUP_DIR;
// Klein genug, dass ein >4mb-Upload zuverlässig 413 auslöst, groß genug für ein
// echtes Schema-Backup (deutlich < 4mb).
process.env.BACKUP_UPLOAD_LIMIT = '4mb';
// Sicherstellen, dass keine echte WebDAV-Env die DB-getriebene Konfig überschreibt.
for (const k of ['WEBDAV_BACKUP_ENABLED', 'WEBDAV_BACKUP_URL', 'WEBDAV_BACKUP_USERNAME',
  'WEBDAV_BACKUP_PASSWORD', 'WEBDAV_BACKUP_PATH', 'WEBDAV_BACKUP_KEEP']) {
  delete process.env[k];
}

import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';

const dbmod = await import('../server/db.js');
const { default: backupRouter } = await import('../server/routes/backup.js');
const { defaultEmptyBody } = await import('../server/middleware/empty-body.js');
const { createErrorHandler } = await import('../server/middleware/error-handler.js');
const database = () => dbmod.get(); // frisch lesen: restore re-initialisiert das Singleton

// ── Loopback-WebDAV-Stub (in-process, kein externes Netz) ───────────────────────
const REMOTE_FILE = 'yuvomi-backup-2026-01-01T00-00-00-000Z.db';
const davSeen = []; // Methoden-Log für Assertions
const davServer = http.createServer((req, res) => {
  davSeen.push(req.method);
  // Body vollständig lesen (PUT-Uploads), dann antworten.
  req.resume();
  req.on('end', () => {
    if (req.method === 'PROPFIND') {
      res.writeHead(207, { 'Content-Type': 'application/xml; charset=utf-8' });
      res.end(
        `<?xml version="1.0"?>`
        + `<D:multistatus xmlns:D="DAV:">`
        + `<D:response><D:href>/backups/${REMOTE_FILE}</D:href>`
        + `<D:propstat><D:prop><D:resourcetype/>`
        + `<D:getlastmodified>Wed, 01 Jan 2026 00:00:00 GMT</D:getlastmodified>`
        + `</D:prop></D:propstat></D:response>`
        + `</D:multistatus>`,
      );
      return;
    }
    if (req.method === 'PUT' || req.method === 'MKCOL') { res.writeHead(201); res.end(); return; }
    if (req.method === 'DELETE') { res.writeHead(204); res.end(); return; }
    res.writeHead(200); res.end();
  });
});
const davBase = await new Promise((r) => davServer.listen(0, '127.0.0.1', () => {
  r(`http://127.0.0.1:${davServer.address().port}`);
}));

// ── App mit injizierter Auth (actor zur Request-Zeit gelesen) ───────────────────
const { resolveRequestModuleAccess } = await import('../server/authorize/index.ts');
let actor = { id: 1, role: 'admin' };
const app = express();
app.use((req, _res, next) => {
  req.authUserId = actor.id;
  req.authRole = actor.role;
  req.authMethod = 'session';
  req.session = { userId: actor.id, role: actor.role };
  // As requireAuth does; the accounts are neither guests nor displays.
  req.sessionModuleAccess = resolveRequestModuleAccess(/** @type {any} */ ({ prepare: () => ({ get: () => undefined }) }), req);
  next();
});
app.use(express.json());
app.use(defaultEmptyBody);
// Der echte Praefix: validateRequest() liest die Operation aus `req.baseUrl` (#2810).
app.use('/api/v1/backup', backupRouter);
app.use(createErrorHandler({ warn: () => {}, error: () => {} }));
const server = app.listen(0, '127.0.0.1');
const baseUrl = await new Promise((r) => server.on('listening', () => r(`http://127.0.0.1:${server.address().port}/api/v1/backup`)));

const ADM = { id: 1, role: 'admin' };
const MEM = { id: 2, role: 'member' };

async function call(method, route, { actor: a, body, raw, contentType } = {}) {
  if (a) actor = a;
  const headers = {};
  let payload;
  if (raw !== undefined) {
    headers['Content-Type'] = contentType || 'application/octet-stream';
    payload = raw;
  } else if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const res = await fetch(`${baseUrl}${route}`, { method, headers, body: payload });
  const buf = Buffer.from(await res.arrayBuffer());
  const ct = res.headers.get('content-type') || '';
  let json = null;
  if (ct.includes('application/json')) { try { json = JSON.parse(buf.toString('utf8')); } catch { /* leer */ } }
  return { status: res.status, body: json, buf, contentType: ct };
}

test.after(() => {
  server.close();
  davServer.close();
  try { fs.rmSync(TMP_ROOT, { recursive: true, force: true }); } catch { /* best effort */ }
});

// ── Auth-Gate: kein Admin-Bypass ────────────────────────────────────────────────
test('requireAdmin: Nicht-Admin bekommt 403 auf allen Routen', async () => {
  const routes = [
    ['GET', '/status'],
    ['GET', '/database'],
    ['GET', '/database-key'],
    ['POST', '/trigger'],
    ['GET', '/webdav/config'],
    ['PUT', '/webdav/config'],
    ['POST', '/webdav/test'],
    ['GET', '/webdav/files'],
    ['POST', '/webdav/trigger'],
  ];
  for (const [method, route] of routes) {
    const r = await call(method, route, { actor: MEM });
    assert.equal(r.status, 403, `${method} ${route} muss für Nicht-Admin 403 liefern`);
  }
  // /restore ebenfalls (raw-Body-Route)
  const rr = await call('POST', '/restore', { actor: MEM, raw: Buffer.from('x') });
  assert.equal(rr.status, 403, 'POST /restore muss für Nicht-Admin 403 liefern');
});

// ── GET /status ─────────────────────────────────────────────────────────────────
test('GET /status: liefert Schema-Version, Upload-Limit und Scheduler-Status', async () => {
  const r = await call('GET', '/status', { actor: ADM });
  assert.equal(r.status, 200);
  const d = r.body.data;
  assert.equal(d.schema_version, dbmod.currentVersion());
  assert.ok(d.schema_version > 0, 'Migrationen sind gelaufen');
  assert.equal(d.restore_upload_limit, '4mb');
  assert.ok(d.scheduler, 'scheduler-Objekt vorhanden');
  assert.equal(d.scheduler.backupDir, BACKUP_DIR);
  assert.ok(d.scheduler.webdav, 'scheduler.webdav-Status eingebettet');
  assert.equal(d.scheduler.timezone, process.env.TZ || 'UTC', 'scheduler.timezone nennt die Zone des Crons');
});

// ── POST /trigger: echter lokaler Backup (WebDAV noch aus) ──────────────────────
test('POST /trigger: erzeugt eine echte lokale Backup-Datei in BACKUP_DIR', async () => {
  const before = fs.readdirSync(BACKUP_DIR).filter((f) => f.endsWith('.db'));
  const r = await call('POST', '/trigger', { actor: ADM });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.success, true);
  assert.ok(r.body.data.file.endsWith('.db'), 'Dateiname des Backups zurückgegeben');
  const after = fs.readdirSync(BACKUP_DIR).filter((f) => f.endsWith('.db'));
  assert.ok(after.length > before.length, 'neue Backup-Datei liegt physisch vor');
  // Inhalt der GENAU zurückgemeldeten Datei ist eine gültige SQLite-Datei
  // (nicht readdir-Reihenfolge-abhängig).
  const created = path.join(BACKUP_DIR, r.body.data.file);
  assert.ok(after.includes(r.body.data.file), 'zurückgemeldete Datei liegt physisch vor');
  const magic = fs.readFileSync(created).subarray(0, 16).toString('latin1');
  assert.ok(magic.startsWith('SQLite format 3'), 'lokales Backup ist eine SQLite-Datei');
});

// ── GET /database: Download eines validen Backups ───────────────────────────────
test('GET /database: lädt eine valide SQLite-Backup-Datei herunter', async () => {
  const r = await call('GET', '/database', { actor: ADM });
  assert.equal(r.status, 200);
  assert.ok(r.buf.length > 0, 'Body nicht leer');
  assert.equal(r.buf.subarray(0, 16).toString('latin1').startsWith('SQLite format 3'), true);
  // Muss eine echte Yuvomi-DB sein (schema_migrations vorhanden) → für den späteren
  // Restore-Roundtrip wiederverwendbar.
  assert.ok(r.buf.length < 4 * 1024 * 1024, 'Schema-Backup liegt unter dem 4mb-Limit');
});

// ── POST /restore: Validierung (fasst die Live-DB NICHT an) ──────────────────────
test('POST /restore: leerer Body → 400', async () => {
  const r = await call('POST', '/restore', { actor: ADM, raw: Buffer.alloc(0) });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /required/i);
  // #1909: die Seite sagt den Fall in der Sprache der Oberflaeche.
  assert.equal(r.body.reason, 'backup_file_empty');
});

// #1909: eine lesbare SQLite-Datei, die keine Yuvomi-Datenbank ist - die Seite
// zeigte bisher den englischen Text des Servers.
test('POST /restore: SQLite ohne Yuvomi-Schema → 400 backup_not_yuvomi, Live-DB unangetastet', async () => {
  const versionBefore = dbmod.currentVersion();
  const foreignPath = path.join(TMP_ROOT, 'foreign.db');
  const { default: Database } = await import('better-sqlite3-multiple-ciphers');
  const foreign = new Database(foreignPath);
  foreign.exec('CREATE TABLE notes (id INTEGER PRIMARY KEY, text TEXT)');
  foreign.close();
  const r = await call('POST', '/restore', { actor: ADM, raw: fs.readFileSync(foreignPath) });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /not a valid Yuvomi database/);
  assert.equal(r.body.reason, 'backup_not_yuvomi');
  assert.equal(dbmod.currentVersion(), versionBefore);
});

test('POST /restore: kein gültiges SQLite → 400, Live-DB unangetastet', async () => {
  const versionBefore = dbmod.currentVersion();
  const r = await call('POST', '/restore', { actor: ADM, raw: Buffer.from('das ist keine datenbank') });
  assert.equal(r.status, 400);
  assert.ok(typeof r.body.error === 'string' && r.body.error.length > 0);
  // Live-DB weiterhin nutzbar und unverändert (validateBackupFile wirft VOR dem
  // destruktiven Teil von restoreFromFile).
  assert.equal(dbmod.currentVersion(), versionBefore);
  assert.doesNotThrow(() => database().prepare('SELECT 1').get());
});

// #2692: ein Fehler ohne Restore-Grund (Dateisystem, SQLite) ist kein Fall der
// Anfrage. Er ging bisher als 400 mit seinem Text hinaus - samt absolutem Pfad.
// Jetzt antwortet der zentrale Fehlerhandler: 500, fester Satz, Text ins Log.
test('POST /restore: ein Dateisystemfehler ohne Grund -> 500 mit festem Satz, kein Pfad im Body (#2692)', async () => {
  const versionBefore = dbmod.currentVersion();
  const missing = path.join(TMP_ROOT, 'gibt-es-nicht', 'tmp');
  const saved = process.env.TMPDIR;
  process.env.TMPDIR = missing;
  let r;
  try {
    r = await call('POST', '/restore', { actor: ADM, raw: Buffer.from('egal') });
  } finally {
    if (saved === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = saved;
  }
  assert.equal(r.status, 500, JSON.stringify(r.body));
  assert.equal(r.body.reason, undefined, 'kein Restore-Grund erfunden');
  const text = JSON.stringify(r.body);
  assert.ok(!text.includes(missing), `der Pfad steht im Body: ${text}`);
  assert.ok(!/ENOENT|mkdtemp/.test(text), `der Systemtext steht im Body: ${text}`);
  assert.equal(dbmod.currentVersion(), versionBefore);
});

// ── WebDAV-Konfig: Validierung ──────────────────────────────────────────────────
test('GET /webdav/config: unkonfiguriert → Passwort null, nicht configured', async () => {
  const r = await call('GET', '/webdav/config', { actor: ADM });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.configured, false);
  assert.equal(r.body.data.password, null);
});

test('PUT /webdav/config: Validierungsfehler → 400', async () => {
  // Typ und Grenzen prueft seit #2810 das Schema (`fields` statt Satz), das
  // Muster der Adresse weiter die Route (`errorCode: url_invalid`).
  const cases = [
    { body: { enabled: 'yes' }, field: 'body/enabled' },
    { body: { url: 123 }, field: 'body/url' },
    { body: { url: 'ftp://example.com/dav' }, rx: /http/ },
    { body: { keep: 0 }, field: 'body/keep' },
    { body: { keep: 'many' }, field: 'body/keep' },
  ];
  for (const c of cases) {
    const r = await call('PUT', '/webdav/config', { actor: ADM, body: c.body });
    assert.equal(r.status, 400, `Body ${JSON.stringify(c.body)} muss 400 liefern`);
    if (c.rx) assert.match(r.body.error, c.rx);
    else assert.equal(r.body.fields?.[0]?.path, c.field, JSON.stringify(r.body));
  }
  const badUrl = await call('PUT', '/webdav/config', { actor: ADM, body: { url: 'ftp://x' } });
  assert.equal(badUrl.body.errorCode, 'url_invalid', 'die App sagt den Satz, nicht der Server (#1909)');
  // Kein Teil der ungültigen Konfig darf persistiert worden sein.
  const status = await call('GET', '/webdav/config', { actor: ADM });
  assert.equal(status.body.data.configured, false);
});

test('POST /webdav/test: unkonfiguriert → 400 (URL/Benutzer/Passwort fehlen)', async () => {
  const r = await call('POST', '/webdav/test', { actor: ADM, body: {} });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /required/i);
  // #2622: the route names its own cases in ONE field, `errorCode`, like
  // password_required and url_invalid - not a second one in `reason`.
  assert.equal(r.body.errorCode, 'config_incomplete', JSON.stringify(r.body));
  assert.equal(r.body.reason, undefined, JSON.stringify(r.body));
});

// ── WebDAV-Konfig: valide Persistenz + Maskierung ───────────────────────────────
test('PUT /webdav/config: valide Konfig wird gespeichert, Passwort maskiert', async () => {
  const r = await call('PUT', '/webdav/config', {
    actor: ADM,
    body: { enabled: true, url: davBase, username: 'dav', password: 's3cret', remotePath: '/backups/', keep: 7 },
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.enabled, true);
  assert.equal(r.body.data.configured, true);
  assert.equal(r.body.data.url, davBase);
  assert.equal(r.body.data.username, 'dav');
  assert.equal(r.body.data.password, '****', 'Passwort wird nie im Klartext zurückgegeben');
  assert.equal(r.body.data.keep, 7);
  // Persistiert: erneutes GET zeigt dieselbe (maskierte) Konfig.
  const again = await call('GET', '/webdav/config', { actor: ADM });
  assert.equal(again.body.data.configured, true);
  assert.equal(again.body.data.password, '****');
});

// ── WebDAV-Happy-Paths gegen den Loopback-Stub ──────────────────────────────────
test('POST /webdav/test: erreichbarer Server → ok mit Dateizahl', async () => {
  const r = await call('POST', '/webdav/test', { actor: ADM, body: {} });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.ok, true);
  // Der Stub liefert genau eine Backup-Datei → scharfes Orakel statt typeof.
  assert.equal(r.body.data.files, 1);
});

test('GET /webdav/files: listet die entfernten Backup-Dateien', async () => {
  const r = await call('GET', '/webdav/files', { actor: ADM });
  assert.equal(r.status, 200);
  assert.ok(Array.isArray(r.body.data));
  assert.equal(r.body.data.length, 1);
  assert.equal(r.body.data[0].filename, REMOTE_FILE, 'Stub-Datei erscheint in der Liste');
});

test('POST /webdav/trigger: erstellt lokalen Snapshot und lädt per PUT hoch', async () => {
  davSeen.length = 0;
  const r = await call('POST', '/webdav/trigger', { actor: ADM });
  assert.equal(r.status, 200);
  assert.ok(r.body.data.file.endsWith('.db'), 'hochgeladener Dateiname zurückgegeben');
  assert.ok(typeof r.body.data.timestamp === 'string');
  assert.ok(davSeen.includes('PUT'), 'ein PUT-Upload ging an den WebDAV-Stub');
});

test('POST /webdav/test: explizite Overrides werden verwendet', async () => {
  const r = await call('POST', '/webdav/test', {
    actor: ADM,
    body: { url: davBase, username: 'other', password: 'pw2', remotePath: '/backups/' },
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.ok, true);
});

// ── Neuer Server oder Benutzer braucht das Passwort neu ─────────────────────────
// Dieselbe Regel wie bei CalDAV und CardDAV (server/utils/credential-origin.js):
// Verbindungstest und Speichern nahmen eine neue Adresse ohne neues Passwort an,
// und der Test schickte das GESPEICHERTE Passwort per Basic Auth dorthin. Ein
// zweiter Loopback-Server (anderer Port = anderer Origin) spielt den fremden
// Host und schneidet jeden Authorization-Header mit.
const foreignSeen = [];
const foreignServer = http.createServer((req, res) => {
  foreignSeen.push({ method: req.method, authorization: req.headers.authorization || null });
  req.resume();
  req.on('end', () => { res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="x"' }); res.end(); });
});
const foreignBase = await new Promise((r) => foreignServer.listen(0, '127.0.0.1', () => {
  r(`http://127.0.0.1:${foreignServer.address().port}`);
}));
test.after(() => foreignServer.close());
const storedSecretLeaked = () => foreignSeen.some((r) => r.authorization
  && Buffer.from(r.authorization.replace(/^Basic /, ''), 'base64').toString().includes('s3cret'));

test('POST /webdav/test: neuer Server ohne Passwort → 400 password_required, nichts gesendet', async () => {
  foreignSeen.length = 0;
  const r = await call('POST', '/webdav/test', { actor: ADM, body: { url: foreignBase, password: '****' } });
  assert.equal(storedSecretLeaked(), false, 'gespeichertes Passwort beim fremden Host angekommen');
  assert.equal(foreignSeen.length, 0, `der fremde Host sah ${foreignSeen.length} Anfragen`);
  assert.equal(r.status, 400);
  assert.equal(r.body.errorCode, 'password_required');
});

test('POST /webdav/test: neuer Benutzer ohne Passwort → 400 password_required', async () => {
  davSeen.length = 0;
  const r = await call('POST', '/webdav/test', { actor: ADM, body: { username: 'someone-else' } });
  assert.equal(r.status, 400);
  assert.equal(r.body.errorCode, 'password_required');
  assert.equal(davSeen.length, 0, 'kein Verbindungsversuch');
});

test('PUT /webdav/config: neuer Server ohne Passwort → 400 password_required, nichts gespeichert', async () => {
  for (const body of [
    { enabled: true, url: foreignBase, username: 'dav', remotePath: '/backups/', keep: 7 },
    { enabled: true, url: davBase.replace('http://', 'https://'), username: 'dav', keep: 7 },
    { enabled: true, url: davBase, username: 'someone-else', keep: 7 },
  ]) {
    const r = await call('PUT', '/webdav/config', { actor: ADM, body });
    assert.equal(r.status, 400, JSON.stringify(body));
    assert.equal(r.body.errorCode, 'password_required', JSON.stringify(body));
  }
  const status = await call('GET', '/webdav/config', { actor: ADM });
  assert.equal(status.body.data.url, davBase, 'Adresse unveraendert');
  assert.equal(status.body.data.username, 'dav', 'Benutzer unveraendert');
  foreignSeen.length = 0;
  const probe = await call('POST', '/webdav/test', { actor: ADM, body: {} });
  assert.equal(probe.status, 200, 'der Test geht weiter an den bisherigen Server');
  assert.equal(foreignSeen.length, 0);
});

test('PUT /webdav/config: derselbe Server mit anderem Pfad braucht kein Passwort', async () => {
  const r = await call('PUT', '/webdav/config', {
    actor: ADM,
    body: { enabled: true, url: `${davBase}/dav/`, username: 'dav', remotePath: '/backups/', keep: 7 },
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.url, `${davBase}/dav/`);
  assert.equal(r.body.data.password, '****', 'Passwort bleibt gespeichert');
  const back = await call('PUT', '/webdav/config', { actor: ADM, body: { url: davBase } });
  assert.equal(back.status, 200);
});

test('PUT /webdav/config: die Maske aus GET ist kein neues Passwort', async () => {
  // GET liefert das Passwort als Maske. Ein Client, der das Formular unveraendert
  // zurueckschickt, sendet genau diesen Wert - er darf das gespeicherte Passwort
  // weder ueberschreiben noch als neues Passwort fuer einen neuen Server gelten.
  const storedPassword = () => database().prepare("SELECT value FROM sync_config WHERE key = 'webdav_backup_password'").get()?.value;
  const mask = (await call('GET', '/webdav/config', { actor: ADM })).body.data.password;
  assert.equal(storedPassword(), 's3cret', 'Vorbedingung');
  const same = await call('PUT', '/webdav/config', { actor: ADM, body: { url: davBase, username: 'dav', password: mask } });
  assert.equal(same.status, 200);
  assert.equal(storedPassword(), 's3cret', 'die Maske ueberschreibt das gespeicherte Passwort nicht');
  const moved = await call('PUT', '/webdav/config', { actor: ADM, body: { url: foreignBase, password: mask } });
  assert.equal(moved.status, 400);
  assert.equal(moved.body.errorCode, 'password_required');
  assert.equal(storedPassword(), 's3cret');
});

test('PUT /webdav/config: neuer Server MIT neuem Passwort wird gespeichert', async () => {
  const r = await call('PUT', '/webdav/config', { actor: ADM, body: { url: foreignBase, password: 'other-secret' } });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.url, foreignBase);
  const back = await call('PUT', '/webdav/config', { actor: ADM, body: { url: davBase, password: 's3cret' } });
  assert.equal(back.status, 200);
});

test('GET /webdav/files: nicht erreichbares Ziel → 502 mit Klasse, ohne Adresse', async () => {
  // Konfig auf einen refused-Port umbiegen: listRemoteBackups wirft. Seit
  // Phase 0 (Abschnitt H) kommt die Klasse statt des Textes von fetch, der
  // Adresse und Port nennt.
  // Ein frei gewordener Port statt :1 - fetch sperrt :1 selbst ("bad port").
  const closed = await new Promise((resolve) => {
    const probe = http.createServer().listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
  const put = await call('PUT', '/webdav/config', {
    actor: ADM,
    body: { enabled: true, url: `http://127.0.0.1:${closed}`, username: 'dav', password: 'x', remotePath: '/backups/', keep: 7 },
  });
  assert.equal(put.status, 200);
  const r = await call('GET', '/webdav/files', { actor: ADM });
  assert.equal(r.status, 502, JSON.stringify(r.body));
  assert.equal(r.body.reason, 'remote_unreachable');
  assert.equal(r.body.detail, 'ECONNREFUSED');
  assert.ok(!JSON.stringify(r.body).includes('127.0.0.1'), 'die Antwort nennt die Adresse nicht');
});

test('POST /webdav/trigger: ein nicht erreichbares Ziel hinterlaesst die Klasse als letzten Fehler, nie den Text', async () => {
  // Phase 0, Abschnitt H: der gespeicherte Fehler geht mit dem Status an die
  // Backup-Seite. Er nennt die Klasse (ECONNREFUSED), nicht den Text von fetch.
  const closed = await new Promise((resolve) => {
    const probe = http.createServer().listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
  const put = await call('PUT', '/webdav/config', {
    actor: ADM,
    body: { enabled: true, url: `http://127.0.0.1:${closed}`, username: 'dav', password: 'x', remotePath: '/backups/', keep: 7 },
  });
  assert.equal(put.status, 200);
  const r = await call('POST', '/webdav/trigger', { actor: ADM });
  assert.equal(r.status, 502, JSON.stringify(r.body));
  const status = await call('GET', '/webdav/config', { actor: ADM });
  assert.equal(status.body.data.lastError, 'ECONNREFUSED', JSON.stringify(status.body.data));
});

// ── POST /restore: Größenlimit (413) ────────────────────────────────────────────
test('POST /restore: Upload über dem Limit → 413', async () => {
  const tooLarge = Buffer.alloc(5 * 1024 * 1024, 0); // > 4mb
  const r = await call('POST', '/restore', { actor: ADM, raw: tooLarge });
  assert.equal(r.status, 413);
  assert.match(r.body.error, /too large/i);
  // #2564 (Codex): die Seite nennt die Grenze und den Hebel nur, wenn der
  // Grund und die Grenze strukturiert mitkommen - der englische Text faellt weg.
  assert.equal(r.body.reason, 'backup_file_too_large');
  assert.deepEqual(r.body.params, { limit: '4mb' });
});

// ── POST /restore: echter Roundtrip (re-initialisiert die DB) — als LETZTES ──────
test('POST /restore: valides Backup wird wiederhergestellt (Roundtrip)', async () => {
  const versionBefore = dbmod.currentVersion();
  // Frisches Backup der aktuellen DB ziehen …
  const dl = await call('GET', '/database', { actor: ADM });
  assert.equal(dl.status, 200);
  assert.ok(dl.buf.length < 4 * 1024 * 1024);
  // … und exakt dieses wieder einspielen.
  const r = await call('POST', '/restore', { actor: ADM, raw: dl.buf });
  assert.equal(r.status, 200);
  assert.equal(r.body.ok, true);
  assert.equal(r.body.data.schema_version, versionBefore);
  // DB nach Re-Init weiter nutzbar.
  assert.doesNotThrow(() => database().prepare('SELECT MAX(version) FROM schema_migrations').get());
});

// Phase 1b section F (E12): the three status keys in `sync_config` describe the
// backups of THIS installation. The restored file carries the status of the
// moment it was written; the restore puts this installation's values back.
test('POST /restore: the status of the last backup survives the restore, the status inside the file does not', async () => {
  const stored = () => Object.fromEntries(database()
    .prepare("SELECT key, value FROM sync_config WHERE key IN ('backup_last_attempt', 'backup_last_success', 'backup_last_reason')")
    .all().map((/** @type {any} */ row) => [row.key, row.value]));

  // The file to restore is written while the last run counts as failed ...
  assert.equal((await call('POST', '/trigger', { actor: ADM })).body.data.success, true);
  database().prepare("INSERT INTO sync_config (key, value) VALUES ('backup_last_reason', 'disk_full')").run();
  const inFile = stored();
  assert.equal(inFile.backup_last_reason, 'disk_full', 'precondition: the file carries a failed status');
  const dl = await call('GET', '/database', { actor: ADM });
  assert.equal(dl.status, 200);

  // ... and after it this installation runs a backup that succeeds.
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal((await call('POST', '/trigger', { actor: ADM })).body.data.success, true);
  const before = stored();
  assert.notEqual(before.backup_last_success, inFile.backup_last_success, 'precondition: the installation is ahead of the file');
  assert.equal(before.backup_last_reason, undefined, 'precondition: the success cleared the reason');

  const r = await call('POST', '/restore', { actor: ADM, raw: dl.buf });
  assert.equal(r.status, 200);
  assert.deepEqual(stored(), before, 'the restored database holds this installation\'s status, not the file\'s');

  const status = (await call('GET', '/status', { actor: ADM })).body.data.scheduler;
  assert.equal(status.lastSuccess, before.backup_last_success);
  assert.equal(status.lastError, null);
});

test('POST /restore: ein zweiter Restore, waehrend der erste laeuft → 409 restore_in_progress (#1431)', async () => {
  const dl = await call('GET', '/database', { actor: ADM });
  assert.equal(dl.status, 200);
  // Den ersten Restore beim Kopieren seiner Upload-Datei anhalten.
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let reached;
  const copying = new Promise((resolve) => { reached = resolve; });
  const realCopyFile = fs.promises.copyFile;
  let held = false;
  fs.promises.copyFile = async (src, dest, mode) => {
    if (!held && String(src).endsWith(`${path.sep}restore.db`)) {
      held = true;
      reached();
      await gate;
    }
    return realCopyFile(src, dest, mode);
  };
  try {
    const first = call('POST', '/restore', { actor: ADM, raw: dl.buf });
    await copying;
    const second = await call('POST', '/restore', { actor: ADM, raw: dl.buf });
    assert.equal(second.status, 409);
    assert.equal(second.body.reason, 'restore_in_progress');
    assert.equal(second.body.code, 409);
    release();
    assert.equal((await first).status, 200, 'der erste Restore laeuft zu Ende');
  } finally {
    release();
    fs.promises.copyFile = realCopyFile;
  }
  assert.doesNotThrow(() => database().prepare('SELECT MAX(version) FROM schema_migrations').get());
});

// ── Downgrade-Schutz (Leitlinien-Audit 03.09.2026, Nebenbefund N1) ──────────────
// Ein Backup aus einer NEUEREN Yuvomi-Version traegt Migrationsnummern, die
// dieser Build nicht kennt. Bis hierher pruefte der Restore nur, ob
// schema_migrations existiert: das Backup waere eingespielt worden, und die
// App liefe stumm gegen ein Schema, das sie nicht kennt.
test('POST /restore: Backup aus einer neueren Yuvomi-Version → 400, Live-DB unangetastet', async () => {
  const versionBefore = dbmod.currentVersion();
  const dl = await call('GET', '/database', { actor: ADM });
  assert.equal(dl.status, 200);
  // Das echte Backup um eine Migration "aus der Zukunft" ergaenzen.
  const futurePath = path.join(TMP_ROOT, 'future.db');
  fs.writeFileSync(futurePath, dl.buf);
  const { default: Database } = await import('better-sqlite3-multiple-ciphers');
  const future = new Database(futurePath);
  future.prepare('INSERT INTO schema_migrations (version, description) VALUES (?, ?)')
    .run(999999, 'aus einer neueren Version');
  future.close();

  const r = await call('POST', '/restore', { actor: ADM, raw: fs.readFileSync(futurePath) });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /newer Yuvomi/i);
  assert.match(r.body.error, /999999/);
  // #1909: der naechste Schritt (erst aktualisieren) steht als Fall in der Antwort.
  assert.equal(r.body.reason, 'backup_newer_version');
  // Nichts kopiert: Version und Nutzbarkeit der Live-DB unveraendert.
  assert.equal(dbmod.currentVersion(), versionBefore);
  assert.deepEqual(dbmod.unknownMigrationVersions(database()), []);
  assert.doesNotThrow(() => database().prepare('SELECT 1').get());
});

test('unknownMigrationVersions: sieht genau die Nummern, die dieser Build nicht kennt', () => {
  const live = database();
  assert.deepEqual(dbmod.unknownMigrationVersions(live), []);
  live.prepare('INSERT INTO schema_migrations (version, description) VALUES (?, ?)')
    .run(999999, 'aus einer neueren Version');
  try {
    assert.deepEqual(dbmod.unknownMigrationVersions(live), [999999]);
  } finally {
    live.prepare('DELETE FROM schema_migrations WHERE version = ?').run(999999);
  }
  assert.deepEqual(dbmod.unknownMigrationVersions(live), []);
});

// ── GET /database: Rate-Limit je Konto (#2524) ─────────────────────────────────
// Jeder Abruf baut eine volle Kopie der Datenbank; eine gekaperte Admin-Sitzung
// darf das nicht im Takt ausloesen. Eigene Konto-IDs, damit die Abrufe der
// Faelle oben nicht mitzaehlen.
test('GET /database: der elfte Download eines Admins in der Stunde bekommt 429, andere Konten nicht (#2524)', async () => {
  const first = { id: 41, role: 'admin' };
  const second = { id: 42, role: 'admin' };
  const member = { id: 43, role: 'member' };

  // Ein Mitglied scheitert am Gate, bevor der Zaehler laeuft: auch nach zwoelf
  // Versuchen kommt 403, nie 429.
  for (let i = 0; i < 12; i += 1) {
    const r = await call('GET', '/database', { actor: member });
    assert.equal(r.status, 403, `Versuch ${i + 1} des Mitglieds`);
  }

  for (let i = 0; i < 10; i += 1) {
    const r = await call('GET', '/database', { actor: first });
    assert.equal(r.status, 200, `Download ${i + 1} des ersten Admins`);
  }
  const blocked = await call('GET', '/database', { actor: first });
  assert.equal(blocked.status, 429, 'der elfte Download in der Stunde wird abgewiesen');
  assert.equal(blocked.body?.code, 429);
  assert.ok(!blocked.buf.subarray(0, 16).toString('latin1').startsWith('SQLite format 3'), 'kein Backup im 429');

  // Ein zweiter Admin hat sein eigenes Budget.
  assert.equal((await call('GET', '/database', { actor: second })).status, 200);

  // Wird das Mitglied Admin, ist sein Budget unberuehrt: die 403 oben haben nichts verbraucht.
  for (let i = 0; i < 10; i += 1) {
    const r = await call('GET', '/database', { actor: { ...member, role: 'admin' } });
    assert.equal(r.status, 200, `Download ${i + 1} des befoerderten Mitglieds`);
  }
});

// ── Integritaetspruefung vor Download und Upload (#2520) ────────────────────────
// Die Backup-API kopiert die Seiten der Live-Datenbank, einen kaputten Index also
// mit. Vor #2520 bekam der Admin diese Datei als gelungenes Backup, und WebDAV
// lud sie hoch; der Fehler zeigte sich erst beim Restore.
test('GET /database und POST /webdav/trigger: ein Backup ohne bestandene Integritaetspruefung geht nicht raus (#2520)', async () => {
  const admin = { id: 51, role: 'admin' };
  const live = database();
  live.exec('CREATE TABLE probe_2520 (x INTEGER, y INTEGER); CREATE INDEX probe_2520_x ON probe_2520 (x);');
  const insert = live.prepare('INSERT INTO probe_2520 VALUES (?, ?)');
  for (let i = 0; i < 20; i++) insert.run(i, 1000 - i);
  live.unsafeMode(true);
  live.pragma('writable_schema = ON');
  live.prepare("UPDATE sqlite_master SET sql = 'CREATE INDEX probe_2520_x ON probe_2520 (y)' WHERE name = 'probe_2520_x'").run();
  live.pragma('writable_schema = OFF');
  live.unsafeMode(false);

  try {
    const dl = await call('GET', '/database', { actor: admin });
    assert.equal(dl.status, 500, 'ein kaputtes Backup wird nicht ausgeliefert');
    assert.equal(dl.body?.reason, 'backup_verify_failed');
    assert.equal(dl.body?.error, 'Database backup failed.', 'fester Satz, der Befund steht im Log');
    assert.ok(!dl.buf.subarray(0, 16).toString('latin1').startsWith('SQLite format 3'), 'keine Datenbank im Body');

    const localBefore = fs.readdirSync(BACKUP_DIR).sort();
    const putsBefore = davSeen.filter((m) => m === 'PUT').length;
    const up = await call('POST', '/webdav/trigger', { actor: admin });
    assert.equal(up.status, 500, 'ein kaputtes Backup wird nicht hochgeladen');
    assert.deepEqual(up.body, { error: 'The local backup could not be created.', code: 500, reason: 'backup_local_failed' },
      'der lokale Schnappschuss scheitert mit seinem Grund, ohne Text der Pruefung');
    assert.equal(davSeen.filter((m) => m === 'PUT').length, putsBefore, 'kein PUT an WebDAV');
    assert.deepEqual(fs.readdirSync(BACKUP_DIR).sort(), localBefore, 'keine kaputte Datei im Backup-Ordner');
  } finally {
    live.exec('DROP INDEX probe_2520_x; DROP TABLE probe_2520;');
  }
  assert.equal((await call('GET', '/database', { actor: admin })).status, 200, 'heil wieder herunterladbar');
  // Die Pruefung oeffnet die Kopie, und eine Kopie im WAL-Modus bekommt dabei
  // `-wal` und `-shm` - die Rotation raeumt nur `.db`, sie blieben liegen.
  assert.equal((await call('POST', '/trigger', { actor: admin })).body?.data?.success, true);
  assert.deepEqual(fs.readdirSync(BACKUP_DIR).filter((f) => !f.endsWith('.db')), [],
    'keine Begleitdateien der Pruefung im Backup-Ordner');
});

// ── Phase 0 section H: a foreign server's text stays out of the answer ────────
// The lint rule ERROR-TEXT reads the routes; this runs one as a program. A
// WebDAV server answers the connection test with a status line that names its
// internal host and path - exactly what a misconfigured reverse proxy sends.
// Decision E4 (08.11.2026): the admin gets a fixed sentence, a `reason` and the
// error class in `detail` (here the HTTP status), never the raw text.
const LEAKY_STATUS_TEXT = 'Backend dav-internal.lan:8443 failed for /srv/dav/private-backups';
const leakyServer = http.createServer((req, res) => {
  req.resume();
  req.on('end', () => { res.writeHead(500, LEAKY_STATUS_TEXT); res.end(); });
});
const leakyBase = await new Promise((r) => leakyServer.listen(0, '127.0.0.1', () => {
  r(`http://127.0.0.1:${leakyServer.address().port}`);
}));
test.after(() => leakyServer.close());

test('POST /webdav/test: a failing server answers with reason and class, never its own text', async () => {
  const r = await call('POST', '/webdav/test', {
    actor: ADM,
    body: { url: leakyBase, username: 'dav', password: 'other-secret', remotePath: '/backups/' },
  });
  const text = JSON.stringify(r.body);
  assert.ok(!/dav-internal|\/srv\/dav|private-backups|Backend/.test(text), `no foreign text in the answer: ${text}`);
  assert.ok(!text.includes(leakyBase), `the answer does not repeat the address: ${text}`);
  assert.equal(r.status, 502);
  assert.equal(r.body.reason, 'remote_http_status');
  assert.equal(r.body.detail, 'HTTP 500');
  assert.equal(typeof r.body.error, 'string');
});

// ── #2622: a local failure is not the WebDAV server's ──────────────────────────
// sendWebdavFailure counted every error that was not SQLite's as the remote
// side: a local file that vanished before the upload answered 502
// `remote_failed`, which sends the admin to check the WebDAV server. A stub
// that removes the fresh local backup while it answers PROPFIND makes
// uploadBackup's readFile fail with ENOENT.
const vanishingServer = http.createServer((req, res) => {
  req.resume();
  req.on('end', () => {
    if (req.method === 'PROPFIND') {
      for (const name of fs.readdirSync(BACKUP_DIR)) fs.rmSync(path.join(BACKUP_DIR, name), { force: true });
      res.writeHead(207, { 'Content-Type': 'application/xml; charset=utf-8' });
      res.end('<?xml version="1.0"?><D:multistatus xmlns:D="DAV:"></D:multistatus>');
      return;
    }
    res.writeHead(201); res.end();
  });
});
const vanishingBase = await new Promise((r) => vanishingServer.listen(0, '127.0.0.1', () => {
  r(`http://127.0.0.1:${vanishingServer.address().port}`);
}));
test.after(() => vanishingServer.close());

test('POST /webdav/trigger: a local file error is a 500 of this server, not the WebDAV server (#2622)', async () => {
  const put = await call('PUT', '/webdav/config', {
    actor: ADM,
    body: { enabled: true, url: vanishingBase, username: 'dav', password: 'x', remotePath: '/backups/', keep: 7 },
  });
  assert.equal(put.status, 200);
  const r = await call('POST', '/webdav/trigger', { actor: ADM });
  const text = JSON.stringify(r.body);
  assert.equal(r.status, 500, text);
  assert.equal(r.body.reason, 'backup_local_failed', text);
  assert.equal(r.body.detail, undefined, text);
  assert.ok(!text.includes(BACKUP_DIR) && !/ENOENT|no such file/.test(text), `no path or engine text: ${text}`);
});

test('localFailure: a system or crypto error without an HTTP status is local, a network code is not (#2622)', async () => {
  const { isLocalFailure } = await import('../server/utils/http.js');
  const enoent = Object.assign(new Error("ENOENT: no such file or directory, open '/data/backups/x.db'"), { errno: -2, code: 'ENOENT', syscall: 'open' });
  assert.equal(isLocalFailure(enoent), true);
  assert.equal(isLocalFailure(Object.assign(new Error('bad decrypt'), { code: 'ERR_OSSL_BAD_DECRYPT' })), true);
  // undici wraps the socket error: syscall `connect`, but a network code.
  const refused = new TypeError('fetch failed', { cause: Object.assign(new Error('connect ECONNREFUSED'), { errno: -61, code: 'ECONNREFUSED', syscall: 'connect' }) });
  assert.equal(isLocalFailure(refused), false);
  assert.equal(isLocalFailure(new TypeError('fetch failed', { cause: Object.assign(new Error('connect EADDRNOTAVAIL'), { errno: -49, code: 'EADDRNOTAVAIL', syscall: 'connect' }) })), false);
  assert.equal(isLocalFailure(Object.assign(new Error('PUT failed'), { status: 507, errno: -2, syscall: 'open' })), false);
  assert.equal(isLocalFailure(new Error('something else')), false);
});
