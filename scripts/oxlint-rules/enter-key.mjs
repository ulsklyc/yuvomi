/**
 * Module: oxlint rule ENTER-IME - Enter in a text field asks for a running composition
 * Purpose: While an input method composes (Japanese, Chinese, Korean), Enter confirms the
 *          candidate and is no command: a handler that takes it submits half a word. Every
 *          function that compares `event.key` with 'Enter' calls `isImeComposing(event)`
 *          (public/utils/tactile.ts) or reads `keyCode === 229` itself.
 *          On for public/**. utils/master-detail.ts is off: its Enter belongs to a list row.
 * Silent:  Enter or Space in one condition (`e.key === 'Enter' || e.key === ' '`): that is the
 *          keyboard operation of a button, nobody composes there.
 * Blind:   a `switch (event.key)`, a comparison with a constant, and WHERE in the function the
 *          check stands.
 * WHY: moved out of the text guard in test/test-ux-utils.js (phase 4, R8), which looked for the
 *      check in the fifteen lines above.
 */
const MESSAGE = 'ENTER-IME: Enter confirms the candidate while an input method composes; ask isImeComposing(event) (public/utils/tactile.ts).';

/** @param {any} node @param {(n: any) => boolean} hit @returns {boolean} whether a node below satisfies `hit` */
function holds(node, hit) {
  if (!node || typeof node !== 'object') return false;
  if (Array.isArray(node)) return node.some((n) => holds(n, hit));
  if (typeof node.type === 'string' && hit(node)) return true;
  return Object.entries(node).some(([k, v]) => k !== 'parent' && k !== 'loc' && k !== 'range' && holds(v, hit));
}
/** @param {any} node @param {string} key */
const comparesKey = (node, key) => node.type === 'BinaryExpression' && /^[!=]==?$/.test(node.operator)
  && [[node.left, node.right], [node.right, node.left]].some(([a, b]) => b.value === key
    && ((a.type === 'MemberExpression' && a.property.name === 'key') || (a.type === 'Identifier' && a.name === 'key')));
/** @param {any} node */
const asksIme = (node) => (node.type === 'CallExpression' && node.callee.name === 'isImeComposing')
  || (node.type === 'BinaryExpression' && node.right.value === 229 && node.left.property?.name === 'keyCode');

export const enterIme = {
  create(/** @type {any} */ context) {
    return {
      BinaryExpression(/** @type {any} */ node) {
        if (!comparesKey(node, 'Enter')) return;
        let top = node;
        while (top.parent?.type === 'LogicalExpression') top = top.parent;
        if (holds(top, (n) => comparesKey(n, ' '))) return;
        let fn = node.parent;
        while (fn && !/Function/.test(fn.type)) fn = fn.parent;
        if (!holds(fn, asksIme)) context.report({ node, message: MESSAGE });
      },
    };
  },
};
