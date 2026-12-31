/**
 * Module: Database Backup
 * Purpose: Authenticated admin-only database backup and restore endpoints.
 * Dependencies: express, server/db.js
 */

import { untrackWriteRequest } from '../utils/restore-state.js';
import express from 'express';
import rateLimit from 'express-rate-limit';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import { backupToFile, currentVersion, get as getDb, restoreFromFile } from '../db.js';
import { requireAdmin } from '../auth.js';
import { mayAppoint, refuseAppoint, requireAppoint } from '../middleware/require-admin.js';
import { createLogger } from '../logger.js';
import { secretOrigin, storedSecretPath } from '../utils/auto-secrets.js';
import { createLocalBackup, getStatus as getSchedulerStatus, triggerBackup } from '../services/backup-scheduler.js';
import * as webdavBackup from '../services/backup-webdav.js';
import { isLocalFailure, remoteFailure } from '../utils/http.js';
import { validateRequest } from '../api/validate-request.ts';
import { HttpError } from '../utils/http-error.js';

const router = express.Router();
const log = createLogger('Backup');
const RESTORE_LIMIT = process.env.BACKUP_UPLOAD_LIMIT || '100mb';

/**
 * Schluessel eines Backups aus einer ANDEREN Installation (#1267): nur im
 * Header, nie in der Query - URLs landen in Proxy- und Zugriffslogs. Der Wert
 * ist Base64 der UTF-8-Bytes, damit jeder Schluessel verlustfrei durchkommt,
 * auch einer mit Leerzeichen am Rand oder Zeichen ausserhalb von Latin-1, die
 * ein Header roh nicht tragen kann.
 */
const BACKUP_KEY_HEADER = 'X-Backup-Key';
const BACKUP_KEY_MAX_LENGTH = 4096;

class BackupKeyHeaderError extends Error {
  constructor() {
    super(`${BACKUP_KEY_HEADER} must be the backup key encoded as base64 (UTF-8 bytes).`);
    this.reason = 'backup_key_invalid';
  }
}

/** @returns {Buffer | null} */
function backupKeyFromHeader(req) {
  const raw = req.get(BACKUP_KEY_HEADER);
  if (raw === undefined) return null;
  const value = raw.trim();
  if (!value || value.length > BACKUP_KEY_MAX_LENGTH || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) {
    throw new BackupKeyHeaderError();
  }
  const bytes = Buffer.from(value, 'base64');
  // Buffer.from() ueberspringt stillschweigend, was es nicht lesen kann - nur
  // eine Kodierung, die sich identisch zuruecklesen laesst, ist dieser Schluessel.
  if (bytes.length === 0 || bytes.toString('base64').replace(/=+$/, '') !== value.replace(/=+$/, '')) {
    throw new BackupKeyHeaderError();
  }
  return bytes;
}

function backupFileName() {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  return `yuvomi-backup-${stamp}.db`;
}

/**
 * Was die Admin-Karte ueber den Datenbankschluessel wissen darf, OHNE den Wert:
 * woher er kommt und ob die Datenbank ueberhaupt verschluesselt ist.
 *
 * Einen Wert gibt es nur fuer 'stored' und 'generated' - den hat Yuvomi selbst
 * erzeugt, und der Betreiber kennt ihn sonst nirgends. Ein Wert aus Env oder
 * `_FILE` gehoert dem Betreiber und steht schon in dessen Konfiguration; ihn
 * hier zu zeigen verdoppelte nur die Stellen, an denen er abgreifbar ist.
 * `origin: null` mit Schluessel heisst: der Handschlag lief in diesem Prozess
 * nicht (server/utils/auto-secrets.js) - dann ist die Herkunft unbekannt, und
 * Unbekanntes wird nicht gezeigt.
 */
function databaseKeyStatus() {
  const encrypted = Boolean(process.env.DB_ENCRYPTION_KEY);
  const origin = encrypted ? secretOrigin('DB_ENCRYPTION_KEY') : null;
  return { origin, encrypted };
}

function databaseKeyIsRevealable({ origin, encrypted }) {
  return encrypted && (origin === 'stored' || origin === 'generated')
    && storedSecretPath('DB_ENCRYPTION_KEY') !== null;
}

/**
 * Schranke fuer die Schluesselanzeige. Ein ehrlicher Admin braucht sie einmal,
 * zum Sichern; zehn in zehn Minuten lassen Platz fuer Vertipper beim Kopieren
 * und halten ein Skript mit einer gekaperten Sitzung davon ab, den Wert im
 * Takt abzuholen. Je Konto gezaehlt, wie der Gravatar-Limiter in auth.js:
 * hinter einem Proxy ohne `trust proxy` teilt der Haushalt eine IP. Steht
 * HINTER `requireAdmin`, ein Mitglied verbraucht also nichts.
 */
const databaseKeyLimiter = rateLimit({
  windowMs: 10 * 60_000,
  max: 10,
  keyGenerator: (req) => `user:${req.authUserId}`,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests for the database key. Please wait a few minutes.', code: 429 },
});

/**
 * Schranke fuer den Download. Jeder Abruf baut eine volle Kopie der Datenbank
 * in ein tmp-Verzeichnis - Platte und CPU, so oft man klickt. Ein ehrlicher
 * Admin laedt ein paar Mal am Tag; zehn in der Stunde halten ein Skript mit
 * einer gekaperten Sitzung davon ab, den Server damit zuzuschuetten. Je Konto
 * und HINTER `requireAdmin`, aus denselben Gruenden wie oben (#2524).
 *
 * Bewusst in Kauf genommen: die Einstellungen laden per `<a href download>`,
 * ein 429 endet dort als gescheiterter Download statt als Toast - wie schon
 * ein 500. Ein fetch mit Blob hielte die ganze Datenbank im Browser.
 */
const databaseDownloadLimiter = rateLimit({
  windowMs: 60 * 60_000,
  max: 10,
  keyGenerator: (req) => `user:${req.authUserId}`,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many backup downloads. Please wait before downloading again.', code: 429 },
});

router.get('/status', requireAdmin, validateRequest(), (req, res) => {
  const db = getDb();
  const schedulerStatus = getSchedulerStatus(db);
  res.json({
    data: {
      schema_version: currentVersion(),
      restore_upload_limit: RESTORE_LIMIT,
      scheduler: schedulerStatus,
      // Nur die Herkunft, nie der Wert: der Status wird bei jedem Oeffnen der
      // Seite geladen, der Schluessel nur auf ausdruecklichen Klick.
      database_key: databaseKeyStatus(),
    },
  });
});

/**
 * GET /api/v1/backup/database-key
 * Der Datenbankschluessel, den Yuvomi beim ersten Start selbst erzeugt hat -
 * damit der Admin ihn neben seine Backups legen kann. Ohne ihn oeffnet sich
 * nach dem Verlust des Volumes kein Backup mehr.
 *
 * Keine erneute Anmeldung, aber eine Browser-Anmeldung (`appoint`): der
 * Schluessel gilt weiter, wenn ein Token laengst widerrufen ist. `GET /database`
 * bleibt dagegen fuer Tokens offen (automatische Sicherungen). Ein Geraet kommt
 * nicht durch - `requireAuth` macht einen Admin dort zum Mitglied.
 */
router.get('/database-key', requireAdmin, requireAppoint, databaseKeyLimiter, validateRequest(), (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const status = databaseKeyStatus();
  if (!databaseKeyIsRevealable(status)) {
    return res.json({ data: status });
  }
  // Wer, nicht was: der Wert gehoert nie ins Log.
  log.info(`admin ${req.authUserId} viewed the database key`);
  res.json({
    data: {
      ...status,
      key: process.env.DB_ENCRYPTION_KEY,
      path: storedSecretPath('DB_ENCRYPTION_KEY'),
    },
  });
});

router.get('/database', requireAdmin, databaseDownloadLimiter, validateRequest(), async (req, res) => {
  let tmpPath = null;
  try {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'yuvomi-backup-'));
    tmpPath = path.join(dir, backupFileName());
    await backupToFile(tmpPath);

    res.setHeader('Cache-Control', 'no-store');
    res.download(tmpPath, path.basename(tmpPath), async (err) => {
      try { await fs.rm(dir, { recursive: true, force: true }); } catch { /* best effort */ }
      if (err && !res.headersSent) {
        log.error('Backup download failed:', err);
      }
    });
  } catch (err) {
    if (tmpPath) {
      try { await fs.rm(path.dirname(tmpPath), { recursive: true, force: true }); } catch { /* best effort */ }
    }
    // Das Backup hat die Integritaetspruefung nicht bestanden (#2520): fester
    // Grund statt des Satzes, der Befund steht im Log. Beides antwortet der
    // zentrale Fehlerhandler, jeder andere Fehler ohne Grund (#2810).
    if (err?.reason !== 'backup_verify_failed') throw err;
    throw new HttpError(500, 'Database backup failed.', { reason: 'backup_verify_failed', cause: err });
  }
});

router.post(
  '/restore',
  // Die eigene Anfrage nicht als laufenden Schreibzugriff zaehlen: der
  // Restore wartete sonst auf sich selbst (Review #1431).
  (_req, res, next) => { untrackWriteRequest(res); next(); },
  requireAdmin,
  // Ein Restore ersetzt alle Konten: nur mit Browser-Anmeldung, und die Absage
  // steht vor dem Lesen des Rumpfs.
  requireAppoint,
  express.raw({ type: 'application/octet-stream', limit: RESTORE_LIMIT }),
  // Nach dem Lesen des Rumpfs (#2810): das Dokument beschreibt ihn als
  // application/octet-stream, den Rumpf und `X-Backup-Key` prueft der Handler.
  validateRequest(),
  async (req, res) => {
    let dir = null;
    let backupKey = null;
    try {
      if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
        return res.status(400).json({ error: 'Backup file is required.', code: 400, reason: 'backup_file_empty' });
      }
      backupKey = backupKeyFromHeader(req);

      dir = await fs.mkdtemp(path.join(os.tmpdir(), 'yuvomi-restore-'));
      const uploadPath = path.join(dir, 'restore.db');
      await fs.writeFile(uploadPath, req.body);
      const result = await restoreFromFile(uploadPath, { backupKey });

      res.json({
        ok: true,
        data: {
          schema_version: result.schemaVersion,
        },
      });
    } catch (err) {
      // NUR EIN RESTORE-BEFUND IST EINE ANTWORT (#2692). Ein Fehler mit `reason`
      // (restoreError in server/db/restore.ts) traegt einen eigenen Satz ohne
      // Schluessel und geht als Meldung ins Log. Alles andere - Dateisystem
      // (`mkdtemp`, `writeFile`), SQLite, ein gescheiterter Rueckweg - ist kein
      // Fall der Anfrage: der zentrale Fehlerhandler antwortet 500 mit festem
      // Satz und schreibt den Text samt Stack ins Log. Bis hier ging er als 400
      // mit seinem Text hinaus, samt absolutem Pfad oder SQL.
      if (!err?.reason) throw err;
      log.warn(`Database restore failed: ${err.message}`);
      // Ein zweiter Restore, waehrend der erste laeuft, ist ein Konflikt, keine kaputte Anfrage.
      // 409: ein anderer Restore laeuft. 503: noch laufende Arbeit, der Restore
      // hat nach seiner Frist aufgegeben, ohne etwas zu aendern (#1431).
      const status = err.reason === 'restore_in_progress' ? 409 : err.reason === 'restore_busy' ? 503 : 400;
      res.status(status).json({ error: err.message, code: status, reason: err.reason });
    } finally {
      // Der Schluessel lebt nur fuer diesen Restore.
      backupKey?.fill(0);
      if (dir) {
        try { await fs.rm(dir, { recursive: true, force: true }); } catch { /* best effort */ }
      }
    }
  }
);

router.post('/trigger', requireAdmin, validateRequest(), async (req, res) => {
  const db = getDb();
  const result = await triggerBackup(db);
  res.json({ data: result });
});

// ─── WebDAV backup target ──────────────────────────────────────────────────────

/**
 * Neuer Server oder Benutzer ohne neues Passwort - eine fehlende Eingabe, keine
 * Stoerung. `errorCode` uebersetzt der Client (admin-backup.ts). The WebDAV
 * routes name their own cases in this one field (`password_required`,
 * `url_invalid`, `config_incomplete`, #2622).
 */
function passwordRequiredResponse(res) {
  return res.status(400).json({
    error: 'A new server or username needs the password again.',
    errorCode: 'password_required',
    code: 400,
  });
}

/**
 * GET /api/v1/backup/webdav/config
 * Returns current WebDAV configuration (password masked).
 */
router.get('/webdav/config', requireAdmin, validateRequest(), (req, res) => {
  const db = getDb();
  res.json({ data: webdavBackup.getStatus(db) });
});

/**
 * PUT /api/v1/backup/webdav/config
 * Persists WebDAV configuration.
 * Body: { enabled?, url?, username?, password?, remotePath?, keep? }
 * Types and `keep` from 1 are the schema's (#2810): `enabled` a boolean,
 * `url`, `username`, `password`, `remotePath` text or null, `keep` an integer.
 * The route keeps the address form (`url_invalid`) and the password rule
 * (`password_required`); anything unexpected reaches the central error handler.
 */
router.put('/webdav/config', requireAdmin, validateRequest(), async (req, res) => {
  const db = getDb();
  const { enabled, url, username, password, remotePath, keep } = req.body;

  // Der Zeitplan schickt jede Sicherung an dieses Ziel, auch wenn ein Token
  // laengst widerrufen ist: aendern nur mit Browser-Anmeldung (`appoint`).
  if (webdavBackup.configChanges(db, { enabled, url, username, password, remotePath, keep }) && !mayAppoint(req)) {
    return refuseAppoint(req, res);
  }

  if (url && !/^https?:\/\/.+/.test(url.trim())) {
    return res.status(400).json({ error: 'url must start with http:// or https://.', errorCode: 'url_invalid', code: 400 });
  }

  // Neuer Server oder Benutzer braucht das Passwort neu (passwordRequired).
  if (webdavBackup.passwordRequired(db, { url, username, password })) {
    return passwordRequiredResponse(res);
  }

  webdavBackup.saveConfig(db, { enabled, url, username, password, remotePath, keep });
  res.json({ data: webdavBackup.getStatus(db) });
});

/**
 * The answer of a WebDAV route once its own cases are handled (Phase 0 section
 * H): a refusal of the server as its class (502, `reason` + `detail` such as
 * `HTTP 401` or `ECONNREFUSED`, which the backup page shows the admin). A
 * failure on this server - the database, or a filesystem or crypto error
 * without an HTTP status (isLocalFailure, #2622) - is a fixed 500 with
 * `backup_local_failed`. Any other error counts as the remote side
 * (`remote_failed`, no `detail`). Never the text of the server, of fetch or of
 * the filesystem - it names URLs, status lines and absolute paths.
 */
function sendWebdavFailure(res, err, sentence) {
  const failure = isLocalFailure(err) ? null : remoteFailure(err);
  if (failure) {
    return res.status(502).json({ error: 'The WebDAV server refused the request or could not be reached.', code: 502, ...failure });
  }
  return res.status(500).json({ error: sentence, code: 500, reason: 'backup_local_failed' });
}

/**
 * POST /api/v1/backup/webdav/test
 * Tests the WebDAV connection.
 * Body: { url?, username?, password?, remotePath? }  (optional overrides)
 */
router.post('/webdav/test', requireAdmin, validateRequest(), async (req, res) => {
  const db = getDb();
  try {
    const { url, username, password, remotePath } = req.body ?? {};
    // VOR jeder Anfrage: sonst ginge das gespeicherte Passwort an die neue Adresse.
    if (webdavBackup.passwordRequired(db, { url, username, password })) {
      return passwordRequiredResponse(res);
    }
    const overrides = {};
    if (url)        overrides.url        = url;
    if (username)   overrides.username   = username;
    if (password && password !== webdavBackup.PASSWORD_MASK) overrides.password = password;
    if (remotePath) overrides.remotePath = remotePath;

    const result = await webdavBackup.testConnection(db, overrides);
    res.json({ data: result });
  } catch (err) {
    log.error('WebDAV connection test failed:', err);
    if (err.code === 'webdav_config_incomplete') {
      return res.status(400).json({ error: 'URL, username and password are required.', code: 400, errorCode: 'config_incomplete' });
    }
    sendWebdavFailure(res, err, 'Connection test failed.');
  }
});

/**
 * GET /api/v1/backup/webdav/files
 * Lists backup files stored on the remote WebDAV server.
 */
router.get('/webdav/files', requireAdmin, validateRequest(), async (req, res) => {
  const db = getDb();
  try {
    const files = await webdavBackup.getRemoteFiles(db);
    res.json({ data: files });
  } catch (err) {
    log.error('WebDAV file listing failed:', err);
    sendWebdavFailure(res, err, 'Failed to list remote files.');
  }
});

/**
 * POST /api/v1/backup/webdav/trigger
 * Creates a fresh backup snapshot and uploads it to WebDAV immediately.
 * A fresh, uniquely named file is created on every trigger so manual uploads
 * never overwrite a previous remote backup.
 */
router.post('/webdav/trigger', requireAdmin, validateRequest(), async (req, res) => {
  // Two steps with two kinds of failure: the local snapshot (filesystem, a
  // fixed 500 that the central error handler answers with its reason) and the
  // upload (the server's answer, its class).
  const db = getDb();
  let filePath;
  try {
    filePath = await createLocalBackup();
  } catch (err) {
    throw new HttpError(500, 'The local backup could not be created.', { reason: 'backup_local_failed', cause: err });
  }
  try {
    await webdavBackup.uploadBackup(db, filePath);
    res.json({ data: { file: path.basename(filePath), timestamp: new Date().toISOString() } });
  } catch (err) {
    log.error('WebDAV manual upload failed:', err);
    sendWebdavFailure(res, err, 'WebDAV upload failed.');
  }
});

router.use((err, req, res, next) => {
  if (err?.type === 'entity.too.large') {
    return res.status(413).json({ error: `Backup file is too large. Maximum upload size is ${RESTORE_LIMIT}.`, code: 413, reason: 'backup_file_too_large', params: { limit: String(RESTORE_LIMIT) } });
  }
  next(err);
});

export default router;
