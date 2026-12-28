/**
 * Module: Calendar - event comments (#3799)
 * Purpose: GET and POST /:id/comments, PATCH and DELETE /:id/comments/:commentId.
 *          Who may see the event may read and write; only the author changes a
 *          comment, the author or an admin removes it, as on tasks.
 */

import * as db from '../../../db.js';
import { actorForUser, authorize, personReader, rowReader } from '../../../authorize/index.ts';
import type { RowReader } from '../../../authorize/index.ts';
import { isAdminRequest } from '../../../middleware/require-admin.js';
import { pushService } from '../../../services/push.js';
import { runExternalJob } from '../../../utils/restore-state.js';
import * as v from '../../../api/formats.ts';
import { validateRequest } from '../../../api/validate-request.ts';
import { addComment, editComment, findComment, listComments, newlyMentioned, removeComment } from '../../../services/comments.ts';
import type { CommentRow } from '../../../services/comments.ts';
import { eventThread } from '../../../services/event-comments.ts';
import type { EventThread } from '../../../services/event-comments.ts';
import { getUserId } from '../helpers.js';
import { log, pathId, sendEventGone } from './core.ts';

const COMMENT_GONE = { error: 'Comment not found.', code: 404, reason: 'calendar_comment_not_found' };

const shape = ({ entity_id: eventId, ...row }: CommentRow) => ({ ...row, event_id: eventId });

const threadFor = (req: any, reader: RowReader) => eventThread(db.get(), pathId(req), reader);

/**
 * Push to the people a comment newly names, after the answer. Only to those who see the
 * row the comment is stored on and have the calendar module: a mention must not deliver
 * the title of a hidden event.
 */
function notifyMentions(thread: EventThread, row: CommentRow, authorId: number, previous = '') {
  const { ids, authorName } = newlyMentioned(db.get(), row.comment, authorId, previous);
  for (const id of ids) {
    if (!eventThread(db.get(), row.entity_id, personReader(id))) continue;
    if (!authorize(actorForUser(db.get(), id), 'receive', { module: 'calendar' }).allowed) continue;
    // A job (#1532): it writes after its await, which a restore has to see.
    runExternalJob(() => pushService.sendPushToUser(db.get(), id, {
      title: thread.titleOf(row.entity_id),
      body: `${authorName}: ${row.comment}`.slice(0, 300),
      url: `/calendar?open=${row.entity_id}`,
      tag: `event-comment-${row.entity_id}`,
    })).catch((err) => log.warn('Mention push failed:', err?.message || err));
  }
}

/** The comment a write addresses, or the refusal to answer with. */
function commentForWrite(req: any, { allowAdmin = false }: { allowAdmin?: boolean } = {}) {
  const me = getUserId(req) as number;
  const thread = threadFor(req, personReader(me));
  if (!thread) return { gone: true as const };
  const row = findComment(db.get(), 'calendar_event', thread.ids, pathId(req, 'commentId'));
  if (!row) return { refusal: COMMENT_GONE };
  if (row.user_id !== me && !(allowAdmin && isAdminRequest(req))) {
    return { refusal: { error: 'Not authorized.', code: 403 } };
  }
  return { thread, row, me };
}

export function registerCommentRoutes(router: any) {
  router.get('/:id/comments', validateRequest(), (req: any, res: any) => {
    // A paired display reads under the wall rule, as at the event itself.
    const thread = threadFor(req, rowReader(req));
    if (!thread) return sendEventGone(res);
    res.json({ data: listComments(db.get(), 'calendar_event', thread.ids).map(shape) });
  });

  router.post('/:id/comments', validateRequest(), (req: any, res: any) => {
    const me = getUserId(req) as number;
    const thread = threadFor(req, personReader(me));
    if (!thread) return sendEventGone(res);
    const comment = v.str(req.body.comment, 'comment', { max: v.MAX_TEXT, required: true });
    if (comment.error) return res.status(400).json({ error: comment.error, code: 400 });
    const row = addComment(db.get(), 'calendar_event', thread.anchorId, me, comment.value!);
    res.status(201).json({ data: shape(row) });
    notifyMentions(thread, row, me);
  });

  router.patch('/:id/comments/:commentId', validateRequest(), (req: any, res: any) => {
    const found = commentForWrite(req);
    if (found.gone) return sendEventGone(res);
    if (found.refusal) return res.status(found.refusal.code).json(found.refusal);
    const comment = v.str(req.body.comment, 'comment', { max: v.MAX_TEXT, required: true });
    if (comment.error) return res.status(400).json({ error: comment.error, code: 400 });
    const row = editComment(db.get(), found.row, 'calendar_event', comment.value!);
    res.json({ data: shape(row) });
    notifyMentions(found.thread, row, found.me, found.row.comment);
  });

  router.delete('/:id/comments/:commentId', validateRequest(), (req: any, res: any) => {
    const found = commentForWrite(req, { allowAdmin: true });
    if (found.gone) return sendEventGone(res);
    if (found.refusal) return res.status(found.refusal.code).json(found.refusal);
    removeComment(db.get(), found.row.id);
    res.json({ data: { id: found.row.id } });
  });
}
