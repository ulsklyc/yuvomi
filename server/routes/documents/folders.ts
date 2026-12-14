/**
 * Module: Family Documents - folders
 * Purpose: the folder tree: list, delete impact, create, rename or move, and delete
 *          (with or without its documents). registerFolderRoutes is called by index.ts on the one router.
 */

import { createHmac, randomBytes } from 'node:crypto';
import * as db from '../../db.js';
import { str, MAX_TITLE } from '../../api/formats.ts';
import { isAdminRequest } from '../../middleware/require-admin.js';
import { validateRequest } from '../../api/validate-request.ts';
import { sqlInList } from '../../utils/sql-in-list.ts';
import { budgetDetailsVisibleWhere, mayReadModule, resolveBudgetMode, visibleWhere } from '../../authorize/index.ts';
import { documentDeleteIsActive, lockDocumentDeletes, unlockDocumentDeletes } from '../../services/document-deletion-lock.js';
import { StorageError, deleteDocumentContent } from '../../services/document-storage.js';
import { subtreeIds, folderMoveIssue, MAX_FOLDER_DEPTH } from '../../../public/shared/folder-tree.js';
import {
  activeFolderTreeDeletes,
  allFolders,
  deletionInProgress,
  log,
  mayManage,
  pathId,
  removeDocumentExpiryReminder,
  userId,
} from './core.ts';

const folderDeleteSnapshotKey = process.env.SESSION_SECRET || randomBytes(32);

/**
 * Die Dokumente eines Zweigs, die diese Person sieht - fuer Vorschau und
 * DELETE dieselbe Abfrage, damit beide ueber dieselbe Menge urteilen.
 * content_data bleibt bewusst draussen: Legacy-BLOBs koennen bis zum
 * Uploadlimit gross sein, fuer das Loeschen braucht der Storage-Adapter aber
 * nur Backend und Key.
 */
function visibleFolderDocuments(req: any, folderIds: number[]) {
  const folderList = sqlInList(folderIds, 'folders');
  return db.get()
    .prepare(`
      SELECT d.id, d.name, d.storage_backend, d.storage_key, d.created_by
      FROM family_documents d
      WHERE d.folder_id IN (${folderList.sql})
        AND ${visibleWhere('documents', 'd', '@userId')}
      ORDER BY d.id ASC
    `)
    .all({ folders: folderList.param, userId: userId(req) });
}

/** Bind a destructive confirmation to exact folder and document identities. */
function folderDeleteSnapshot(folderIds: number[], documentIds: number[], linkedState: any) {
  const numericSort = (a: number, b: number) => a - b;
  const payload = JSON.stringify({
    folders: Array.from(folderIds || [], Number).sort(numericSort),
    documents: Array.from(documentIds || [], Number).sort(numericSort),
    links: linkedState,
  });
  return createHmac('sha256', folderDeleteSnapshotKey)
    .update('yuvomi:folder-delete:v1\0')
    .update(payload)
    .digest('hex');
}

/**
 * Die Verknuepfungen, die das Loeschen der sichtbaren Dokumente mitnimmt -
 * exakt, als IDs, damit der Snapshot sie binden kann.
 *
 * NUR, WAS DIE FRAGENDE PERSON IN DEM ANDEREN MODUL SIEHT. Die Vorschau zaehlte
 * jede Verknuepfung ohne Blick auf das Modul: ein Mitglied mit `budget: none`
 * oder ein Token mit nur `documents:read` erfuhr, wie viele Buchungen,
 * Aufgaben oder Termine an einem Dokument haengen, und wer das Modul lesen
 * durfte, erfuhr von Verknuepfungen aus fremden privaten Terminen und
 * Aufgaben - und der Snapshot aenderte sich mit ihnen. Jetzt gilt je Modul:
 *   - ohne Leserecht (Sitzung UND Token-Scope, `mayReadModule()`) steht dort
 *     `null` - nicht erzaehlt, nicht 0 (wie `attachments` seit #1358);
 *   - mit Leserecht zaehlt nur, was die Leseregel des Moduls zeigt: Termine
 *     und Aufgaben ueber `visibilityWhere()` (Termine dazu nur aus geteilten
 *     oder eigenen Abos, wie GET /calendar), Buchungen ueber
 *     `budgetDetailsVisibleWhere()` (eine maskierte Buchung zeigt keine
 *     Belege), Ausgabengruppen samt Ausgaben und Ausgleichen nur fuer
 *     Mitglieder der Gruppe oder Admins (`requireGroupAccess()`). Besuche und
 *     Inventar gehoeren dem Haushalt und kennen keine Zeilen-Sichtbarkeit.
 * Die geteilten Ausgaben haengen am Modulrecht `budget` (scopes.js).
 */
function folderDeleteLinkedState(req: any, documentIds: number[]) {
  const documentList = sqlInList(documentIds, 'documents');
  const ids = (sql: string) => (documentIds.length
    ? db.get().prepare(sql).all({ documents: documentList.param, userId: userId(req) }).map((row: any) => row.identity)
    : []);
  const reads = (moduleKey: string) => mayReadModule(req, moduleKey);
  const groupVisible = (column: string) => (isAdminRequest(req) ? '1=1' : `EXISTS (
    SELECT 1 FROM expense_group_members gm WHERE gm.group_id = ${column} AND gm.user_id = @userId
  )`);
  const readsCalendar = reads('calendar');
  const readsBudget = reads('budget');
  const readsTasks = reads('tasks');
  return {
    calendar_events: readsCalendar ? ids(`
      SELECT e.id AS identity FROM calendar_events e
       WHERE e.attachment_document_id IN (${documentList.sql})
         AND ${visibleWhere('ics_subscriptions', 'e', '@userId')}
         AND ${visibleWhere('events', 'e', '@userId')}
       ORDER BY e.id
    `) : null,
    housekeeping_work_sessions: reads('housekeeping') ? ids(`
      SELECT h.id AS identity FROM housekeeping_work_sessions h
       WHERE h.receipt_document_id IN (${documentList.sql})
       ORDER BY h.id
    `) : null,
    expense_groups: readsBudget ? ids(`
      SELECT g.id AS identity FROM expense_groups g
       WHERE g.avatar_document_id IN (${documentList.sql}) AND ${groupVisible('g.id')}
       ORDER BY g.id
    `) : null,
    settlements: readsBudget ? ids(`
      SELECT s.id AS identity FROM settlements s
       WHERE s.proof_document_id IN (${documentList.sql}) AND ${groupVisible('s.group_id')}
       ORDER BY s.id
    `) : null,
    expense_attachments: readsBudget ? ids(`
      SELECT a.id AS identity FROM expense_attachments a
        JOIN expenses x ON x.id = a.expense_id
       WHERE a.document_id IN (${documentList.sql}) AND ${groupVisible('x.group_id')}
       ORDER BY a.id
    `) : null,
    task_documents: readsTasks ? ids(`
      SELECT printf('%d:%d', td.task_id, td.document_id) AS identity FROM task_documents td
        JOIN tasks t ON t.id = td.task_id
       WHERE td.document_id IN (${documentList.sql})
         AND ${visibleWhere('tasks', 't', '@userId')}
       ORDER BY identity
    `) : null,
    budget_entry_attachments: readsBudget ? ids(`
      SELECT a.id AS identity FROM budget_entry_attachments a
        JOIN budget_entries b ON b.id = a.entry_id
       WHERE a.document_id IN (${documentList.sql})
         AND ${budgetDetailsVisibleWhere('b', '@userId', { mode: resolveBudgetMode(db.get()) })}
       ORDER BY a.id
    `) : null,
    inventory_item_documents: reads('inventory') ? ids(`
      SELECT i.id AS identity FROM inventory_item_documents i
       WHERE i.document_id IN (${documentList.sql})
       ORDER BY i.id
    `) : null,
  };
}

/** Die Zaehler der Vorschau; ein Modul ohne Leserecht bleibt `null`. */
function folderDeleteLinkedRecords(state: any) {
  const count = (...lists: any[]) => (lists.some((list) => list === null)
    ? null
    : lists.reduce((sum, list) => sum + list.length, 0));
  return {
    calendar: count(state.calendar_events),
    housekeeping: count(state.housekeeping_work_sessions),
    split_expenses: count(state.expense_groups, state.settlements, state.expense_attachments),
    tasks: count(state.task_documents),
    budget: count(state.budget_entry_attachments),
    inventory: count(state.inventory_item_documents),
  };
}

/**
 * Die Absage der Baumpruefung als Antwortrumpf. Was ein Nutzer erreicht, nennt
 * seinen Fall (#1909): der gewaehlte Elternordner wurde inzwischen geloescht,
 * oder der Zweig waere zu tief. "In sich selbst" bietet die Auswahl gar nicht
 * an - das erreicht nur ein Aufrufer der API und bleibt ohne Grund.
 */
const MOVE_ISSUES = {
  'self':           { error: 'A folder cannot be inside itself.' },
  'descendant':     { error: 'A folder cannot be moved into its own subfolder.' },
  'missing-parent': { error: 'Parent folder not found.', reason: 'documents_selected_folder_not_found' },
  'too-deep':       {
    error: `Folders can be nested at most ${MAX_FOLDER_DEPTH} levels deep.`,
    reason: 'documents_folder_too_deep',
    params: { limit: MAX_FOLDER_DEPTH },
  },
};

/**
 * Darf dieser Ordner dorthin? Gibt den Rumpf der Absage, oder null.
 * @returns {{ error: string, reason?: string, params?: object }|null}
 */
function folderMoveError(folderId: number | null, parentId: number | null) {
  const issue = folderMoveIssue(allFolders(), folderId, parentId);
  return issue ? MOVE_ISSUES[issue] : null;
}

/**
 * Liest `parent_id` aus einem Request-Body: eine positive Ganzzahl oder ihre
 * Ziffern, oder null - das prueft das Schema davor (#2810).
 * @param {unknown} value
 * @returns {number|null}
 */
function parentId(value: unknown) {
  if (value === undefined || value === null || value === '') return null;
  return Number(value);
}

/** Die Spalten, die eine Ordner-Antwort traegt - eine Schreibweise fuer alle Wege. */
const FOLDER_COLUMNS = 'id, name, parent_id, module_key, created_by, created_at, updated_at';

export function registerFolderRoutes(router: any) {
  registerFolderListRoutes(router);
  registerFolderDeleteRoute(router);
}

function registerFolderListRoutes(router: any) {
  router.get('/folders', validateRequest(), (_req: any, res: any) => {
    // Flach mit `parent_id`, nicht verschachtelt: der Baum wird im Browser
    // gebaut, weil dort ohnehin die Zaehler und der aufgeklappte Zustand
    // dazukommen. Eine geschachtelte Antwort waere derselbe Inhalt in einer
    // Form, die der Client wieder auseinandernehmen muss.
    //
    // Die Sortierung ist die Geschwisterfolge - der Aufbau haengt sie unter
    // ihre Eltern, die Reihenfolge innerhalb einer Ebene steht damit schon
    // hier fest und nicht in zwei Clients verschieden.
    const rows = db.get().prepare(`
      SELECT id, name, parent_id, module_key, created_by, created_at, updated_at
      FROM family_document_folders
      ORDER BY name COLLATE NOCASE ASC
    `).all();
    res.json({ data: rows });
  });

  router.get('/folders/:id/delete-impact', validateRequest(), (req: any, res: any) => {
    const id = pathId(req);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ error: 'Invalid folder id.', code: 400 });
    }
    const existing = db.get().prepare('SELECT id FROM family_document_folders WHERE id = ?').get(id);
    if (!existing) return res.status(404).json({ error: 'Folder not found.', code: 404, reason: 'documents_folder_not_found' });

    const subtree = [...subtreeIds(allFolders(), id)];
    const visibleDocuments = visibleFolderDocuments(req, subtree);
    // AUCH DAS URTEIL SIEHT NUR DAS SICHTBARE (#1358). `can_delete_documents`
    // fragte, ob ALLE Dokumente im Zweig sichtbar sind - fuer einen Admin, der
    // jedes sichtbare Dokument loeschen darf, hiess `false` genau: hier liegt
    // ein privates Dokument, das du nicht siehst. Die Vorschau ist mit und
    // ohne unsichtbares Dokument dieselbe, und das DELETE ebenso: es loescht
    // nur das Sichtbare, ein unsichtbares Dokument verliert nur den Ordner.
    const canDeleteDocuments = visibleDocuments.every((document: any) => mayManage(req, document));

    // DER SNAPSHOT DECKT NUR, WAS DIE FRAGENDE PERSON SIEHT (#1355). Ueber
    // alle Dokumente gebildet, aenderte er sich mit jedem unsichtbaren
    // Dokument, das in den Zweig kam, ging oder verknuepft wurde - zweimal
    // fragen verriet Aktivitaet an fremden privaten Dokumenten. Dasselbe gilt
    // fuer die Verknuepfungen: nur aus lesbaren Modulen, nur sichtbare
    // Datensaetze (folderDeleteLinkedState).
    const visibleIds = visibleDocuments.map((document: any) => document.id);
    const visibleLinkedState = folderDeleteLinkedState(req, visibleIds);
    res.json({ data: {
      id,
      removed_folders: subtree.length,
      documents: visibleDocuments.length,
      can_delete_documents: canDeleteDocuments,
      linked_records: folderDeleteLinkedRecords(visibleLinkedState),
      snapshot: folderDeleteSnapshot(subtree, visibleIds, visibleLinkedState),
    } });
  });

  router.post('/folders', validateRequest(), (req: any, res: any) => {
    try {
      const vName = str(req.body.name, 'Name', { max: MAX_TITLE });
      if (vName.error) return res.status(400).json({ error: vName.error, code: 400 });
      const parent = parentId(req.body.parent_id);
      if (parent !== null && activeFolderTreeDeletes.has(parent)) {
        return deletionInProgress(res);
      }

      const moveError = folderMoveError(null, parent);
      if (moveError) return res.status(400).json({ ...moveError, code: 400 });

      const result = db.get().prepare('INSERT INTO family_document_folders (name, parent_id, created_by) VALUES (?, ?, ?)')
        .run(vName.value, parent, userId(req));
      const row = db.get().prepare(`SELECT ${FOLDER_COLUMNS} FROM family_document_folders WHERE id = ?`)
        .get(result.lastInsertRowid);
      res.status(201).json({ data: row });
    } catch (err: any) {
      if (err.message?.includes('UNIQUE constraint')) {
        // Der Name kollidiert ab jetzt nur noch mit den GESCHWISTERN (Migration
        // v164) - "Rechnungen" darf unter "Auto" und unter "Wohnung" stehen.
        return res.status(409).json({ error: 'A folder with this name already exists here.', code: 409, reason: 'documents_folder_exists' });
      }
      throw err;
    }
  });

  router.put('/folders/:id', validateRequest(), (req: any, res: any) => {
    try {
      const id = pathId(req);
      if (!Number.isInteger(id) || id <= 0) {
        return res.status(400).json({ error: 'Invalid folder id.', code: 400 });
      }
      if (activeFolderTreeDeletes.has(id)) return deletionInProgress(res);
      const existing = db.get().prepare('SELECT id, name, parent_id FROM family_document_folders WHERE id = ?').get(id);
      if (!existing) return res.status(404).json({ error: 'Folder not found.', code: 404, reason: 'documents_folder_not_found' });

      // Umbenennen und Verschieben sind derselbe Schreibvorgang, und beide sind
      // einzeln weglassbar: ein Feld, das nicht mitkommt, ist keine Ansage.
      // Ohne diese Trennung nimmt ein reines Umbenennen den Ordner an die Wurzel
      // mit, weil `parent_id` dann als "nicht gesetzt" gelesen wuerde.
      let name = existing.name;
      if (req.body.name !== undefined) {
        const vName = str(req.body.name, 'Name', { max: MAX_TITLE });
        if (vName.error) return res.status(400).json({ error: vName.error, code: 400 });
        name = vName.value;
      }

      let parent = existing.parent_id;
      if (req.body.parent_id !== undefined) {
        const newParent = parentId(req.body.parent_id);
        if (newParent !== null && activeFolderTreeDeletes.has(newParent)) {
          return deletionInProgress(res);
        }
        const moveError = folderMoveError(id, newParent);
        if (moveError) return res.status(400).json({ ...moveError, code: 400 });
        parent = newParent;
      }

      db.get().prepare('UPDATE family_document_folders SET name = ?, parent_id = ? WHERE id = ?')
        .run(name, parent, id);
      const row = db.get().prepare(`SELECT ${FOLDER_COLUMNS} FROM family_document_folders WHERE id = ?`).get(id);
      res.json({ data: row });
    } catch (err: any) {
      if (err.message?.includes('UNIQUE constraint')) {
        return res.status(409).json({ error: 'A folder with this name already exists here.', code: 409, reason: 'documents_folder_exists' });
      }
      throw err;
    }
  });
}

function registerFolderDeleteRoute(router: any) {
  router.delete('/folders/:id', validateRequest(), async (req: any, res: any) => {
    let deletionLock: { folderIds: number[]; documentIds: number[] } | null = null;
    try {
      const database = db.get();
      const id = pathId(req);
      if (!Number.isInteger(id) || id <= 0) {
        return res.status(400).json({ error: 'Invalid folder id.', code: 400 });
      }
      // `documents` (unfile|delete), the expected counts (integers from 0) and
      // the snapshot (64 hex digits) are the schema's checks (#2810).
      const documentAction = req.query.documents || 'unfile';
      const expectedCount = (value: unknown) => (value === undefined ? null : Number(value));
      const expectedDocuments = expectedCount(req.query.expected_documents);
      const expectedFolders = expectedCount(req.query.expected_folders);
      const expectedSnapshot = req.query.expected_snapshot === undefined
        ? null
        : String(req.query.expected_snapshot);
      const existing = db.get().prepare('SELECT id FROM family_document_folders WHERE id = ?').get(id);
      if (!existing) return res.status(404).json({ error: 'Folder not found.', code: 404, reason: 'documents_folder_not_found' });

      // WAS MITGEHT, WIRD VORHER GEZAEHLT UND NICHT NUR GELOESCHT. Ein Ordner
      // nimmt seinen ganzen Teilbaum mit (ON DELETE CASCADE, Migration v164),
      // und wer ihn loescht, sieht in der Seitenleiste nur die zugeklappte
      // Wurzel - die Antwort sagt deshalb, was verschwunden ist, damit die
      // Oberflaeche vorher fragen kann.
      //
      // Ohne explizite Dokument-Aktion bleibt der kompatible sichere Default:
      // folder_id traegt ON DELETE SET NULL und die Dokumente landen unter
      // "ohne Ordner". `documents=delete` ist eine eigene, vorab bestaetigte
      // Aktion und loescht Inhalt plus Zeile nacheinander.
      //
      // BEIDE MODI SEHEN NUR DAS SICHTBARE. Ein Dokument, das die Person nicht
      // sieht, wird nie gelesen, gezaehlt, gesperrt oder geloescht - es verliert
      // mit dem Ordner nur seine Ordnerbindung, im destruktiven Modus genau wie
      // beim Entordnen. Bis dahin verweigerte `documents=delete` einen Zweig mit
      // unsichtbarem Dokument (403 FOLDER_DOCUMENTS_NOT_MANAGEABLE), und jede
      // Absage, die an einem unsichtbaren Dokument haengt, sagt, dass es da ist:
      // vor dem Snapshot-Vergleich stand sie 403 gegen 409, danach waere es 403
      // gegen 200 gewesen. Der Schutz aus DECISIONS.md Eintrag 1 bleibt: ein
      // unsichtbares Dokument loescht auch ein Admin ueber einen Ordner nie.
      const subtree = [...subtreeIds(allFolders(), id)];
      const documents = visibleFolderDocuments(req, subtree);
      const deleteDocuments = documentAction === 'delete';

      if (deleteDocuments && expectedSnapshot === null) {
        return res.status(400).json({
          error: 'A current folder deletion preview is required.',
          code: 400,
        });
      }

      // ERST DER VERGLEICH, DANN DIE BESITZPRUEFUNG. Der Dialog bestaetigt
      // konkrete Zahlen UND Identitaeten. Hat sich der sichtbare Zweig seit
      // seinem Impact-GET veraendert, darf der folgende Klick nicht still andere
      // Inhalte loeschen als angezeigt. Der destruktive Modus verlangt den
      // Snapshot; der sichere Unfile-Default bleibt fuer alte Clients ohne
      // Erwartungswerte kompatibel. Der Snapshot wird wie im GET nur ueber das
      // Sichtbare gebildet. Die Reihenfolge ist seit #1355 umgekehrt: dort stand
      // die Besitzpruefung vorn, damit kein 409 ueber unsichtbare Dokumente
      // zustande kam - das kann es nicht mehr, und ein veraenderter Zweig
      // bekommt so zuerst die frische Vorschau statt einer Absage.
      const visibleIds = documents.map((document: any) => document.id);
      const currentSnapshot = folderDeleteSnapshot(
        subtree,
        visibleIds,
        folderDeleteLinkedState(req, visibleIds),
      );
      if ((expectedDocuments !== null && expectedDocuments !== documents.length)
          || (expectedFolders !== null && expectedFolders !== subtree.length)
          || (expectedSnapshot !== null && expectedSnapshot !== currentSnapshot)) {
        return res.status(409).json({
          error: 'Folder contents changed. Review the deletion impact and try again.',
          code: 409,
          reason: 'FOLDER_CONTENT_CHANGED',
        });
      }

      // Die Besitzpruefung laeuft ueber jedes sichtbare Dokument des Zweigs,
      // bevor ein externer Speicher angefasst wird - sonst koennte ein Mitglied
      // erst eigene Dateien loeschen und beim ersten fremden Dokument in einem
      // halben Baum stranden. Sie sieht nur Sichtbares, die Absage verraet also
      // nichts, was die Vorschau nicht schon zeigt (`can_delete_documents`).
      if (deleteDocuments && !documents.every((document: any) => mayManage(req, document))) {
        return res.status(403).json({
          error: 'Not authorized to delete every document in this folder.',
          code: 403,
          reason: 'FOLDER_DOCUMENTS_NOT_MANAGEABLE',
        });
      }

      // Die Dokumentsperre gilt nur fuer das destruktive Loeschen (#1355).
      // Entordnen loescht allein die Ordnerzeile, folder_id faellt per
      // ON DELETE SET NULL - ein Dokument, dessen Einzel-Loeschung gerade
      // laeuft, verliert dabei nur seinen Ordner und verschwindet danach wie
      // geplant. Auf dessen Sperre zu warten hiess, an einer fremden Loeschung
      // zu scheitern, die das Entordnen gar nicht beruehrt, und bei einem
      // unsichtbaren Dokument verriet das 409 fremde Aktivitaet. Die
      // Ordnersperre bleibt fuer beide Modi: ein Zweig im destruktiven Loeschen
      // wird nicht nebenher entordnet. Im destruktiven Modus zaehlen nur die
      // sichtbaren Dokumente, die er loescht - ein unsichtbares wird ohnehin
      // nur entordnet. Pruefung und Schreiben laufen ohne await dazwischen.
      const overlapsActiveDeletion = subtree.some((folderId: number) => activeFolderTreeDeletes.has(folderId))
        || (deleteDocuments && documents.some((document: any) => documentDeleteIsActive(document.id)));
      if (overlapsActiveDeletion) return deletionInProgress(res);

      if (deleteDocuments) {
        deletionLock = {
          folderIds: [...subtree],
          documentIds: documents.map((document: any) => document.id),
        };
        deletionLock.folderIds.forEach((folderId: number) => activeFolderTreeDeletes.add(folderId));
        lockDocumentDeletes(deletionLock.documentIds);
      }

      if (deleteDocuments) {
        let deletedDocuments = 0;
        const failedDocuments: any[] = [];
        const storageDeletedDocuments: any[] = [];
        for (const document of documents) {
          try {
            await deleteDocumentContent(database, document);
            storageDeletedDocuments.push(document);
          } catch (err) {
            log.error(`DELETE /folders/:id document ${document.id} storage error:`, err);
            failedDocuments.push({
              id: document.id,
              name: document.name,
              failure_stage: 'storage',
              storage_code: err instanceof StorageError ? err.storageCode : 'DOCUMENT_DELETE_FAILED',
            });
          }
        }

        // Keep every row visible for the whole asynchronous storage phase. Link
        // writers can then distinguish an in-flight target from a missing one
        // and return the stable 409 without exposing hidden document IDs. SQLite
        // row deletion is synchronous, so no writer can interleave once this
        // second phase starts.
        for (const document of storageDeletedDocuments) {
          try {
            db.get().prepare('DELETE FROM family_documents WHERE id = ?').run(document.id);
            removeDocumentExpiryReminder(document.id);
            deletedDocuments += 1;
          } catch (err) {
            log.error(`DELETE /folders/:id document ${document.id} database error:`, err);
            failedDocuments.push({
              id: document.id,
              name: document.name,
              failure_stage: 'database',
              error_code: 'DOCUMENT_DATABASE_DELETE_FAILED',
            });
          }
        }

        // Externe Speicherlöschungen können dauern. Prüfe deshalb nach der
        // Schleife noch einmal, ob währenddessen neue Dokumente oder Unterordner
        // hinzugekommen sind. Der neu hinzugekommene Inhalt war nicht Teil der
        // bestätigten Vorschau und darf weder mitgelöscht noch durch das folgende
        // ON DELETE SET NULL überraschend entordnet werden.
        //
        // Auch hier nur das Sichtbare: die Antwort nannte jedes neue Dokument
        // mit ID und Namen, auch ein fremdes privates. Ein unsichtbares
        // Neuankoemmling aendert nichts, was die Person sieht, und wird wie jedes
        // unsichtbare Dokument im Zweig nur entordnet.
        const currentSubtree = [...subtreeIds(allFolders(), id)];
        const remainingDocuments = visibleFolderDocuments(req, currentSubtree);
        const originalFolderIds = new Set(subtree);
        const originalDocumentIds = new Set(documents.map((document: any) => document.id));
        const contentsChanged = currentSubtree.length !== subtree.length
          || currentSubtree.some((folderId: number) => !originalFolderIds.has(folderId))
          || remainingDocuments.some((document: any) => !originalDocumentIds.has(document.id));
        const knownFailures = new Set(failedDocuments.map((document: any) => document.id));
        for (const document of remainingDocuments) {
          if (!knownFailures.has(document.id)) {
            failedDocuments.push({
              id: document.id,
              name: document.name,
              failure_stage: 'concurrency',
              error_code: 'FOLDER_CONTENT_CHANGED',
            });
          }
        }

        // Bei einem Speicherfehler oder einer parallelen Änderung bleibt die
        // Struktur um die verbleibenden Dokumente stehen. Erfolgreich gelöschte
        // Dateien können nicht atomar in WebDAV/Drive zurückgerollt werden; ein
        // ehrlicher 207-Sammelstatus macht den Teilfortschritt sichtbar.
        if (failedDocuments.length || contentsChanged) {
          return res.status(207).json({ data: {
            id,
            removed_folders: 0,
            deleted_documents: deletedDocuments,
            failed_documents: failedDocuments,
            contents_changed: contentsChanged,
            folder_deleted: false,
          } });
        }
      }

      db.get().prepare('DELETE FROM family_document_folders WHERE id = ?').run(id);
      res.json({ data: {
        id,
        removed_folders: subtree.length,
        unfiled_documents: deleteDocuments ? 0 : documents.length,
        deleted_documents: deleteDocuments ? documents.length : 0,
        failed_documents: [],
        folder_deleted: true,
      } });
    } finally {
      // Also when the error goes on to the central handler (#2810).
      deletionLock?.folderIds.forEach((folderId: number) => activeFolderTreeDeletes.delete(folderId));
      unlockDocumentDeletes(deletionLock?.documentIds);
    }
  });
}
