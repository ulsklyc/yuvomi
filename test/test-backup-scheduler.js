/**
 * Test: Backup Scheduler
 * Purpose: Verify automated backup scheduling functionality
 */

import { before, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { chmodSync, mkdtempSync, rmSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import cron from 'node-cron';

// Die Verbindung, die die Dienste frueher selbst ueber db.get() holten: seit dem
// Umbau reicht der Aufrufer sie als erstes Argument hinein.
const { get: getDbConnection } = await import('../server/db.js');
const db = getDbConnection();
const { pushService } = await import('../server/services/push.js');

// Nested under a root we control, so one test can revoke write access on the
// parent and exercise the "backup directory is not writable" path (issue #579).
//
// EIN EIGENER ORDNER JE PROZESS, NICHT `./test-backups` IM CHECKOUT. Bis
// 2026-09-15 teilten sich zwei Laeufe im selben Checkout (zwei parallele
// Runner, ein Runner neben `npm test`) diesen Ordner: der eine loeschte ihn
// (Anfang, #579-Test, Aufraeumen) oder nahm ihm per chmod die Schreibrechte,
// waehrend der andere darin rotierte. Zwei Kopien gleichzeitig: in fuenf
// Runden neun von zehn Laeufen rot (ENOENT, falsche Dateizahl).
//
// Der Pfad bleibt trotzdem RELATIV zum Arbeitsverzeichnis. #579 prueft, dass
// die Fehlermeldung den absoluten Pfad nennt statt des konfigurierten
// relativen; mit einem absoluten BACKUP_DIR waere diese Zusicherung leer.
const TEST_BACKUP_ABSOLUTE = mkdtempSync(path.join(os.tmpdir(), 'yuvomi-backup-scheduler-'));
const TEST_BACKUP_ROOT = path.relative(process.cwd(), TEST_BACKUP_ABSOLUTE);
const TEST_BACKUP_DIR = path.join(TEST_BACKUP_ROOT, 'store');

// Auch wenn die Suite unterwegs abbricht - dann womoeglich mit entzogenen Schreibrechten.
process.on('exit', () => {
  try { chmodSync(TEST_BACKUP_ABSOLUTE, 0o700); } catch { /* schon weg */ }
  rmSync(TEST_BACKUP_ABSOLUTE, { recursive: true, force: true });
});

// Mock environment variables
process.env.BACKUP_ENABLED = 'false'; // Disable scheduler for tests
process.env.BACKUP_DIR = TEST_BACKUP_DIR;
process.env.BACKUP_KEEP = '3';

/**
 * Run `fn` and return what it logged at error level next to its result.
 * @template T
 * @param {() => Promise<T>} fn
 * @returns {Promise<{ result: T, log: string }>}
 */
async function withErrorLog(fn) {
  /** @type {string[]} */
  const logged = [];
  const realError = console.error;
  console.error = (...args) => { logged.push(args.map((a) => (a instanceof Error ? a.message : String(a))).join(' ')); };
  try {
    return { result: await fn(), log: logged.join('\n') };
  } finally {
    console.error = realError;
  }
}

/** @type {any} the module; its status fields are nullable, the suite asserts on them directly */
let backupScheduler;

describe('Backup Scheduler', () => {
  it('should load the backup scheduler module', async () => {
    backupScheduler = await import('../server/services/backup-scheduler.js');
    assert.ok(backupScheduler.getStatus, 'getStatus function should exist');
    assert.ok(backupScheduler.triggerBackup, 'triggerBackup function should exist');
  });

  it('should report correct status when disabled', () => {
    const status = backupScheduler.getStatus(db);
    assert.strictEqual(status.enabled, false, 'Scheduler should be disabled');
    assert.strictEqual(status.schedule, '0 2 * * *', 'Default schedule should be set');
    assert.strictEqual(status.backupDir, TEST_BACKUP_DIR, 'Backup directory should match');
    assert.strictEqual(status.keepCount, 3, 'Keep count should be 3');
    assert.strictEqual(status.running, false, 'Scheduler should not be running');
  });

  it('should create backup directory if it does not exist', async () => {
    // Clean up any existing test directory
    try {
      await fs.rm(TEST_BACKUP_DIR, { recursive: true, force: true });
    } catch {}

    // Trigger a backup
    const result = await backupScheduler.triggerBackup(db);

    assert.ok(result, 'Trigger should return result');
    assert.ok(result.timestamp, 'Result should have timestamp');

    // Check if directory was created
    const dirExists = await fs.access(TEST_BACKUP_DIR).then(() => true).catch(() => false);
    assert.ok(dirExists, 'Backup directory should be created');
  });

  it('should create a backup file with timestamp', async () => {
    const beforeFiles = await fs.readdir(TEST_BACKUP_DIR).catch(() => []);

    await backupScheduler.triggerBackup(db);

    const afterFiles = await fs.readdir(TEST_BACKUP_DIR);
    const newFiles = afterFiles.filter(f => !beforeFiles.includes(f));

    assert.strictEqual(newFiles.length, 1, 'Should create exactly one new backup file');
    assert.ok(newFiles[0].startsWith('yuvomi-backup-'), 'Backup file should have correct prefix');
    assert.ok(newFiles[0].endsWith('.db'), 'Backup file should have .db extension');
  });

  it('should rotate old backups (keep only last N)', async () => {
    // Create 5 backups (more than BACKUP_KEEP=3)
    for (let i = 0; i < 5; i++) {
      await backupScheduler.triggerBackup(db);
      // Small delay to ensure different timestamps
      await new Promise(resolve => setTimeout(resolve, 100));
    }

    const files = await fs.readdir(TEST_BACKUP_DIR);
    const backupFiles = files.filter(f => f.startsWith('yuvomi-backup-') && f.endsWith('.db'));

    assert.strictEqual(backupFiles.length, 3, 'Should keep only last 3 backups');
  });

  it('should update lastBackup status after trigger', async () => {
    await backupScheduler.triggerBackup(db);

    const status = backupScheduler.getStatus(db);
    assert.ok(status.lastBackup, 'Should have lastBackup info');
    assert.ok(status.lastBackup.timestamp, 'Last backup should have timestamp');
    assert.strictEqual(status.lastBackup.success, true, 'Last backup should be successful');
    assert.ok(status.lastBackup.file, 'Last backup should have filename');
  });

  it('createLocalBackup() should create a fresh, uniquely named file each call', async () => {
    // Regression: the manual WebDAV "upload now" flow relies on this producing a
    // new, distinct snapshot every time so remote uploads never overwrite each other.
    assert.ok(backupScheduler.createLocalBackup, 'createLocalBackup function should exist');

    const first = await backupScheduler.createLocalBackup();
    await new Promise((resolve) => setTimeout(resolve, 5));
    const second = await backupScheduler.createLocalBackup();

    assert.ok(first.endsWith('.db'), 'first call returns a .db path');
    assert.ok(second.endsWith('.db'), 'second call returns a .db path');
    assert.notStrictEqual(
      path.basename(first),
      path.basename(second),
      'consecutive backups must have distinct filenames'
    );

    const existsSecond = await fs.access(second).then(() => true).catch(() => false);
    assert.ok(existsSecond, 'newest backup file should exist on disk');
  });

  it('should surface an actionable error when the backup directory is not writable', async (t) => {
    // Regression (issue #579): container deployments that left BACKUP_DIR unset fell
    // back to the relative default './backups' under /app, where the unprivileged
    // node user cannot create anything. The raw EACCES only named the relative path,
    // which sent people looking at their (correctly mounted) host folder.
    if (typeof process.getuid === 'function' && process.getuid() === 0) {
      t.skip('running as root bypasses directory permissions');
      return;
    }
    if (process.platform === 'win32') {
      t.skip('chmod on Windows only sets the read-only flag, the directory stays writable');
      return;
    }
    assert.equal(path.isAbsolute(TEST_BACKUP_DIR), false,
      'BACKUP_DIR must stay relative - with an absolute path the absolute-path assertion below checks nothing');

    await fs.rm(TEST_BACKUP_DIR, { recursive: true, force: true });
    await fs.chmod(TEST_BACKUP_ROOT, 0o500);

    try {
      const { result, log } = await withErrorLog(() => backupScheduler.triggerBackup(db));

      assert.strictEqual(result.success, false, 'backup must fail on an unwritable directory');
      // VERANKERT AN DEN ANFUEHRUNGSZEICHEN DER MELDUNG. Der relative BACKUP_DIR fuehrt
      // ueber `../..` bis zur Wurzel und ENDET im absoluten Temp-Pfad. Ein unverankerter
      // Treffer auf den absoluten Pfad fand ihn deshalb auch in einer Meldung, die den
      // RELATIVEN Wert nennt: `${BACKUP_DIR}` statt `${path.resolve(BACKUP_DIR)}` im
      // Server blieb gruen (Review auf #1229).
      // Since Phase 1b section F the text with the path goes to the LOG only.
      // What an admin reads over the API is a reason and a fixed sentence.
      const absolute = path.resolve(TEST_BACKUP_DIR);
      assert.ok(
        log.includes(`"${absolute}"`),
        `the log must name the absolute path in quotes: ${log}`
      );
      assert.ok(
        !log.includes(`"${TEST_BACKUP_DIR}"`),
        `the log must not name the relative path: ${log}`
      );
      assert.match(log, /BACKUP_DIR/, 'the log must point at the BACKUP_DIR setting');
      assert.match(log, /EACCES|EPERM|EROFS/, 'the log must keep the original errno');

      const status = backupScheduler.getStatus(db);
      assert.strictEqual(result.reason, 'backup_dir_not_writable');
      assert.strictEqual(status.lastError.reason, 'backup_dir_not_writable');
      assert.strictEqual(status.lastError.message, result.error, 'one sentence in both places');
      assert.match(result.error, /BACKUP_DIR/, 'the sentence still points at the BACKUP_DIR setting');
      for (const text of [result.error, status.lastError.message]) {
        assert.ok(!text.includes(absolute) && !text.includes(TEST_BACKUP_ABSOLUTE) && !text.includes(TEST_BACKUP_DIR),
          `no path in what the API shows: ${text}`);
        assert.doesNotMatch(text, /EACCES|EPERM|EROFS/, 'no errno in what the API shows');
      }
    } finally {
      await fs.chmod(TEST_BACKUP_ROOT, 0o755);
    }
  });

  it('a backup that fails the integrity check is discarded, older backups are kept (#2520)', async () => {
    // Die Backup-API kopiert die Seiten der Live-Datenbank, einen kaputten Index
    // also mit: der Eintrag in sqlite_master zeigt auf eine andere Spalte als
    // der Index-B-Baum, `integrity_check` meldet "row ... missing from index".
    // Vor #2520 ging diese Datei als gelungenes Backup durch und rotierte das
    // aelteste gute weg.
    const { get } = await import('../server/db.js');
    const live = get();
    await backupScheduler.triggerBackup(db);
    const before = (await fs.readdir(TEST_BACKUP_DIR)).sort();
    assert.ok(before.length > 0, 'a good backup must exist before the damaged one');

    live.exec('CREATE TABLE probe_2520 (x INTEGER, y INTEGER); CREATE INDEX probe_2520_x ON probe_2520 (x);');
    const insert = live.prepare('INSERT INTO probe_2520 VALUES (?, ?)');
    for (let i = 0; i < 20; i++) insert.run(i, 1000 - i);
    live.unsafeMode(true);
    live.pragma('writable_schema = ON');
    live.prepare("UPDATE sqlite_master SET sql = 'CREATE INDEX probe_2520_x ON probe_2520 (y)' WHERE name = 'probe_2520_x'").run();
    live.pragma('writable_schema = OFF');
    live.unsafeMode(false);

    try {
      for (let i = 0; i < 4; i++) {
        await new Promise((resolve) => setTimeout(resolve, 5));
        const result = await backupScheduler.triggerBackup(db);
        assert.strictEqual(result.success, false, 'a damaged backup must not count as a success');
        assert.match(result.error, /integrity check/);
      }
      const status = backupScheduler.getStatus(db);
      assert.ok(status.lastError, 'the failure must show in the scheduler status');
      assert.match(status.lastError.message, /integrity check/);
      assert.strictEqual(status.lastError.reason, 'backup_verify_failed');
      assert.doesNotMatch(status.lastError.message, /missing from index|probe_2520/,
        'the finding of the check stays in the log');
      assert.deepStrictEqual((await fs.readdir(TEST_BACKUP_DIR)).sort(), before,
        'no damaged file left behind, no good backup rotated away');
      await assert.rejects(backupScheduler.createLocalBackup(), { reason: 'backup_verify_failed' },
        'createLocalBackup (WebDAV "upload now") must refuse before anything is uploaded');
    } finally {
      live.exec('DROP INDEX probe_2520_x; DROP TABLE probe_2520;');
    }
    assert.strictEqual((await backupScheduler.triggerBackup(db)).success, true,
      'a repaired database backs up again');
  });

  it('should cleanup test directory', async () => {
    await fs.rm(TEST_BACKUP_ROOT, { recursive: true, force: true });
  });
});

describe('#2519: ein gescheiterter Lauf meldet sich bei den Admins', () => {
  /**
   * Eine Datenbank mit genau den Tabellen, die `householdMemberSql()` befragt:
   * `deactivated_at` fuer "aktiv" (NICHT `is_active`), und die drei Tabellen
   * der Ausnahmen - Hauspersonal, Gaeste, Wandtabletts (#1207).
   * @param {{ id: number, username: string, role: string, deactivatedAt?: string | null,
   *   display?: boolean, worker?: boolean, guest?: boolean }[]} rows
   */
  function dbWithUsers(rows) {
    const db = new DatabaseSync(':memory:');
    db.exec(`
      CREATE TABLE users (
        id INTEGER PRIMARY KEY,
        username TEXT NOT NULL,
        role TEXT NOT NULL,
        deactivated_at TEXT
      );
      CREATE TABLE housekeeping_workers (user_id INTEGER);
      CREATE TABLE split_expense_guest_users (user_id INTEGER);
      CREATE TABLE display_accounts (user_id INTEGER);
      CREATE TABLE sync_config (key TEXT PRIMARY KEY, value TEXT, updated_at TEXT);
    `);
    const ins = db.prepare('INSERT INTO users (id, username, role, deactivated_at) VALUES (?, ?, ?, ?)');
    for (const r of rows) ins.run(r.id, r.username, r.role, r.deactivatedAt ?? null);
    const asDisplay = db.prepare('INSERT INTO display_accounts (user_id) VALUES (?)');
    const asWorker = db.prepare('INSERT INTO housekeeping_workers (user_id) VALUES (?)');
    const asGuest = db.prepare('INSERT INTO split_expense_guest_users (user_id) VALUES (?)');
    for (const r of rows) {
      if (r.display) asDisplay.run(r.id);
      if (r.worker) asWorker.run(r.id);
      if (r.guest) asGuest.run(r.id);
    }
    return db;
  }

  /**
   * Macht den Sicherungslauf unweigerlich scheitern: an der Stelle des
   * Sicherungsordners steht danach eine Datei, und `mkdir` weist das ab.
   */
  async function blockBackupDir() {
    await fs.rm(TEST_BACKUP_DIR, { recursive: true, force: true });
    await fs.mkdir(path.dirname(TEST_BACKUP_DIR), { recursive: true });
    await fs.writeFile(TEST_BACKUP_DIR, 'kein Ordner');
  }

  /** Nimmt die Sperre zurueck, damit ein Lauf danach gelingen kann. */
  async function unblockBackupDir() {
    await fs.rm(TEST_BACKUP_DIR, { recursive: true, force: true });
  }

  /** Ein Push-Dienst, der nur mitschreibt. */
  function recordingPush() {
    /** @type {{ userId: number, payload: { title: string, body: string, url: string, tag: string } }[]} */
    const sent = [];
    return {
      sent,
      /**
       * @param {import('../server/authorize/index.ts').Database} db
       * @param {number} userId
       * @param {{ title: string, body: string, url: string, tag: string }} payload
       */
      sendPushToUser: async (db, userId, payload) => { sent.push({ userId, payload }); return true; },
    };
  }

  it('ein gescheiterter Lauf meldet sich bei jedem Admin - genau einmal (#2519)', async () => {
    const db = dbWithUsers([
      { id: 1, username: 'admin-a', role: 'admin' },
      { id: 2, username: 'admin-b', role: 'admin' },
      { id: 3, username: 'mitglied', role: 'member' },
    ]);
    const push = recordingPush();

    // EIN FEHLERWEG, DER AUCH ALS ROOT GREIFT. Der #579-Test nimmt dem Ordner
    // die Schreibrechte und UEBERSPRINGT SICH als root, weil root sie ignoriert
    // - als Vorbedingung einer Meldung ist das zu wenig. Hier steht an der
    // Stelle des Ordners eine DATEI: `mkdir` weist das mit EEXIST/ENOTDIR ab,
    // unabhaengig von Benutzer und Betriebssystem.
    await blockBackupDir();
    try {
      // notify: true simuliert den Cron-Weg - manuelle Trigger melden nicht
      const result = await backupScheduler.triggerBackup(db, { pushService: push, notify: true });
      assert.strictEqual(result.success, false, 'die Vorbedingung: der Lauf muss scheitern');

      assert.strictEqual(push.sent.length, 2,
        `beide Admins bekommen die Meldung, das Mitglied nicht - gesendet: ${JSON.stringify(push.sent.map((s) => s.userId))}`);
      assert.deepEqual(push.sent.map((s) => s.userId).sort(), [1, 2]);

      const { payload } = push.sent[0];
      assert.ok(payload.title && payload.body, 'Titel und Text muessen stehen');
      // DER TEXT DES FEHLERS GEHOERT NICHT IN DEN PUSH. Er steht im Log und in
      // den Einstellungen; auf einem Sperrbildschirm ist "EACCES: permission
      // denied" kein Satz.
      const text = `${payload.title} ${payload.body}`;
      assert.doesNotMatch(text, /EACCES|EPERM|EROFS/, `der errno darf nicht im Push stehen: ${text}`);
      assert.doesNotMatch(text, /BACKUP_DIR/, `der Variablenname darf nicht im Push stehen: ${text}`);
      assert.ok(!text.includes(path.resolve(TEST_BACKUP_DIR)), 'der Pfad darf nicht im Push stehen');
      // Und der Grund ist trotzdem abrufbar - dort, wohin die Meldung zeigt.
      assert.ok(backupScheduler.getStatus(db).lastError?.message, 'lastError traegt den Grund weiter');
      assert.match(payload.url, /settings/, 'die Meldung zeigt auf die Seite, die den Grund nennt');
      assert.strictEqual(payload.tag, 'backup-failure',
        'ein gemeinsames Etikett: zwei gescheiterte Naechte ersetzen eine Meldung, sie stapeln nicht');
      assert.ok(!('renotify' in payload), 'und sie ersetzen still, anders als eine Erinnerung (#3734)');
    } finally {
      await unblockBackupDir();
      db.close();
    }
  });

  it('ein Admin, der ein Wandtablett oder Gast ist, bekommt keine Sicherungsmeldung (#1207)', async () => {
    // householdMemberSql statt activeAccountSql: eine Sicherungsmeldung auf dem
    // Flurbildschirm waere eine technische Meldung an die ganze Wohnung.
    const db = dbWithUsers([
      { id: 1, username: 'admin-a', role: 'admin' },
      { id: 2, username: 'admin-flur', role: 'admin', display: true },
      { id: 3, username: 'admin-hilfe', role: 'admin', worker: true },
      { id: 4, username: 'admin-gast', role: 'admin', guest: true },
      { id: 5, username: 'admin-weg', role: 'admin', deactivatedAt: '2026-01-01T00:00:00Z' },
    ]);
    const push = recordingPush();
    const notified = await backupScheduler._notifyAdminsOfBackupFailure(db, { pushService: push });
    assert.strictEqual(notified, 1,
      `nur das Admin-Konto, das ein Mensch im Haushalt ist - gesendet: ${JSON.stringify(push.sent.map((x) => x.userId))}`);
    assert.deepEqual(push.sent.map((x) => x.userId), [1]);
    db.close();
  });

  it('ein von Hand gestarteter Lauf, der scheitert, meldet nichts (#2519)', async () => {
    // So ruft die Route (server/routes/backup.js): ohne Optionen. Der Push-Dienst
    // ist deshalb der echte, und der Mitschreiber haengt an seiner Methode.
    const db = dbWithUsers([{ id: 1, username: 'admin-a', role: 'admin' }]);
    const send = mock.method(pushService, 'sendPushToUser', async () => 1);
    await blockBackupDir();
    try {
      const result = await backupScheduler.triggerBackup(db);
      assert.strictEqual(result.success, false, 'die Vorbedingung: der Lauf muss scheitern');
      assert.strictEqual(send.mock.callCount(), 0, 'wer selbst klickt, sieht den Grund schon auf der Seite');
    } finally {
      await unblockBackupDir();
      send.mock.restore();
      db.close();
    }
  });

  it('der naechtliche Lauf selbst meldet sich, und zwar ueber den echten Push-Dienst (#2519)', async () => {
    const admin = Number(db.prepare(
      "INSERT INTO users (username, display_name, password_hash, role) VALUES ('nacht-admin', 'Nacht', 'x', 'admin')",
    ).run().lastInsertRowid);
    /** @type {(() => Promise<unknown>) | null} */
    let nightly = null;
    const schedule = mock.method(cron, 'schedule', (/** @type {string} */ _when, /** @type {() => Promise<unknown>} */ run) => {
      nightly = run;
      return { stop() {} };
    });
    const send = mock.method(pushService, 'sendPushToUser', async () => 1);
    const enabled = process.env.BACKUP_ENABLED;
    process.env.BACKUP_ENABLED = 'true';
    // Ein eigener Import: BACKUP_ENABLED wird beim Laden gelesen. Der Pfad als Wert, damit tsc ihn nicht aufloest.
    const fresh = await import(`../server/services/backup-scheduler.js?${'nightly-2519'}`);
    await blockBackupDir();
    try {
      fresh.startScheduler();
      assert.ok(nightly, 'die Vorbedingung: der Lauf ist eingeplant');
      await /** @type {() => Promise<unknown>} */ (nightly)();
      assert.deepEqual(send.mock.calls.map((c) => /** @type {any[]} */ (c.arguments)[1]), [admin],
        'der eingeplante Lauf muss die Admins benachrichtigen');
    } finally {
      fresh.stopScheduler();
      await unblockBackupDir();
      process.env.BACKUP_ENABLED = enabled;
      schedule.mock.restore();
      send.mock.restore();
      db.prepare('DELETE FROM users WHERE id = ?').run(admin);
    }
  });

  /** WebDAV set up on a port nobody listens on: the local copy works, the upload is refused. */
  function brokenWebdav(/** @type {DatabaseSync} */ target, enabled = '1') {
    const set = target.prepare('INSERT INTO sync_config (key, value) VALUES (?, ?)');
    for (const [key, value] of [['enabled', enabled], ['url', 'http://127.0.0.1:2/dav'], ['username', 'nas'], ['password', 'geheim']]) set.run(`webdav_backup_${key}`, value);
  }

  it('a failed WebDAV upload tells every admin once, in its own words (#2519)', async () => {
    const db = dbWithUsers([
      { id: 1, username: 'admin-a', role: 'admin' },
      { id: 2, username: 'admin-b', role: 'admin' },
      { id: 3, username: 'mitglied', role: 'member' },
    ]);
    brokenWebdav(db);
    const push = recordingPush();
    const run = await backupScheduler.triggerBackup(db, { pushService: push, notify: true });
    assert.strictEqual(run.success, true, 'the local backup itself worked');
    assert.deepEqual(push.sent.map((x) => x.userId).sort(), [1, 2]);
    const { payload } = push.sent[0];
    assert.strictEqual(payload.tag, 'backup-upload-failure', 'it does not replace the message about a missing backup');
    assert.strictEqual(payload.url, '/settings/admin/backup');
    assert.match(payload.title, /WebDAV/);
    const text = `${payload.title} ${payload.body}`;
    assert.doesNotMatch(text, /127\.0\.0\.1|ECONNREFUSED|geheim|nas|\{\{/, text);
    const kept = /** @type {{ webdav?: { error?: string } } | null} */ (backupScheduler.getStatus(db).lastBackup);
    assert.strictEqual(kept?.webdav?.error, 'ECONNREFUSED', 'the page it points to names the reason');
    db.close();
  });

  it('no message about the upload by hand, without WebDAV, or when the backup itself failed (#2519)', async () => {
    const admins = () => dbWithUsers([{ id: 1, username: 'admin-a', role: 'admin' }]);
    const byHand = admins();
    brokenWebdav(byHand);
    const push = recordingPush();
    await backupScheduler.triggerBackup(byHand, { pushService: push });
    assert.equal(push.sent.length, 0);

    const off = admins();
    brokenWebdav(off, '0');
    await backupScheduler.triggerBackup(off, { pushService: push, notify: true });
    assert.equal(push.sent.length, 0);

    await blockBackupDir();
    try {
      await backupScheduler.triggerBackup(byHand, { pushService: push, notify: true });
    } finally {
      await unblockBackupDir();
    }
    assert.deepEqual(push.sent.map((x) => x.payload.tag), ['backup-failure']);
    byHand.close();
    off.close();
  });

  it('ein erfolgreicher Lauf danach raeumt lastError weg und meldet nichts (#2519)', async () => {
    const db = dbWithUsers([{ id: 1, username: 'admin-a', role: 'admin' }]);
    const push = recordingPush();

    // Erst scheitern lassen (notify: true = Cron-Weg), damit lastError steht.
    await blockBackupDir();
    try {
      await backupScheduler.triggerBackup(db, { pushService: push, notify: true });
    } finally {
      await unblockBackupDir();
    }
    assert.ok(backupScheduler.getStatus(db).lastError, 'die Vorbedingung: lastError steht');
    const afterFailure = push.sent.length;

    // Erfolgreicher Lauf ohne notify - kein Unterschied fuer die Pruefung
    const ok = await backupScheduler.triggerBackup(db, { pushService: push });
    assert.strictEqual(ok.success, true, 'der zweite Lauf muss gelingen');
    assert.strictEqual(backupScheduler.getStatus(db).lastError, null,
      'ein gelungener Lauf raeumt lastError weg - sonst stuende die Warnung fuer immer');
    assert.strictEqual(push.sent.length, afterFailure,
      'und er meldet nichts: eine Meldung gibt es nur fuer das Scheitern');
    db.close();
  });
});

describe('Backup status survives a restart', () => {
  // ── Phase 1b section F (E12): the status outlives the process ──────────────
  //
  // A restart is a fresh instance of the module on the same database: the query
  // string gives the import its own module record, with empty memory.
  let restarts = 0;
  const afterRestart = async () => import(`../server/services/backup-scheduler.js?restart=${++restarts}`);
  /** @type {any} the module; its status fields are nullable, the suite asserts on them directly */
  let backupScheduler;
  before(async () => { backupScheduler = await import('../server/services/backup-scheduler.js'); });

  /**
   * Make the next backup fail before anything is written.
   * @param {Error} error
   */
  async function failingBackup(error) {
    const realMkdir = fs.mkdir;
    fs.mkdir = async () => { throw error; };
    const realError = console.error;
    console.error = () => {};
    try {
      return await backupScheduler.triggerBackup(db);
    } finally {
      fs.mkdir = realMkdir;
      console.error = realError;
    }
  }

  it('the status of a successful run is there after a restart', async () => {
    const result = await backupScheduler.triggerBackup(db);
    assert.strictEqual(result.success, true);
    const earlier = backupScheduler.getStatus(db);
    assert.strictEqual(earlier.lastSuccess, earlier.lastBackup.timestamp);

    const status = (await afterRestart()).getStatus(db);
    assert.ok(status.lastBackup, 'after a restart the last backup is not "never"');
    assert.strictEqual(status.lastBackup.timestamp, earlier.lastBackup.timestamp);
    assert.strictEqual(status.lastBackup.success, true);
    assert.strictEqual(status.lastSuccess, earlier.lastSuccess);
    assert.strictEqual(status.lastError, null);
  });

  it('the status of a failed run is there after a restart, with the last success before it', async () => {
    const lastSuccess = backupScheduler.getStatus(db).lastSuccess;
    const result = await failingBackup(Object.assign(
      new Error("ENOSPC: no space left on device, mkdir '/srv/secret/backups'"), { code: 'ENOSPC' }));
    assert.strictEqual(result.success, false);
    assert.strictEqual(result.reason, 'disk_full');
    const earlier = backupScheduler.getStatus(db);

    const status = (await afterRestart()).getStatus(db);
    assert.strictEqual(status.lastBackup.success, false);
    assert.strictEqual(status.lastBackup.timestamp, earlier.lastBackup.timestamp);
    assert.deepStrictEqual(status.lastError, earlier.lastError);
    assert.strictEqual(status.lastError.reason, 'disk_full');
    assert.strictEqual(status.lastSuccess, lastSuccess, 'a failure does not move the last success');
    assert.ok(Date.parse(status.lastSuccess) <= Date.parse(status.lastError.timestamp));
  });

  it('a failure the scheduler cannot name is "unknown", and its text reaches neither the API nor the database', async () => {
    const result = await failingBackup(new Error("something broke at /srv/secret/backups on host nas.internal"));
    const status = backupScheduler.getStatus(db);
    assert.strictEqual(result.reason, 'unknown');
    assert.strictEqual(status.lastError.reason, 'unknown');
    for (const text of [result.error, status.lastError.message]) {
      assert.doesNotMatch(text, /secret|nas\.internal|something broke/);
    }
    const { get } = await import('../server/db.js');
    const stored = get().prepare("SELECT key, value FROM sync_config WHERE key LIKE 'backup\\_last\\_%' ESCAPE '\\' ORDER BY key").all();
    assert.deepStrictEqual(stored.map((/** @type {any} */ row) => row.key), ['backup_last_attempt', 'backup_last_reason', 'backup_last_success']);
    assert.doesNotMatch(JSON.stringify(stored), /secret|nas\.internal|something broke/);
    assert.strictEqual(stored.find((/** @type {any} */ row) => row.key === 'backup_last_reason').value, 'unknown');
  });

  it('the reason is a closed set: every reason has its sentence, and a stored value outside it reads as "unknown"', async () => {
    const reasons = {
      backup_dir_not_writable: Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' }),
      disk_full: Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' }),
      unknown: new Error('?'),
    };
    const sentences = new Set();
    for (const [reason, error] of Object.entries(reasons)) {
      const result = await failingBackup(error);
      assert.strictEqual(result.reason, reason);
      assert.ok(result.error.length > 20, `${reason} has a sentence`);
      sentences.add(result.error);
    }
    assert.strictEqual(sentences.size, 3, 'one sentence per reason');

    const { get } = await import('../server/db.js');
    get().prepare("UPDATE sync_config SET value = 'made_up_reason' WHERE key = 'backup_last_reason'").run();
    const status = (await afterRestart()).getStatus(db);
    assert.strictEqual(status.lastError.reason, 'unknown');
  });

  it('a fresh process whose first run fails keeps the last success from the database', async () => {
    assert.strictEqual((await backupScheduler.triggerBackup(db)).success, true);
    const lastSuccess = backupScheduler.getStatus(db).lastSuccess;
    // No status call before the run: the failure itself has to look the success up.
    const fresh = await afterRestart();
    const realMkdir = fs.mkdir;
    fs.mkdir = async () => { throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' }); };
    try {
      const { result } = await withErrorLog(() => fresh.triggerBackup(db));
      assert.strictEqual(result.success, false);
    } finally {
      fs.mkdir = realMkdir;
    }
    assert.strictEqual(fresh.getStatus(db).lastSuccess, lastSuccess);
    assert.strictEqual((await afterRestart()).getStatus(db).lastSuccess, lastSuccess, 'and it is still stored');
  });

  it('a backup directory that exists but refuses writes is "backup_dir_not_writable", not "unknown"', async (t) => {
    // The commonest container case: BACKUP_DIR is a mounted folder of another
    // user. mkdir succeeds on a directory that exists; the driver then fails
    // with SQLITE_CANTOPEN, which says nothing about why.
    if ((typeof process.getuid === 'function' && process.getuid() === 0) || process.platform === 'win32') {
      t.skip('needs directory permissions that hold for this user');
      return;
    }
    await fs.mkdir(TEST_BACKUP_DIR, { recursive: true });
    const before = (await fs.readdir(TEST_BACKUP_DIR)).sort();
    await fs.chmod(TEST_BACKUP_DIR, 0o500);
    try {
      const { result, log } = await withErrorLog(() => backupScheduler.triggerBackup(db));
      assert.strictEqual(result.success, false);
      assert.strictEqual(result.reason, 'backup_dir_not_writable');
      assert.match(log, /BACKUP_DIR/, 'the log points at the setting');
      assert.ok(log.includes(`"${path.resolve(TEST_BACKUP_DIR)}"`), 'the log names the absolute path');
    } finally {
      await fs.chmod(TEST_BACKUP_DIR, 0o700);
    }
    assert.deepStrictEqual((await fs.readdir(TEST_BACKUP_DIR)).sort(), before, 'nothing left behind');
  });

  it('the status names the next scheduled run while the schedule is on, and null without one', async () => {
    assert.strictEqual(backupScheduler.getStatus(db).nextRun, null, 'the suite runs with BACKUP_ENABLED=false');
    const env = { BACKUP_ENABLED: process.env.BACKUP_ENABLED, BACKUP_SCHEDULE: process.env.BACKUP_SCHEDULE };
    process.env.BACKUP_ENABLED = 'true';
    process.env.BACKUP_SCHEDULE = '0 3 * * *';
    // The schedule is read when the module loads: a fresh instance sees it.
    const fresh = await afterRestart();
    try {
      fresh.startScheduler();
      const { nextRun } = fresh.getStatus(db);
      assert.match(nextRun, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
      const ahead = Date.parse(nextRun) - Date.now();
      assert.ok(ahead > 0 && ahead <= 24 * 60 * 60 * 1000, `a daily schedule fires within a day, got ${nextRun}`);
    } finally {
      fresh.stopScheduler();
      for (const [name, value] of Object.entries(env)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
    assert.strictEqual(fresh.getStatus(db).nextRun, null, 'stopped: no next run');
  });

  it('a success after a failure clears the reason, also after a restart', async () => {
    assert.strictEqual((await backupScheduler.triggerBackup(db)).success, true);
    assert.strictEqual(backupScheduler.getStatus(db).lastError, null);
    const status = (await afterRestart()).getStatus(db);
    assert.strictEqual(status.lastError, null);
    assert.strictEqual(status.lastBackup.success, true);
  });
});

// The zone has its own block: the main one is at the length limit for one function.
describe('Backup Scheduler: zone of the schedule', () => {
  it('names the zone the schedule runs in: TZ, otherwise UTC', async () => {
    const scheduler = await import('../server/services/backup-scheduler.js');
    // The card turns the next run into household time and needs to know
    // whose wall clock "0 2 * * *" is. Same source as the cron itself.
    const saved = process.env.TZ;
    try {
      process.env.TZ = 'Europe/Berlin';
      assert.strictEqual(scheduler.getStatus(db).timezone, 'Europe/Berlin');
      delete process.env.TZ;
      assert.strictEqual(scheduler.getStatus(db).timezone, 'UTC');
    } finally {
      if (saved === undefined) delete process.env.TZ;
      else process.env.TZ = saved;
    }
  });
});

describe('notifyAdmins(): the helper behind both messages (#2519)', () => {
  it('puts further translated words into the text and counts the devices it reached', async () => {
    const { notifyAdmins } = await import('../server/services/admin-notices.js');
    const db = new DatabaseSync(':memory:');
    db.exec(`
      CREATE TABLE users (id INTEGER PRIMARY KEY, role TEXT NOT NULL, deactivated_at TEXT);
      CREATE TABLE housekeeping_workers (user_id INTEGER);
      CREATE TABLE split_expense_guest_users (user_id INTEGER);
      CREATE TABLE display_accounts (user_id INTEGER);
      CREATE TABLE sync_config (key TEXT PRIMARY KEY, value TEXT);
      INSERT INTO users (id, role) VALUES (1, 'admin'), (2, 'member');
    `);
    /** @type {{ id: number, body: string }[]} */
    const sent = [];
    const reached = await notifyAdmins(db, {
      titleKey: 'settings.title', bodyKey: 'settings.memberDeactivatedToast', pathKeys: ['settings.title'], url: '/settings', tag: 'probe',
      params: (t) => ({ name: t('settings.pageBackupRestore') }),
    }, { pushService: /** @type {any} */ ({ sendPushToUser: async (/** @type {unknown} */ _db, /** @type {number} */ id, /** @type {{ body: string }} */ { body }) => { sent.push({ id, body }); return 2; } }) });
    db.close();
    assert.deepEqual([reached, sent.map(({ id }) => id)], [2, [1]]);
    assert.match(sent[0].body, /Backup/);
    assert.doesNotMatch(sent[0].body, /\{\{/);
  });
});
