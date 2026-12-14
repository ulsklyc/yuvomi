/**
 * Module: Tasks (documents)
 * Purpose: GET and PUT /:id/documents.
 */

import * as db from '../../db.js';
import { withTx } from '../../db/tx.ts';
import { sendDocumentDeletionConflict } from '../../services/document-deletion-lock.js';
import {
  assertDocumentLinkTargetsAvailable,
  documentViewer,
  sendDocumentLinkRefusal,
} from '../../services/document-links.js';
import { taskReader } from '../../authorize/index.ts';
import { validateRequest } from '../../api/validate-request.ts';
import {
  pathId,
  mayEditTaskDefinition,
  LOCKED_ERROR,
  DOC_VISIBLE_SQL,
  findReadableTask,
  findVisibleTask,
  loadTaskDocuments,
} from './core.ts';

export function registerDocumentRoutes(router: any) {
  // GET /api/v1/tasks/:id/documents → { data: LinkedDocument[] }
  router.get('/:id/documents', validateRequest(), (req: any, res: any) => {
    // A paired display asks under the wall rule (taskReader): a task the whole
    // household does not see answers 404 like an unknown id, before the 403 below.
    const task = findReadableTask(pathId(req), taskReader(req));
    if (!task) return res.status(404).json({ error: 'Task not found.', code: 404, reason: 'tasks_task_not_found' });
    // Die Route liefert nur Dokumente: ohne Leserecht dort dieselbe Antwort,
    // die der Pfad-Guard vor /documents gaebe (#1358). Erst nach der Aufgabe
    // gefragt, damit eine unsichtbare Aufgabe weiter 404 bleibt.
    const viewer = documentViewer(req);
    if (!viewer.readsDocuments) {
      return res.status(403).json({ error: 'Reading linked documents requires access to documents.', code: 403, reason: 'cross_module_access' });
    }
    res.json({ data: loadTaskDocuments(task.id, viewer) });
  });

  // PUT /api/v1/tasks/:id/documents  Body: { document_ids: number[] }
  // Replace-Set: setzt die Verknüpfungen neu. Es werden nur für die Person
  // sichtbare Dokumente verknüpft; ebenso werden nur sichtbare Alt-Verknüpfungen
  // ersetzt - unsichtbare (z.B. private Dokumente anderer) bleiben unberührt.
  // `document_ids` verlangt das Schema (TaskDocumentsInput, #2810): ohne das Feld
  // leerte der Weg still jede sichtbare Verknüpfung; `[]` leert sie bewusst.
  router.put('/:id/documents', validateRequest(), (req: any, res: any) => {
    try {
      const me = req.authUserId || req.session.userId;
      const task = findVisibleTask(pathId(req), me);
      if (!task) return res.status(404).json({ error: 'Task not found.', code: 404, reason: 'tasks_task_not_found' });
      // Angehaengte Dokumente sind Teil der Anweisung - die Anleitung, das
      // Formular, der Zettel, auf den die Aufgabe verweist (#830).
      if (!mayEditTaskDefinition(task, req)) return res.status(403).json(LOCKED_ERROR);

      // Sichtbarkeit, Loeschsperre und Dokumentenrecht aus der einen Stelle
      // (services/document-links.js): ohne Leserecht auf die Dokumente ist jede
      // nicht leere Liste dieselbe 403, vor jeder weiteren Pruefung (#1358).
      const viewer = documentViewer(req);
      const visibleIds = assertDocumentLinkTargetsAvailable(db.get(), req.body.document_ids, viewer);
      // Ohne Leserecht ist nichts sichtbar - eine leere Liste loest also nichts.
      if (!viewer.readsDocuments) return res.json({ data: null });

      withTx(db.get(), () => {
        // Nur die für diese Person sichtbaren Alt-Verknüpfungen entfernen.
        db.get().prepare(`
        DELETE FROM task_documents
        WHERE task_id = @taskId AND document_id IN (
          SELECT d.id FROM family_documents d WHERE ${DOC_VISIBLE_SQL}
        )
      `).run({ taskId: task.id, me });
        const ins = db.get().prepare(
          'INSERT OR IGNORE INTO task_documents (task_id, document_id, created_by) VALUES (?, ?, ?)'
        );
        for (const id of visibleIds) ins.run(task.id, id, me);
      });

      res.json({ data: loadTaskDocuments(task.id, viewer) });
    } catch (err) {
      if (sendDocumentDeletionConflict(res, err)) return;
      if (sendDocumentLinkRefusal(res, err)) return;
      throw err;
    }
  });
}
