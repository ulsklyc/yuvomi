/**
 * Module: WebDAV Backup Target
 * Purpose: Upload automated backups to a WebDAV server (Nextcloud, ownCloud,
 *          Hetzner Storage Box, Infomaniak kDrive, etc.)
 * Dependencies: node:fs/promises, server/utils/http.js, server/utils/ssrf.js
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { text as readText } from 'node:stream/consumers';
import { createLogger } from '../logger.js';
import { sameCredentialOrigin } from '../utils/credential-origin.js';
import { remoteFailure, safeRequest } from '../utils/http.js';
import { homeTargetLookup } from '../utils/ssrf.js';

const log = createLogger('BackupWebDAV');

// ─── Env-Variable fallbacks (Docker/Compose-only installs) ────────────────────
const ENV_KEYS = {
  enabled: 'WEBDAV_BACKUP_ENABLED',
  url: 'WEBDAV_BACKUP_URL',
  user: 'WEBDAV_BACKUP_USERNAME',
  pass: 'WEBDAV_BACKUP_PASSWORD',
  path: 'WEBDAV_BACKUP_PATH',
  keep: 'WEBDAV_BACKUP_KEEP',
};
/** The env names that lock the settings UI (envControlled); the deploy descriptors leave them empty. */
export const UI_LOCKING_ENV_KEYS = Object.freeze(Object.values(ENV_KEYS));
const ENV_ENABLED  = process.env[ENV_KEYS.enabled];
const ENV_URL      = process.env[ENV_KEYS.url];
const ENV_USER     = process.env[ENV_KEYS.user];
const ENV_PASS     = process.env[ENV_KEYS.pass];
const ENV_PATH     = process.env[ENV_KEYS.path];
const ENV_KEEP     = process.env[ENV_KEYS.keep];

// Default true: a NAS on the home network is the usual target, and a guard that
// arrives with an update must not stop the backups of an existing installation.
const ENV_ALLOW_PRIVATE_NETWORK = 'WEBDAV_BACKUP_ALLOW_PRIVATE_NETWORK';

// Without any traffic for this long the server is gone. The upload gets longer:
// after the last byte some servers check and move the file before they answer.
const IDLE_TIMEOUT_MS = 30_000;
const UPLOAD_IDLE_TIMEOUT_MS = 300_000;

// New backups use the `yuvomi-` prefix; pre-rebrand files use `oikos-`.
// Both are still recognised for listing/rotation so legacy backups are not
// orphaned (never rotated, invisible to the UI) after the rename.
const BACKUP_FILE_PREFIX = 'yuvomi-backup-';
const LEGACY_FILE_PREFIX = 'oikos-backup-';
const BACKUP_FILE_SUFFIX = '.db';

/** Whether a basename is a backup file (new or legacy naming). */
function isBackupFile(name) {
  return (name.startsWith(BACKUP_FILE_PREFIX) || name.startsWith(LEGACY_FILE_PREFIX))
    && name.endsWith(BACKUP_FILE_SUFFIX);
}

// backupFileName() in backup-scheduler.js baut den Namen aus
// `new Date().toISOString().replace(/[:.]/g, '-')`, also
// `yuvomi-backup-2026-08-25T05-31-04-624Z.db`. Der Stempel im Namen ist die
// verlaesslichste Altersquelle, die es gibt: er kommt von uns, ueberlebt jedes
// Kopieren und haengt an keiner Server-Eigenheit. `getlastmodified` ist nur der
// Rueckfall fuer Dateien, deren Namen wir nicht gebaut haben.
const BACKUP_NAME_STAMP_RE =
  /^(?:yuvomi|oikos)-backup-(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z\.db$/;

/** Zeitpunkt (ms) aus dem Dateinamen, oder null wenn der Name keinen traegt. */
function timestampFromName(name) {
  const m = BACKUP_NAME_STAMP_RE.exec(name);
  if (!m) return null;
  const ms = Date.parse(`${m[1]}T${m[2]}:${m[3]}:${m[4]}.${m[5]}Z`);
  return Number.isNaN(ms) ? null : ms;
}

// ─── DB-Helpers ───────────────────────────────────────────────────────────────

/** @param {import('../authorize/index.ts').Database} db */
function cfgGet(db, key) {
  try {
    const row = db.prepare('SELECT value FROM sync_config WHERE key = ?').get(key);
    return row ? row.value : null;
  } catch {
    return null;
  }
}

/** @param {import('../authorize/index.ts').Database} db */
function cfgSet(db, key, value) {
  db.prepare(`
    INSERT INTO sync_config (key, value)
    VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value,
                                   updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
  `).run(key, value);
}

/** @param {import('../authorize/index.ts').Database} db */
function cfgDelete(db, key) {
  db.prepare('DELETE FROM sync_config WHERE key = ?').run(key);
}

// ─── Configuration helpers ────────────────────────────────────────────────────

/**
 * Eine env-Variable zaehlt nur als gesetzt, wenn sie auch einen Wert traegt.
 *
 * Deploy-Descriptoren, die jede Variable von Hand aufzaehlen (Portainer,
 * Unraid), reichen optionale Felder als leeren String durch. Ein leerer String
 * ist definiert und nicht nullish, gewann also gegen alles in der Datenbank:
 * ein Haushalt konnte WebDAV-Backups in den Einstellungen einrichten, die UI
 * nahm es an, und wirksam wurde nichts davon. Dasselbe Kriterium nutzt
 * isEnvControlled() in services/email.js.
 */
function envValue(raw) {
  // Getrimmt wird nur GEPRUEFT, zurueck kommt der Originalwert. Ein Passwort
  // darf mit einem Leerzeichen anfangen oder enden - wer es trimmt, macht aus
  // einer gueltigen Zugangsdatei eine ungueltige, und das faellt erst beim
  // naechsten Backup auf.
  return raw !== undefined && String(raw).trim() !== '' ? String(raw) : undefined;
}

/**
 * Die Maske, mit der `getStatus()` ein gespeichertes Passwort ausliefert. Sie
 * ist nie ein Passwort: ein Client, der das Formular unveraendert zurueckschickt,
 * sendet genau diesen Wert, und er darf das gespeicherte weder ueberschreiben
 * noch als neues Passwort fuer einen neuen Server gelten (`passwordRequired`).
 */
export const PASSWORD_MASK = '****';

/**
 * Read effective configuration (env vars take precedence over DB values).
 * @param {import('../authorize/index.ts').Database} db
 * @returns {{ enabled: boolean, url: string|null, username: string|null,
 *             password: string|null, remotePath: string, keep: number }}
 */
export function getConfig(db) {
  const envEnabled = envValue(ENV_ENABLED);
  const enabled = envEnabled !== undefined
    ? envEnabled === 'true' || envEnabled === '1'
    : cfgGet(db, 'webdav_backup_enabled') === '1';

  const url      = envValue(ENV_URL)  ?? cfgGet(db, 'webdav_backup_url')      ?? null;
  const username = envValue(ENV_USER) ?? cfgGet(db, 'webdav_backup_username')  ?? null;
  const password = envValue(ENV_PASS) ?? cfgGet(db, 'webdav_backup_password')  ?? null;

  const rawPath  = envValue(ENV_PATH) ?? cfgGet(db, 'webdav_backup_path') ?? '/yuvomi/backups/';
  const remotePath = rawPath.endsWith('/') ? rawPath : `${rawPath}/`;

  const keepRaw  = envValue(ENV_KEEP) ?? cfgGet(db, 'webdav_backup_keep') ?? '7';
  const keep     = Math.max(1, parseInt(keepRaw, 10) || 7);

  return { enabled, url, username, password, remotePath, keep };
}

/**
 * Ob eine Anfrage fuer Verbindungstest oder Speichern das Passwort neu braucht.
 *
 * DAS GESPEICHERTE PASSWORT GEHOERT ZU EINEM SERVER UND EINEM BENUTZER, wie bei
 * CalDAV und CardDAV (server/utils/credential-origin.js). Eine neue Adresse mit
 * anderem Schema, Host oder Port, oder ein anderer Benutzername, ohne neues
 * Passwort: sonst schickte der Verbindungstest das gespeicherte Passwort per
 * Basic Auth an die neue Adresse, und ein gespeicherter Wechsel taete es beim
 * naechsten Backup. Ein anderer Pfad auf demselben Server braucht nichts.
 * Die Maske aus `getStatus()` (`PASSWORD_MASK`) zaehlt nicht als Passwort.
 *
 * @param {import('../authorize/index.ts').Database} db
 * @param {{ url?: string|null, username?: string|null, password?: string|null }} next
 * @returns {boolean}
 */
export function passwordRequired(db, { url, username, password } = {}) {
  if (typeof password === 'string' && password !== '' && password !== PASSWORD_MASK) return false;
  const cfg = getConfig(db);
  if (!cfg.password) return false;
  const nextUrl = typeof url === 'string' ? url.trim() : '';
  const nextUser = typeof username === 'string' ? username.trim() : '';
  return Boolean((nextUrl && !sameCredentialOrigin(nextUrl, cfg.url ?? ''))
    || (nextUser && nextUser !== cfg.username));
}

/**
 * Whether saveConfig() with this data would change what getStatus() shows. A
 * form sent back as it was read is no change; a password is one unless it is
 * empty or the mask - a comparison would tell a guess apart.
 * @param {import('../authorize/index.ts').Database} db
 * @param {Record<string, unknown>} data
 * @returns {boolean}
 */
export function configChanges(db, data) {
  const cfg = getConfig(db);
  const text = (/** @type {unknown} */ value) => String(value ?? '').trim();
  const folder = text(data.remotePath) || '/yuvomi/backups/';
  return (data.enabled !== undefined && Boolean(data.enabled) !== cfg.enabled)
    || (data.url !== undefined && text(data.url) !== text(cfg.url))
    || (data.username !== undefined && text(data.username) !== text(cfg.username))
    || (data.password !== undefined && data.password !== '' && data.password !== PASSWORD_MASK
      && !(data.password === null && !cfg.password))
    || (data.remotePath !== undefined && (folder.endsWith('/') ? folder : `${folder}/`) !== cfg.remotePath)
    || (data.keep !== undefined && Number(data.keep) !== cfg.keep);
}

/**
 * Persist configuration to the DB (env-var fields are ignored/read-only).
 * Admin-only — caller must enforce that.
 * @param {import('../authorize/index.ts').Database} db
 * @param {{ enabled?: boolean, url?: string, username?: string,
 *           password?: string, remotePath?: string, keep?: number }} data
 */
export function saveConfig(db, data) {
  if (!process.env.DB_ENCRYPTION_KEY) {
    log.warn('WARNING: DB_ENCRYPTION_KEY is not set — WebDAV password will be stored unencrypted.');
  }

  if (data.enabled !== undefined) {
    cfgSet(db, 'webdav_backup_enabled', data.enabled ? '1' : '0');
  }
  if (data.url !== undefined) {
    if (data.url) cfgSet(db, 'webdav_backup_url', data.url.trim());
    else cfgDelete(db, 'webdav_backup_url');
  }
  if (data.username !== undefined) {
    if (data.username) cfgSet(db, 'webdav_backup_username', data.username.trim());
    else cfgDelete(db, 'webdav_backup_username');
  }
  // Nur ein echtes neues Passwort ueberschreibt: leer oder die Maske aus
  // getStatus() heisst "unveraendert" (bis dahin wurde die Maske gespeichert).
  if (data.password !== undefined && data.password !== '' && data.password !== PASSWORD_MASK) {
    cfgSet(db, 'webdav_backup_password', data.password);
  }
  if (data.remotePath !== undefined) {
    const p = String(data.remotePath).trim() || '/yuvomi/backups/';
    cfgSet(db, 'webdav_backup_path', p.endsWith('/') ? p : `${p}/`);
  }
  if (data.keep !== undefined) {
    const k = Math.max(1, parseInt(data.keep, 10) || 7);
    cfgSet(db, 'webdav_backup_keep', String(k));
  }
}

/**
 * Returns whether WebDAV backup is currently enabled and fully configured.
 * @param {import('../authorize/index.ts').Database} db
 */
export function isEnabled(db) {
  const cfg = getConfig(db);
  return cfg.enabled && Boolean(cfg.url) && Boolean(cfg.username) && Boolean(cfg.password);
}

// ─── HTTP helpers ─────────────────────────────────────────────────────────────

/** Build a Basic-Auth header value. */
function basicAuth(username, password) {
  return 'Basic ' + Buffer.from(`${username}:${password}`).toString('base64');
}

/** Ensure base URL + remote path are joined without double slashes. */
function joinUrl(base, remotePath) {
  const b = base.replace(/\/$/, '');
  const p = remotePath.startsWith('/') ? remotePath : `/${remotePath}`;
  return `${b}${p}`;
}

/**
 * Whether the request goes to the server the operator set in the environment.
 * @param {string} url
 */
function isEnvTarget(url) {
  const envUrl = envValue(ENV_URL);
  return envUrl !== undefined && sameCredentialOrigin(url, envUrl);
}

/**
 * Generic WebDAV request.
 *
 * The admin enters the address, the server calls it from inside the network:
 * homeTargetLookup() decides which addresses it may connect to. A redirect to
 * another server is not followed - the body of the PUT is the whole database,
 * and safeRequest() would send it along; the caller reports the 3xx instead.
 * The answer is read here, because an unread one keeps the socket open.
 */
async function davFetch(method, url, { username, password, headers = {}, body } = {}) {
  const res = await safeRequest(url, {
    method,
    headers: { Authorization: basicAuth(username, password), ...headers },
    body,
    lookup: homeTargetLookup(ENV_ALLOW_PRIVATE_NETWORK, { fromEnv: isEnvTarget(url) }),
    mayFollow: (from, to) => from.origin === to.origin,
    idleTimeout: method === 'PUT' ? UPLOAD_IDLE_TIMEOUT_MS : IDLE_TIMEOUT_MS,
  });
  const text = await readText(res.body);
  return { ok: res.ok, status: res.status, text };
}

// Das Namespace-Praefix in einer WebDAV-Antwort ist frei waehlbar, und Server
// nutzen das auch: Nextcloud liefert `<d:getlastmodified>`, Apache mod_dav -
// und damit der WebDAV-Server einer Synology - liefert Live-Properties unter
// einem eigenen Praefix als `<lp1:getlastmodified>`. Ein Parser, der auf `D:`
// oder `d:` besteht, liest bei mod_dav KEINEN Zeitstempel; genau daran wurde
// die Rotation blind und loeschte das frisch hochgeladene Backup (#853).
// Darum: Praefix beliebig, auch gar keins.
const NS = '(?:[A-Za-z0-9._-]+:)?';
const RESPONSE_RE = new RegExp(`<${NS}response[^>]*>([\\s\\S]*?)</${NS}response>`, 'gi');
const COLLECTION_RE = new RegExp(`<${NS}collection\\s*/?>`, 'i');
const HREF_RE = new RegExp(`<${NS}href[^>]*>\\s*([\\s\\S]*?)\\s*</${NS}href>`, 'i');
const LASTMOD_RE = new RegExp(`<${NS}getlastmodified[^>]*>\\s*([\\s\\S]*?)\\s*</${NS}getlastmodified>`, 'i');

/**
 * Ein href darf laut RFC 4918 relativ ODER absolut sein. joinUrl() haengt aber
 * an die Basis-URL an - eine absolute Antwort ergaebe `https://host/https://…`.
 * Also hier einmal auf den Pfad normalisieren, damit der Rest des Moduls es mit
 * nur einer Form zu tun hat.
 */
function hrefToPath(href) {
  if (/^https?:\/\//i.test(href)) {
    try { return new URL(href).pathname; } catch { /* fällt unten durch */ }
  }
  return href;
}

/**
 * Die URL einer Datei aus der PROPFIND-Antwort. Ihr Pfad ist der Pfad auf dem
 * Server, nicht relativ zur Basis-URL: Nextcloud antwortet mit
 * `/remote.php/dav/files/<user>/YuvomiBackup/x.db`, und joinUrl() an eine Basis
 * `https://host/remote.php/dav/files/<user>/` ergaebe den Pfad doppelt - ein
 * DELETE, das mit 404 ins Leere ging. Aufgeloest wird darum wie im RFC gegen
 * die URL der Anfrage, die das href geliefert hat.
 * @param {any} cfg  Konfiguration wie aus getConfig()
 * @param {string} remotePath  Pfad aus dem href, dekodiert
 */
function remoteFileUrl(cfg, remotePath) {
  const encoded = remotePath.split('/').map(encodeURIComponent).join('/');
  // getConfig() schliesst remotePath immer mit `/` ab: die Basis ist der Ordner.
  return new URL(encoded, joinUrl(cfg.url, cfg.remotePath)).href;
}

/**
 * Sortierschluessel: der Zeitpunkt aus dem Dateinamen, sonst `getlastmodified`,
 * sonst null. Bewusst KEIN Ersatzwert "jetzt" - ein erfundenes Datum ist
 * schlimmer als ein fehlendes, weil es die Sortierung still in eine Gleichheit
 * kippt statt sie erkennbar scheitern zu lassen.
 */
function backupAge(entry) {
  const fromName = timestampFromName(entry.filename);
  if (fromName !== null) return fromName;
  if (!entry.lastmod) return null;
  const parsed = Date.parse(entry.lastmod);
  return Number.isNaN(parsed) ? null : parsed;
}

/** Neueste zuerst; undatierte ans Ende, Gleichstand ueber den Namen. */
function byNewestFirst(a, b) {
  const ka = backupAge(a);
  const kb = backupAge(b);
  if (ka !== null && kb !== null && ka !== kb) return kb - ka;
  // Eine Datei ohne erkennbares Alter darf keine datierte verdraengen: unser
  // Scheduler baut den Stempel immer in den Namen, undatiert ist also fremd.
  if ((ka === null) !== (kb === null)) return ka === null ? 1 : -1;
  // Letzter Anker, damit die Reihenfolge nie von der Server-Reihenfolge abhaengt.
  return b.filename.localeCompare(a.filename);
}

/**
 * Parse a WebDAV PROPFIND Multi-Status XML response.
 * Returns only plain files whose basename matches the backup pattern.
 */
function parsePropfindXml(xml) {
  const results = [];
  RESPONSE_RE.lastIndex = 0;
  let m;
  while ((m = RESPONSE_RE.exec(xml)) !== null) {
    const block = m[1];
    if (COLLECTION_RE.test(block)) continue; // skip directories

    const hrefMatch    = block.match(HREF_RE);
    const lastmodMatch = block.match(LASTMOD_RE);
    if (!hrefMatch) continue;

    // Erst auf den Pfad, dann dekodieren: URL.pathname kodiert ein schon
    // dekodiertes Leerzeichen wieder, und remoteFileUrl() kodierte es dann ein
    // zweites Mal (`Yuvomi%2520Backup`).
    const href     = decodeURIComponent(hrefToPath(hrefMatch[1].trim()));
    const basename = href.split('/').filter(Boolean).pop() ?? '';
    const lastmod  = lastmodMatch ? lastmodMatch[1].trim() : null;

    if (isBackupFile(basename)) {
      results.push({ filename: basename, lastmod, remotePath: href });
    }
  }
  return results.sort(byNewestFirst);
}

/**
 * A refusal of the WebDAV server as an error that carries its HTTP status: the
 * route answers with that class (remoteFailure, Phase 0 section H) and never
 * with this text, which names the server's URL and its status line.
 */
function refusedBy(message, status) {
  return Object.assign(new Error(message), { status });
}

/**
 * PROPFIND Depth:1 — returns parsed file entries, or null if directory not found (404).
 */
async function propfind(cfg) {
  const url = joinUrl(cfg.url, cfg.remotePath);
  const res = await davFetch('PROPFIND', url, {
    username: cfg.username,
    password: cfg.password,
    headers:  { Depth: '1', 'Content-Type': 'application/xml; charset=utf-8' },
    body:     `<?xml version="1.0"?><D:propfind xmlns:D="DAV:"><D:prop><D:resourcetype/><D:getlastmodified/></D:prop></D:propfind>`,
  });
  if (res.status === 404) return null;
  if (res.status !== 207) throw refusedBy(`PROPFIND ${url} failed: ${res.status}`, res.status);
  return parsePropfindXml(res.text);
}

/**
 * Create remote directory via MKCOL (405 = already exists → OK).
 */
async function mkcol(cfg) {
  const url = joinUrl(cfg.url, cfg.remotePath);
  const res = await davFetch('MKCOL', url, { username: cfg.username, password: cfg.password });
  if (!res.ok && res.status !== 405) {
    throw refusedBy(`MKCOL ${url} failed: ${res.status}`, res.status);
  }
}

// ─── Remote-file helpers ──────────────────────────────────────────────────────

async function ensureRemoteDir(cfg) {
  const entries = await propfind(cfg);
  if (entries === null) {
    await mkcol(cfg);
    log.info(`Created remote directory: ${cfg.remotePath}`);
  }
}

async function listRemoteBackups(cfg) {
  return (await propfind(cfg)) ?? [];
}

// ─── Public API ───────────────────────────────────────────────────────────────

/**
 * Upload a local backup file to the WebDAV server.
 * Updates `webdav_backup_last_upload` / `webdav_backup_last_error` in sync_config.
 * @param {import('../authorize/index.ts').Database} db
 * @param {string} localFilePath  Absolute path to the local .db backup
 */
export async function uploadBackup(db, localFilePath) {
  const cfg = getConfig(db);
  if (!cfg.enabled) {
    log.info('WebDAV backup is disabled — skipping upload.');
    return;
  }
  if (!cfg.url || !cfg.username || !cfg.password) {
    log.warn('WebDAV backup is enabled but not fully configured — skipping upload.');
    return;
  }

  const fileName   = path.basename(localFilePath);
  const remoteFile = `${cfg.remotePath}${fileName}`;
  log.info(`Uploading ${fileName} → ${cfg.url}${remoteFile}`);

  try {
    await ensureRemoteDir(cfg);

    const buffer = await fs.readFile(localFilePath);
    const putUrl = joinUrl(cfg.url, remoteFile);
    const putRes = await davFetch('PUT', putUrl, {
      username: cfg.username,
      password: cfg.password,
      headers:  { 'Content-Type': 'application/octet-stream' },
      body:     buffer,
    });
    if (!putRes.ok) throw refusedBy(`PUT ${putUrl} failed: ${putRes.status}`, putRes.status);

    log.info(`WebDAV upload successful: ${fileName}`);
    cfgSet(db, 'webdav_backup_last_upload', new Date().toISOString());
    cfgDelete(db, 'webdav_backup_last_error');

    await rotateRemoteBackups(db, cfg, { protect: fileName });
  } catch (err) {
    log.error('WebDAV upload failed:', err);
    // Shown on the backup page: the class of the failure (`HTTP 507`,
    // `ECONNREFUSED`), never the text of the server or the network with its URL
    // (Phase 0 section H). The text is in the log above.
    cfgSet(db, 'webdav_backup_last_error', remoteFailure(err)?.detail ?? 'WebDAV upload failed.');
    throw err;
  }
}

/**
 * Delete oldest remote backups, keeping only the last cfg.keep files.
 * @param {import('../authorize/index.ts').Database} db
 * @param {object} [existingCfg]  Pass already-loaded config to avoid a second read
 * @param {{ protect?: string }} [opts]  Dateiname, der nie rotiert werden darf
 */
export async function rotateRemoteBackups(db, existingCfg, opts = {}) {
  const cfg = existingCfg ?? getConfig(db);
  const { protect } = opts;
  try {
    const files = await listRemoteBackups(cfg);
    if (files.length <= cfg.keep) return;

    // Zweiter Boden unter der Sortierung: was gerade hochgeladen wurde, ist per
    // Definition das juengste Backup und darf denselben Lauf nicht mehr
    // verlassen. Sortiert die Rotation je wieder falsch - weil ein Server ein
    // Feld anders schreibt, als wir es erwarten -, kostet das dann einen
    // ueberzaehligen alten Stand und nicht den einzigen frischen (#853).
    const candidates = files.slice(cfg.keep).filter((f) => f.filename !== protect);

    for (const f of candidates) {
      try {
        const delUrl = remoteFileUrl(cfg, f.remotePath);
        const res    = await davFetch('DELETE', delUrl, { username: cfg.username, password: cfg.password });
        if (res.ok) {
          log.info(`Rotated remote backup: ${f.filename}`);
        } else if (res.status === 404) {
          log.warn(`Remote backup already gone: ${f.filename}`);
        } else {
          log.error(`Failed to delete remote backup ${f.filename}: ${res.status}`);
        }
      } catch (err) {
        log.error(`Failed to delete remote backup ${f.filename}: ${err.message}`);
      }
    }
  } catch (err) {
    log.error('Remote backup rotation failed:', err);
  }
}

/**
 * Test the WebDAV connection (PROPFIND on server root).
 * @param {import('../authorize/index.ts').Database} db
 * @param {object} [overrides]  Optional field overrides for the test
 * @returns {Promise<{ ok: true, files: number }>}
 */
export async function testConnection(db, overrides = {}) {
  const cfg = { ...getConfig(db), ...overrides };

  if (!cfg.url || !cfg.username || !cfg.password) {
    throw Object.assign(new Error('URL, username and password are required.'), { code: 'webdav_config_incomplete' });
  }

  // Quick auth test — PROPFIND Depth:0 on server root
  const rootUrl = joinUrl(cfg.url, '/');
  const rootRes = await davFetch('PROPFIND', rootUrl, {
    username: cfg.username,
    password: cfg.password,
    headers:  { Depth: '0', 'Content-Type': 'application/xml; charset=utf-8' },
    body:     `<?xml version="1.0"?><D:propfind xmlns:D="DAV:"><D:prop><D:resourcetype/></D:prop></D:propfind>`,
  });

  if (rootRes.status === 401) throw refusedBy('Authentication failed (401). Check username and password.', 401);
  if (!rootRes.ok && rootRes.status !== 207) {
    throw refusedBy(`WebDAV server not reachable: ${rootRes.status}`, rootRes.status);
  }

  let fileCount = 0;
  try { fileCount = (await listRemoteBackups(cfg)).length; } catch { /* dir may not exist yet */ }

  return { ok: true, files: fileCount };
}

/**
 * List remote backup files (for the UI).
 * @param {import('../authorize/index.ts').Database} db
 */
export async function getRemoteFiles(db) {
  return listRemoteBackups(getConfig(db));
}

/**
 * Trigger an immediate upload of the most recent local backup file.
 * @param {import('../authorize/index.ts').Database} db
 * @param {string} backupDir  Local directory to look for the latest backup
 */
export async function triggerUpload(db, backupDir) {
  const entries = await fs.readdir(backupDir);
  const dbFiles = entries.filter(isBackupFile);
  if (dbFiles.length === 0) throw new Error('No local backup files found to upload.');

  const withStats = await Promise.all(
    dbFiles.map(async (f) => {
      const fp    = path.join(backupDir, f);
      const stats = await fs.stat(fp);
      return { file: fp, mtime: stats.mtime };
    })
  );
  withStats.sort((a, b) => b.mtime - a.mtime);

  const latestFile = withStats[0].file;
  await uploadBackup(db, latestFile);
  return path.basename(latestFile);
}

/**
 * Return combined status (config + last upload/error) for the API.
 * Password is always masked.
 * @param {import('../authorize/index.ts').Database} db
 */
export function getStatus(db) {
  const cfg = getConfig(db);
  return {
    enabled:       cfg.enabled,
    configured:    Boolean(cfg.url && cfg.username && cfg.password),
    url:           cfg.url,
    username:      cfg.username,
    password:      cfg.password ? PASSWORD_MASK : null,
    remotePath:    cfg.remotePath,
    keep:          cfg.keep,
    lastUpload:    cfgGet(db, 'webdav_backup_last_upload') ?? null,
    lastError:     cfgGet(db, 'webdav_backup_last_error')  ?? null,
    // Dasselbe Kriterium wie getConfig(): nur eine nach dem Trimmen nicht-leere URL
    // kommt aus der Umgebung. Boolean(ENV_URL) sperrte schon bei reinem Leerraum,
    // obwohl getConfig() genau diesen Wert ignoriert und die DB-URL nimmt.
    envControlled: envValue(ENV_URL) !== undefined, // true → URL comes from env, UI fields are read-only
  };
}
