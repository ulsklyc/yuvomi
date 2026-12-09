/**
 * Module: oxlint rule SHARED-DOM - public/shared/ reaches no DOM (phase 4, B1, decision E9)
 * Purpose: The modules under public/shared/ run in the browser and on the server (the server
 *          imports them, dependency-cruiser's shared-is-self-contained keeps them free of other
 *          imports). `window` or `document` there breaks the server at the first call, or forks
 *          the module into two behaviours. The rule reports every reference to the globals
 *          `window` and `document` that no declaration in the file binds - also under `typeof`,
 *          as a shorthand property, and as a member of `globalThis` or `self` (`self['window']`).
 *          On for public/shared/** only.
 * Blind:   a global reached through an alias (`const g = globalThis; g.document`), another
 *          browser global (`localStorage`, `navigator`: timezone.js reads localStorage inside a
 *          try on purpose, the server has none and falls back), `eval`.
 * WHY: ESLint's no-restricted-globals would do the first part, but the pattern rules of this
 *      repo are one plugin with one message tag per rule (scripts/generate-oxlint-overrides.mjs),
 *      and the member form through globalThis/self needs the scope as well.
 */

const DOM = new Set(['window', 'document']);
const HOSTS = new Set(['globalThis', 'self']);
const MESSAGE = 'SHARED-DOM: public/shared/ runs on the server too (decision E9); it reaches no window or document. Keep the DOM part in the browser module that calls it.';

/** @param {any} node */
const memberName = (node) => (!node.computed && node.property.type === 'Identifier' ? node.property.name
  : node.computed && node.property.type === 'Literal' ? node.property.value : null);

export const sharedDom = {
  create(/** @type {any} */ context) {
    return {
      'Program:exit'(/** @type {any} */ program) {
        const globalScope = context.sourceCode.getScope(program);
        // A configured global (globalThis under es2020) is a variable without a declaration,
        // its references are resolved and do not stand in `through`.
        const refs = [...globalScope.through, ...globalScope.variables
          .filter((/** @type {any} */ v) => v.defs.length === 0).flatMap((/** @type {any} */ v) => v.references)];
        for (const ref of new Set(refs)) {
          const id = ref.identifier;
          if (DOM.has(id.name)) {
            context.report({ node: id, message: MESSAGE });
            continue;
          }
          const parent = id.parent;
          if (HOSTS.has(id.name) && parent?.type === 'MemberExpression' && parent.object === id && DOM.has(memberName(parent))) {
            context.report({ node: parent, message: MESSAGE });
          }
        }
      },
    };
  },
};
