/**
 * Module: comments on records (#3799)
 * Purpose: the one place that reads and writes the `comments` table, and who a new
 *          `@Name` in a comment addresses. Which rows of which record a person may
 *          see is the caller's question: every function takes the record ids.
 * Dependencies: public/shared/mentions.ts, services/household-members.js
 */

import type { Database } from '../authorize/index.ts';
import { mentionedUserIds } from '../../public/shared/mentions.ts';
import { sqlInList } from '../utils/sql-in-list.ts';
import { householdMemberSql } from './household-members.js';

export type CommentEntity = 'calendar_event' | 'budget_entry' | 'document';

export interface CommentRow {
  id: number;
  entity_id: number;
  user_id: number;
  comment: string;
  created_at: string;
  updated_at: string | null;
  author_name: string | null;
  author_color: string | null;
}

const SELECT = `
  SELECT c.id, c.entity_id, c.user_id, c.comment, c.created_at, c.updated_at,
         u.display_name AS author_name, u.avatar_color AS author_color
    FROM comments c
    LEFT JOIN users u ON u.id = c.user_id
   WHERE c.entity_type = ?`;

/** The comments of these records, oldest first. */
export function listComments(database: Database, type: CommentEntity, entityIds: readonly number[]): CommentRow[] {
  const ids = sqlInList([...entityIds]);
  return database.prepare(`${SELECT} AND c.entity_id IN (${ids.sql}) ORDER BY c.id ASC`)
    .all(type, ids.param) as CommentRow[];
}

/** One comment, only when it belongs to one of these records. */
export function findComment(
  database: Database, type: CommentEntity, entityIds: readonly number[], commentId: number,
): CommentRow | undefined {
  const ids = sqlInList([...entityIds]);
  return database.prepare(`${SELECT} AND c.entity_id IN (${ids.sql}) AND c.id = ?`)
    .get(type, ids.param, commentId) as CommentRow | undefined;
}

export function addComment(
  database: Database, type: CommentEntity, entityId: number, userId: number, text: string,
): CommentRow {
  const added = database.prepare(
    'INSERT INTO comments (entity_type, entity_id, user_id, comment) VALUES (?, ?, ?, ?) RETURNING id'
  ).get(type, entityId, userId, text) as { id: number };
  return findComment(database, type, [entityId], added.id)!;
}

export function editComment(database: Database, row: CommentRow, type: CommentEntity, text: string): CommentRow {
  database.prepare(`
    UPDATE comments SET comment = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now') WHERE id = ?
  `).run(text, row.id);
  return findComment(database, type, [row.entity_id], row.id)!;
}

export function removeComment(database: Database, commentId: number): void {
  database.prepare('DELETE FROM comments WHERE id = ?').run(commentId);
}

/**
 * The members a comment newly names, without its author, and the author's name.
 * Names that were already in the text before an edit were told then.
 */
export function newlyMentioned(database: Database, text: string, authorId: number, previous = '') {
  const users = database.prepare(`SELECT id, display_name FROM users u WHERE ${householdMemberSql('u')}`)
    .all() as { id: number; display_name: string }[];
  const before = previous ? mentionedUserIds(previous, users) : [];
  return {
    ids: mentionedUserIds(text, users).filter((id) => id !== authorId && !before.includes(id)),
    authorName: users.find((user) => user.id === authorId)?.display_name || '',
  };
}
