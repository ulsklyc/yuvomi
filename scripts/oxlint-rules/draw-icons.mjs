/**
 * Module: oxlint rule DRAW-ICONS - no createIcons right after a draw on the same container (#3337)
 * Purpose: Since #3336 (#3319), `draw()` and `elementsOf()` (public/utils/lit-draw.ts) materialise
 *          the Lucide icons of the nodes they draw. A caller's own `createIcons({ el: x })` right
 *          after `draw(x, ...)` replaced every finished SVG with an identical one: 1200 icons
 *          cost about 13 ms more (#3337). The calls went page by page in #3337; this rule keeps
 *          them from growing back with the next page.
 *          Reported: a statement `<any>.createIcons({ el: E })` (also optional, also as the only
 *          statement of an `if` without `else`) whose previous statement in the same block is
 *          - `draw(T, markup)` or `draw(T, markup, 'replace')` with T spelled like E (a TS `as`,
 *            a non-null `!` and parentheses do not count), or
 *          - `const E = elementsOf(...)[i]` or `const [.., E, ..] = elementsOf(...)` without options,
 *          where `draw`/`elementsOf` resolve (scope analysis) to the import from lit-draw.
 *          On for public/**.
 * Blind:   a container that is a descendant of T (`draw(list, ...)` then `createIcons({ el: row })`)
 *          and any statement in between: both need data flow this rule does not follow. Narrow on
 *          purpose: what it reports is always the repeated pass, never a call that also covers
 *          nodes inserted another way.
 * Silent:  an insertAdjacent position (the container keeps children draw did not make), the
 *          fourth argument (`{ icons: false }`: a list that draws its icons in sight order owns
 *          them), another container, a `draw` that is not lit-draw's.
 * WHY: a text guard cannot see this (it reads insertAdjacentHTML/replaceChildren, #668); an AST
 *      rule sees the statement order. Narrow and hard: no baseline, no exceptions.
 */

const MESSAGE = 'DRAW-ICONS: draw()/elementsOf() already materialised the icons of what they drew (#3319); a createIcons right after it on the same container only repeats that work (#3337). Remove the call.';
const LIT_DRAW = /(^|\/)lit-draw(\.ts|\.js)?$/;

/** @param {any} node the expression without TS casts, non-null marks and parentheses */
function bare(node) {
  let n = node;
  while (n && (n.type === 'TSAsExpression' || n.type === 'TSNonNullExpression' || n.type === 'ParenthesizedExpression' || n.type === 'TSTypeAssertion' || n.type === 'TSSatisfiesExpression')) n = n.expression;
  return n;
}

/** @param {any} stmt the container `E` of a `createIcons({ el: E })` statement, or null */
function iconContainer(stmt) {
  let s = stmt;
  if (s?.type === 'IfStatement' && !s.alternate) {
    s = s.consequent;
    if (s?.type === 'BlockStatement') s = s.body.length === 1 ? s.body[0] : null;
  }
  if (s?.type !== 'ExpressionStatement') return null;
  let call = s.expression;
  if (call?.type === 'ChainExpression') call = call.expression;
  if (call?.type !== 'CallExpression') return null;
  const callee = call.callee;
  if (callee?.type !== 'MemberExpression' || callee.computed || callee.property?.name !== 'createIcons') return null;
  const arg = call.arguments[0];
  if (arg?.type !== 'ObjectExpression') return null;
  const el = arg.properties.find((/** @type {any} */ p) => p.type === 'Property' && !p.computed && (p.key?.name === 'el' || p.key?.value === 'el'));
  return el ? bare(el.value) : null;
}

export const drawIcons = {
  create(/** @type {any} */ context) {
    const source = context.sourceCode;
    /** @type {Map<string, 'draw' | 'elementsOf'>} local name -> imported name */
    const imported = new Map();
    /** @type {Set<unknown>} the module-scope variables of those imports */
    const vars = new Set();
    /** @type {any[][]} the statement lists to check once the imports are known */
    const lists = [];

    /** @param {any} id @returns {'draw' | 'elementsOf' | null} */
    const kindOf = (id) => {
      if (id?.type !== 'Identifier' || !imported.has(id.name)) return null;
      for (let scope = source.getScope(id); scope; scope = scope.upper) {
        const v = scope.set.get(id.name);
        if (v) return vars.has(v) ? imported.get(id.name) ?? null : null;
      }
      return null;
    };
    const text = (/** @type {any} */ node) => source.getText(bare(node));

    /** @param {any} prev @param {any} el whether `prev` drew exactly what `el` names */
    const drewInto = (prev, el) => {
      if (prev?.type === 'ExpressionStatement') {
        const call = bare(prev.expression);
        if (call?.type !== 'CallExpression' || kindOf(call.callee) !== 'draw') return false;
        const [target, , position, options] = call.arguments;
        if (!target || options) return false;
        if (position && !(position.type === 'Literal' && position.value === 'replace')) return false;
        return text(target) === source.getText(el);
      }
      if (prev?.type === 'VariableDeclaration' && prev.declarations.length === 1 && el.type === 'Identifier') {
        const { id, init } = prev.declarations[0];
        let call = bare(init);
        if (call?.type === 'MemberExpression' && call.computed) call = bare(call.object);
        if (call?.type !== 'CallExpression' || kindOf(call.callee) !== 'elementsOf' || call.arguments.length > 2) return false;
        if (id.type === 'Identifier') return id.name === el.name;
        if (id.type === 'ArrayPattern') return id.elements.some((/** @type {any} */ e) => e?.type === 'Identifier' && e.name === el.name);
      }
      return false;
    };

    return {
      ImportDeclaration(/** @type {any} */ node) {
        if (node.importKind === 'type' || !LIT_DRAW.test(String(node.source.value))) return;
        for (const spec of node.specifiers) {
          if (spec.type !== 'ImportSpecifier' || spec.importKind === 'type') continue;
          const name = spec.imported.name ?? spec.imported.value;
          if (name === 'draw' || name === 'elementsOf') imported.set(spec.local.name, name);
        }
      },
      Program(/** @type {any} */ node) { lists.push(node.body); },
      BlockStatement(/** @type {any} */ node) { lists.push(node.body); },
      SwitchCase(/** @type {any} */ node) { lists.push(node.consequent); },
      'Program:exit'(/** @type {any} */ program) {
        if (!imported.size) return;
        const moduleScope = source.getScope(program);
        for (const scope of [moduleScope, ...moduleScope.childScopes]) {
          for (const name of imported.keys()) {
            const v = scope.set.get(name);
            if (v?.defs.some((/** @type {any} */ d) => d.type === 'ImportBinding')) vars.add(v);
          }
        }
        for (const body of lists) {
          for (let i = 1; i < body.length; i++) {
            const el = iconContainer(body[i]);
            if (el && drewInto(body[i - 1], el)) context.report({ node: body[i], message: MESSAGE });
          }
        }
      },
    };
  },
};
