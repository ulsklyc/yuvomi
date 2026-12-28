/**
 * Module: types of the comment thread (#3799)
 * Purpose: what the thread reads of a comment and of its surroundings.
 * Dependencies: none
 */

/** A member of the household, as the thread reads them. */
export interface CommentPerson {
  id: number;
  display_name: string;
}

export interface ThreadComment {
  id: number;
  user_id: number | null;
  author_name?: string | null;
  comment: string;
  created_at: string;
  updated_at?: string | null;
}

export interface CommentContext {
  currentUserId: number | string | null;
  users?: CommentPerson[];
  isAdmin?: boolean;
}

/** One record's thread: where it is read and written, and what its host may do. */
export interface CommentThread {
  /** API path of the comments, e.g. `/tasks/5/comments`. */
  path: string;
  ctx: CommentContext;
  /** False when the person may only read the module. */
  mayWrite: boolean;
  /** `reason` of a delete or edit answer that means the comment is already gone. */
  commentGone: string;
  /** `reason` that means the record itself is gone. */
  recordGone: string;
}

export interface CommentRowOptions {
  onChanged: () => unknown;
  thread: CommentThread;
}
