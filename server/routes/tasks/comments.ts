/**
 * Module: Tasks (comments)
 * Purpose: the four /:id/comments routes.
 */

import { visibleWhere } from '../../authorize/index.ts';
import * as db from '../../db.js';
import { mentionedUserIds } from '../../../public/shared/mentions.ts';
import { actorForUser, authorize, taskReader } from '../../authorize/index.ts';
import { isAdminRequest } from '../../middleware/require-admin.js';
import { householdMemberSql } from '../../services/household-members.js';
import { pushService } from '../../services/push.js';
import { runExternalJob } from '../../utils/restore-state.js';
import * as v from '../../api/formats.ts';
import { validateRequest } from '../../api/validate-request.ts';
import {
  log,
  pathId,
  findReadableTask,
  findVisibleTask,
} from './core.ts';

// --------------------------------------------------------
// Kommentare an Aufgaben (#734)
//
// Über eine Aufgabe wird geredet - bisher woanders, weshalb die Absprache dazu
// nirgends neben der Sache stand, um die es ging. Wer die Aufgabe sieht, darf
// mitreden; ändern und entfernen darf nur, wer geschrieben hat (Admins dürfen
// entfernen, weil sonst niemand einen Beitrag moderieren könnte).
//
// Erwähnungen (@Name) werden aus dem TEXT gelesen und nicht aus einem zweiten
// Feld: sonst wären das Hervorgehobene und das Benachrichtigte zwei Wahrheiten,
// die auseinanderlaufen, sobald jemand den Namen tippt statt ihn zu wählen.
// --------------------------------------------------------

/** Kommentare einer Aufgabe, ältester zuerst - eine Unterhaltung liest sich vorwärts. */
function loadTaskComments(taskId: number) {
  return db.get().prepare(`
    SELECT c.id, c.task_id, c.user_id, c.comment, c.created_at, c.updated_at,
           u.display_name AS author_name, u.avatar_color AS author_color
    FROM task_comments c
    LEFT JOIN users u ON u.id = c.user_id
    WHERE c.task_id = ?
    ORDER BY c.id ASC
  `).all(taskId);
}

/**
 * Erwähnte Personen benachrichtigen - nach der Antwort, ohne sie aufzuhalten.
 *
 * Benachrichtigt wird nur, wer die Aufgabe auch sehen darf: eine Erwähnung ist
 * kein Weg, jemandem den Titel einer privaten Aufgabe zuzustellen. Sich selbst
 * zu erwähnen löst nichts aus.
 */
function notifyMentions(task: any, comment: string, authorId: any, previousComment: string = '') {
  // DIESELBE Personenliste, die `meta/options` an den Browser gibt: dort sind
  // Haushaltshilfen ausgenommen, und der Client hebt deshalb nur diese Namen
  // hervor. Ohne den Ausschluss haette der Server jemanden benachrichtigt, den
  // die Ansicht gar nicht als erwaehnt markiert - mit dem Titel der Aufgabe und
  // dem Kommentartext in der Meldung.
  const users = db.get().prepare(`
    SELECT id, display_name FROM users u
    WHERE ${householdMemberSql('u')}
  `).all();
  // Beim Nachbessern zaehlen nur die NEU dazugekommenen Namen: wer schon in der
  // ersten Fassung stand, ist benachrichtigt und bekaeme sonst bei jedem Tippfehler
  // dieselbe Meldung noch einmal.
  const schon = previousComment ? mentionedUserIds(previousComment, users) : [];
  const ids = mentionedUserIds(comment, users)
    .filter((id) => id !== authorId && !schon.includes(id));
  if (!ids.length) return;

  const author = users.find((u: any) => u.id === authorId)?.display_name || '';
  for (const id of ids) {
    if (!findVisibleTask(task.id, id)) continue;
    // Die Sichtbarkeit der Zeile ist nicht die einzige Huerde: wem das
    // Aufgaben-Modul entzogen ist, der kommt an die Aufgabe gar nicht heran -
    // und bekaeme mit dem Push trotzdem ihren Titel und den Kommentaranfang
    // zugestellt. Dieselbe Frage, die die /api/v1-Middleware beim Lesen stellt.
    // An account that does not exist (any more) gets nothing either.
    if (!authorize(actorForUser(db.get(), id), 'receive', { module: 'tasks' }).allowed) continue;
    // Als Job (#1532): der Versand schreibt nach dem await `last_used_at` oder
    // loescht eine erloschene Subscription. Ohne Job saehe ein Restore ihn nicht
    // und die Zeile landete in der eingespielten Datenbank. Waehrend eines
    // Restores beginnt er nicht - der Kommentar liegt dann in der Datenbank, die
    // der Restore gerade ersetzt.
    runExternalJob(() => pushService.sendPushToUser(db.get(), id, {
      title: task.title,
      body: `${author}: ${comment}`.slice(0, 300),
      url: `/tasks?open=${task.id}`,
      tag: `task-comment-${task.id}`,
    })).catch((err) => log.warn('Erwähnungs-Push fehlgeschlagen:', err?.message || err));
  }
}

/** Ein Kommentar samt Aufgabe, wenn die Person ihn ändern bzw. entfernen darf. */
// Die Absagen beim Aendern und Loeschen eines Kommentars. Beide 404 tragen
// denselben Text wie bisher, der Grund unterscheidet (#1909): die Aufgabe ist
// weg (geloescht oder privat gestellt), oder nur der Kommentar (sein Autor oder
// ein Admin hat ihn inzwischen geloescht).
const COMMENT_TASK_GONE = { error: 'Comment not found.', code: 404, reason: 'tasks_task_not_found' };

const COMMENT_GONE = { error: 'Comment not found.', code: 404, reason: 'tasks_comment_not_found' };

const COMMENT_NOT_YOURS = { error: 'Not authorized.', code: 403 };

function commentForWrite(req: any, { allowAdmin = false }: { allowAdmin?: boolean } = {}) {
  const me = req.authUserId || req.session.userId;
  const found = findVisibleTask(pathId(req), me);
  if (!found) return { refusal: COMMENT_TASK_GONE };
  // Mit Titel, weil eine Erwaehnung beim Nachbessern dieselbe Meldung schickt
  // wie beim Schreiben - und die nennt die Aufgabe.
  const task = db.get().prepare('SELECT id, title FROM tasks WHERE id = ?').get(found.id);

  const row = db.get().prepare('SELECT * FROM task_comments WHERE id = ? AND task_id = ?')
    .get(pathId(req, 'commentId'), task.id);
  if (!row) return { refusal: COMMENT_GONE };

  const mayWrite = row.user_id === me || (allowAdmin && isAdminRequest(req));
  if (!mayWrite) return { refusal: COMMENT_NOT_YOURS };
  return { task, row, me };
}

export function registerCommentRoutes(router: any) {
  // GET /api/v1/tasks/:id/comments → { data: Comment[] }
  router.get('/:id/comments', validateRequest(), (req: any, res: any) => {
    // A paired display reads the comments under the wall rule (taskReader).
    const task = findReadableTask(pathId(req), taskReader(req));
    if (!task) return res.status(404).json({ error: 'Task not found.', code: 404, reason: 'tasks_task_not_found' });
    res.json({ data: loadTaskComments(task.id) });
  });

  // POST /api/v1/tasks/:id/comments  Body: { comment }
  router.post('/:id/comments', validateRequest(), (req: any, res: any) => {
    const me = req.authUserId || req.session.userId;
    const task = db.get().prepare(`
    SELECT t.id, t.title FROM tasks t
    WHERE t.id = ? AND ${visibleWhere('tasks', 't', '@me')}
  `).get(pathId(req), { me });
    if (!task) return res.status(404).json({ error: 'Task not found.', code: 404, reason: 'tasks_task_not_found' });

    // `v.str` trimmt und weist einen Kommentar aus lauter Leerzeichen ab.
    const comment = v.str(req.body.comment, 'comment', { max: v.MAX_TEXT, required: true });
    if (comment.error) return res.status(400).json({ error: comment.error, code: 400 });

    const result = db.get().prepare(
      'INSERT INTO task_comments (task_id, user_id, comment) VALUES (?, ?, ?)'
    ).run(task.id, me, comment.value);

    const row = db.get().prepare(`
    SELECT c.id, c.task_id, c.user_id, c.comment, c.created_at, c.updated_at,
           u.display_name AS author_name, u.avatar_color AS author_color
    FROM task_comments c LEFT JOIN users u ON u.id = c.user_id WHERE c.id = ?
  `).get(result.lastInsertRowid);

    res.status(201).json({ data: row });
    notifyMentions(task, row.comment, me);
  });

  // PATCH /api/v1/tasks/:id/comments/:commentId  Body: { comment }
  router.patch('/:id/comments/:commentId', validateRequest(), (req: any, res: any) => {
    const found = commentForWrite(req);
    if (found.refusal) return res.status(found.refusal.code).json(found.refusal);

    const comment = v.str(req.body.comment, 'comment', { max: v.MAX_TEXT, required: true });
    if (comment.error) return res.status(400).json({ error: comment.error, code: 400 });

    db.get().prepare(`
    UPDATE task_comments
       SET comment = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
     WHERE id = ?
  `).run(comment.value, found.row.id);

    const row = db.get().prepare(`
    SELECT c.id, c.task_id, c.user_id, c.comment, c.created_at, c.updated_at,
           u.display_name AS author_name, u.avatar_color AS author_color
    FROM task_comments c LEFT JOIN users u ON u.id = c.user_id WHERE c.id = ?
  `).get(found.row.id);
    res.json({ data: row });
    // Wer beim Korrigieren jemanden dazuholt, meint ihn genauso wie beim
    // Schreiben - ohne diesen Aufruf staende der Name farbig da und niemand
    // erfuehre davon.
    notifyMentions(found.task, row.comment, found.me, found.row.comment);
  });

  // DELETE /api/v1/tasks/:id/comments/:commentId
  router.delete('/:id/comments/:commentId', validateRequest(), (req: any, res: any) => {
    const found = commentForWrite(req, { allowAdmin: true });
    if (found.refusal) return res.status(found.refusal.code).json(found.refusal);
    db.get().prepare('DELETE FROM task_comments WHERE id = ?').run(found.row.id);
    res.json({ data: { id: found.row.id } });
  });
}
