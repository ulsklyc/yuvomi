/**
 * Module: the conversation at a task (#734)
 * Purpose: the shared comment thread (../comments/thread.ts) with the task's paths,
 *          rights and refusals.
 * Dependencies: ../comments/thread.ts, /permissions.ts
 */
import { isNavModuleReadOnly } from '/permissions.ts';
import { commentRowNode as rowNode, commentThreadNode, startCommentEdit as startEdit } from '../comments/thread.ts';
import type { CommentThread } from '../comments/types.ts';
import type { CommentContext, DetailTask, TaskComment, TaskDetailContext } from './types.ts';

const taskThread = (taskId: number, ctx: CommentContext): CommentThread => ({
  path: `/tasks/${taskId}/comments`,
  ctx,
  mayWrite: !isNavModuleReadOnly('tasks'),
  commentGone: 'tasks_comment_not_found',
  recordGone: 'tasks_task_not_found',
});

interface TaskRowOptions {
  onChanged: () => unknown;
  ctx: CommentContext;
}

export function commentRowNode(comment: TaskComment, { onChanged, ctx }: TaskRowOptions): HTMLElement {
  return rowNode(comment, { onChanged, thread: taskThread(comment.task_id, ctx) });
}

export function startCommentEdit(row: HTMLElement, comment: TaskComment, { onChanged, ctx }: TaskRowOptions) {
  startEdit(row, comment, { onChanged, thread: taskThread(comment.task_id, ctx) });
}

export function commentsNode(task: Pick<DetailTask, 'id'>, ctx: TaskDetailContext) {
  return commentThreadNode(taskThread(task.id, ctx));
}
