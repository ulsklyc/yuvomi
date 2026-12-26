/**
 * Module: oxlint rule STAGGER-HOST - a list that fades in names its carrier
 * Purpose: `stagger()` (public/utils/stagger.ts) fades a list in once per carrier. Without `host`
 *          it falls back to the common ancestor of the rows: in a grouped list that is the group,
 *          which every redraw makes anew, so the list would fade in on each one. Every call names
 *          `host` in its second argument, written as an object there.
 *          On for public/**.
 * Blind:   a `host` that is null at run time; the options handed over in a variable are reported.
 * WHY: moved out of the text guard in test/test-ux-utils.js (phase 4, R8). Code instead of a
 *      selector: oxlint does not match `:has(> ...)`.
 */
const MESSAGE = 'STAGGER-HOST: name the list carrier, stagger(rows, { host }); without it a grouped list fades in again on every redraw.';

export const staggerHost = {
  create(/** @type {any} */ context) {
    return {
      CallExpression(/** @type {any} */ node) {
        if (node.callee.name !== 'stagger') return;
        const options = node.arguments[1];
        if (options?.type === 'ObjectExpression' && options.properties.some((/** @type {any} */ p) => p.key?.name === 'host')) return;
        context.report({ node, message: MESSAGE });
      },
    };
  },
};
