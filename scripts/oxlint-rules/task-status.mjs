/**
 * Module: oxlint rule TASK-STATUS - every way to complete a task writes its completion entry (#1836)
 * Purpose: "Done, when, by whom" lives in `task_completions`. The inbound CalDAV sync and the
 *          housekeeper's payment task once set `status` directly and left the entry out: a task
 *          ticked on the phone was missing from the history and from the wall. So every SQL that
 *          writes `tasks.status` - an UPDATE with `status =` before its WHERE, or an INSERT whose
 *          column list names `status` without a fixed 'open' value - stands in a function that
 *          calls `syncTaskCompletion()` after it, or `applySyncedCompletions()`, the sync's
 *          bundle that calls it (its behaviour: test:task-completion-writers). The function is
 *          the outermost one around the SQL: a route handler whose write runs inside withTx()
 *          and whose sync follows it counts.
 *          On under server/, off in the migrations (frozen; a migration books no history).
 * Blind:   SQL assembled from pieces or held outside the function that runs it (a module-level
 *          constant is reported: no function around it calls the sync); a call of the sync that
 *          never runs (behind an always-false branch); a write of `status` through another table
 *          name or a view.
 * WHY: replaces the text guard of test/test-task-completion-writers.js (phase 2, F16), which
 *      accepted a call within fifty lines after the statement; the function is the honest bound.
 */

const COMPLETION_CALLS = new Set(['syncTaskCompletion', 'applySyncedCompletions']);

/**
 * Does this SQL write `tasks.status`? An UPDATE with `status =` in its SET list, or an INSERT
 * whose column list names `status` and whose value there is not the literal 'open'.
 * @param {string} sql
 */
export function writesTaskStatus(sql) {
  const update = /\bUPDATE\s+tasks\b(?!_)\s+(?:AS\s+\w+\s+)?SET\b([\s\S]*?)(?:\bWHERE\b|$)/i.exec(sql);
  if (update && /\bstatus\s*=/i.test(update[1] ?? '')) return true;
  const insert = /\bINSERT\s+(?:OR\s+\w+\s+)?INTO\s+tasks\b(?!_)\s*\(([^)]*)\)([\s\S]*)/i.exec(sql);
  if (!insert || !/\bstatus\b/i.test(insert[1] ?? '')) return false;
  const columns = (insert[1] ?? '').split(',').map((c) => c.trim().toLowerCase());
  const values = /VALUES\s*\(([\s\S]*)\)/i.exec(insert[2] ?? '');
  const valueList = values ? (values[1] ?? '').split(',').map((v) => v.trim()) : [];
  // Who inserts a fixed 'open' never creates a completed task.
  return valueList[columns.indexOf('status')] !== "'open'";
}

/** @param {any} node a string literal or template literal; its SQL, `${...}` read as `?` */
function sqlOf(node) {
  if (node.type === 'Literal') return typeof node.value === 'string' ? node.value : null;
  if (node.type === 'TemplateLiteral') return node.quasis.map((/** @type {any} */ q) => q.value.cooked ?? q.value.raw).join('?');
  return null;
}

/** @param {any} callee */
const calleeName = (callee) => (callee.type === 'Identifier' ? callee.name
  : callee.type === 'MemberExpression' && !callee.computed ? callee.property.name : null);

export const taskStatus = {
  create(/** @type {any} */ context) {
    /** @type {{ node: any, fn: any }[]} */
    const writers = [];
    /** @type {number[]} */
    const calls = [];
    /** @param {any} node */
    const literal = (node) => {
      if (node.parent?.type === 'TemplateLiteral') return;
      const sql = sqlOf(node);
      if (sql === null || !writesTaskStatus(sql)) return;
      const fn = context.sourceCode.getAncestors(node).find((/** @type {any} */ a) => /Function/.test(a.type));
      writers.push({ node, fn });
    };
    return {
      Literal: literal,
      TemplateLiteral: literal,
      CallExpression(/** @type {any} */ node) {
        if (COMPLETION_CALLS.has(calleeName(node.callee))) calls.push(node.range[0]);
      },
      'Program:exit'() {
        for (const { node, fn } of writers) {
          const synced = fn && calls.some((at) => at > node.range[1] && at < fn.range[1]);
          if (!synced) {
            context.report({ node, message: 'TASK-STATUS: this SQL writes tasks.status, and the function around it does not call syncTaskCompletion() after it; a task completed this way is missing from the history and the wall (#1836).' });
          }
        }
      },
    };
  },
};
