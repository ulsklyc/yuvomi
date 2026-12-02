/**
 * Module: Family Documents - storage settings
 * Purpose: the admin routes for the document storage: config read, config write and
 *          the connection test. registerStorageRoutes is called by index.ts on the one router.
 */

import * as db from '../../db.js';
import { validateRequest } from '../../api/validate-request.ts';
import { requireAdmin } from '../../middleware/require-admin.js';
import { getStatus as getGoogleDriveStatus } from '../../services/google-drive-storage.js';
import {
  StorageError,
  assertWebdavTargetAllowed,
  getActiveUploadBackend,
  getConfig as getStorageConfig,
  getEffectiveTarget,
  getLocalStorageConfig,
  getSelectedUploadBackend,
  getStatus as getStorageStatus,
  isUploadBackendSelectionExplicit,
  resolveConfig,
  saveConfig as saveStorageConfig,
  setSelectedUploadBackend,
  testConnection as testStorageConnection,
  verifyExistingWebdavDocument,
} from '../../services/document-storage.js';
import { log, sendStorageError } from './core.ts';

// document-storage.js types envControlled as an empty object; the config is read field by field here.
type StorageConfig = ReturnType<typeof getStorageConfig> & { envControlled: Record<string, boolean> };

/** @param {import('../../authorize/index.ts').Database} database */
function storageConfigStatus(database: ReturnType<typeof db.get>) {
  const config = getStorageConfig(database);
  const status = getStorageStatus(database);
  const local = getLocalStorageConfig();
  const selectedBackend = getSelectedUploadBackend(database);
  const activeBackend = getActiveUploadBackend(database);
  const webdavCount = /** @type {{ count: number }} */ (database.prepare(`
    SELECT COUNT(*) AS count
    FROM family_documents
    WHERE storage_backend = 'webdav'
  `).get()).count;
  const googleDrive = getGoogleDriveStatus(database);
  const effectiveTarget = activeBackend === 'local_folder'
    ? local.basePath
    : activeBackend === 'webdav'
      ? getEffectiveTarget(config)
      : activeBackend === 'google_drive'
        ? googleDrive.folder_name
        : null;
  return {
    enabled: status.enabled,
    configured: status.configured,
    selected_upload_backend: selectedBackend,
    active_upload_backend: activeBackend,
    effective_target: effectiveTarget,
    local_enabled: local.enabled,
    local_path: local.basePath,
    webdav_document_count: webdavCount,
    google_drive_document_count: googleDrive.document_count,
    google_drive: googleDrive,
    last_test: status.lastTest,
    last_error: status.lastError,
    url: status.url,
    username: status.username,
    base_path: status.basePath,
    password_configured: status.passwordConfigured,
    env_controlled: status.envControlled,
  };
}

function configProtected(message: string, options: { cause?: unknown } = {}) {
  return new StorageError(
    'DOCUMENT_STORAGE_CONFIG_PROTECTED',
    message,
    options
  );
}

/** @param {import('../../authorize/index.ts').Database} database */
function firstWebdavDocument(database: ReturnType<typeof db.get>) {
  return database.prepare(`
    SELECT *
    FROM family_documents
    WHERE storage_backend = 'webdav'
    ORDER BY id
    LIMIT 1
  `).get();
}

/**
 * @param {ReturnType<typeof getStorageConfig>} a
 * @param {ReturnType<typeof getStorageConfig>} b
 */
function webdavConnectionDiffers(a: StorageConfig, b: StorageConfig) {
  return getEffectiveTarget(a) !== getEffectiveTarget(b)
    || a.username !== b.username
    || a.password !== b.password;
}

// Existing WebDAV documents protect the connection that reaches them: required
// fields stay, and a changed connection needs the admin's confirmation. Throws
// those refusals and answers whether the proposed connection still has to
// prove that it reads an existing document.
/**
 * @param {Record<string, any>} body
 * @param {unknown} existing
 * @param {ReturnType<typeof getStorageConfig>} current
 * @param {ReturnType<typeof getStorageConfig>} proposed
 */
function webdavChangeNeedsVerification(body: Record<string, any>, existing: any, current: StorageConfig, proposed: StorageConfig) {
  if (!existing) return false;
  const deletingRequiredField = (
    (!current.envControlled.url
      && Object.hasOwn(body, 'url')
      && String(body.url ?? '').trim() === '')
    || (!current.envControlled.username
      && Object.hasOwn(body, 'username')
      && String(body.username ?? '').trim() === '')
    || (!current.envControlled.password && body.clear_password === true)
    || (!current.envControlled.path
      && (Object.hasOwn(body, 'path') || Object.hasOwn(body, 'basePath'))
      && String(body.path ?? body.basePath ?? '').trim() === '')
  );
  if (
    deletingRequiredField
    || !proposed.url
    || !proposed.username
    || !proposed.password
    || !proposed.basePath
  ) {
    throw configProtected(
      'Required WebDAV connection data cannot be removed while documents exist.'
    );
  }
  if (!webdavConnectionDiffers(proposed, current)) return false;
  if (body.confirm_existing_access !== true) {
    throw configProtected(
      'Changing WebDAV connection data requires explicit confirmation.'
    );
  }
  return true;
}

export function registerStorageRoutes(router: any) {
  // Die Speicher-Einstellungen sind Sache der Admins. `requireAdmin` steht VOR
  // validateRequest() (#2810, Gruppe 8): ein Mitglied bekommt seine 403 vor jeder
  // Pruefung der Anfrage und liest am 400 das Schema der Einstellungen nicht ab.
  // Bis dahin stand die Pruefung als erste Zeile im Handler.
  router.get('/storage/config', requireAdmin, validateRequest(), (req: any, res: any) => {
    try {
      const database = db.get();
      res.json({ data: storageConfigStatus(database) });
    } catch (err) {
      // Only the store's own refusal is answered here; anything else goes to
      // the central error handler (#2810).
      if (!(err instanceof StorageError)) throw err;
      log.error('GET /storage/config storage error:', err);
      sendStorageError(res, err, 'The document storage refused the request or could not be reached.', { configText: true, adminDetail: true });
    }
  });

  router.put('/storage/config', requireAdmin, validateRequest(), async (req: any, res: any) => {
    try {
      const database = db.get();
      // `selected_upload_backend` (one of DOCUMENT_UPLOAD_BACKENDS),
      // `confirm_existing_access` and `clear_password` (booleans) are the
      // schema's checks (#2810); the service checks the backend again.
      const existing = firstWebdavDocument(database);
      const current: StorageConfig = getStorageConfig(database);
      let proposed = resolveConfig(database, req.body);
      const targetChanged = (
        (!current.envControlled.url && Object.hasOwn(req.body, 'url'))
        || (!current.envControlled.path
          && (Object.hasOwn(req.body, 'path') || Object.hasOwn(req.body, 'basePath')))
      );
      if (targetChanged && proposed.url) {
        await assertWebdavTargetAllowed(proposed);
      }

      let verified = null;
      if (webdavChangeNeedsVerification(req.body, existing, current, proposed)) {
        try {
          await verifyExistingWebdavDocument(existing, proposed);
        } catch (error) {
          if (error instanceof StorageError
            && error.storageCode === 'DOCUMENT_STORAGE_CONFIG_PROTECTED') {
            throw error;
          }
          throw configProtected(
            'The proposed WebDAV configuration cannot read an existing document.',
            { cause: error }
          );
        }
        verified = proposed;
      }

      // The awaits above let other requests run (#2946): a document may have
      // been stored in WebDAV, or another change saved. The protection is
      // decided again on the documents and the configuration as they are now;
      // nothing below awaits before the write. A connection verified above
      // counts only if it is still the one that would be saved.
      proposed = resolveConfig(database, req.body);
      if (
        webdavChangeNeedsVerification(
          req.body,
          firstWebdavDocument(database),
          getStorageConfig(database),
          proposed
        )
        && !(verified && !webdavConnectionDiffers(verified, proposed))
      ) {
        throw configProtected(
          'The proposed WebDAV configuration cannot read an existing document.'
        );
      }

      const selectorProvided = Object.hasOwn(req.body, 'selected_upload_backend');
      const selectedBackend = selectorProvided
        ? req.body.selected_upload_backend
        : (isUploadBackendSelectionExplicit(database) ? getSelectedUploadBackend(database) : null);
      if (selectedBackend === 'webdav' && (
        !proposed.enabled
        || !proposed.url
        || !proposed.username
        || !proposed.password
        || !proposed.basePath
      )) {
        throw new StorageError(
          'DOCUMENT_STORAGE_NOT_CONFIGURED',
          'WebDAV must be enabled and fully configured while it is selected.'
        );
      }
      if (selectedBackend === 'google_drive') {
        const driveStatus = getGoogleDriveStatus(database);
        if (!driveStatus.configured || !driveStatus.connected) {
          throw new StorageError(
            'DOCUMENT_STORAGE_NOT_CONFIGURED',
            'Google Drive must be connected before it can be selected.'
          );
        }
      }

      saveStorageConfig(database, req.body);
      if (selectorProvided) setSelectedUploadBackend(database, req.body.selected_upload_backend);
      res.json({ data: storageConfigStatus(database) });
    } catch (err) {
      // Only the store's own refusal is answered here; anything else goes to
      // the central error handler (#2810).
      if (!(err instanceof StorageError)) throw err;
      log.error('PUT /storage/config storage error:', err);
      sendStorageError(res, err, 'The document storage refused the request or could not be reached.', { configText: true, adminDetail: true });
    }
  });

  router.post('/storage/test', requireAdmin, validateRequest(), async (req: any, res: any) => {
    try {
      const database = db.get();
      await assertWebdavTargetAllowed(resolveConfig(database, req.body));
      const result = await testStorageConnection(database, req.body);
      res.json({ data: result });
    } catch (err) {
      // Only the store's own refusal is answered here; anything else goes to
      // the central error handler (#2810).
      if (!(err instanceof StorageError)) throw err;
      log.error('POST /storage/test storage error:', err);
      sendStorageError(res, err, 'The document storage refused the request or could not be reached.', { configText: true, adminDetail: true });
    }
  });
}
