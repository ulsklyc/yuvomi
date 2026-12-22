/**
 * Module: Family Documents - items
 * Purpose: the documents themselves: list, create, update, archive, thumbnail, preview,
 *          download and delete, plus GET /meta/options. ALLOWED_MIME lives here, next to the
 *          readDataUrlFile() check (lint UPLOAD-CONTENT). registerMetaRoutes and
 *          registerDocumentRoutes are called by index.ts on the one router.
 */

import { createHash } from 'node:crypto';
import * as db from '../../db.js';
import { withTx } from '../../db/tx.ts';
import { fetchThumbnail as fetchDriveThumbnail } from '../../services/google-drive-storage.js';
import { assertGatesNow, RefusedNowError } from '../../middleware/gate-now.js';
import { str, date as validateDate, num, collectErrors, MAX_TEXT, MAX_TITLE } from '../../api/formats.ts';
import { validateRequest } from '../../api/validate-request.ts';
import { sqlInList } from '../../utils/sql-in-list.ts';
import { subtreeIds } from '../../../public/shared/folder-tree.ts';
import { reminderDateBefore, reminderIsInThePast } from '../../utils/reminder-schedule.js';
import { isHouseholdMember, newNonMembers, nonMemberMessage } from '../../services/household-members.js';
import {
  DocumentDeletionInProgressError,
  documentDeleteIsActive,
  lockDocumentDeletes,
  sendDocumentDeletionConflict,
  unlockDocumentDeletes,
} from '../../services/document-deletion-lock.js';
import { ensureModuleFolder, isModuleFolderKey } from '../../services/document-folders.js';
import { refuseWhileRestoring } from '../../middleware/restore-gate.js';
import {
  StorageError,
  assertStagedTargetCurrent,
  cleanupStagedUpload,
  deleteDocumentContent,
  getActiveUploadBackend,
  readDocumentContent,
} from '../../services/document-storage.js';
import { MAX_UPLOAD_MB } from '../../utils/upload-limit.js';
import { readDataUrlFile } from '../../utils/data-url-file.js';
import { todayKey } from '../../utils/timezone.js';
import { isAdminRequest } from '../../middleware/require-admin.js';
import { DOCUMENT_CATEGORIES, DOCUMENT_STATUSES, DOCUMENT_VISIBILITIES } from '../../services/document-fields.js';
import {
  MAX_FILE_BYTES,
  activeFolderTreeDeletes,
  allFolders,
  canSeeSql,
  deletionInProgress,
  dmsAdapterFactory,
  log,
  mayManage,
  pathId,
  removeDocumentExpiryReminder,
  sendStorageError,
  stageUpload,
  userId,
} from './core.ts';

const ALLOWED_MIME = new Set([
  'application/pdf',
  'image/png',
  'image/jpeg',
  'image/webp',
  'text/plain',
  'text/csv',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
]);


function loadDmsAccount(id: number) {
  return db.get().prepare('SELECT * FROM dms_accounts WHERE id = ?').get(id);
}

class DmsDocumentUnavailableError extends Error {}

/** Der Zielordner verschwand, waehrend die Datei abgelegt wurde (#1909). */
class SelectedFolderGoneError extends Error {}
/**
 * Wer nach dem Ablegen der Datei nicht mehr in Frage kommt (#2947): in der
 * Freigabeliste oder als Person, um die es geht. Dieselbe 400 wie davor.
 */
class AccessStrangersError extends Error {
  strangers!: number[];
  /** @param {number[]} strangers */
  constructor(strangers: number[]) { super('access strangers'); this.strangers = strangers; }
}

function documentDeletionInProgress(res: any) {
  sendDocumentDeletionConflict(res, new DocumentDeletionInProgressError());
  return res;
}

// Nur diese Typen werden mit `Content-Disposition: inline` ausgeliefert. Bewusst
// eine zweite, engere Allowlist (zusätzlich zur Upload-Prüfung): Sie schützt den
// Preview-Endpunkt davor, jemals skriptfähige Inhalte (HTML, SVG) inline zu
// rendern — selbst falls ALLOWED_MIME künftig erweitert wird. Das Client-Pendant
// steht in public/utils/document-preview.ts; die beiden Listen bleiben bewusst
// unabhängig voneinander gepflegt, damit keine Frontend-Änderung mitentscheidet,
// was inline ausgeliefert wird.
const PREVIEWABLE_MIME = new Set([
  'application/pdf',
  'image/png',
  'image/jpeg',
  'image/webp',
  'text/plain',
  'text/csv',
]);

// Bild-Typen, die als kompaktes DMS-Thumbnail (Issue #533) inline ausgeliefert
// werden dürfen. Bewusst nur nicht-skriptfähige Rasterformate — SVG ist NICHT
// enthalten, da es Skripte ausführen könnte. Liefert das DMS etwas anderes
// (z. B. octet-stream), wird die Vorschau verworfen und der Client fällt auf das
// Kategorie-Icon zurück.
const THUMBNAIL_MIME = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
]);

function normalizeMime(value: unknown) {
  return String(value || '').split(';')[0].trim().toLowerCase();
}

// Effektiver MIME-Typ für Preview/Download. Manche DMS (Papra) liefern ihre Datei
// aus XSS-Schutz stets als application/octet-stream aus; in dem Fall ist der beim
// Verlinken gespeicherte spezifische MIME-Typ verlässlicher (Issue #451).
function effectiveMime(content: any, doc: any) {
  const live = normalizeMime(content.mime);
  const stored = normalizeMime(doc.mime_type);
  if (live && live !== 'application/octet-stream') return live;
  if (stored) return stored;
  return live || 'application/octet-stream';
}

const EXPIRY_REMINDER_MIN_DAYS = 0;
const EXPIRY_REMINDER_MAX_DAYS = 365;

/**
 * `expires_at` ist optional und einfach `undefined` (nicht mitgeschickt) vs.
 * `null`/`''` (bewusst geloescht) unterscheidbar - PATCH lässt ein Feld sonst
 * nicht einzeln weglassbar.
 */
function vExpiresAt(value: unknown) {
  if (value === undefined) return { value: undefined, error: null };
  if (value === null || value === '') return { value: null, error: null };
  return validateDate(value, 'Expiry date');
}

/**
 * 0-365, mirroring `inventory_item_dates.reminder_offset_days`. Anders als dort
 * gibt es hier keinen Default - `null`/nicht mitgeschickt heisst "keine
 * Erinnerung", nicht "30 Tage". Ein explizites `0` bleibt `0` (Range-Check
 * unterscheidet nicht per Wahrheitswert, sondern per `undefined`/`null`/`''`).
 */
function vExpiryReminderDays(value: unknown) {
  if (value === undefined) return { value: undefined, error: null };
  if (value === null || value === '') return { value: null, error: null };
  const parsed = num(value, 'Reminder lead time');
  if (parsed.error) return parsed;
  if (!Number.isInteger(parsed.value) || parsed.value! < EXPIRY_REMINDER_MIN_DAYS || parsed.value! > EXPIRY_REMINDER_MAX_DAYS) {
    return { value: null, error: `Reminder lead time must be an integer between ${EXPIRY_REMINDER_MIN_DAYS} and ${EXPIRY_REMINDER_MAX_DAYS}.` };
  }
  return { value: parsed.value, error: null };
}

/**
 * Die Person, um die es geht (#1705): eine aus der einen Mitgliederliste
 * (DECISIONS 4). `stored` bleibt gueltig, auch wenn die Person inzwischen kein
 * Mitglied mehr ist - sonst liesse sich das Dokument nicht mehr speichern, ohne
 * sie zu entfernen. Anders als `newNonMembers()` lehnt das auch ein Konto ab,
 * das es nicht gibt: der Fremdschluessel machte daraus sonst eine 500.
 * @param {ReturnType<typeof import('../../db.js').get>} database
 */
function vSubjectUserId(database: ReturnType<typeof db.get>, value: unknown, stored: number | null = null) {
  if (value === undefined) return { value: undefined, error: null };
  if (value === null || value === '') return { value: null, error: null };
  // A positive integer or its digits: the schema checked it (#2810).
  const subjectUserId = Number(value);
  if (subjectUserId !== stored && !isHouseholdMember(database, subjectUserId)) {
    return { value: null, error: nonMemberMessage([subjectUserId]) };
  }
  return { value: subjectUserId, error: null };
}

/**
 * Erinnerungs-Sync fuer den Ablauf eines Dokuments, identisches Muster wie
 * server/routes/inventory/items.js#syncReminder: bei jedem Schreiben erst
 * loeschen, dann - falls die Bedingungen greifen - neu anlegen. Eigentuemer ist
 * `created_by` (der Anlegende), nicht die gerade schreibende Person - gleiche
 * Regel wie bei den Inventar-Fristen.
 *
 * JE EMPFAENGER EINE ZEILE, BEI DERSELBEN PERSON EINE (#1705): die Ablegende und
 * die Person, um die es geht. Geschrieben wird ohne Blick auf die Sichtbarkeit.
 * Ob jemand das Dokument oeffnen darf, aendert sich auch ohne diesen Weg (der
 * Kalender gleicht Anhang-Rechte ab, ein Modulrecht faellt weg), also fragen
 * Zustellung und `/pending` (reminderTargetVisibleSql(), Modulrecht): eine
 * verborgene Zeile wartet, statt verloren zu gehen.
 */
function syncDocumentExpiryReminder(document: any) {
  const database = db.get();
  database.prepare(`
    DELETE FROM reminders WHERE entity_type = 'document_expiry' AND entity_id = ?
  `).run(document.id);

  if (!document.expires_at || document.expiry_reminder_days == null || !document.created_by) return;

  const remindAt = reminderDateBefore(document.expires_at, document.expiry_reminder_days);
  if (reminderIsInThePast(remindAt)) return;

  const insert = database.prepare(`
    INSERT INTO reminders (entity_type, entity_id, remind_at, created_by)
    VALUES ('document_expiry', ?, ?, ?)
  `);
  const recipients = new Set([document.created_by, document.subject_user_id].filter(Boolean));
  for (const recipient of recipients) insert.run(document.id, remindAt, recipient);
}

/**
 * Wem ein Dokument freigegeben werden soll und der dafuer nicht in Frage
 * kommt: wer kein Haushaltsmitglied ist (`newNonMembers`, ausser den schon
 * gespeicherten) und - seit #2810 - wer gar kein Konto hat. Eine solche id lief
 * bis dahin in `replaceAccess()` auf den Fremdschluessel und endete als 500;
 * jetzt nennt sie dieselbe 400 wie ein Nicht-Mitglied.
 * @param {ReturnType<typeof import('../../db.js').get>} database
 * @param {number[]} ids
 * @param {number[]} [stored]
 * @returns {number[]}
 */
function accessStrangers(database: ReturnType<typeof db.get>, ids: number[], stored: number[] = []) {
  const exists = database.prepare('SELECT 1 FROM users WHERE id = ?');
  const unknown = ids.filter((id) => !exists.get(id));
  return [...new Set([...unknown, ...newNonMembers(database, ids, { stored })])];
}

function parseMemberIds(value: unknown) {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.map((id) => Number(id)).filter((id) => Number.isInteger(id) && id > 0))];
}

// Der Satz und Grund je Befund von readDataUrlFile (#1909); der Ablauf selbst
// ist mit dem Termin-Anhang geteilt (server/utils/data-url-file.js, #2810).
const DATA_URL_REFUSALS = {
  shape: { error: 'File content must be a valid base64 data URL.' },
  type: { error: 'File type is not allowed.', reason: 'documents_file_type_not_allowed' },
  empty: { error: 'File content is empty.', reason: 'documents_file_empty' },
  size: { error: `File may be at most ${MAX_UPLOAD_MB} MB.` },
  content: { error: 'File content does not match its declared type.', reason: 'documents_file_content_mismatch' },
};

/**
 * @param {unknown} dataUrl
 * @returns {{ file: import('../../utils/data-url-file.js').DataUrlFile, error?: undefined, reason?: undefined }
 *   | { file?: undefined, error: string, reason?: string }}
 */
function parseDataUrl(dataUrl: unknown): { file?: any; error?: string; reason?: string } {
  const read = readDataUrlFile(String(dataUrl || ''), { allowed: ALLOWED_MIME, maxBytes: MAX_FILE_BYTES });
  return read.fault === null ? { file: read.file } : DATA_URL_REFUSALS[read.fault];
}

function documentSelect() {
  return `
    SELECT d.id, d.name, d.description, d.category, d.status, d.visibility,
           d.original_name, d.mime_type, d.file_size, d.storage_provider,
           d.storage_backend, d.storage_key, d.dms_account_id, d.external_url,
           d.external_meta, d.folder_id, d.created_by, d.created_at, d.updated_at,
           d.expires_at, d.expiry_reminder_days, d.subject_user_id,
           f.name AS folder_name,
           u.display_name AS creator_name, u.avatar_color AS creator_color,
           subject.display_name AS subject_name, subject.avatar_color AS subject_color,
           da.provider AS dms_provider,
           GROUP_CONCAT(a.user_id) AS allowed_member_ids
    FROM family_documents d
    LEFT JOIN family_document_folders f ON f.id = d.folder_id
    LEFT JOIN users u ON u.id = d.created_by
    LEFT JOIN users subject ON subject.id = d.subject_user_id
    LEFT JOIN dms_accounts da ON da.id = d.dms_account_id
    LEFT JOIN family_document_access a ON a.document_id = d.id
  `;
}

function normalizeDocument(row: any) {
  if (!row) return null;
  return {
    ...row,
    allowed_member_ids: row.allowed_member_ids
      ? row.allowed_member_ids.split(',').map((id: string) => Number(id)).filter(Boolean)
      : [],
  };
}

function getVisibleDocument(id: number, req: any, includeContent: boolean = false) {
  const columns = includeContent ? 'd.*' : 'd.id, d.created_by, d.visibility, d.description, d.folder_id, d.status, d.expires_at, d.expiry_reminder_days, d.subject_user_id';
  return db.get().prepare(`
    SELECT ${columns}
    FROM family_documents d
    WHERE d.id = @id AND ${canSeeSql('d')}
  `).get({ id, userId: userId(req) });
}

function replaceAccess(documentId: number | bigint, memberIds: number[]) {
  const database = db.get();
  database.prepare('DELETE FROM family_document_access WHERE document_id = ?').run(documentId);
  const insert = database.prepare('INSERT OR IGNORE INTO family_document_access (document_id, user_id) VALUES (?, ?)');
  for (const memberId of memberIds) insert.run(documentId, memberId);
}

function ensureFolder(key: any, name: any, actorId: number) {
  return ensureModuleFolder(db.get(), { key, name }, actorId);
}

/** @param {import('../../authorize/index.ts').Database} database */
async function resolveDocumentContent(database: ReturnType<typeof db.get>, document: any) {
  let dmsResolver;
  if (document.storage_backend === 'dms') {
    const account = loadDmsAccount(document.dms_account_id);
    if (!account) throw new DmsDocumentUnavailableError();
    dmsResolver = async () => dmsAdapterFactory(account).fetchContent(document.storage_key);
  }
  return readDocumentContent(database, document, { dmsResolver });
}

// Kompaktes Vorschaubild (Issue #533). Nur für DMS-verknüpfte Dokumente, deren
// Adapter Thumbnails liefert (Paperless). Wirft ThumbnailUnavailableError, wenn
// kein Bild erzeugt werden kann — der Client fällt dann auf das Icon zurück.
class ThumbnailUnavailableError extends Error {}

async function resolveDmsThumbnail(account: any, storageKey: string) {
  const adapter = dmsAdapterFactory(account);
  if (typeof adapter.fetchThumbnail !== 'function') throw new ThumbnailUnavailableError();
  const thumb = await adapter.fetchThumbnail(storageKey);
  const mime = normalizeMime(thumb?.mime);
  if (!thumb?.buffer?.length || !THUMBNAIL_MIME.has(mime)) throw new ThumbnailUnavailableError();
  return { buffer: thumb.buffer, mime };
}

// no-store wie beim Viewer: ein Vorschaubild zeigt die erste Seite eines
// Dokuments, und der Browser-Cache ueberlebt das Abmelden. Drive ist die
// Ausnahme, siehe sendDriveThumbnail().
function sendThumbnail(res: any, thumb: { buffer: Buffer; mime: string }, cacheControl = 'no-store') {
  res.setHeader('Content-Type', thumb.mime);
  res.setHeader('Content-Length', String(thumb.buffer.length));
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', cacheControl);
  res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'");
  res.end(thumb.buffer);
}

/**
 * Drive's own thumbnail (#2061). Cacheable like the recipe pictures (#2048):
 * `private, no-cache`, so every use comes back through sign-in and the
 * visibility check before a 304, and no other account is served the copy.
 *
 * THE ETAG COMES FROM THE ROW, not from the bytes, so a 304 costs no call to
 * Google. The row changes with every edit here; a file replaced in Drive
 * itself does not touch it, so the day is part of the tag and such a picture
 * is at most a day old.
 */
async function sendDriveThumbnail(req: any, res: any, doc: any) {
  const day = Math.floor(Date.now() / 86_400_000);
  const etag = `"${createHash('sha256').update(`${doc.id}|${doc.storage_key}|${doc.updated_at}|${day}`).digest('hex').slice(0, 32)}"`;
  const cacheControl = 'private, no-cache';
  if (req.get('If-None-Match') === etag) {
    res.setHeader('Cache-Control', cacheControl);
    res.setHeader('ETag', etag);
    return res.status(304).end();
  }
  let thumb = null;
  try {
    thumb = await fetchDriveThumbnail(db.get(), doc.storage_key);
  } catch (err: any) {
    // Not connected is one more way of having no thumbnail.
    if (err?.storageCode !== 'DOCUMENT_STORAGE_NOT_CONFIGURED') {
      // Only the status or code: a Google client error carries the request,
      // token included, and the link is a capability URL.
      log.warn(`Drive thumbnail of document ${doc.id} failed (${err?.status ?? err?.response?.status ?? err?.code ?? err?.name})`);
      return res.status(502).json({ error: 'Failed to load thumbnail.', code: 502 });
    }
  }
  if (!thumb) return res.status(415).json({ error: 'Thumbnail not available for this document.', code: 415 });
  res.setHeader('ETag', etag);
  sendThumbnail(res, thumb, cacheControl);
}

/**
 * Gibt es den Ordner, in den ein Dokument soll? Ein Ordner, der zwischen dem
 * Oeffnen des Dialogs und dem Speichern geloescht wurde, liess das Einfuegen
 * bis #1909 am Fremdschluessel scheitern - als 500. Jetzt ist es der Fall, den
 * der Dialog erklaert (der gewaehlte Ordner fehlt).
 */
function selectedFolderMissing(folderId: number | null | undefined) {
  if (folderId === null || folderId === undefined) return false;
  return !db.get().prepare('SELECT 1 FROM family_document_folders WHERE id = ?').get(folderId);
}

function selectedFolderGone(res: any) {
  return res.status(400).json({ error: 'Folder not found.', code: 400, reason: 'documents_selected_folder_not_found' });
}

// Die Wertelisten kommen aus server/services/document-fields.js, aus derselben
// Quelle liest das Schema (#2810): ein unbekannter Wert ist dort schon 400.
const CATEGORIES = DOCUMENT_CATEGORIES;
const VISIBILITIES = DOCUMENT_VISIBILITIES;
const STATUSES = DOCUMENT_STATUSES;

export function registerMetaRoutes(router: any) {
  router.get('/meta/options', validateRequest(), (req: any, res: any) => {
    const database = db.get();
    const dmsAccounts = database.prepare('SELECT id, name, provider FROM dms_accounts ORDER BY name COLLATE NOCASE').all();
    res.json({
      data: {
        categories: CATEGORIES,
        visibilities: VISIBILITIES,
        statuses: STATUSES,
        max_file_size: MAX_FILE_BYTES,
        allowed_mime_types: Array.from(ALLOWED_MIME),
        storage_providers: ['local', 'external'],
        active_upload_backend: getActiveUploadBackend(database),
        // Der Client blendet Deep-Links in die (admin-only) Dokument-Einstellungen
        // nur ein, wenn sie auch erreichbar sind - kein toter Link für Mitglieder.
        is_admin: isAdminRequest(req),
        dms_accounts: isAdminRequest(req) ? dmsAccounts : [],
      },
    });
  });
}

export function registerDocumentRoutes(router: any) {
  registerDocumentListCreateRoutes(router);
  registerDocumentUpdateRoutes(router);
  registerDocumentFileRoutes(router);
}

function registerDocumentListCreateRoutes(router: any) {
  router.get('/', validateRequest(), (req: any, res: any) => {
    // Every query value is the schema's check (#2810): `status` and `category`
    // from their lists, `folder_id` and `subject_user_id` positive integers,
    // `expiring` an integer from 0. An unknown value fell back on "no filter"
    // until v2.93; it is a 400 now. Left out is still no filter (`active` for
    // the status).
    const status = req.query.status ?? 'active';
    const category = req.query.category ?? null;
    const folderId = req.query.folder_id === undefined ? null : Number(req.query.folder_id);
    // `?expiring=<days>` - Dokumente, deren Ablauf innerhalb der naechsten N Tage
    // liegt oder bereits vergangen ist (dieselbe "faellig ODER ueberfaellig"-
    // Lesart wie der Chip von public/utils/date-status.ts).
    const expiringWithinDays = req.query.expiring === undefined ? null : Number(req.query.expiring);
    // Ein Filter ueber die sichtbaren Dokumente, kein Weg an ihnen vorbei: er
    // steht in derselben Abfrage wie `canSeeSql`. Nur fuer eine API-Anfrage; die
    // Seite filtert ihre geladene Liste im Browser (`matchesPerson`).
    const subjectUserId = req.query.subject_user_id === undefined ? null : Number(req.query.subject_user_id);

    /* EIN ORDNER ZEIGT AUCH, WAS UNTER IHM LIEGT (#785).
     *
     * In der flachen Ablage waren "Ordner" und "Filter" dasselbe. In einem
     * Baum ist die alte Antwort die falsche: wer "Wohnung" oeffnet und alle
     * zwoelf Dokumente in "Wohnung/Miete" abgelegt hat, saehe eine leere
     * Ansicht und muesste raten, wo sie sind.
     *
     * Die ids kommen als Liste in die Abfrage und nicht als rekursives CTE:
     * die Tiefe ist auf fuenf begrenzt, es sind also eine Handvoll Zeilen -
     * und die Liste wird ohnehin gebraucht, um zu erkennen, dass der Ordner
     * gar nicht existiert (dann darf die Antwort nicht stillschweigend ALLE
     * Dokumente zeigen, was ein blosses `IS NULL` taete).
     */
    let subtree = null;
    if (folderId !== null) {
      const exists = db.get().prepare('SELECT id FROM family_document_folders WHERE id = ?').get(folderId);
      subtree = exists ? [...subtreeIds(allFolders(), folderId)] : [folderId];
    }

    /* Benannte Platzhalter auch fuer die Liste: die uebrige Abfrage laeuft
     * ueber `@userId`/`@status`, und better-sqlite3 nimmt benannte und
     * positionelle Parameter nicht im selben Aufruf. */
    const folderList = sqlInList(subtree ?? [], 'folders');
    const folderClause = subtree
      ? `AND d.folder_id IN (${folderList.sql})`
      : '';
    const params = {
      userId: userId(req), status, category, expiringWithinDays, subjectUserId,
      // `expires_at` ist ein lokal eingegebener Kalendertag, kein Instant -
      // `date('now')` waere der UTC-Tag und oestlich von UTC am fruehen Abend,
      // westlich davon am fruehen Morgen der falsche (server/services/
      // task-scope.js hat dieselbe Falle). `todayKey()` bindet stattdessen den
      // Haushalts-Tagesschluessel als Parameter.
      today: todayKey(db.get()),
      ...(subtree ? { folders: folderList.param } : {}),
    };
    const expiringClause = expiringWithinDays !== null
      ? "AND d.expires_at IS NOT NULL AND date(d.expires_at) <= date(@today, '+' || @expiringWithinDays || ' days')"
      : '';
    const rows = db.get().prepare(`
      ${documentSelect()}
      WHERE ${canSeeSql('d')}
        AND d.status = @status
        AND (@category IS NULL OR d.category = @category)
        AND (@subjectUserId IS NULL OR d.subject_user_id = @subjectUserId)
        ${folderClause}
        ${expiringClause}
      GROUP BY d.id
      ORDER BY d.updated_at DESC
    `).all(params);
    res.json({ data: rows.map(normalizeDocument) });
  });

  router.post('/', validateRequest(), async (req: any, res: any) => {
    let stagedUpload: any;
    const database = db.get();
    try {
      const vName = str(req.body.name, 'Name', { max: MAX_TITLE });
      const vDescription = str(req.body.description, 'Description', { max: MAX_TEXT, required: false });
      const vOriginalName = str(req.body.original_name, 'Original filename', { max: MAX_TITLE });
      const vFolderName = str(req.body.folder_name, 'Folder name', { max: MAX_TITLE, required: false });
      const vExpiresAtField = vExpiresAt(req.body.expires_at);
      const vExpiryReminderDaysField = vExpiryReminderDays(req.body.expiry_reminder_days);
      const vSubjectField = vSubjectUserId(database, req.body.subject_user_id);
      const errors = collectErrors([vName, vDescription, vOriginalName, vFolderName, vExpiresAtField, vExpiryReminderDaysField, vSubjectField]);
      if (errors.length) return res.status(400).json({ error: errors.join(' '), code: 400 });

      // `folder_key` benennt den Systemordner eines Moduls, `folder_name` nur
      // seine Beschriftung. Ohne Schluessel legt eine aeltere App-Version weiter
      // ueber den Namen ab (Migration v157). Einen unbekannten Schluessel weist
      // seit #2810 das Schema ab; die Pruefung hier bleibt, weil der Schluessel
      // in ensureModuleFolder() eine Liste nachschlaegt.
      const folderKey = isModuleFolderKey(req.body.folder_key) ? req.body.folder_key : null;

      // `category` und `visibility` aus ihren Listen, `folder_id` als positive
      // Ganzzahl oder ihre Ziffern: das prueft das Schema davor (#2810). Bis
      // v2.93 wurde ein unbekannter Wert still zu `other` bzw. `family`.
      const category = req.body.category ?? 'other';
      const visibility = req.body.visibility ?? 'family';
      const selectedFolderId = req.body.folder_id !== undefined && req.body.folder_id !== null && req.body.folder_id !== ''
        ? Number(req.body.folder_id)
        : null;
      if (req.body.folder_id !== undefined && selectedFolderId !== null
          && activeFolderTreeDeletes.has(selectedFolderId)) {
        return deletionInProgress(res);
      }
      if (selectedFolderMissing(selectedFolderId)) return selectedFolderGone(res);
      const parsed = parseDataUrl(req.body.content_data);
      if (!parsed.file) {
        return res.status(400).json({ error: parsed.error, code: 400, ...(parsed.reason ? { reason: parsed.reason } : {}) });
      }
      const upload = parsed.file;

      const allowedIds = visibility === 'restricted' ? parseMemberIds(req.body.allowed_member_ids) : [];
      // Freigeben laesst sich ein neues Dokument nur Haushaltsmitgliedern (#1207).
      const strangers = accessStrangers(database, allowedIds);
      if (strangers.length) return res.status(400).json({ error: nonMemberMessage(strangers), code: 400 });
      stagedUpload = await stageUpload(database, {
        buffer: upload.buffer,
        mime: upload.mime,
        category,
        originalName: vOriginalName.value,
      });
      const row = withTx(database, () => {
        // NOCHMAL, OHNE YIELD DAZWISCHEN: die Pruefung oben lag vor dem await des
        // Ablegens, und dort kann ein anderes Loeschen den Ordner nehmen (Review
        // zu #1994). Erst hier ist das Ergebnis bis zum INSERT verbindlich.
        if (selectedFolderMissing(selectedFolderId)) throw new SelectedFolderGoneError();
        // Das Modul-Gate gilt am Schreiben (#2947): wer waehrend des Ablegens das
        // Schreibrecht an Dokumenten verlor, bekommt die Absage des Gates.
        assertGatesNow(database, req);
        // Ebenso das Ziel der Ablage (#2946): wurden die Speicher-Einstellungen
        // waehrend des Ablegens geaendert, stuende die Zeile hinter einer
        // Verbindung, die nicht mehr gilt. 409, die Datei raeumt der catch weg.
        assertStagedTargetCurrent(database, stagedUpload);
        // Und die Freigabeliste (#2947): wer waehrend des Ablegens aus dem
        // Haushalt fiel, bekommt keinen Zugriff, sondern dieselbe 400 wie vorher.
        const strangersNow = accessStrangers(database, allowedIds);
        if (strangersNow.length) throw new AccessStrangersError(strangersNow);
        // Ebenso die Person, um die es geht: dieselbe Pruefung wie vSubjectUserId().
        if (vSubjectField.value != null && !isHouseholdMember(database, vSubjectField.value)) {
          throw new AccessStrangersError([vSubjectField.value]);
        }
        const folderId = selectedFolderId ?? ensureFolder(folderKey, vFolderName.value, userId(req));
        const expiresAt = vExpiresAtField.value ?? null;
        const expiryReminderDays = vExpiryReminderDaysField.value ?? null;
        const subjectUserId = vSubjectField.value ?? null;
        const result = database.prepare(`
          INSERT INTO family_documents (
            name, description, category, visibility, folder_id, original_name,
            mime_type, file_size, content_data, storage_provider, storage_backend,
            storage_key, created_by, expires_at, expiry_reminder_days, subject_user_id
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          vName.value,
          vDescription.value,
          category,
          visibility,
          folderId,
          vOriginalName.value,
          upload.mime,
          upload.size,
          stagedUpload.content_data,
          stagedUpload.storage_provider,
          stagedUpload.storage_backend,
          stagedUpload.storage_key,
          userId(req),
          expiresAt,
          expiryReminderDays,
          subjectUserId
        );
        if (visibility === 'restricted') replaceAccess(result.lastInsertRowid, allowedIds);
        syncDocumentExpiryReminder({
          id: result.lastInsertRowid,
          expires_at: expiresAt,
          expiry_reminder_days: expiryReminderDays,
          created_by: userId(req),
          subject_user_id: subjectUserId,
        });
        return database.prepare(`
          ${documentSelect()}
          WHERE d.id = ?
          GROUP BY d.id
        `).get(result.lastInsertRowid);
      });
      res.status(201).json({ data: normalizeDocument(row) });
    } catch (err) {
      if (err instanceof StorageError && !stagedUpload) {
        log.error('POST / storage error:', err);
        return sendStorageError(res, err, 'Document storage upload failed.');
      }
      const folderGone = err instanceof SelectedFolderGoneError;
      // The staged file goes in every case, also before an unexpected error
      // goes on to the central error handler (#2810).
      if (stagedUpload) {
        try {
          await cleanupStagedUpload(database, stagedUpload);
        } catch (cleanupError) {
          log.error('POST / cleanup error after database failure:', cleanupError);
          return sendStorageError(
            res,
            cleanupError,
            'Document storage cleanup failed.'
          );
        }
      }
      if (folderGone) return selectedFolderGone(res);
      if (err instanceof AccessStrangersError) return res.status(400).json({ error: nonMemberMessage(err.strangers), code: 400 });
      if (err instanceof RefusedNowError) return err.respond(res);
      // A storage refusal after staging (#2946: the settings changed meanwhile),
      // answered once the staged file is gone.
      if (err instanceof StorageError) return sendStorageError(res, err, 'Document storage upload failed.');
      throw err;
    }
  });
}

function registerDocumentUpdateRoutes(router: any) {
  router.put('/:id', validateRequest(), (req: any, res: any) => {
    const database = db.get();
    const id = pathId(req);
    const existing = getVisibleDocument(id, req);
    if (!existing) return res.status(404).json({ error: 'Document not found.', code: 404, reason: 'documents_document_not_found' });
    if (!mayManage(req, existing)) return res.status(403).json({ error: 'Not authorized.', code: 403 });
    if (documentDeleteIsActive(id)) return documentDeletionInProgress(res);

    const vName = req.body.name !== undefined ? str(req.body.name, 'Name', { max: MAX_TITLE }) : { value: null } as { value: null; error: null };
    const vDescription = req.body.description !== undefined ? str(req.body.description, 'Description', { max: MAX_TEXT, required: false }) : { value: null } as { value: null; error: null };
    const vExpiresAtField = vExpiresAt(req.body.expires_at);
    const vExpiryReminderDaysField = vExpiryReminderDays(req.body.expiry_reminder_days);
    const vSubjectField = vSubjectUserId(database, req.body.subject_user_id, existing.subject_user_id);
    const errors = collectErrors([vName, vDescription, vExpiresAtField, vExpiryReminderDaysField, vSubjectField]);
    if (errors.length) return res.status(400).json({ error: errors.join(' '), code: 400 });

    // The lists and the folder id are the schema's checks (#2810); an unknown
    // value was ignored until v2.93. Left out still keeps what is stored.
    const category = req.body.category ?? null;
    const visibility = req.body.visibility ?? null;
    const status = req.body.status ?? null;
    const selectedFolderId = req.body.folder_id !== undefined && req.body.folder_id !== null && req.body.folder_id !== ''
      ? Number(req.body.folder_id)
      : null;
    if (req.body.folder_id !== undefined && selectedFolderId !== null
        && activeFolderTreeDeletes.has(selectedFolderId)) {
      return deletionInProgress(res);
    }
    if (selectedFolderMissing(selectedFolderId)) return selectedFolderGone(res);
    // The schema requires `allowed_member_ids` on PUT (full representation,
    // #2810): replaceAccess() below always replaces the list, and left out it
    // emptied a restricted document's access silently.
    const allowedIds = (visibility || existing.visibility) === 'restricted' ? parseMemberIds(req.body.allowed_member_ids) : [];
    // Neu freigeben laesst sich nur Haushaltsmitgliedern (#1207). Wer schon
    // freigegeben ist - auch Hauspersonal oder ein Gast -, bleibt speicherbar.
    // Geprueft vor dem UPDATE: eine abgelehnte Anfrage aendert nichts.
    const storedAccess = database.prepare('SELECT user_id FROM family_document_access WHERE document_id = ?')
      .all(id).map((row: any) => row.user_id);
    const strangers = accessStrangers(database, allowedIds, storedAccess);
    if (strangers.length) return res.status(400).json({ error: nonMemberMessage(strangers), code: 400 });
    const expiresAt = req.body.expires_at !== undefined ? vExpiresAtField.value : existing.expires_at;
    const expiryReminderDays = req.body.expiry_reminder_days !== undefined ? vExpiryReminderDaysField.value : existing.expiry_reminder_days;
    const subjectUserId = req.body.subject_user_id !== undefined ? vSubjectField.value : existing.subject_user_id;
    db.get().prepare(`
      UPDATE family_documents
      SET name = COALESCE(?, name),
          description = ?,
          category = COALESCE(?, category),
          visibility = COALESCE(?, visibility),
          status = COALESCE(?, status),
          folder_id = ?,
          expires_at = ?,
          expiry_reminder_days = ?,
          subject_user_id = ?
      WHERE id = ?
    `).run(
      req.body.name !== undefined ? vName.value : null,
      req.body.description !== undefined ? vDescription.value : existing.description,
      category,
      visibility,
      status,
      req.body.folder_id !== undefined ? selectedFolderId : existing.folder_id,
      expiresAt,
      expiryReminderDays,
      subjectUserId,
      id
    );
    replaceAccess(id, allowedIds);

    // Ein archiviertes Dokument darf nicht mehr nagen (ein archiviertes
    // Passfoto etwa) - dieselbe Teardown-Regel wie DELETE/Ordner-Loeschen.
    const finalStatus = status ?? existing.status;
    if (finalStatus === 'archived') {
      removeDocumentExpiryReminder(id);
    } else {
      syncDocumentExpiryReminder({
        id, expires_at: expiresAt, expiry_reminder_days: expiryReminderDays, created_by: existing.created_by, subject_user_id: subjectUserId,
      });
    }

    const row = db.get().prepare(`${documentSelect()} WHERE d.id = ? GROUP BY d.id`).get(id);
    res.json({ data: normalizeDocument(row) });
  });

  router.patch('/:id/archive', validateRequest(), (req: any, res: any) => {
    const id = pathId(req);
    const existing = getVisibleDocument(id, req);
    if (!existing) return res.status(404).json({ error: 'Document not found.', code: 404, reason: 'documents_document_not_found' });
    if (!mayManage(req, existing)) return res.status(403).json({ error: 'Not authorized.', code: 403 });
    if (documentDeleteIsActive(id)) return documentDeletionInProgress(res);
    const status = req.body.archived === false ? 'active' : 'archived';
    db.get().prepare('UPDATE family_documents SET status = ? WHERE id = ?').run(status, id);
    // Ein archiviertes Dokument darf nicht mehr nagen (ein archiviertes
    // Passfoto etwa). Reaktivieren stellt die Erinnerung wieder her, falls die
    // Ablauf-Angaben noch stehen.
    if (status === 'archived') {
      removeDocumentExpiryReminder(id);
    } else {
      syncDocumentExpiryReminder({
        id,
        expires_at: existing.expires_at,
        expiry_reminder_days: existing.expiry_reminder_days,
        created_by: existing.created_by,
        subject_user_id: existing.subject_user_id,
      });
    }
    res.json({ data: { id, status } });
  });
}

function registerDocumentFileRoutes(router: any) {
  // The Drive branch loads the Google client, whose `tokens` listener stores a
  // renewed token after the await (#1551): the same restore rule as below.
  router.get('/:id/thumbnail', refuseWhileRestoring, validateRequest(), async (req: any, res: any) => {
    try {
      const id = pathId(req);
      const doc = getVisibleDocument(id, req, true);
      if (!doc) return res.status(404).json({ error: 'Document not found.', code: 404 });
      if (doc.storage_backend === 'google_drive') return await sendDriveThumbnail(req, res, doc);
      if (doc.storage_backend !== 'dms') {
        return res.status(415).json({ error: 'Thumbnail not available for this document.', code: 415 });
      }
      const account = loadDmsAccount(doc.dms_account_id);
      if (!account) return res.status(404).json({ error: 'Linked DMS account is gone.', code: 404 });
      const thumb = await resolveDmsThumbnail(account, doc.storage_key);
      sendThumbnail(res, thumb);
    } catch (err) {
      if (err instanceof ThumbnailUnavailableError) {
        return res.status(415).json({ error: 'Thumbnail not available for this document.', code: 415 });
      }
      log.error('GET /:id/thumbnail error:', err);
      res.status(502).json({ error: 'Failed to load thumbnail.', code: 502 });
    }
  });

  // Preview und Download lesen ein Drive-Dokument ueber den Google-Client, dessen
  // `tokens`-Listener ein erneuertes Token nach dem Warten speichert: waehrend
  // eines Restores 503, sonst festgehalten wie eine schreibende Anfrage (#1551).
  router.get('/:id/preview', refuseWhileRestoring, validateRequest(), async (req: any, res: any) => {
    try {
      const id = pathId(req);
      const doc = getVisibleDocument(id, req, true);
      if (!doc) return res.status(404).json({ error: 'Document not found.', code: 404 });
      const content = await resolveDocumentContent(db.get(), doc);
      const rawMime = effectiveMime(content, doc);
      // Inline-Auslieferung nur für nicht-skriptfähige Typen. Alles andere kann über
      // /download (als attachment) geholt werden.
      if (!PREVIEWABLE_MIME.has(rawMime)) {
        return res.status(415).json({ error: 'Preview not supported for this file type.', code: 415 });
      }
      const filename = encodeURIComponent((doc.original_name || `${doc.id}`).replace(/[/\\]/g, '_'));
      res.setHeader('Content-Type', rawMime);
      res.setHeader('Content-Length', String(content.buffer.length));
      res.setHeader('Content-Disposition', `inline; filename="${filename}"`);
      // no-store statt private, max-age: der Viewer zeigt Arztbriefe und Ausweise,
      // und der Browser-Cache ueberlebt das Abmelden. Ein Dokument soll nach dem
      // Schliessen nicht als Kopie auf dem Geraet liegen bleiben.
      res.setHeader('Cache-Control', 'no-store');
      // Defense-in-Depth: MIME-Sniffing unterbinden und jegliche Skriptausführung im
      // Antwortdokument verbieten, falls ein Inhalt je fehlklassifiziert würde.
      res.setHeader('X-Content-Type-Options', 'nosniff');
      // Chromium rendert PDFs über den internen Plugin-Viewer, der same-origin-Ressourcen
      // und Inline-Styles benötigt. Ein `default-src 'none'` blockiert diesen Viewer komplett
      // ("This page was blocked by Chrome"). Da `nosniff` + fester Content-Type application/pdf
      // jede HTML/JS-Ausführung verhindern, ist die gelockerte Policy für PDFs unbedenklich.
      if (rawMime === 'application/pdf') {
        res.setHeader('Content-Security-Policy', "default-src 'self'; style-src 'unsafe-inline'; object-src 'self'");
      } else {
        res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'");
      }
      res.end(content.buffer);
    } catch (err) {
      if (err instanceof DmsDocumentUnavailableError) {
        return res.status(404).json({ error: 'Linked DMS account is gone.', code: 404 });
      }
      if (!(err instanceof StorageError)) throw err;
      log.error('GET /:id/preview storage error:', err);
      sendStorageError(res, err, 'Document storage read failed.');
    }
  });

  router.get('/:id/download', refuseWhileRestoring, validateRequest(), async (req: any, res: any) => {
    try {
      const id = pathId(req);
      const doc = getVisibleDocument(id, req, true);
      if (!doc) return res.status(404).json({ error: 'Document not found.', code: 404 });
      const content = await resolveDocumentContent(db.get(), doc);
      const rawMime = effectiveMime(content, doc);
      const filename = encodeURIComponent((doc.original_name || `${doc.id}`).replace(/[/\\]/g, '_'));
      res.setHeader('Content-Type', rawMime);
      res.setHeader('Content-Length', String(content.buffer.length));
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.end(content.buffer);
    } catch (err) {
      if (err instanceof DmsDocumentUnavailableError) {
        return res.status(404).json({ error: 'Linked DMS account is gone.', code: 404 });
      }
      if (!(err instanceof StorageError)) throw err;
      log.error('GET /:id/download storage error:', err);
      sendStorageError(res, err, 'Document storage read failed.');
    }
  });

  router.delete('/:id', validateRequest(), async (req: any, res: any) => {
    let lockedId: number | null = null;
    try {
      const id = pathId(req);
      const existing = getVisibleDocument(id, req, true);
      if (!existing) return res.status(404).json({ error: 'Document not found.', code: 404, reason: 'documents_document_not_found' });
      if (!mayManage(req, existing)) return res.status(403).json({ error: 'Not authorized.', code: 403 });
      if (documentDeleteIsActive(id)) return documentDeletionInProgress(res);
      lockDocumentDeletes([id]);
      lockedId = id;
      const database = db.get();
      await deleteDocumentContent(database, existing);
      database.prepare('DELETE FROM family_documents WHERE id = ?').run(id);
      removeDocumentExpiryReminder(id);
      res.status(204).end();
    } catch (err) {
      if (!(err instanceof StorageError)) throw err;
      log.error('DELETE /:id storage error:', err);
      sendStorageError(res, err, 'Document storage delete failed.');
    } finally {
      // Also when the error goes on to the central handler (#2810).
      if (lockedId !== null) unlockDocumentDeletes([lockedId]);
    }
  });
}
