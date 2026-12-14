/**
 * Module: Family Documents - shared helpers
 * Purpose: helpers and constants that more than one part of the documents routes uses.
 *          The routes are in storage, meta, folders and items; index.ts registers
 *          them on the one router.
 */

import * as db from '../../db.js';
import { createLogger } from '../../logger.js';
import { isAdminRequest } from '../../middleware/require-admin.js';
import { canManageDocument, visibleWhere } from '../../authorize/index.ts';
import { getAdapter as defaultGetDmsAdapter } from '../../services/dms/index.js';
import { STORAGE_CONFIG_CHANGED_MESSAGE, StorageError, stageDocumentUpload } from '../../services/document-storage.js';
import { MAX_UPLOAD_BYTES } from '../../utils/upload-limit.js';
import { remoteFailure } from '../../utils/http.js';

export let dmsAdapterFactory = defaultGetDmsAdapter;
export function _setDmsAdapterFactory(fn?: any) { dmsAdapterFactory = fn || defaultGetDmsAdapter; }

export const log = createLogger('Documents');

// Das Ablegen einer hochgeladenen Datei, austauschbar fuer test:documents-errors:
// dort verschwindet der Zielordner genau waehrend dieses await.
export let stageUpload = stageDocumentUpload;
export function _setStageUploadForTest(fn?: any) { stageUpload = fn || stageDocumentUpload; }

// External storage deletion yields back to Express between documents. Keep the
// exact previewed identities stable during that window so a later request
// cannot move a confirmed document or child folder out from under the batch.
// Yuvomi runs one Node process per instance; the database remains the durable
// source of truth, while these sets serialize in-flight route mutations.
export const activeFolderTreeDeletes = new Set();

export function deletionInProgress(res: any) {
  return res.status(409).json({
    error: 'The document folder is currently being deleted. Try again when the operation finishes.',
    code: 409,
    reason: 'FOLDER_DELETE_IN_PROGRESS',
  });
}

export const MAX_FILE_BYTES = MAX_UPLOAD_BYTES;

/**
 * A path id as the number the schema checked: plain decimal digits with an
 * optional minus, at most MAX_PATH_ID (validateRequest(), #2810). `0`, `-0`
 * and `-1` find no document (404); the folder routes keep their own 400 for
 * them. A leading zero reaches the row.
 * @param {any} req
 * @param {string} [name]
 * @returns {number}
 */
export function pathId(req: any, name: string = 'id'): number {
  return Number(req.params[name]);
}

export function userId(req: any) {
  return req.authUserId || req.session.userId;
}

// Schreiben darf, wer das Dokument angelegt hat, oder ein Admin. Die Regel steht
// neben der Sichtbarkeit in authorize/rows/documents.ts (#989).
export function mayManage(req: any, document: any) {
  return canManageDocument(document, { userId: userId(req), isAdmin: isAdminRequest(req) });
}

export function canSeeSql(alias: string = 'd') {
  return visibleWhere('documents', alias, '@userId');
}

/**
 * Abraeumen, wo ein Dokument den aktiven Bestand verlaesst: geloescht, im
 * Ordnerbaum mitgeloescht, oder archiviert. `reminders.entity_id` hat keinen
 * FK, also ist das explizit noetig - gleiches Muster wie
 * item-dates.js#removeTrackedDateReminders.
 */
export function removeDocumentExpiryReminder(documentId: number) {
  db.get().prepare(`
    DELETE FROM reminders WHERE entity_type = 'document_expiry' AND entity_id = ?
  `).run(documentId);
}

export function sendStorageError(res: any, error: any, fallbackMessage: string, { configText = false, adminDetail = false }: { configText?: boolean; adminDetail?: boolean } = {}) {
  if (!(error instanceof StorageError)) return false;
  // A change of the storage settings during an upload (#2946) is a 409 with
  // its own sentence: the client may send the upload again.
  const changed = error.storageCode === 'DOCUMENT_STORAGE_CONFIG_CHANGED';
  const status = error.storageCode === 'DOCUMENT_STORAGE_CONFIG_PROTECTED' || changed
    ? 409
    : (
        error.storageCode === 'DOCUMENT_STORAGE_INVALID_CONFIG'
        || error.storageCode === 'DOCUMENT_STORAGE_NOT_CONFIGURED'
      )
      ? 400
      : 502;
  // Phase 0 section H: the storage settings may show the service's own
  // sentence for a misconfiguration (400/409, `configText`). A failure of the
  // store itself (502) never carries its text - the WebDAV test wrote the
  // server's or fetch's message into it, with URL and status line - but its
  // class in `detail`, which the settings page shows the admin.
  // Only where the admin reads the answer (`adminDetail`: storage config and
  // connection test, #2622); a member uploading, previewing or deleting gets
  // the case without the class.
  const detail = status === 502 && adminDetail ? remoteFailure(error)?.detail : undefined;
  res.status(status).json({
    error: changed
      ? STORAGE_CONFIG_CHANGED_MESSAGE
      : configText && status !== 502 ? error.message : fallbackMessage,
    code: status,
    storage_code: error.storageCode,
    // Der Speicher hat nicht mitgespielt (#1909): ein Fall, den jeder Nutzer
    // beim Hochladen oder Loeschen erreicht, wenn WebDAV, Google Drive oder
    // der Mount ausfallen. Eine Fehlkonfiguration (400/409) bleibt ohne Grund.
    ...(status === 502 ? { reason: 'documents_storage_failed' } : {}),
    ...(detail ? { detail } : {}),
  });
  return true;
}

/**
 * Die Ordner, ueber die eine Baumfrage laeuft.
 *
 * DIE GANZE LISTE UND KEINE TEILABFRAGE: die geteilten Regeln
 * (public/shared/folder-tree.js) rechnen auf einer Liste, nicht auf einer
 * Verbindung - das ist der Preis dafuer, dass Browser und Server dieselbe
 * Regel benutzen statt zweier, die auseinanderlaufen. Er ist klein: die Tiefe
 * ist auf fuenf begrenzt, und ein Haushalt fuehrt Dutzende Ordner, nicht
 * Tausende.
 */
export function allFolders() {
  return db.get().prepare('SELECT id, name, parent_id FROM family_document_folders').all();
}
