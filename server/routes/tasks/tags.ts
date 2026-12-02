/**
 * Module: Tasks (tags)
 * Purpose: GET /tags, POST /tags/apply, PUT and DELETE /tags/:tag.
 */

import * as db from '../../db.js';
import { withTx } from '../../db/tx.ts';
import { sqlInList } from '../../utils/sql-in-list.ts';
import { markTodoOutbound } from '../../services/caldav-todo-outbound.js';
import { taskReader } from '../../authorize/index.ts';
import {
  allTags,
  applyTagChanges,
  normalizeTags,
  removeTagEverywhere,
  renameTag,
  tagsKey,
  taskIdsWithTag,
} from '../../utils/task-tags.js';
import { validateRequest } from '../../api/validate-request.ts';
import {
  pushToCalDAV,
  editableTaskIds,
  visibleTaskIds,
} from './core.ts';

/**
 * Merkt geänderte Aufgaben für den CalDAV-Push vor und stößt ihn an (#586).
 * Die Tags reisen als kanonischer Schlüssel mit: sie liegen in task_tags, der
 * Feldvergleich in markTodoOutbound sieht aber nur die Zeile selbst.
 */
function pushTagChanges(changed: any[], what: string) {
  if (!changed.length) return;
  const idList = sqlInList(changed.map((c: any) => c.id));
  const rows = db.get().prepare(
    `SELECT * FROM tasks WHERE id IN (${idList.sql})`
  ).all(idList.param);
  const byId = new Map(rows.map((r: any) => [r.id, r]));

  let pending = 0;
  for (const { id, before, after } of changed) {
    const row = byId.get(id);
    if (!row) continue;
    if (markTodoOutbound('tasks',
      { ...row, tags_key: tagsKey(before) },
      { ...row, tags_key: tagsKey(after) })) pending++;
  }
  if (pending) pushToCalDAV(what);
}

export function registerTagRoutes(router: any) {
  // GET /api/v1/tasks/tags → { data: [{ tag, count }] }
  // Die sichtbaren Tags für Filterleiste und Vorschläge (#586). Anders als
  // Kategorien gibt es keine Registry - die Liste ergibt sich aus dem Bestand,
  // und zwar aus dem Teil davon, den die fragende Person sehen darf: ein Tag ist
  // Freitext und verriete sonst den Inhalt einer privaten Aufgabe (#474).
  // Muss wie /categories vor den /:id-Routen stehen, sonst matcht „tags" als :id.
  // A paired display lists the tags under the wall rule (taskReader).
  router.get('/tags', validateRequest(), (req: any, res: any) => {
    res.json({ data: allTags(db.get(), null, { reader: taskReader(req) }) });
  });

  // Obergrenze für eine Bulk-Vergabe (MAX_BULK_TASKS, task-fields.js). Die
  // Auswahl entsteht per Hand in der Liste, alles darüber ist ein Skript - und
  // ein Skript soll die Aufgaben einzeln anfassen statt einen Sync-Lauf mit
  // einem Schlag zu füllen. Die Grenze, die Form der Liste (mindestens eine
  // Ganzzahl >= 1) und die Form von `add`/`remove` prueft das Schema der
  // Operation, bevor der Handler laeuft (#2810, `bulkTaskIds`). Die Routen
  // lesen eine Liste nur als Liste (`Array.isArray` vor `.map()`, Senke statt
  // Route); alles andere ist hier leer.

  // POST /api/v1/tasks/tags/apply  Body: { ids, add?, remove? }
  // Vergibt oder entfernt Tags an mehreren Aufgaben auf einmal (#586). Eigener
  // Endpunkt statt einer Schleife über PUT /:id im Client: zum Anhängen müsste der
  // Client jede Aufgabe erst lesen, die Liste mischen und die ganze Aufgabe
  // zurückschreiben - und überschriebe dabei jede parallele Änderung.
  router.post('/tags/apply', validateRequest(), (req: any, res: any) => {
    const ids = Array.isArray(req.body.ids) ? req.body.ids.map(Number).filter(Number.isInteger) : [];
    const add   = normalizeTags(req.body.add ?? []);
    const remove = normalizeTags(req.body.remove ?? []);
    if (!add.length && !remove.length)
      return res.status(400).json({ error: 'Nothing to add or remove.', code: 400 });

    const me = req.authUserId || req.session.userId;
    // Gesperrte Aufgaben fallen aus der Auswahl (#830), statt den ganzen Aufruf
    // abzuweisen: 40 Aufgaben zu taggen, von denen eine gesperrt ist, soll die
    // anderen 39 nicht kosten. Was wegfiel, steht als `skipped` in der Antwort -
    // eine stille Teilausfuehrung waere schlimmer als ein Fehler.
    const targets = visibleTaskIds(ids, me);
    const allowed = editableTaskIds(targets, req);
    const changed = withTx(db.get(), () =>
      applyTagChanges(db.get(), { taskIds: allowed, add, remove } as any));

    res.json({ data: { updated: changed.length, skipped: targets.length - allowed.length, tags: allTags(db.get(), me) } });
    pushTagChanges(changed, 'Tag-Vergabe');
  });
}

export function registerTagEditRoutes(router: any) {
  // PUT /api/v1/tasks/tags/:tag  Body: { name }
  // Benennt einen Tag auf allen sichtbaren Aufgaben um. Zielt der neue Name auf
  // einen vorhandenen Tag, führt das die beiden zusammen - das ist gewollt und der
  // übliche Weg, ein versehentliches Duplikat einzusammeln.
  router.put('/tags/:tag', validateRequest(), (req: any, res: any) => {
    // Als Array-Element, nicht als String: die String-Form von normalizeTags
    // trennt am Komma, und ein Umbenennen auf "Haus, Hof" behielte nur "Haus" -
    // bei gemeldetem Erfolg. Denselben Fehler hatte der Filter eine Funktion
    // weiter oben.
    const [to] = normalizeTags([req.body.name ?? '']);
    if (!to) return res.status(400).json({ error: 'name must be a non-empty tag.', code: 400 });

    const me = req.authUserId || req.session.userId;
    if (!taskIdsWithTag(db.get(), req.params.tag, me).length)
      return res.status(404).json({ error: 'Tag not found.', code: 404, reason: 'tasks_tag_not_found' });

    // Umbenennen fasst jede Aufgabe an, die den Tag traegt - auch die
    // gesperrten. Die bleiben aussen vor (#830); der alte Name haelt sich dort
    // also, und das ist die ehrliche Auskunft: geaendert wurde, was geaendert
    // werden durfte.
    const affected = [...new Set([
      ...taskIdsWithTag(db.get(), req.params.tag, me),
      ...taskIdsWithTag(db.get(), to, me),
    ])];
    const allowed = editableTaskIds(affected, req);
    const changed = withTx(db.get(), () =>
      renameTag(db.get(), { from: req.params.tag, to, me, ids: allowed as any }));

    res.json({ data: { updated: changed.length, skipped: affected.length - allowed.length, tag: to, tags: allTags(db.get(), me) } });
    pushTagChanges(changed, 'Tag-Umbenennung');
  });

  // DELETE /api/v1/tasks/tags/:tag
  // Nimmt den Tag von allen sichtbaren Aufgaben. Anders als bei Kategorien gibt es
  // keine 409-Sperre "noch in Benutzung": ein Tag IST nur seine Verwendungen, und
  // ihn zu löschen heißt genau, sie zu lösen. Die Aufgaben selbst bleiben.
  router.delete('/tags/:tag', validateRequest(), (req: any, res: any) => {
    const me = req.authUserId || req.session.userId;
    const affected = taskIdsWithTag(db.get(), req.params.tag, me);
    if (!affected.length)
      return res.status(404).json({ error: 'Tag not found.', code: 404, reason: 'tasks_tag_not_found' });

    // Wie beim Umbenennen: an gesperrten Aufgaben bleibt der Tag haengen (#830).
    const allowed = editableTaskIds(affected, req);
    const changed = withTx(db.get(), () =>
      removeTagEverywhere(db.get(), { tag: req.params.tag, me, ids: allowed as any }));

    res.json({ data: { updated: changed.length, skipped: affected.length - allowed.length, tags: allTags(db.get(), me) } });
    pushTagChanges(changed, 'Tag-Löschung');
  });
}
