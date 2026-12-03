/**
 * Module: Document storage
 * Purpose: Store and retrieve document binaries from SQLite, WebDAV, or DMS.
 */

import { randomUUID } from 'node:crypto';
import { lookup as dnsLookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import fs from 'node:fs/promises';
import { constants as fsConstants } from 'node:fs';
import path from 'node:path';
import * as googleDriveStorage from './google-drive-storage.js';
import { isBlockedAddress, isBlockedHostname, normalizeHostname } from '../utils/ssrf.js';
import { isPathPersistent } from '../utils/container-persistence.js';
import { remoteFailure, safeRequest } from '../utils/http.js';
import { MAX_UPLOAD_BYTES } from '../utils/upload-limit.js';
import { DOCUMENT_UPLOAD_BACKENDS } from './document-fields.js';

const CONFIG_PREFIX = 'document_storage_webdav_';
const SELECTED_BACKEND_KEY = 'document_storage_selected_backend';
const SELECTABLE_BACKENDS = new Set(DOCUMENT_UPLOAD_BACKENDS);
const DEFAULT_BASE_PATH = 'yuvomi-documents';
const DEFAULT_TIMEOUT_MS = 8_000;
const MAX_READ_BYTES = MAX_UPLOAD_BYTES;

const ENV_FIELDS = {
  enabled: 'DOCUMENT_STORAGE_WEBDAV_ENABLED',
  url: 'DOCUMENT_STORAGE_WEBDAV_URL',
  username: 'DOCUMENT_STORAGE_WEBDAV_USERNAME',
  password: 'DOCUMENT_STORAGE_WEBDAV_PASSWORD',
  path: 'DOCUMENT_STORAGE_WEBDAV_PATH',
};
/** The env names that lock the settings UI (envControlled); the deploy descriptors leave them empty. */
export const UI_LOCKING_ENV_KEYS = Object.freeze(Object.values(ENV_FIELDS));
const ENV_ALLOW_PRIVATE_NETWORK = 'DOCUMENT_STORAGE_WEBDAV_ALLOW_PRIVATE_NETWORK';
const PASSWORD_MASK_RE = /^(?:\*|•){4,}$/;

let requestTimeoutMs = DEFAULT_TIMEOUT_MS;
let hostnameLookup = dnsLookup;
let privateNetworkAccessForTests = false;

export class StorageError extends Error {
  constructor(storageCode, message, options = {}) {
    super(message, options);
    this.name = 'StorageError';
    this.storageCode = storageCode;
  }
}

// Local storage helpers (optional folder-backed document storage).
// Configured purely via env (a host mount, analogous to BACKUP_DIR). When
// enabled it takes precedence over the WebDAV backend and over the in-DB BLOB
// default. Folder-backed rows are stored with storage_backend='local' and a
// non-null relative storage_key; legacy in-DB BLOB rows keep storage_key=null.
// Strict boolean env parsing, mirroring parseEnabled(): an unset/empty flag is
// off, but a non-empty typo (e.g. "yes") fails loudly instead of silently
// disabling the feature.
function parseEnvFlag(name) {
  const raw = process.env[name];
  if (raw === undefined || String(raw).trim() === '') return false;
  const normalized = String(raw).trim().toLowerCase();
  if (normalized === 'true' || normalized === '1') return true;
  if (normalized === 'false' || normalized === '0') return false;
  throw new StorageError(
    'DOCUMENT_STORAGE_INVALID_CONFIG',
    `${name} must be true, false, 1, or 0.`
  );
}

export function getLocalStorageConfig() {
  const basePath = String(process.env.DOCUMENT_STORAGE_LOCAL_PATH || '/documents').trim();
  return {
    enabled: parseEnvFlag('DOCUMENT_STORAGE_LOCAL_ENABLED'),
    basePath: basePath || '/documents',
  };
}

/**
 * Prüft beim Start, ob der Ordner für lokale Dokumentablage wirklich da ist.
 *
 * DER SCHADEN HIER IST DAS GELINGEN, NICHT DAS SCHEITERN. Der Schreibpfad legt
 * fehlende Ordner mit `mkdir(recursive)` an und meldet echte Fehler laut - aber
 * zeigt `DOCUMENT_STORAGE_LOCAL_PATH` auf einen Pfad, den niemand gemountet hat,
 * dann gelingt genau das: der Ordner entsteht in der Container-Overlay-Schicht,
 * der Upload klappt, und beim nächsten `pull && up -d` sind die Dateien weg,
 * während die Datenbank sie weiter referenziert. Kein Fehler, keine Meldung,
 * keine Datei.
 *
 * Deshalb wird hier zuerst die EXISTENZ geprüft und nicht nur die
 * Schreibbarkeit. `_DIR` (Host) und `_PATH` (Container) sind die zwei Enden
 * einer Verbindung, und sie laufen in der Praxis auseinander - im Auslöser
 * dieses Checks zeigte der Mount auf `/cosmos-storage/documents`, während der
 * Pfad auf dem Default `/documents` stand (#751).
 *
 * Die Existenz allein reicht aber nicht: das Dockerfile legt `/documents` selbst
 * an, auf dem Standardpfad ist der Ordner im Container also immer da, mit oder
 * ohne Mount. Darum fragt der Check danach `isPathPersistent()` - dieselbe Regel,
 * mit der die Modulseite `/app/modules` prueft: im Container entscheidet der
 * innerste Mount ueber dem Pfad, und das Root-Overlay heisst Container-Schicht.
 * Gewarnt wird nur bei einem klaren Nein. Ausserhalb eines Containers und wo die
 * Regel nichts weiss (`null`), bleibt es still: ein Fehlalarm auf Bare-Metal waere
 * schlimmer als die bisherige Stille.
 *
 * Bewusst nur eine Warnung, kein Abbruch (anders als beim Backup-Verzeichnis):
 * die Dokumentablage ist ein Zusatz, und eine sonst gesunde Installation soll
 * daran nicht sterben. Sie muss nur laut genug sein, um vor dem ersten Upload
 * gelesen zu werden.
 *
 * @param {{ warn: (msg: string) => void }} log
 * @returns {Promise<'ok'|'missing'|'not-mounted'|'not-writable'|'disabled'>} für Tests
 */
export async function checkLocalStorageMount(log) {
  const cfg = getLocalStorageConfig();
  if (!cfg.enabled) return 'disabled';

  const resolved = path.resolve(cfg.basePath);
  try {
    const stat = await fs.stat(resolved);
    if (!stat.isDirectory()) {
      log.warn(
        `DOCUMENT_STORAGE_LOCAL_PATH "${resolved}" exists but is not a directory. `
        + 'Uploaded documents cannot be stored there.'
      );
      return 'not-writable';
    }
  } catch (err) {
    if (err.code === 'ENOENT') {
      log.warn(
        `DOCUMENT_STORAGE_LOCAL_PATH "${resolved}" does not exist. `
        + 'Uploads would be written into the container layer and lost on the next update, '
        + 'while the database keeps referencing them. Mount a host folder onto that exact path '
        + '(DOCUMENT_STORAGE_LOCAL_DIR is the host side, DOCUMENT_STORAGE_LOCAL_PATH the container side - '
        + 'they are the two ends of one mount and must match).'
      );
      return 'missing';
    }
    log.warn(`DOCUMENT_STORAGE_LOCAL_PATH "${resolved}" is not readable (${err.code}).`);
    return 'not-writable';
  }

  if (await isPathPersistent(resolved) === false) {
    log.warn(
      `DOCUMENT_STORAGE_LOCAL_PATH "${resolved}" is not a mounted volume: it exists in the image, `
      + 'but lives in the container layer. Uploads would be lost on the next update, '
      + 'while the database keeps referencing them. Mount a host folder or a named volume onto that exact path '
      + '(DOCUMENT_STORAGE_LOCAL_DIR is the host side, DOCUMENT_STORAGE_LOCAL_PATH the container side - '
      + 'they are the two ends of one mount and must match).'
    );
    return 'not-mounted';
  }

  try {
    await fs.access(resolved, fsConstants.W_OK);
  } catch (err) {
    log.warn(
      `DOCUMENT_STORAGE_LOCAL_PATH "${resolved}" is not writable (${err.code}). `
      + 'Check the ownership of the mounted host folder; uploads will fail until it is fixed.'
    );
    return 'not-writable';
  }

  return 'ok';
}

/** @param {import('../authorize/index.ts').Database} db */
function storedSelectedUploadBackend(db) {
  const value = /** @type {{ value: string } | undefined} */ (db.prepare('SELECT value FROM sync_config WHERE key = ?')
    .get(SELECTED_BACKEND_KEY))?.value ?? null;
  return value !== null && SELECTABLE_BACKENDS.has(value) ? value : null;
}

/** @param {import('../authorize/index.ts').Database} db */
export function isUploadBackendSelectionExplicit(db) {
  return storedSelectedUploadBackend(db) !== null;
}

/** @param {import('../authorize/index.ts').Database} db */
export function getSelectedUploadBackend(db) {
  const selected = storedSelectedUploadBackend(db);
  if (selected) return selected;
  return getConfig(db).enabled ? 'webdav' : 'local';
}

/** @param {import('../authorize/index.ts').Database} db */
export function setSelectedUploadBackend(db, backend) {
  if (!SELECTABLE_BACKENDS.has(backend)) {
    throw new StorageError(
      'DOCUMENT_STORAGE_INVALID_CONFIG',
      'selected_upload_backend must be local, webdav, or google_drive.'
    );
  }
  if (backend === 'webdav') {
    const status = getStatus(db);
    if (!status.enabled || !status.configured) {
      throw new StorageError(
        'DOCUMENT_STORAGE_NOT_CONFIGURED',
        'WebDAV must be enabled and fully configured before it can be selected.'
      );
    }
  }
  if (backend === 'google_drive') {
    const status = googleDriveStorage.getStatus(db);
    if (!status.configured || !status.connected) {
      throw new StorageError(
        'DOCUMENT_STORAGE_NOT_CONFIGURED',
        'Google Drive must be connected before it can be selected.'
      );
    }
  }
  db.prepare(`
    INSERT INTO sync_config (key, value)
    VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET
      value = excluded.value,
      updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
  `).run(SELECTED_BACKEND_KEY, backend);
  return backend;
}

// New uploads resolve in this order: an environment-managed local folder,
// then the administrator's explicit destination, then the legacy default
// (enabled WebDAV or the SQLite BLOB). Connecting Drive never selects it.
/** @param {import('../authorize/index.ts').Database} db */
export function getActiveUploadBackend(db) {
  if (getLocalStorageConfig().enabled) return 'local_folder';
  return getSelectedUploadBackend(db);
}

// Resolve a validated storage key to an absolute path inside basePath.
// normalizeStorageKey already rejects '..', backslashes, a leading '/' and
// control characters; the containment check is defence in depth against any
// future change to the key format.
function resolveLocalPath(basePath, storageKey) {
  const rel = normalizeStorageKey(storageKey);
  const root = path.resolve(basePath);
  const full = path.resolve(root, rel);
  if (full !== root && !full.startsWith(root + path.sep)) {
    throw new StorageError(
      'DOCUMENT_STORAGE_INVALID_CONFIG',
      'The local storage key escapes the configured storage path.'
    );
  }
  return full;
}

/**
 * @param {import('../authorize/index.ts').Database} db
 * @param {string} field
 */
function cfgGet(db, field) {
  const row = /** @type {{ value: string } | undefined} */ (db.prepare(
    'SELECT value FROM sync_config WHERE key = ?'
  ).get(`${CONFIG_PREFIX}${field}`));
  return row?.value ?? null;
}

/**
 * @param {import('../authorize/index.ts').Database} db
 * @param {string} field
 * @param {string} value
 */
function cfgSet(db, field, value) {
  db.prepare(`
    INSERT INTO sync_config (key, value)
    VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET
      value = excluded.value,
      updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
  `).run(`${CONFIG_PREFIX}${field}`, value);
}

/**
 * @param {import('../authorize/index.ts').Database} db
 * @param {string} field
 */
function cfgDelete(db, field) {
  db.prepare('DELETE FROM sync_config WHERE key = ?')
    .run(`${CONFIG_PREFIX}${field}`);
}

function readEnv(field) {
  const raw = process.env[ENV_FIELDS[field]];
  if (raw === undefined || raw.trim() === '') {
    return { controlled: false, value: null };
  }
  return {
    controlled: true,
    value: field === 'password' ? raw : raw.trim(),
  };
}

function parseEnabled(value) {
  if (value === null || value === undefined || String(value).trim() === '') return false;
  const normalized = String(value).trim().toLowerCase();
  if (normalized === 'true' || normalized === '1') return true;
  if (normalized === 'false' || normalized === '0') return false;
  throw new StorageError(
    'DOCUMENT_STORAGE_INVALID_CONFIG',
    'WebDAV enabled must be true, false, 1, or 0.'
  );
}

function normalizeBasePath(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return DEFAULT_BASE_PATH;
  if (/[\u0000-\u001f\u007f\\?#]/.test(raw) || raw.includes('://')) {
    throw new StorageError(
      'DOCUMENT_STORAGE_INVALID_CONFIG',
      'The WebDAV base path is invalid.'
    );
  }

  const segments = raw.split('/').filter(Boolean).map((segment) => {
    let decoded;
    try {
      decoded = decodeURIComponent(segment);
    } catch (error) {
      throw new StorageError(
        'DOCUMENT_STORAGE_INVALID_CONFIG',
        'The WebDAV base path contains invalid encoding.',
        { cause: error }
      );
    }
    if (
      decoded === '.'
      || decoded === '..'
      || decoded.includes('/')
      || decoded.includes('\\')
      || decoded.includes(':')
      || /[\u0000-\u001f\u007f?#]/.test(decoded)
    ) {
      throw new StorageError(
        'DOCUMENT_STORAGE_INVALID_CONFIG',
        'The WebDAV base path contains an unsafe segment.'
      );
    }
    return decoded;
  });

  if (segments.length === 0) return DEFAULT_BASE_PATH;
  return segments.join('/');
}

function normalizeStorageKey(value) {
  const raw = String(value ?? '').trim();
  if (!raw || raw.startsWith('/') || /[\u0000-\u001f\u007f\\?#]/.test(raw)) {
    throw new StorageError(
      'DOCUMENT_STORAGE_INVALID_CONFIG',
      'The document storage key is invalid.'
    );
  }
  const segments = raw.split('/');
  for (const segment of segments) {
    let decoded;
    try {
      decoded = decodeURIComponent(segment);
    } catch (error) {
      throw new StorageError(
        'DOCUMENT_STORAGE_INVALID_CONFIG',
        'The document storage key contains invalid encoding.',
        { cause: error }
      );
    }
    if (
      !decoded
      || decoded === '.'
      || decoded === '..'
      || decoded.includes('/')
      || decoded.includes('\\')
      || /[\u0000-\u001f\u007f?#]/.test(decoded)
    ) {
      throw new StorageError(
        'DOCUMENT_STORAGE_INVALID_CONFIG',
        'The document storage key contains an unsafe segment.'
      );
    }
  }
  return segments.join('/');
}

function trimTrailingSlashes(value) {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 47) end -= 1;
  return value.slice(0, end);
}

function collapsePathSlashes(value) {
  let result = '';
  let previousWasSlash = false;
  for (const char of value) {
    if (char === '/') {
      if (!previousWasSlash) result += char;
      previousWasSlash = true;
    } else {
      result += char;
      previousWasSlash = false;
    }
  }
  return result;
}

function validateUrl(value) {
  let parsed;
  try {
    parsed = new URL(value);
  } catch (error) {
    throw new StorageError(
      'DOCUMENT_STORAGE_INVALID_CONFIG',
      'The WebDAV URL is invalid.',
      { cause: error }
    );
  }
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) {
    throw new StorageError(
      'DOCUMENT_STORAGE_INVALID_CONFIG',
      'The WebDAV URL must use HTTP or HTTPS without embedded credentials.'
    );
  }
  parsed.hash = '';
  parsed.search = '';
  parsed.pathname = trimTrailingSlashes(parsed.pathname);
  return parsed;
}

function isPrivateNetworkEnvAllowed() {
  const raw = process.env[ENV_ALLOW_PRIVATE_NETWORK];
  return raw !== undefined && (raw.trim() === 'true' || raw.trim() === '1');
}

function privateNetworkAllowed(config) {
  return (
    privateNetworkAccessForTests
    || config.envControlled?.url === true
    || isPrivateNetworkEnvAllowed()
  );
}

function assertHostnameAllowed(hostname, allowPrivate = false) {
  const normalized = normalizeHostname(hostname);
  if (!allowPrivate && isBlockedHostname(normalized)) {
    throw new StorageError(
      'DOCUMENT_STORAGE_INVALID_CONFIG',
      'The WebDAV URL must not target a private network host.'
    );
  }
  return normalized;
}

function assertAddressAllowed(address) {
  if (isBlockedAddress(address)) {
    throw new StorageError(
      'DOCUMENT_STORAGE_INVALID_CONFIG',
      'The WebDAV URL must resolve only to public network addresses.'
    );
  }
}

async function resolveHostAddresses(hostname, options = {}, allowPrivate = false) {
  const normalized = assertHostnameAllowed(hostname, allowPrivate);
  const literalFamily = isIP(normalized);
  if (literalFamily) {
    return [{ address: normalized, family: literalFamily }];
  }
  let addresses;
  try {
    addresses = await hostnameLookup(normalized, {
      all: true,
      family: Number(options.family) || 0,
      verbatim: true,
    });
  } catch (error) {
    throw new StorageError(
      'DOCUMENT_STORAGE_INVALID_CONFIG',
      'The WebDAV hostname could not be resolved.',
      { cause: error }
    );
  }
  const results = Array.isArray(addresses) ? addresses : [addresses];
  if (results.length === 0) {
    throw new StorageError(
      'DOCUMENT_STORAGE_INVALID_CONFIG',
      'The WebDAV hostname did not resolve to an address.'
    );
  }
  return results;
}

async function validatedHostAddresses(hostname, options, allowPrivate) {
  const addresses = await resolveHostAddresses(hostname, options, allowPrivate);
  if (!allowPrivate) {
    for (const { address } of addresses) {
      assertAddressAllowed(address);
    }
  }
  return addresses;
}

function validatedLookup(allowPrivate) {
  return (hostname, options, callback) => {
    const lookupOptions = typeof options === 'number' ? { family: options } : options;
    validatedHostAddresses(hostname, lookupOptions, allowPrivate)
      .then((addresses) => {
        if (lookupOptions?.all) {
          callback(null, addresses);
          return;
        }
        const [selected] = addresses;
        callback(null, selected.address, selected.family);
      })
      .catch((error) => callback(error));
  };
}

// Pre-Flight-Prüfung (Hostname-Suffix + literale IP) plus der Rebinding-sichere
// validatedLookup, der die Ziel-IP zur DNS-Zeit blockt. Wird als request-level
// `lookup` an den node-nativen Client übergeben (kein http.Agent mehr nötig).
function requestLookup(url, config) {
  const allowPrivate = privateNetworkAllowed(config);
  const hostname = assertHostnameAllowed(url.hostname, allowPrivate);
  const literalFamily = isIP(hostname);
  if (!allowPrivate && literalFamily) {
    assertAddressAllowed(hostname);
  }
  return validatedLookup(allowPrivate);
}

export async function assertWebdavTargetAllowed(config) {
  if (!config?.url) return;
  const url = validateUrl(config.url);
  if (privateNetworkAllowed(config)) return;
  const addresses = await resolveHostAddresses(url.hostname);
  for (const { address } of addresses) {
    assertAddressAllowed(address);
  }
}

function requireWebdavConfig(config) {
  if (!config.url || !config.username || !config.password) {
    throw new StorageError(
      'DOCUMENT_STORAGE_NOT_CONFIGURED',
      'WebDAV document storage is not fully configured.'
    );
  }
  validateUrl(config.url);
  normalizeBasePath(config.basePath);
  return config;
}

function isPasswordMask(value) {
  return typeof value === 'string' && PASSWORD_MASK_RE.test(value.trim());
}

function basicAuth(username, password) {
  return `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`;
}

function encodePath(segments) {
  return segments.map((segment) => encodeURIComponent(segment)).join('/');
}

function remoteUrl(config, relativeSegments) {
  const url = validateUrl(config.url);
  const basePath = trimTrailingSlashes(url.pathname);
  const suffix = encodePath(relativeSegments);
  url.pathname = collapsePathSlashes(`${basePath}/${suffix}`);
  return url;
}

async function davFetch(config, method, relativeSegments, { body, headers } = {}) {
  const url = remoteUrl(config, relativeSegments);
  const lookup = requestLookup(url, config);
  // SSRF-Schutz: URL ist ausschliesslich admin-konfigurierbar; der request-level
  // lookup (validatedLookup) blockiert private/loopback/link-local IPs zur DNS-Zeit
  // und assertWebdavTargetAllowed dient als Pre-Flight. CodeQL js/request-forgery
  // ist als False Positive dismissed (GitHub-Alert #19) — Inline-Suppression-
  // Kommentare werden von GitHub Code Scanning fuer CodeQL nicht ausgewertet.
  return safeRequest(url.href, {
    method,
    redirect: 'manual',
    lookup,
    headers: {
      Authorization: basicAuth(config.username, config.password),
      ...headers,
    },
    signal: AbortSignal.timeout(requestTimeoutMs),
    body,
  });
}

async function ensureCollections(config, extraSegments = []) {
  const baseSegments = normalizeBasePath(config.basePath).split('/');
  const segments = [...baseSegments, ...extraSegments];
  for (let index = 1; index <= segments.length; index += 1) {
    const response = await davFetch(config, 'MKCOL', segments.slice(0, index));
    if (!response.ok && response.status !== 405) {
      throw Object.assign(new Error(`MKCOL failed with status ${response.status}.`), { status: response.status });
    }
  }
}

async function readResponseBuffer(response) {
  const declaredLength = Number(response.headers.get('content-length'));
  if (Number.isFinite(declaredLength) && declaredLength > MAX_READ_BYTES) {
    if (typeof response.body?.cancel === 'function') {
      await response.body.cancel();
    } else {
      response.body?.destroy();
    }
    throw new StorageError(
      'DOCUMENT_STORAGE_TOO_LARGE',
      'The remote document exceeds the 5 MiB read limit.'
    );
  }
  if (!response.body) return Buffer.alloc(0);

  const chunks = [];
  let total = 0;
  if (typeof response.body.getReader !== 'function') {
    for await (const value of response.body) {
      const chunk = Buffer.from(value);
      total += chunk.byteLength;
      if (total > MAX_READ_BYTES) {
        response.body.destroy();
        throw new StorageError(
          'DOCUMENT_STORAGE_TOO_LARGE',
          'The remote document exceeds the 5 MiB read limit.'
        );
      }
      chunks.push(chunk);
    }
    return Buffer.concat(chunks, total);
  }

  const reader = response.body.getReader();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_READ_BYTES) {
        await reader.cancel();
        throw new StorageError(
          'DOCUMENT_STORAGE_TOO_LARGE',
          'The remote document exceeds the 5 MiB read limit.'
        );
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, total);
}

function slug(value, fallback) {
  const normalized = String(value ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    // Runs are already one '-', so a single edge dash is all that can remain;
    // `-+$` would backtrack quadratically on long dash runs (CodeQL js/polynomial-redos).
    .replace(/^-|-$/g, '');
  return normalized || fallback;
}

function filenameParts(originalName) {
  const basename = String(originalName ?? '').split(/[\\/]/).pop() || 'document';
  const extensionMatch = basename.match(/(\.[a-z0-9]{1,16})$/i);
  const extension = extensionMatch ? extensionMatch[1].toLowerCase() : '';
  const stem = extension ? basename.slice(0, -extension.length) : basename;
  return {
    stem: slug(stem, 'document'),
    extension,
  };
}

function toStorageError(error, storageCode, message) {
  if (error instanceof StorageError) {
    if (
      error.storageCode === 'DOCUMENT_STORAGE_INVALID_CONFIG'
      || error.storageCode === 'DOCUMENT_STORAGE_NOT_CONFIGURED'
      || error.storageCode === 'DOCUMENT_STORAGE_TOO_LARGE'
    ) {
      return error;
    }
  }
  return new StorageError(storageCode, message, { cause: error });
}

/** @param {import('../authorize/index.ts').Database} db */
export function getConfig(db) {
  const envControlled = {};
  const effective = {};
  for (const field of Object.keys(ENV_FIELDS)) {
    const env = readEnv(field);
    envControlled[field] = env.controlled;
    effective[field] = env.controlled ? env.value : cfgGet(db, field);
  }

  return {
    enabled: parseEnabled(effective.enabled),
    url: effective.url ? String(effective.url).trim() : null,
    username: effective.username ? String(effective.username).trim() : null,
    password: effective.password || null,
    basePath: normalizeBasePath(effective.path),
    lastTest: cfgGet(db, 'last_test'),
    lastError: cfgGet(db, 'last_error'),
    envControlled,
  };
}

/** @param {import('../authorize/index.ts').Database} db */
export function getStatus(db) {
  const config = getConfig(db);
  let configured = false;
  try {
    requireWebdavConfig(config);
    configured = true;
  } catch {
    configured = false;
  }
  return {
    enabled: config.enabled,
    url: config.url,
    username: config.username,
    passwordConfigured: Boolean(config.password),
    basePath: config.basePath,
    configured,
    lastTest: config.lastTest,
    lastError: config.lastError,
    envControlled: config.envControlled,
    allowPrivateNetwork: isPrivateNetworkEnvAllowed(),
  };
}

/** @param {import('../authorize/index.ts').Database} db */
export function isWebdavUploadEnabled(db) {
  return getConfig(db).enabled;
}

/** @param {import('../authorize/index.ts').Database} db */
export function resolveConfig(db, overrides = {}) {
  const current = getConfig(db);
  const config = { ...current };
  const controlled = current.envControlled;

  if (Object.hasOwn(overrides, 'enabled') && !controlled.enabled) {
    config.enabled = parseEnabled(overrides.enabled);
  }
  if (Object.hasOwn(overrides, 'url') && !controlled.url) {
    const value = String(overrides.url ?? '').trim();
    if (value) validateUrl(value);
    config.url = value || null;
  }
  if (Object.hasOwn(overrides, 'username') && !controlled.username) {
    const value = String(overrides.username ?? '').trim();
    config.username = value || null;
  }
  if (!controlled.password) {
    if (overrides.clear_password === true) {
      config.password = null;
    } else if (Object.hasOwn(overrides, 'password')) {
      const value = String(overrides.password ?? '');
      if (value.trim() && !isPasswordMask(value)) config.password = value;
    }
  }
  if (
    (Object.hasOwn(overrides, 'path') || Object.hasOwn(overrides, 'basePath'))
    && !controlled.path
  ) {
    config.basePath = normalizeBasePath(overrides.path ?? overrides.basePath);
  }

  return config;
}

export function getEffectiveTarget(config) {
  if (!config.url) return null;
  try {
    const url = validateUrl(config.url);
    const basePath = trimTrailingSlashes(url.pathname);
    url.pathname = collapsePathSlashes(`${basePath}/${normalizeBasePath(config.basePath)}`);
    const target = url.toString();
    return target.endsWith('/') ? target.slice(0, -1) : target;
  } catch {
    return null;
  }
}

/** @param {import('../authorize/index.ts').Database} db */
export function saveConfig(db, data = {}) {
  const controlled = getConfig(db).envControlled;
  const fields = {
    enabled: data.enabled,
    url: data.url,
    username: data.username,
    password: data.password,
    path: data.path ?? data.basePath,
  };
  if (fields.enabled !== undefined && !controlled.enabled) {
    cfgSet(db, 'enabled', parseEnabled(fields.enabled) ? '1' : '0');
  }
  for (const field of ['url', 'username', 'password']) {
    if (fields[field] === undefined || controlled[field]) continue;
    const value = String(fields[field] ?? '');
    if (field === 'password') {
      if (value.trim() && !isPasswordMask(value)) cfgSet(db, field, value);
    } else if (value.trim() === '') {
      cfgDelete(db, field);
    } else {
      cfgSet(db, field, value.trim());
    }
  }
  if (data.clear_password === true && !controlled.password) {
    cfgDelete(db, 'password');
  }
  if (fields.path !== undefined && !controlled.path) {
    const value = String(fields.path);
    if (value.trim() === '') cfgDelete(db, 'path');
    else cfgSet(db, 'path', normalizeBasePath(value));
  }
  return getStatus(db);
}

export function buildStorageKey({ category, originalName } = {}) {
  const safeCategory = slug(category, 'documents');
  const { stem, extension } = filenameParts(originalName);
  return `${safeCategory}/${randomUUID()}-${stem}${extension}`;
}

/**
 * Where a new upload would be stored right now, without any secret: the
 * backend and the identity of its target (#2946). A WebDAV password or a
 * Google token never goes in; a changed password still reaches the same
 * files, a changed URL, base path, user or Drive account does not.
 * @param {import('../authorize/index.ts').Database} db
 */
function currentUploadTarget(db) {
  const localCfg = getLocalStorageConfig();
  if (localCfg.enabled) return { backend: 'local_folder', base_path: localCfg.basePath };
  const backend = getSelectedUploadBackend(db);
  if (backend === 'local') return { backend: 'local' };
  if (backend === 'google_drive') {
    return { backend: 'google_drive', account_id: googleDriveStorage.connectedAccountId(db) };
  }
  const config = getConfig(db);
  return { backend: 'webdav', target: getEffectiveTarget(config), username: config.username };
}

/** The answer when the storage settings changed during an upload (#2946). */
export const STORAGE_CONFIG_CHANGED_MESSAGE =
  'The document storage settings changed during the upload. Upload the file again.';

// What a staged upload was written to, per staged object (#2946): `target`,
// the stamp taken before the upload awaited (for Drive: the account of the
// upload connection), and the connection itself - for WebDAV the settings,
// password included, for Drive the authorized client - so that cleaning up
// after a refusal deletes the file where it lies and not at a target or
// account saved in the meantime. Only in memory, for as long as the staged
// object lives (the request); kept beside the staged object rather than in it:
// the object's fields are what callers store, and the connection must not
// travel with them.
/** @type {WeakMap<object, { target: object, webdavConfig?: any, driveConnection?: any }>} */
const stagedUploads = new WeakMap();

/**
 * The upload target a staged file was written to is still the one new uploads
 * go to. Called synchronously in the transaction of the INSERT that records
 * the staged file: the upload itself awaited, and a change of the storage
 * settings saved meanwhile would leave the new row behind a connection that
 * no longer holds (#2946). A staged object not made by stageDocumentUpload
 * (a test double) carries no stamp and is not checked.
 *
 * @param {any} db
 * @param {object | null | undefined} staged
 */
export function assertStagedTargetCurrent(db, staged) {
  const stamp = staged ? stagedUploads.get(staged) : undefined;
  if (!stamp) return;
  if (JSON.stringify(stamp.target) === JSON.stringify(currentUploadTarget(db))) return;
  throw new StorageError('DOCUMENT_STORAGE_CONFIG_CHANGED', STORAGE_CONFIG_CHANGED_MESSAGE);
}

/**
 * @param {any} db
 * @param {any} options the upload, as stageDocumentContent() takes it
 */
export async function stageDocumentUpload(db, options) {
  let target = currentUploadTarget(db);
  const {
    webdav_config: webdavConfig,
    drive_connection: driveConnection,
    ...staged
  } = await stageDocumentContent(db, options);
  // Drive: the account the upload connection was opened for, the same
  // account the file went to.
  if (driveConnection) target = { backend: 'google_drive', account_id: driveConnection.accountId };
  stagedUploads.set(staged, { target, webdavConfig, driveConnection });
  return staged;
}

/** @param {import('../authorize/index.ts').Database} db */
async function stageDocumentContent(db, {
  buffer,
  mime = 'application/octet-stream',
  category,
  originalName,
}) {
  const content = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);

  // Folder-backed local storage (env opt-in) takes precedence over WebDAV and
  // the in-DB BLOB default. Writes go to DOCUMENT_STORAGE_LOCAL_PATH/<storage_key>.
  // A write failure surfaces loudly (e.g. read-only mount, wrong ownership) so
  // the misconfiguration is fixed rather than silently masked.
  const localCfg = getLocalStorageConfig();
  if (localCfg.enabled) {
    const relKey = normalizeStorageKey(buildStorageKey({ category, originalName }));
    const destPath = resolveLocalPath(localCfg.basePath, relKey);
    try {
      await fs.mkdir(path.dirname(destPath), { recursive: true });
      await fs.writeFile(destPath, content);
    } catch (error) {
      throw toStorageError(
        error,
        'DOCUMENT_STORAGE_UPLOAD_FAILED',
        'The document could not be written to local storage.'
      );
    }
    return {
      storage_backend: 'local',
      storage_provider: 'local',
      storage_key: relKey,
      content_data: '',
    };
  }

  const activeBackend = getSelectedUploadBackend(db);
  if (activeBackend === 'local') {
    return {
      storage_backend: 'local',
      storage_provider: 'local',
      storage_key: null,
      // Raw buffer stored in SQLite BLOB (legacy/default behaviour)
      content_data: content,
    };
  }

  if (activeBackend === 'google_drive') {
    try {
      // The account the file goes to is decided here, in one step with its
      // client: the stamp names this account, and a refused write removes
      // the file through this client (#2946).
      const driveConnection = googleDriveStorage.openUploadConnection(db);
      const fileId = await googleDriveStorage.uploadFile(db, {
        buffer: content,
        mime,
        originalName,
        connection: driveConnection,
      });
      return {
        storage_backend: 'google_drive',
        storage_provider: 'external',
        storage_key: fileId,
        content_data: '',
        drive_connection: driveConnection,
      };
    } catch (error) {
      throw toStorageError(
        error,
        'DOCUMENT_STORAGE_UPLOAD_FAILED',
        'The document could not be uploaded to Google Drive.'
      );
    }
  }

  const config = getConfig(db);
  if (!config.enabled) {
    throw new StorageError(
      'DOCUMENT_STORAGE_NOT_CONFIGURED',
      'WebDAV is selected but is not enabled.'
    );
  }
  requireWebdavConfig(config);
  const storageKey = buildStorageKey({ category, originalName });
  const keySegments = normalizeStorageKey(storageKey).split('/');
  try {
    await ensureCollections(config, keySegments.slice(0, -1));
    const response = await davFetch(config, 'PUT', [
      ...config.basePath.split('/'),
      ...keySegments,
    ], {
      body: content,
      headers: { 'Content-Type': mime },
    });
    if (!response.ok) {
      throw Object.assign(new Error(`PUT failed with status ${response.status}.`), { status: response.status });
    }
  } catch (error) {
    throw toStorageError(
      error,
      'DOCUMENT_STORAGE_UPLOAD_FAILED',
      'The document could not be uploaded to WebDAV.'
    );
  }

  return {
    storage_backend: 'webdav',
    storage_provider: 'external',
    storage_key: storageKey,
    content_data: '',
    webdav_config: config,
  };
}

export async function verifyExistingWebdavDocument(document, config) {
  requireWebdavConfig(config);
  if (document?.storage_backend !== 'webdav') {
    throw new StorageError(
      'DOCUMENT_STORAGE_CONFIG_PROTECTED',
      'An existing WebDAV document is required for configuration verification.'
    );
  }
  try {
    const response = await davFetch(config, 'GET', [
      ...normalizeBasePath(config.basePath).split('/'),
      ...normalizeStorageKey(document.storage_key).split('/'),
    ]);
    if (!response.ok) {
      throw Object.assign(new Error(`GET failed with status ${response.status}.`), { status: response.status });
    }
    await readResponseBuffer(response);
    return { ok: true };
  } catch (error) {
    throw new StorageError(
      'DOCUMENT_STORAGE_CONFIG_PROTECTED',
      'The proposed WebDAV configuration cannot read an existing document.',
      { cause: error }
    );
  }
}

/**
 * Local-Dokumentinhalt als Buffer liefern. `content_data` liegt als binärer BLOB
 * in SQLite (better-sqlite3 gibt BLOB-Werte direkt als Buffer zurück). Alt-Zeilen,
 * die noch als base64-TEXT vorliegen (z. B. vor Abschluss der Migration 67 oder
 * durch ältere Seeds), werden weiterhin toleriert, damit Downloads nicht brechen.
 */
function toStoredBinary(value) {
  if (Buffer.isBuffer(value)) return value;
  if (value === null || value === undefined || value === '') return Buffer.alloc(0);
  return Buffer.from(String(value), 'base64');
}

/** @param {import('../authorize/index.ts').Database} db */
export async function readDocumentContent(db, document, { dmsResolver } = {}) {
  if (document.storage_backend === 'local') {
    // Folder-backed local storage: a non-null storage_key points to a relative
    // path under the configured base. Legacy rows keep storage_key=null and are
    // read from the in-DB BLOB below.
    if (document.storage_key) {
      const { basePath } = getLocalStorageConfig();
      const full = resolveLocalPath(basePath, document.storage_key);
      try {
        const stat = await fs.stat(full);
        if (stat.size > MAX_READ_BYTES) {
          throw new StorageError(
            'DOCUMENT_STORAGE_READ_FAILED',
            'The local document exceeds the maximum readable size.'
          );
        }
        return {
          buffer: await fs.readFile(full),
          mime: document.mime_type || 'application/octet-stream',
        };
      } catch (error) {
        if (error instanceof StorageError) throw error;
        throw toStorageError(
          error,
          'DOCUMENT_STORAGE_READ_FAILED',
          'The local document could not be read.'
        );
      }
    }

    // Legacy rows stored as a binary BLOB in the DB.
    return {
      buffer: toStoredBinary(document.content_data),
      mime: document.mime_type || 'application/octet-stream',
    };
  }
  if (document.storage_backend === 'google_drive') {
    try {
      const resolved = await googleDriveStorage.readFile(db, document.storage_key);
      return {
        buffer: resolved.buffer,
        mime: document.mime_type || resolved.mime || 'application/octet-stream',
      };
    } catch (error) {
      throw toStorageError(
        error,
        'DOCUMENT_STORAGE_READ_FAILED',
        'The Google Drive document could not be read.'
      );
    }
  }
  if (document.storage_backend === 'dms') {
    if (!dmsResolver) {
      throw new StorageError(
        'DOCUMENT_STORAGE_READ_FAILED',
        'The DMS document is not available.'
      );
    }
    try {
      const resolved = await dmsResolver(document);
      if (Buffer.isBuffer(resolved)) {
        return {
          buffer: resolved,
          mime: document.mime_type || 'application/octet-stream',
        };
      }
      return {
        buffer: Buffer.from(resolved.buffer),
        mime: resolved.mime || document.mime_type || 'application/octet-stream',
      };
    } catch (error) {
      throw toStorageError(
        error,
        'DOCUMENT_STORAGE_READ_FAILED',
        'The DMS document could not be read.'
      );
    }
  }
  if (document.storage_backend !== 'webdav') {
    throw new StorageError(
      'DOCUMENT_STORAGE_READ_FAILED',
      'The document storage backend is not supported.'
    );
  }

  const config = requireWebdavConfig(getConfig(db));
  try {
    const response = await davFetch(config, 'GET', [
      ...config.basePath.split('/'),
      ...normalizeStorageKey(document.storage_key).split('/'),
    ]);
    if (!response.ok) {
      throw Object.assign(new Error(`GET failed with status ${response.status}.`), { status: response.status });
    }
    return {
      buffer: await readResponseBuffer(response),
      mime: document.mime_type
        || response.headers.get('content-type')
        || 'application/octet-stream',
    };
  } catch (error) {
    throw toStorageError(
      error,
      'DOCUMENT_STORAGE_READ_FAILED',
      'The WebDAV document could not be read.'
    );
  }
}

/**
 * @param {any} db
 * @param {any} document
 * @param {{ webdavConfig?: any, driveConnection?: any }} [options] the WebDAV
 *   connection or the Drive connection to delete with; without them the
 *   stored one
 */
export async function deleteDocumentContent(db, document, { webdavConfig, driveConnection } = {}) {
  if (document.storage_backend === 'google_drive') {
    try {
      await googleDriveStorage.deleteFile(db, document.storage_key, { connection: driveConnection });
    } catch (error) {
      throw toStorageError(
        error,
        'DOCUMENT_STORAGE_DELETE_FAILED',
        'The Google Drive document could not be deleted.'
      );
    }
    return;
  }

  // WebDAV deletion
  if (document.storage_backend === 'webdav') {
    const config = requireWebdavConfig(webdavConfig ?? getConfig(db));
    try {
      const response = await davFetch(config, 'DELETE', [
        ...config.basePath.split('/'),
        ...normalizeStorageKey(document.storage_key).split('/'),
      ]);
      if (!response.ok && response.status !== 404) {
        throw Object.assign(new Error(`DELETE failed with status ${response.status}.`), { status: response.status });
      }
    } catch (error) {
      throw toStorageError(
        error,
        'DOCUMENT_STORAGE_DELETE_FAILED',
        'The WebDAV document could not be deleted.'
      );
    }
    return;
  }

  // Local folder-backed deletion. Legacy BLOB rows have no storage_key and need
  // no file removal (the DB row carries the bytes).
  if (document.storage_backend === 'local' && document.storage_key) {
    const { basePath } = getLocalStorageConfig();
    const full = resolveLocalPath(basePath, document.storage_key);
    try {
      await fs.unlink(full);
    } catch (error) {
      // Ignore an already-missing file, but surface other errors.
      if (error && error.code === 'ENOENT') return;
      throw toStorageError(
        error,
        'DOCUMENT_STORAGE_DELETE_FAILED',
        'The local document could not be deleted.'
      );
    }
    return;
  }

  // Other backends: nothing to do
}

/** @param {import('../authorize/index.ts').Database} db */
export async function cleanupStagedUpload(db, staged) {
  try {
    const stamp = stagedUploads.get(staged);
    return await deleteDocumentContent(db, staged, {
      webdavConfig: stamp?.webdavConfig,
      driveConnection: stamp?.driveConnection,
    });
  } catch (error) {
    throw new StorageError(
      'DOCUMENT_STORAGE_CLEANUP_FAILED',
      'The staged document could not be cleaned up.',
      { cause: error }
    );
  }
}

/** @param {import('../authorize/index.ts').Database} db */
export async function testConnection(db, overrides = {}) {
  const config = resolveConfig(db, overrides);
  const testedAt = new Date().toISOString();
  let testKey;
  let primaryError;

  try {
    requireWebdavConfig(config);
    await ensureCollections(config);
    testKey = `.connection-test-${randomUUID()}.bin`;
    const expected = Buffer.from(`yuvomi-document-storage:${randomUUID()}`);
    const putResponse = await davFetch(config, 'PUT', [
      ...config.basePath.split('/'),
      testKey,
    ], {
      body: expected,
      headers: { 'Content-Type': 'application/octet-stream' },
    });
    if (!putResponse.ok) {
      throw Object.assign(new Error(`PUT failed with status ${putResponse.status}.`), { status: putResponse.status });
    }

    const getResponse = await davFetch(config, 'GET', [
      ...config.basePath.split('/'),
      testKey,
    ]);
    if (!getResponse.ok) {
      throw Object.assign(new Error(`GET failed with status ${getResponse.status}.`), { status: getResponse.status });
    }
    const actual = await readResponseBuffer(getResponse);
    if (!actual.equals(expected)) {
      throw new Error('WebDAV connection verification returned different bytes.');
    }
  } catch (error) {
    primaryError = error;
  } finally {
    if (testKey) {
      try {
        const response = await davFetch(config, 'DELETE', [
          ...config.basePath.split('/'),
          testKey,
        ]);
        if (!response.ok && response.status !== 404) {
          throw Object.assign(new Error(`DELETE failed with status ${response.status}.`), { status: response.status });
        }
      } catch (error) {
        primaryError ||= error;
      }
    }
  }

  if (primaryError) {
    if (primaryError instanceof StorageError) {
      cfgSet(db, 'last_error', primaryError.message);
      throw primaryError;
    }
    const error = new StorageError(
      'DOCUMENT_STORAGE_CONNECTION_TEST_FAILED',
      `WebDAV connection test failed: ${primaryError.message}`,
      { cause: primaryError }
    );
    // `last_error` is shown in the storage settings: a refusal or a network
    // error as its class (`HTTP 507`, `ECONNREFUSED`), never the server's or
    // fetch's text with its URL (Phase 0 section H); the test's own sentences
    // (different bytes read back) stay. The full text stays on the thrown
    // error for the log; the route answers with a fixed sentence.
    const failure = remoteFailure(primaryError);
    const shown = failure && failure.reason !== 'remote_failed' ? failure.detail : primaryError.message;
    cfgSet(db, 'last_error', `WebDAV connection test failed: ${shown}`);
    throw error;
  }
  cfgSet(db, 'last_test', testedAt);
  cfgDelete(db, 'last_error');
  return { ok: true };
}

export function __setRequestTimeoutForTests(timeoutMs) {
  requestTimeoutMs = timeoutMs ?? DEFAULT_TIMEOUT_MS;
}

export function __setHostnameLookupForTests(lookup) {
  hostnameLookup = lookup || dnsLookup;
}

export function __setPrivateNetworkAccessForTests(enabled = false) {
  privateNetworkAccessForTests = enabled;
}
