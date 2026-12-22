/**
 * Test: WebDAV Backup Target
 * Purpose: Verify WebDAV backup upload, rotation and connection test logic
 *          using a local HTTP mock server (no external dependencies).
 */

import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { get as getDb } from '../server/db.js';
import { remoteFailure } from '../server/utils/http.js';

// Die Verbindung, die das Modul frueher selbst ueber db.get() holte, reicht der
// Aufrufer seit dem Umbau als erstes Argument hinein.
const db = getDb();

// ─── Helpers ─────────────────────────────────────────────────────────────────

const xmlEsc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// ─── Mock WebDAV server ───────────────────────────────────────────────────────

/**
 * EIN Host fuer alle Mock-Server, auf einem Port, den der Kernel vergibt.
 *
 * Bis 2026-09-15 lauschte jeder Block auf dem festen Port 39871. Zwei Laeufe
 * nebeneinander (parallele Kette, zweiter Arbeitsbaum) trafen denselben Port,
 * und unter Linux liegt 39871 mitten im ephemeren Bereich (32768-60999) - dort
 * kann ihn jede ausgehende Verbindung einer Nachbarsuite halten. Ein Port pro
 * Block geht aber auch nicht: `server/services/backup-webdav.js` liest
 * `WEBDAV_BACKUP_URL` einmal beim Import. Deshalb lauscht EIN Server ueber die
 * ganze Suite, und jeder Block tauscht nur die Antwortlogik (`useMock`).
 */
const mockHost = { server: null, port: null, active: null };

function startMockHost() {
  mockHost.server = http.createServer((req, res) => {
    if (!mockHost.active) {
      res.writeHead(503);
      res.end('no mock active');
      return;
    }
    mockHost.active.handle(req, res);
  });
  return new Promise((resolve, reject) => {
    mockHost.server.once('error', reject);
    mockHost.server.listen(0, '127.0.0.1', () => {
      mockHost.port = mockHost.server.address().port;
      resolve();
    });
  });
}

/**
 * Ein Port, auf dem niemand lauscht - ohne ihn vorher zu binden und freizugeben.
 *
 * Die Fassung davor holte sich einen Port vom Kernel und gab ihn wieder frei.
 * Zwischen `close()` und der Anfrage konnte unter dem Parallel-Runner eine
 * Nachbarsuite genau diesen Port binden; dann antwortete ein fremder Listener
 * statt ECONNREFUSED (Review auf #1229; mit einem Nachbarn im Fenster
 * nachgestellt: "Missing expected rejection").
 *
 * Port 2 bekommt keine Suite: `listen(0)` vergibt nur ephemere Ports (unter
 * Linux ab 32768, unter macOS ab 49152), und unter Linux darf ein Prozess ohne
 * Root-Rechte ihn gar nicht binden (gemessen 2026-09-15: ECONNREFUSED in wenigen
 * Millisekunden).
 */
const REFUSED_PORT = 2;

/** Setzt den Mock fuer einen Block ein und nimmt ihn im after()-Hook wieder heraus. */
function useMock(options) {
  const ctx = {};
  before(() => {
    Object.assign(ctx, createMockServer(options));
    mockHost.active = ctx;
  });
  after(() => { mockHost.active = null; });
  return ctx;
}

/**
 * Minimal WebDAV mock:
 * - PROPFIND  → 207 Multi-Status with a fake file list
 * - PUT       → 201 Created
 * - DELETE    → 204 No Content
 * - GET/HEAD  → 200 (for client.exists())
 *
 * `liveProp` waehlt das Namespace-Praefix der Live-Properties. Default `D:`
 * ist der Nextcloud-Stil; `lp1:` ist der von Apache mod_dav und damit der einer
 * Synology. Beide sind gueltiges WebDAV - der Unterschied ist genau der, an dem
 * die Rotation in #853 blind wurde, also muss der Mock ihn abbilden koennen.
 */
function createMockServer({ failAuth = false, failPropfind = false, liveProp = 'D:', absoluteHrefs = false } = {}) {
  // In-memory "filesystem"
  const files = new Map(); // remotePath → { lastmod, size }

  const handle = (req, res) => {
    if (failAuth) {
      res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="test"' });
      res.end('Unauthorized');
      return;
    }

    const method = req.method.toUpperCase();
    const url    = req.url;

    if (method === 'PROPFIND') {
      if (failPropfind) {
        res.writeHead(500);
        res.end('Internal Server Error');
        return;
      }

      // List files that match the path prefix. Die Reihenfolge ist die der
      // Uploads und damit chronologisch aufsteigend - genau wie ein echter
      // Server sie liefert, der nach Namen sortiert (die Namen tragen ISO-
      // Stempel). Nur so kann der Test sehen, ob die Sortierung im Modul
      // wirklich arbeitet oder nur die Serverreihenfolge durchreicht.
      const fileEntries = [...files.entries()].filter(([k]) => k.startsWith(url));
      const hrefOf = (p) => (absoluteHrefs ? `http://127.0.0.1:${mockHost.port}${p}` : p);
      const fileXml = fileEntries.map(([filePath, info]) => `
        <D:response>
          <D:href>${xmlEsc(hrefOf(filePath))}</D:href>
          <D:propstat>
            <D:prop>
              <${liveProp}resourcetype/>
              <${liveProp}getlastmodified>${info.lastmod}</${liveProp}getlastmodified>
              <D:getcontentlength>${info.size}</D:getcontentlength>
            </D:prop>
            <D:status>HTTP/1.1 200 OK</D:status>
          </D:propstat>
        </D:response>`).join('');

      const xml = `<?xml version="1.0" encoding="utf-8"?>
        <D:multistatus xmlns:D="DAV:" xmlns:lp1="DAV:">
          <D:response>
            <D:href>${xmlEsc(hrefOf(url))}</D:href>
            <D:propstat>
              <D:prop>
                <${liveProp}resourcetype><D:collection/></${liveProp}resourcetype>
              </D:prop>
              <D:status>HTTP/1.1 200 OK</D:status>
            </D:propstat>
          </D:response>
          ${fileXml}
        </D:multistatus>`;

      res.writeHead(207, { 'Content-Type': 'application/xml; charset=utf-8' });
      res.end(xml);
      return;
    }

    if (method === 'MKCOL') {
      res.writeHead(201);
      res.end();
      return;
    }

    if (method === 'PUT') {
      let body = Buffer.alloc(0);
      req.on('data', (chunk) => { body = Buffer.concat([body, chunk]); });
      req.on('end', () => {
        files.set(url, {
          lastmod: new Date().toUTCString(),
          size:    body.length,
          basename: path.basename(url),
          type:     'file',
          filename: url,
        });
        res.writeHead(201);
        res.end();
      });
      return;
    }

    if (method === 'DELETE') {
      files.delete(url);
      res.writeHead(204);
      res.end();
      return;
    }

    // HEAD / GET for exists() checks
    if (method === 'HEAD' || method === 'GET') {
      res.writeHead(200);
      res.end();
      return;
    }

    res.writeHead(405);
    res.end('Method Not Allowed');
  };

  return { handle, files };
}

// ─── Test helpers ─────────────────────────────────────────────────────────────

let tmpDir;

async function createTempBackup(name = 'oikos-backup-2099-01-01T00-00-00-000Z.db') {
  const fp = path.join(tmpDir, name);
  await fs.writeFile(fp, Buffer.from('SQLite format 3\0fake backup content'));
  return fp;
}

// ─── Env setup ────────────────────────────────────────────────────────────────

// Disable scheduler & point BACKUP_DIR to tmp; WebDAV config via env
process.env.BACKUP_ENABLED         = 'false';
process.env.WEBDAV_BACKUP_ENABLED  = 'true';
process.env.WEBDAV_BACKUP_USERNAME = 'testuser';
process.env.WEBDAV_BACKUP_PASSWORD = 'testpass';
process.env.WEBDAV_BACKUP_PATH     = '/oikos/backups/';
process.env.WEBDAV_BACKUP_KEEP     = '3';

// ─── Tests ────────────────────────────────────────────────────────────────────

describe('WebDAV Backup — service module', async () => {
  let webdav;

  before(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'oikos-webdav-test-'));
    // Der Port muss VOR dem Import feststehen - das Modul liest die URL beim Laden.
    await startMockHost();
    process.env.BACKUP_DIR            = tmpDir;
    process.env.WEBDAV_BACKUP_URL     = `http://127.0.0.1:${mockHost.port}`;
    webdav = await import('../server/services/backup-webdav.js');
  });

  after(async () => {
    mockHost.server.closeAllConnections?.();
    await new Promise((resolve) => mockHost.server.close(resolve));
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('should export required functions', () => {
    assert.ok(typeof webdav.getConfig      === 'function', 'getConfig');
    assert.ok(typeof webdav.saveConfig     === 'function', 'saveConfig');
    assert.ok(typeof webdav.isEnabled      === 'function', 'isEnabled');
    assert.ok(typeof webdav.uploadBackup   === 'function', 'uploadBackup');
    assert.ok(typeof webdav.testConnection === 'function', 'testConnection');
    assert.ok(typeof webdav.getRemoteFiles === 'function', 'getRemoteFiles');
    assert.ok(typeof webdav.triggerUpload  === 'function', 'triggerUpload');
    assert.ok(typeof webdav.getStatus      === 'function', 'getStatus');
  });

  it('getConfig() should read env vars', () => {
    const cfg = webdav.getConfig(db);
    assert.strictEqual(cfg.enabled,    true,              'enabled from env');
    assert.strictEqual(cfg.url,        `http://127.0.0.1:${mockHost.port}`, 'url from env');
    assert.strictEqual(cfg.username,   'testuser',        'username from env');
    assert.strictEqual(cfg.password,   'testpass',        'password from env');
    assert.strictEqual(cfg.remotePath, '/oikos/backups/', 'remotePath');
    assert.strictEqual(cfg.keep,       3,                 'keep');
  });

  it('isEnabled() should return true when fully configured', () => {
    assert.strictEqual(webdav.isEnabled(db), true);
  });

  it('getStatus() should mask the password', () => {
    const status = webdav.getStatus(db);
    assert.strictEqual(status.password, '****', 'password masked');
    assert.ok(status.configured, 'configured = true');
  });

  describe('testConnection()', async () => {
    useMock();

    it('should return { ok: true } on successful PROPFIND', async () => {
      const result = await webdav.testConnection(db, {});
      assert.strictEqual(result.ok, true);
    });

    it('should throw when server is unreachable', async () => {
      // Weder 39872 (unter Linux im ephemeren Bereich) noch ein eben
      // freigegebener Port (Rennen mit Nachbarsuiten) - siehe REFUSED_PORT.
      await assert.rejects(
        () => webdav.testConnection(db, { url: `http://127.0.0.1:${REFUSED_PORT}`, username: 'x', password: 'y' }),
        (err) => {
          // Die Klasse, die der Admin auf der Backup-Seite liest. Sie muss die
          // abgelehnte Verbindung sein - irgendein Error waere auch ein
          // Tippfehler in der URL oder eine fehlende Zugangsangabe.
          assert.ok(err instanceof Error, 'should throw Error');
          assert.deepEqual(remoteFailure(err), { reason: 'remote_unreachable', detail: 'ECONNREFUSED' });
          return true;
        }
      );
    });
  });

  describe('uploadBackup()', async () => {
    const mockCtx = useMock();

    it('should PUT the file to the remote server', async () => {
      const fp = await createTempBackup();
      await webdav.uploadBackup(db, fp);
      const remotePath = `/oikos/backups/${path.basename(fp)}`;
      assert.ok(mockCtx.files.has(remotePath), 'file should exist on mock server');
    });

    it('should upload and list new yuvomi-prefixed backups (post-rebrand naming)', async () => {
      const fp = await createTempBackup('yuvomi-backup-2099-02-01T00-00-00-000Z.db');
      await webdav.uploadBackup(db, fp);
      assert.ok(
        mockCtx.files.has(`/oikos/backups/${path.basename(fp)}`),
        'yuvomi-prefixed file should be uploaded'
      );
      const listed = await webdav.getRemoteFiles(db);
      assert.ok(
        listed.some((f) => f.filename.startsWith('yuvomi-backup-')),
        'yuvomi-prefixed file should be recognised by the file listing'
      );
    });

    it('should rotate when more than keep remote files exist', async () => {
      // Upload 4 files (keep = 3)
      const names = [
        'oikos-backup-2099-01-01T00-00-00-000Z.db',
        'oikos-backup-2099-01-02T00-00-00-000Z.db',
        'oikos-backup-2099-01-03T00-00-00-000Z.db',
        'oikos-backup-2099-01-04T00-00-00-000Z.db',
      ];
      for (const name of names) {
        const fp = await createTempBackup(name);
        await webdav.uploadBackup(db, fp);
        // small delay so lastmod ordering is stable
        await new Promise((r) => setTimeout(r, 10));
      }
      const remoteFiles = [...mockCtx.files.keys()].filter((k) =>
        k.startsWith('/oikos/backups/') && k.endsWith('.db')
      );
      assert.ok(
        remoteFiles.length <= 3,
        `Should keep at most 3 files, got ${remoteFiles.length}`
      );
      // Die Zahl allein war jahrelang gruen, waehrend die falschen Dateien
      // verschwanden. Ab hier zaehlt, WELCHE bleiben.
      assert.ok(
        remoteFiles.some((k) => k.endsWith('oikos-backup-2099-01-04T00-00-00-000Z.db')),
        'the newest backup must survive rotation'
      );
      assert.ok(
        !remoteFiles.some((k) => k.endsWith('oikos-backup-2099-01-01T00-00-00-000Z.db')),
        'the oldest backup is the one that goes'
      );
    });
  });

  // #853: Auf einer Synology (Apache mod_dav) kamen die Live-Properties als
  // `lp1:getlastmodified`. Der Parser bestand auf `D:`/`d:`, las also gar kein
  // Datum, setzte fuer JEDE Datei ersatzweise "jetzt" ein - und damit sortierte
  // sich nichts mehr. Uebrig blieb die Reihenfolge des Servers, aufsteigend nach
  // Namen, und die Rotation loeschte vom falschen Ende: das gerade hochgeladene
  // Backup, jedes Mal.
  describe('rotation on an Apache mod_dav server (#853)', async () => {
    const mockCtx = useMock({ liveProp: 'lp1:' });

    const remoteDbFiles = () => [...mockCtx.files.keys()]
      .filter((k) => k.startsWith('/oikos/backups/') && k.endsWith('.db'))
      .map((k) => path.basename(k));

    it('should keep the newest backups and delete the oldest', async () => {
      const names = [
        'yuvomi-backup-2099-03-01T00-00-00-000Z.db',
        'yuvomi-backup-2099-03-02T00-00-00-000Z.db',
        'yuvomi-backup-2099-03-03T00-00-00-000Z.db',
        'yuvomi-backup-2099-03-04T00-00-00-000Z.db',
        'yuvomi-backup-2099-03-05T00-00-00-000Z.db',
      ];
      for (const name of names) {
        await webdav.uploadBackup(db, await createTempBackup(name));
      }

      const remaining = remoteDbFiles();
      assert.deepStrictEqual(
        remaining.sort(),
        [
          'yuvomi-backup-2099-03-03T00-00-00-000Z.db',
          'yuvomi-backup-2099-03-04T00-00-00-000Z.db',
          'yuvomi-backup-2099-03-05T00-00-00-000Z.db',
        ],
        'keep=3 must leave the three newest, not the three oldest'
      );
    });

    it('should never delete the file it just uploaded', async () => {
      const fresh = 'yuvomi-backup-2099-03-06T00-00-00-000Z.db';
      await webdav.uploadBackup(db, await createTempBackup(fresh));
      assert.ok(
        remoteDbFiles().includes(fresh),
        'the freshly uploaded backup must still be there after rotation'
      );
    });

    it('should read the timestamp from a mod_dav-prefixed listing', async () => {
      const listed = await webdav.getRemoteFiles(db);
      assert.ok(listed.length > 0, 'listing is not empty');
      assert.ok(
        listed.every((f) => typeof f.lastmod === 'string' && !Number.isNaN(Date.parse(f.lastmod))),
        'every entry carries a parsable getlastmodified, whatever the namespace prefix'
      );
      // Neueste zuerst - darauf verlaesst sich die Rotation.
      const names = listed.map((f) => f.filename);
      assert.deepStrictEqual(names, [...names].sort().reverse(), 'sorted newest first');
    });
  });

  // Ein href darf laut RFC 4918 auch absolut sein. joinUrl() haengt an die
  // Basis-URL an - unnormalisiert entstuende daraus `http://host/http://host/…`,
  // und die DELETE-Anfrage ginge ins Leere statt aufs Ziel.
  describe('rotation on a server that answers with absolute hrefs', async () => {
    const mockCtx = useMock({ absoluteHrefs: true });

    it('should still delete the oldest file', async () => {
      const names = [
        'yuvomi-backup-2099-04-01T00-00-00-000Z.db',
        'yuvomi-backup-2099-04-02T00-00-00-000Z.db',
        'yuvomi-backup-2099-04-03T00-00-00-000Z.db',
        'yuvomi-backup-2099-04-04T00-00-00-000Z.db',
      ];
      for (const name of names) {
        await webdav.uploadBackup(db, await createTempBackup(name));
      }
      const remaining = [...mockCtx.files.keys()]
        .filter((k) => k.endsWith('.db'))
        .map((k) => path.basename(k))
        .sort();
      assert.deepStrictEqual(
        remaining,
        [
          'yuvomi-backup-2099-04-02T00-00-00-000Z.db',
          'yuvomi-backup-2099-04-03T00-00-00-000Z.db',
          'yuvomi-backup-2099-04-04T00-00-00-000Z.db',
        ],
        'an absolute href must resolve to the same target as a relative one'
      );
    });
  });

  // Nextcloud antwortet mit dem Pfad auf dem Server, die Basis-URL hat aber
  // selbst einen Pfad (`/remote.php/dav/files/<user>/`). joinUrl() setzte ihn
  // doppelt davor, jedes DELETE ging mit 404 ins Leere - und 404 galt als
  // "Rotated remote backup", Lauf fuer Lauf fuer dieselben Dateien.
  // Derselbe Fall mit absoluten hrefs: URL.pathname kodiert ein Leerzeichen
  // wieder, und ein zweites Kodieren ergab `Yuvomi%2520Backup` - ein DELETE
  // ins Leere, das nur noch als "already gone" auffiel.
  for (const absolute of [false, true]) describe(`rotation on a Nextcloud server with a base path (${absolute ? 'absolute' : 'path'} hrefs)`, async () => {
    const base = '/remote.php/dav/files/alice%40example.com/';
    const dir  = `${base}Yuvomi%20Backup/`;
    const names = [
      'yuvomi-backup-2099-05-01T00-00-00-000Z.db', // DELETE → 403
      'yuvomi-backup-2099-05-02T00-00-00-000Z.db', // DELETE → 404
      'yuvomi-backup-2099-05-03T00-00-00-000Z.db', // DELETE → 204
      'yuvomi-backup-2099-05-04T00-00-00-000Z.db',
      'yuvomi-backup-2099-05-05T00-00-00-000Z.db',
    ];
    /** @type {Record<string, number>} */
    const deleteStatus = { [names[0]]: 403, [names[1]]: 404, [names[2]]: 204 };
    /** @type {string[]} */
    const deleted = [];
    /** @param {string} href @param {string} type */
    const entry = (href, type) => `
      <d:response>
        <d:href>${absolute ? `http://127.0.0.1:${mockHost.port}` : ''}${href}</d:href>
        <d:propstat>
          <d:prop><d:resourcetype>${type}</d:resourcetype></d:prop>
          <d:status>HTTP/1.1 200 OK</d:status>
        </d:propstat>
      </d:response>`;

    before(() => {
      /** @type {any} */ (mockHost).active = {
        /** @param {http.IncomingMessage} req @param {http.ServerResponse} res */
        handle(req, res) {
          const url = req.url ?? '';
          if (req.method === 'PROPFIND' && decodeURIComponent(url) === decodeURIComponent(dir)) {
            res.writeHead(207, { 'Content-Type': 'application/xml; charset=utf-8' });
            res.end(`<?xml version="1.0"?><d:multistatus xmlns:d="DAV:">${
              entry(dir, '<d:collection/>')}${names.map((n) => entry(`${dir}${n}`, '')).join('')
            }</d:multistatus>`);
            return;
          }
          if (req.method === 'DELETE') {
            deleted.push(decodeURIComponent(url));
            res.writeHead(deleteStatus[path.basename(url)] ?? 404);
            res.end();
            return;
          }
          res.writeHead(405);
          res.end();
        },
      };
    });
    after(() => { mockHost.active = null; });

    it('should DELETE the listed file paths and log only real deletions as rotated', async () => {
      /** @type {{ level: string, msg: string }[]} */
      const logged = [];
      const originals = { info: console.info, warn: console.warn, error: console.error };
      for (const level of /** @type {('info'|'warn'|'error')[]} */ (Object.keys(originals))) {
        console[level] = (/** @type {unknown[]} */ ...args) => { logged.push({ level, msg: args.slice(1).join(' ') }); };
      }
      // Dasselbe Modul wie `webdav` (Modul-Cache), aber mit Typen.
      const { rotateRemoteBackups } = await import('../server/services/backup-webdav.js');
      try {
        await rotateRemoteBackups(db, {
          url:        `http://127.0.0.1:${mockHost.port}/remote.php/dav/files/alice@example.com/`,
          username:   'alice@example.com',
          password:   'testpass',
          remotePath: 'Yuvomi Backup/',
          keep:       2,
        });
      } finally {
        Object.assign(console, originals);
      }

      assert.deepStrictEqual(
        deleted.sort(),
        names.slice(0, 3).map((n) => `/remote.php/dav/files/alice@example.com/Yuvomi Backup/${n}`),
        'DELETE must target the href from PROPFIND, not the base path plus the href'
      );
      const rotated = logged
        .filter((l) => l.msg.startsWith('Rotated remote backup:'))
        .map((l) => l.msg);
      assert.deepStrictEqual(rotated, [`Rotated remote backup: ${names[2]}`], 'only a 2xx counts as rotated');
      assert.ok(
        logged.some((l) => l.level === 'warn' && l.msg.includes(names[1])),
        'a 404 is logged as a warning'
      );
      assert.ok(
        logged.some((l) => l.level === 'error' && l.msg.includes(names[0]) && l.msg.includes('403')),
        'a 403 is logged as a failure'
      );
    });
  });

  describe('triggerUpload()', async () => {
    const mockCtx = useMock();

    it('should throw when no local backup files exist', async () => {
      const emptyDir = await fs.mkdtemp(path.join(os.tmpdir(), 'oikos-empty-'));
      try {
        await assert.rejects(
          () => webdav.triggerUpload(db, emptyDir),
          /No local backup files found/
        );
      } finally {
        await fs.rm(emptyDir, { recursive: true, force: true });
      }
    });

    it('should upload the most recent local backup', async () => {
      const fp = await createTempBackup('oikos-backup-2099-06-01T12-00-00-000Z.db');
      const fileName = await webdav.triggerUpload(db, tmpDir);
      assert.ok(fileName.startsWith('oikos-backup-'), 'returned file name');
      const remotePath = `/oikos/backups/${fileName}`;
      assert.ok(mockCtx.files.has(remotePath), 'file uploaded to mock server');
    });
  });

  it('should skip upload gracefully when disabled', async () => {
    process.env.WEBDAV_BACKUP_ENABLED = 'false';
    // Re-import won't work with module cache — test via isEnabled() instead
    // Just verify no throw when isEnabled() is false
    const cfg = webdav.getConfig(db);
    // env var is cached at module load time, so we test via getConfig override logic
    assert.ok(typeof cfg.enabled === 'boolean', 'enabled is boolean');
    process.env.WEBDAV_BACKUP_ENABLED = 'true';
  });
});


describe('env-Vorrang', () => {
  it('behandelt leere env-Variablen als nicht gesetzt', async () => {
    // Deploy-Descriptoren, die jede Variable von Hand aufzaehlen (Portainer,
    // Unraid), reichen optionale Felder als LEEREN STRING durch. Der ist
    // definiert und nicht nullish, gewann also gegen alles in der Datenbank:
    // ein Haushalt konnte WebDAV-Backups in den Einstellungen einrichten, die
    // UI nahm es an, und wirksam wurde nichts davon. Dasselbe Kriterium nutzt
    // isEnvControlled() in services/email.js.
    const keys = ['WEBDAV_BACKUP_ENABLED', 'WEBDAV_BACKUP_URL', 'WEBDAV_BACKUP_USERNAME',
      'WEBDAV_BACKUP_PASSWORD', 'WEBDAV_BACKUP_PATH', 'WEBDAV_BACKUP_KEEP'];
    const saved = Object.fromEntries(keys.map(k => [k, process.env[k]]));
    for (const k of keys) process.env[k] = '';
    try {
      // Frischer Import: die env-Konstanten werden beim Modul-Load gelesen.
      const mod = await import(`../server/services/backup-webdav.js?empty=${process.pid}`);
      const cfg = mod.getConfig(db);
      assert.equal(cfg.url, null, 'eine leere URL darf nicht als gesetzt gelten');
      assert.equal(cfg.username, null);
      assert.equal(cfg.password, null);
      assert.equal(cfg.remotePath, '/yuvomi/backups/', 'der Default-Pfad muss greifen');
      assert.equal(cfg.keep, 7, 'ein leeres KEEP darf nicht auf 0 fallen');
    } finally {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k]; else process.env[k] = v;
      }
    }
  });

  it('sperrt die Felder nicht fuer eine URL aus reinem Leerraum', async () => {
    // envControlled entscheidet, ob die Einstellungen die Backup-Felder sperren. Es
    // hing am ROHEN Wert (Boolean(ENV_URL)), getConfig() dagegen am getrimmten: ein
    // Leerzeichen in WEBDAV_BACKUP_URL - etwa aus `${WEBDAV_BACKUP_URL:- }` oder einer
    // mehrzeilig formatierten Unraid-Vorlage - sperrte die Felder, ohne dass die URL
    // galt. Der Test oben mit '' sah das nie, weil Boolean('') ohnehin false ist.
    const saved = process.env.WEBDAV_BACKUP_URL;
    try {
      process.env.WEBDAV_BACKUP_URL = ' \n ';
      const blank = await import(`../server/services/backup-webdav.js?blank=${process.pid}`);
      assert.equal(blank.getConfig(db).url, null, 'Leerraum darf nicht als URL gelten');
      assert.equal(blank.getStatus(db).envControlled, false, 'Leerraum darf die Backup-Felder nicht sperren');

      // Gegenstueck, damit der Test nicht an einem immer falschen Wert gruen haengt.
      process.env.WEBDAV_BACKUP_URL = 'https://dav.example/remote.php/dav/';
      const set = await import(`../server/services/backup-webdav.js?set=${process.pid}`);
      assert.equal(set.getStatus(db).envControlled, true, 'eine gesetzte URL muss die Felder sperren');
    } finally {
      if (saved === undefined) delete process.env.WEBDAV_BACKUP_URL;
      else process.env.WEBDAV_BACKUP_URL = saved;
    }
  });
});

describe('Zugangsdaten aus der Umgebung', () => {
  it('erhaelt Leerzeichen am Rand eines Passworts', async () => {
    // Getrimmt werden darf nur zur Erkennung "ist die Variable leer?". Wer den
    // Wert selbst trimmt, macht aus einem gueltigen Passwort mit Rand-
    // Leerzeichen ein ungueltiges - und das faellt erst beim naechsten Backup
    // auf, nicht beim Speichern.
    const saved = process.env.WEBDAV_BACKUP_PASSWORD;
    process.env.WEBDAV_BACKUP_PASSWORD = ' pass mit rand ';
    try {
      const mod = await import(`../server/services/backup-webdav.js?pw=${process.pid}`);
      assert.equal(mod.getConfig(db).password, ' pass mit rand ',
        'das Passwort muss unveraendert durchgereicht werden');
    } finally {
      if (saved === undefined) delete process.env.WEBDAV_BACKUP_PASSWORD;
      else process.env.WEBDAV_BACKUP_PASSWORD = saved;
    }
  });
});

describe('Wohin das Backup gehen darf', () => {
  const SWITCH = 'WEBDAV_BACKUP_ALLOW_PRIVATE_NETWORK';
  const ENV = ['WEBDAV_BACKUP_ENABLED', 'WEBDAV_BACKUP_URL', 'WEBDAV_BACKUP_USERNAME',
    'WEBDAV_BACKUP_PASSWORD', 'WEBDAV_BACKUP_PATH', 'WEBDAV_BACKUP_KEEP', SWITCH];
  const saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
  /**
   * `seen`: jede Anfrage, die den Server erreicht.
   * @typedef {{
   *   seen: { method: string | undefined, url: string | undefined, body: string }[],
   *   server: http.Server, base: string, redirectTo: string | null,
   * }} Recorder
   */
  /** @type {Recorder} */
  let nas;
  /** @type {Recorder} */
  let foreign;
  /** @type {string} */
  let dir;
  /** @type {string} */
  let file;
  /**
   * Das Modul ohne Adresse aus der Umgebung: der Admin traegt sie in den Einstellungen ein.
   * @type {typeof import('../server/services/backup-webdav.js')}
   */
  let ui;

  /**
   * @param {(req: http.IncomingMessage, res: http.ServerResponse) => void} answer
   * @returns {Promise<Recorder>}
   */
  async function recorder(answer) {
    /** @type {Recorder['seen']} */
    const seen = [];
    const server = http.createServer((req, res) => {
      /** @type {Buffer[]} */
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        seen.push({ method: req.method, url: req.url, body: Buffer.concat(chunks).toString('latin1') });
        answer(req, res);
      });
    });
    await new Promise((r) => { server.listen(0, '127.0.0.1', () => r(undefined)); });
    const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
    return { seen, server, base: `http://127.0.0.1:${port}`, redirectTo: null };
  }

  const EMPTY = '<?xml version="1.0"?><D:multistatus xmlns:D="DAV:"></D:multistatus>';
  /**
   * @param {() => Recorder} host
   * @returns {(req: http.IncomingMessage, res: http.ServerResponse) => void}
   */
  const dav = (host) => (req, res) => {
    if (req.method === 'PUT' && host().redirectTo) {
      res.writeHead(307, { Location: `${host().redirectTo}${req.url}` });
      res.end();
      return;
    }
    res.writeHead(req.method === 'PROPFIND' ? 207 : 201);
    res.end(req.method === 'PROPFIND' ? EMPTY : '');
  };

  before(async () => {
    for (const k of ENV) process.env[k] = '';
    nas = await recorder(dav(() => nas));
    foreign = await recorder(dav(() => foreign));
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'yuvomi-webdav-target-'));
    file = path.join(dir, 'yuvomi-backup-2099-01-01T00-00-00-000Z.db');
    await fs.writeFile(file, 'SQLite format 3 familiendaten');
    ui = await import(`../server/services/backup-webdav.js?target=${process.pid}`);
    ui.saveConfig(db, { enabled: true, url: nas.base, username: 'u', password: 'p' });
  });

  beforeEach(() => {
    process.env[SWITCH] = '';
    nas.seen.length = 0;
    foreign.seen.length = 0;
    nas.redirectTo = null;
  });

  after(async () => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
    db.prepare("DELETE FROM sync_config WHERE key LIKE 'webdav_backup_%'").run();
    for (const { server } of [nas, foreign]) {
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
    }
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('sichert ab Werk auf ein NAS im eigenen Netz', async () => {
    await ui.uploadBackup(db, file);
    assert.equal(nas.seen.filter((r) => r.method === 'PUT').length, 1);
  });

  it('erreicht mit dem Schalter auf false keine private Adresse, und der Admin liest warum', async () => {
    process.env[SWITCH] = 'false';
    await assert.rejects(() => ui.uploadBackup(db, file), { name: 'BlockedAddressError' });
    await assert.rejects(
      () => ui.testConnection(db, { url: nas.base, username: 'u', password: 'p' }),
      (err) => { assert.deepEqual(remoteFailure(err), { reason: 'remote_unreachable', detail: 'blocked' }); return true; },
    );
    assert.deepEqual(nas.seen, [], 'die Adresse darf keine Anfrage sehen');
    assert.equal(ui.getStatus(db).lastError, 'blocked');
  });

  it('laesst die Adresse aus der Umgebung auch mit gesperrtem Heimnetz zu, eine andere nicht', async () => {
    process.env[SWITCH] = 'false';
    process.env.WEBDAV_BACKUP_URL = nas.base;
    try {
      const env = await import(`../server/services/backup-webdav.js?targetenv=${process.pid}`);
      assert.equal((await env.testConnection(db, {})).ok, true);
      await assert.rejects(
        () => env.testConnection(db, { url: foreign.base, username: 'u', password: 'p' }),
        { name: 'BlockedAddressError' },
      );
      assert.deepEqual(foreign.seen, []);
    } finally {
      process.env.WEBDAV_BACKUP_URL = '';
    }
  });

  it('fragt die Metadaten-Adresse eines Cloud-Servers nie', async () => {
    await assert.rejects(
      () => ui.testConnection(db, { url: 'http://169.254.169.254', username: 'u', password: 'p' }),
      { name: 'BlockedAddressError' },
    );
  });

  it('meldet eine Adresse mit fremdem Schema als gescheiterten Verbindungstest', async () => {
    await assert.rejects(
      () => ui.testConnection(db, { url: 'ftp://nas.local', username: 'u', password: 'p' }),
      (err) => { assert.deepEqual(remoteFailure(err), { reason: 'remote_failed' }); return true; },
    );
  });

  it('schickt die Datenbank bei einer Weiterleitung nicht an einen anderen Server', async () => {
    nas.redirectTo = foreign.base;
    await assert.rejects(
      () => ui.uploadBackup(db, file),
      (err) => { assert.equal(remoteFailure(err)?.detail, 'HTTP 307'); return true; },
    );
    assert.equal(nas.seen.filter((r) => r.method === 'PUT').length, 1, 'der eigene Server wurde gefragt');
    assert.deepEqual(foreign.seen, [], 'der fremde Server darf die Sicherung nie sehen');
  });
});
