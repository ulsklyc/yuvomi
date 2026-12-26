/**
 * Module: oxlint rules BROWSER-CLOCK and ZONE-FORMATTER - one clock in the frontend (#829)
 * Purpose: The display follows the household's zone. `public/shared/timezone.ts` answers "now",
 *          "today" and "which hour is this instant"; a module that asks the browser's clock itself
 *          is right only on a device that stands in the household's zone (#851: a task under
 *          "tomorrow" that said "due today").
 *          BROWSER-CLOCK reports
 *          - a calendar or clock getter or setter (hours, minutes, date, day, month, year) on
 *            `new Date()`, written on the expression, on a variable bound to it or on a parameter
 *            that defaults to it: ask
 *            `nowFields()` or `todayKey()`;
 *          - such a getter written on `new Date(value)`, one name, string or template: ask `zonedFields()`,
 *            `zonedDateKey()` or `zonedTimeKey()`;
 *          - `toDateString()`: compare day keys;
 *          - `formatDate/formatDayMonth/formatTime` of a day key turned into a Date at the
 *            browser's midnight (`${key}T00:00:00`, also `${y}-${m}-${d}T00:00:00`), directly or through a variable: they take the
 *            key itself.
 *          ZONE-FORMATTER reports a `timeZone` option other than 'UTC': a second formatter with a
 *          zone is a second clock. 'UTC' is no zone, it says "do not convert".
 *          On for public/**. shared/timezone.ts is off for both, it answers the question;
 *          night-hours.js is off for ZONE-FORMATTER: it runs before every module and
 *          test:display-timezone holds its hour equal to `zonedFields()`.
 * Silent:  `new Date(y, m, d)` (the browser's wall clock is meant there), seconds and
 *          milliseconds (the same in every zone), a variable bound to `new Date(value)`: reading
 *          a stored value is not asking the clock.
 * Known:   KNOWN below names the functions that read the browser's clock today, each with its
 *          issue. An entry whose function no longer does it is dead: test:lint-baseline is red.
 * Blind:   `let d; d = new Date()`; a Date handed to another function (the health forms once did
 *          that; test:health-nav-areas drives them); a variable bound to `new Date(value)`, see Silent.
 * WHY: moved out of the text guard test/test-display-timezone.js (phase 4, R8), which looked for
 *      the getter in the twelve lines after the binding; scope analysis follows the variable.
 */

import { relative } from 'node:path';

const NOW = 'BROWSER-CLOCK: "now" read from the browser\'s clock; ask nowFields() or todayKey() (shared/timezone.ts, #829).';
const INSTANT = 'BROWSER-CLOCK: an instant read in the browser\'s zone; ask zonedFields(), zonedDateKey() or zonedTimeKey() (shared/timezone.ts, #829).';
const DAY_STRING = 'BROWSER-CLOCK: toDateString() is the browser\'s day; compare zonedDateKey()/todayKey() (shared/timezone.ts, #829).';
const KEY_DATE = 'BROWSER-CLOCK: a day key made a Date at the browser\'s midnight; the formatter takes the key itself (#829).';
const ZONE = 'ZONE-FORMATTER: a second formatter with a zone is a second clock; use shared/timezone.ts, or timeZone: \'UTC\' to not convert (#829).';

const GET = /^get(Hours|Minutes|Date|Day|FullYear|Month)$/;
const GET_OR_SET = /^[gs]et(Hours|Minutes|Date|Day|FullYear|Month)$/;
const FORMATTER = /^format(Date|DayMonth|Time)$/;

/** @param {any} node the expression without TS casts, non-null marks and parentheses */
function bare(node) {
  let n = node;
  while (n && /^(TSAsExpression|TSNonNullExpression|ParenthesizedExpression|TSSatisfiesExpression)$/.test(n.type)) n = n.expression;
  return n;
}
/** @param {any} node */
const dateArgs = (node) => { const n = bare(node); return n?.type === 'NewExpression' && n.callee.type === 'Identifier' && n.callee.name === 'Date' ? n.arguments : null; };
/** @param {any} node a template that ends in T00:00 or T00:00:00, whatever builds the key */
const keyMidnight = (node) => {
  const arg = bare(dateArgs(node)?.length === 1 ? dateArgs(node)[0] : null);
  return arg?.type === 'TemplateLiteral' && arg.expressions.length > 0 && /T00:00(:00)?$/.test(arg.quasis.at(-1).value.raw);
};

/** @param {any} node a stored value; `key + 'T00:00:00'` is a wall clock and no instant */
const isValue = (node) => { const n = bare(node); return /^(Identifier|MemberExpression|ChainExpression|TemplateLiteral)$/.test(n?.type) || typeof n?.value === 'string'; };

/**
 * The open findings: `<path>#<function>`, with the issue that ends it. Only shrinks.
 * @type {Record<string, string>}
 */
export const KNOWN = {
  // A dose taken now is sent with the device's time; write and read path move together.
  'public/utils/health-meds.ts#toLocalStamp': '#3705',
  // The name of an upload folder; harmless, named in the same issue.
  'public/utils/folder-upload.ts#formatFolderUploadTimestamp': '#3705',
};

/** @param {any} node the name of the declared function around the node, or '' */
const functionOf = (node) => { let n = node; while (n && n.type !== 'FunctionDeclaration') n = n.parent; return n?.id?.name ?? ''; };

export const browserClock = {
  create(/** @type {any} */ context) {
    const source = context.sourceCode;
    const file = relative(context.cwd, context.filename).split('\\').join('/');
    const known = (/** @type {any} */ node) => `${file}#${functionOf(node)}` in KNOWN;
    /** @param {any} id @returns {any} what the variable `id` was bound to, or null */
    const boundTo = (id) => {
      for (let scope = source.getScope(id); scope; scope = scope.upper) {
        const variable = scope.set.get(id.name);
        if (!variable) continue;
        const def = variable.defs[0];
        if (def?.type === 'Variable' && def.node.id.type === 'Identifier') return def.node.init;
        if (def?.type === 'Parameter') return def.node.params.find((/** @type {any} */ p) => p.type === 'AssignmentPattern' && p.left.name === id.name)?.right ?? null;
        return null;
      }
      return null;
    };
    return {
      CallExpression(/** @type {any} */ node) {
        const callee = bare(node.callee);
        if (callee.type === 'Identifier' && FORMATTER.test(callee.name)) {
          const arg = bare(node.arguments[0]);
          if (keyMidnight(arg) || (arg?.type === 'Identifier' && keyMidnight(boundTo(arg)))) context.report({ node, message: KEY_DATE });
          return;
        }
        if (callee.type !== 'MemberExpression' || callee.computed) return;
        const method = callee.property.name;
        if (method === 'toDateString') { context.report({ node: callee.property, message: DAY_STRING }); return; }
        if (!GET_OR_SET.test(method)) return;
        const object = bare(callee.object);
        const direct = dateArgs(object);
        if (direct?.length === 1 && isValue(direct[0]) && GET.test(method)) context.report({ node: callee.property, message: INSTANT });
        const now = direct ?? (object.type === 'Identifier' ? dateArgs(boundTo(object)) : null);
        if (now?.length === 0 && !known(node)) context.report({ node: callee.property, message: NOW });
      },
    };
  },
};

export const zoneFormatter = {
  create(/** @type {any} */ context) {
    return {
      Property(/** @type {any} */ node) {
        if (node.computed || (node.key.name ?? node.key.value) !== 'timeZone' || node.parent.type !== 'ObjectExpression') return;
        if (bare(node.value).value !== 'UTC') context.report({ node, message: ZONE });
      },
    };
  },
};
