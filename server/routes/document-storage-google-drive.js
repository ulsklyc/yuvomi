import express from 'express';
import { refuseWhileRestoring } from '../middleware/restore-gate.js';
import { requireAdmin } from '../auth.js';
import { get as getDb } from '../db.js';
import { createLogger } from '../logger.js';
import * as googleDriveStorage from '../services/google-drive-storage.js';
import { remoteFailure } from '../utils/http.js';
import { validateRequest } from '../api/validate-request.ts';

const log = createLogger('GoogleDriveStorageRoutes');
const router = express.Router();
// Seit R10 ein Abschnitt im Modulblatt Dokumente (die Alt-Adresse leitet nur um).
const SETTINGS_URL = '/settings/modules/documents?section=documents-storage';

function sendStorageError(res, error) {
  const storageCode = error?.storageCode;
  const status = storageCode === 'DOCUMENT_STORAGE_CONFIG_PROTECTED'
    ? 409
    : (
        storageCode === 'DOCUMENT_STORAGE_INVALID_CONFIG'
        || storageCode === 'DOCUMENT_STORAGE_NOT_CONFIGURED'
      )
      ? 400
      : 502;
  // Phase 0 section H: a misconfiguration (400/409) keeps the service's own
  // sentence; anything else - googleapis, the network, the database - never
  // carries its text, only its class in `detail` when it has one.
  const detail = status === 502 ? remoteFailure(error)?.detail : undefined;
  return res.status(status).json({
    error: status !== 502 && error?.message ? error.message : 'Google Drive document storage operation failed.',
    code: status,
    storage_code: storageCode || 'DOCUMENT_STORAGE_OPERATION_FAILED',
    ...(detail ? { detail } : {}),
  });
}

// validateRequest() steht hinter requireAdmin und refuseWhileRestoring (#2810):
// ein Mitglied bekommt seine 403, eine laufende Wiederherstellung ihre 503 vor
// jeder Pruefung der Anfrage.
router.get('/auth', requireAdmin, refuseWhileRestoring, validateRequest(), (req, res) => {
  try {
    res.redirect(googleDriveStorage.getAuthUrl(req.session));
  } catch (error) {
    log.error('GET /auth error:', error);
    sendStorageError(res, error);
  }
});

router.get('/callback', requireAdmin, refuseWhileRestoring, validateRequest(), async (req, res) => {
  const { code, error, state } = req.query;
  if (error || !code) {
    delete req.session.googleDriveOAuthState;
    return res.redirect(`${SETTINGS_URL}&drive_error=1`);
  }
  if (
    !state
    || !req.session.googleDriveOAuthState
    || state !== req.session.googleDriveOAuthState
  ) {
    delete req.session.googleDriveOAuthState;
    log.error('OAuth state mismatch');
    return res.redirect(`${SETTINGS_URL}&drive_error=1`);
  }
  delete req.session.googleDriveOAuthState;

  try {
    const database = getDb();
    await googleDriveStorage.handleCallback(database, code);
    return res.redirect(`${SETTINGS_URL}&drive_ok=1`);
  } catch (callbackError) {
    log.error('GET /callback error:', callbackError);
    return res.redirect(`${SETTINGS_URL}&drive_error=1`);
  }
});

router.post('/test', requireAdmin, validateRequest(), async (_req, res) => {
  try {
    const database = getDb();
    const data = await googleDriveStorage.testConnection(database);
    res.json({ data });
  } catch (error) {
    log.error('POST /test error:', error);
    sendStorageError(res, error);
  }
});

router.delete('/disconnect', requireAdmin, validateRequest(), (req, res) => {
  try {
    const database = getDb();
    googleDriveStorage.disconnect(database);
    res.json({ data: googleDriveStorage.getStatus(database) });
  } catch (error) {
    log.error('DELETE /disconnect error:', error);
    sendStorageError(res, error);
  }
});

export default router;
