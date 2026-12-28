/**
 * Module: oxlint rules TX-ASYNC-FN and TX-AWAIT-INSIDE - a transaction body is synchronous
 * Purpose: better-sqlite3 and withTx() throw on a returned promise and roll back, and code after
 *          the first await runs outside any transaction.
 *          TX-ASYNC-FN: an async function handed to `x.transaction(...)` or `withTx(...)`.
 *          TX-AWAIT-INSIDE: an await somewhere inside a synchronous one.
 *          The function counts written in place, and passed by name when the name leads (scope
 *          analysis, over `const` aliases) to a function of the same file. In place the function
 *          or the await is reported, by name the argument: the function itself may be fine for
 *          its other callers.
 *          On for every linted file, both hard.
 * Blind:   a function from another file, a member (`jobs.work`), a parameter, `bind()`, a choice
 *          (`a ? b : c`), a name that is assigned again, an aliased import of withTx, and a synchronous function that
 *          returns a promise. The type of withTx() (TypeScript callers) and its thenable guard
 *          (every caller, when it runs) catch these.
 * WHY: selectors until 28 Dec 2026; a selector cannot follow a name (#2686).
 */
const ASYNC_FN = 'TX-ASYNC-FN: db.transaction() and withTx() need a synchronous function; both throw on a returned promise and roll back, and code after the first await runs outside the transaction.';
const AWAIT_INSIDE = 'TX-AWAIT-INSIDE: an await inside a db.transaction() or withTx() body runs after the commit.';

const FUNCTION = /^(FunctionExpression|ArrowFunctionExpression|FunctionDeclaration)$/;

/** @param {any} node */
const isTxCall = (node) => node?.type === 'CallExpression'
  && (node.callee.name === 'withTx' || /^(transaction|withTx)$/.test(node.callee.property?.name ?? ''));

/** @param {any} node the expression without TypeScript's `as`, `satisfies` and `!` */
const bare = (node) => {
  let n = node;
  while (/^(TSAsExpression|TSSatisfiesExpression|TSNonNullExpression|ParenthesizedExpression)$/.test(n?.type)) n = n.expression;
  return n;
};

/**
 * @param {any} source @param {any} id
 * @returns {any} the function of this file that the name stands for, or null
 */
function functionNamed(source, id) {
  let name = id;
  for (let hops = 0; hops < 5; hops += 1) {
    let variable = null;
    for (let scope = source.getScope(name); scope && !variable; scope = scope.upper) variable = scope.set.get(name.name) ?? null;
    // An overloaded function has one definition per signature; the one with a body counts.
    const def = variable?.defs.find((/** @type {any} */ d) => d.node.body) ?? variable?.defs[0];
    if (variable?.references.some((/** @type {any} */ r) => r.isWrite() && !r.init)) return null;
    if (def?.type === 'FunctionName') return def.node;
    if (def?.type !== 'Variable' || def.node.id.type !== 'Identifier') return null;
    const init = bare(def.node.init);
    if (FUNCTION.test(init?.type)) return init;
    if (init?.type !== 'Identifier') return null;
    name = init;
  }
  return null;
}

/**
 * @param {any} context
 * @param {(fn: any, argument: any, awaits: any[]) => void} judge every body of a transaction in the
 *        file, as it was handed over, with the awaits inside it
 */
function eachBody(context, judge) {
  /** @type {any[]} */
  const calls = [];
  /** @type {Map<any, any[]>} the awaits inside a function, nested ones included */
  const awaits = new Map();
  return {
    CallExpression(/** @type {any} */ node) { if (isTxCall(node)) calls.push(node); },
    AwaitExpression(/** @type {any} */ node) {
      for (let n = node.parent; n; n = n.parent) {
        if (FUNCTION.test(n.type)) awaits.set(n, [...(awaits.get(n) ?? []), node]);
      }
    },
    'Program:exit'() {
      for (const call of calls) {
        for (const argument of call.arguments) {
          const node = bare(argument);
          const fn = FUNCTION.test(node.type) ? node : node.type === 'Identifier' ? functionNamed(context.sourceCode, node) : null;
          if (fn) judge(fn, node, awaits.get(fn) ?? []);
        }
      }
    },
  };
}

export const txAsyncFn = {
  create(/** @type {any} */ context) {
    return eachBody(context, (fn, argument) => {
      if (fn.async) context.report({ node: argument, message: ASYNC_FN });
    });
  },
};

export const txAwaitInside = {
  create(/** @type {any} */ context) {
    const seen = new Set();
    return eachBody(context, (fn, argument, awaits) => {
      if (fn.async || awaits.length === 0) return;
      for (const node of fn === argument ? awaits : [argument]) {
        if (seen.has(node)) continue;
        seen.add(node);
        context.report({ node, message: AWAIT_INSIDE });
      }
    });
  },
};
