/**
 * Module: inner parts of the task read view for the suites (phase 4, R3)
 * Purpose: single rows, menus and writes without an open view. What draws runs in the document of
 *          lit-html (test/lit-markup.js), so a suite with another `document` gets real nodes.
 * Dependencies: the parts of public/components/task-detail/ they name. Until the cut this was
 *          `__test` at the end of the component, shipped to every browser for the suites alone.
 */
import { commentRowNode, startCommentEdit } from '../public/components/task-detail/comments.ts';
import { doerChoices, wireDetailDoerMenu, wireDetailMoreMenu } from '../public/components/task-detail/menus.ts';
import { descriptionNode, toggleDescriptionCheck } from '../public/components/task-detail/note.ts';
import { creatorDetailRow, documentListNode, renderTaskDetail, rotationDetailRow } from '../public/components/task-detail/rows.ts';
import { CLEAR_DUE_BUTTON_ID, DOER_BUTTON_ID, advanceTaskStatus, clearDueFromDetail, completeFor, mayClearDueHere, toggleTaskArchive } from '../public/components/task-detail/status.ts';
import { subtaskListNode } from '../public/components/task-detail/subtasks.ts';
import { openTaskDetail as open } from '../public/components/task-detail/index.ts';
import { inLitDocument } from './lit-markup.js';

/** `fn`, called with the document of lit-html. @template {(...args: any[]) => any} F @param {F} fn @returns {F} */
const drawn = (fn) => /** @type {F} */ ((...args) => inLitDocument(() => fn(...args)));

/** Opens the read view; what it hands to `openDetailView` comes through `globalThis.__openDetailView`. */
export const openTaskDetail = drawn(open);

export const taskDetailInternals = {
  CLEAR_DUE_BUTTON_ID,
  DOER_BUTTON_ID,
  advanceTaskStatus,
  clearDueFromDetail,
  commentRowNode: drawn(commentRowNode),
  completeFor,
  creatorDetailRow,
  descriptionNode: drawn(descriptionNode),
  documentListNode: drawn(documentListNode),
  doerChoices,
  mayClearDueHere,
  renderTaskDetail: drawn(renderTaskDetail),
  rotationDetailRow,
  startCommentEdit: drawn(startCommentEdit),
  subtaskListNode: drawn(subtaskListNode),
  toggleDescriptionCheck,
  toggleTaskArchive,
  wireDetailDoerMenu: drawn(wireDetailDoerMenu),
  wireDetailMoreMenu: drawn(wireDetailMoreMenu),
};
