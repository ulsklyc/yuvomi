/**
 * Module: oxlint rules LIT-UNSAFE, LIT-URL, LIT-ESC, LIT-CONTAINER - the conventions of
 *         docs/frontend-templates.md that a template can break without a test noticing
 * Purpose: lit-html parses only the strings of a template literal as HTML; every `${...}` is a
 *          value (text, attribute, property, event). That is the guarantee that replaces esc()
 *          (Phase 3, plan K1), and four spellings take it back:
 *          - LIT-UNSAFE: the directives and statics that parse a string as HTML again
 *            (unsafeHTML, unsafeSVG, unsafeMathML, unsafeStatic, `lit-html/static.js`), and the
 *            bindings that do the same (a property binding to innerHTML or outerHTML, `srcdoc`).
 *            They are innerHTML under another name; Yuvomi has no case for them.
 *          - LIT-URL: lit sets an attribute value as it is and does not filter `javascript:`.
 *            A binding that starts the value of a URL attribute (href, src, action, formaction,
 *            xlink:href, poster, ...) goes through safeUrl() (public/utils/safe-url.ts); a
 *            binding to an inline handler attribute (`onclick=${...}`) is code from a string and
 *            is red whatever it holds (events bind with `@click=${fn}`).
 *          - LIT-ESC: esc() inside a lit binding escapes twice: the user sees `&amp;` (lit
 *            already sets text, never markup).
 *          - LIT-CONTAINER: the container given to lit's render() belongs to lit. A second
 *            writer (replaceChildren, append, insertAdjacentHTML, textContent = ...) in the same
 *            file breaks lit's parts on the next render; what sits beside lit's content gets its
 *            own element.
 *          A template is a tagged template whose tag is the local name of `html` or `svg`
 *          imported from lit-html (aliases followed); render is the local name of lit-html's
 *          `render`. Files that do not import lit-html are never read by LIT-URL, LIT-ESC and
 *          LIT-CONTAINER.
 * Blind:   LIT-URL: a URL attribute whose value starts with static text (`href="/x/${id}"`);
 *          a property binding through a variable name (`.${prop}`), a spread of attributes.
 *          LIT-ESC: esc() called in a helper whose result is bound. LIT-CONTAINER: the container
 *          reached under another expression (an alias, `this.el` vs. `el`), a writer in another
 *          file. LIT-UNSAFE: a dynamic import().
 * WHY: Phase 3, P3 (plan K9: every convention with a lint rule seen red).
 */

const URL_ATTRIBUTES = /(?:^|[\s"'])\.?(href|src|srcset|action|formaction|xlink:href|poster|ping|background|cite|codebase|data|manifest|longdesc|usemap|icon)\s*=\s*["']?$/i;
const HANDLER_ATTRIBUTE = /(?:^|[\s"'])(on[a-z]+)\s*=\s*["']?$/i;
const HTML_SINK = /(?:^|[\s"'])(\.(?:innerHTML|outerHTML)|\.?srcdoc)\s*=\s*["']?$/i;
const UNSAFE_MODULE =/^lit-html\/(?:static\.js|directives\/unsafe-(?:html|svg|mathml)\.js)$/;
const LIT_MODULE = /^lit-html(?:\/|$)/;
const WRITERS = new Set(['replaceChildren', 'append', 'appendChild', 'prepend', 'insertBefore', 'removeChild', 'replaceChild', 'insertAdjacentHTML', 'insertAdjacentElement', 'insertAdjacentText', 'setHTMLUnsafe']);
const WRITTEN_PROPERTIES = new Set(['innerHTML', 'outerHTML', 'textContent', 'innerText']);

/**
 * The local names a file gives lit-html's exports.
 * @param {any} program
 */
function litNames(program) {
  /** @type {{ tags: Set<string>, render: Set<string> }} */
  const names = { tags: new Set(), render: new Set() };
  for (const statement of program.body) {
    if (statement.type !== 'ImportDeclaration' || statement.source.value !== 'lit-html' || statement.importKind === 'type') continue;
    for (const spec of statement.specifiers) {
      if (spec.type !== 'ImportSpecifier' || spec.importKind === 'type') continue;
      const imported = spec.imported.name ?? spec.imported.value;
      if (imported === 'html' || imported === 'svg') names.tags.add(spec.local.name);
      if (imported === 'render') names.render.add(spec.local.name);
    }
  }
  return names;
}

/** @param {any} node @param {Set<string>} tags */
const isTemplate = (node, tags) => node.type === 'TaggedTemplateExpression' && node.tag.type === 'Identifier' && tags.has(node.tag.name);

/** @param {any} callee */
const calleeName = (callee) => {
  if (callee.type === 'Identifier') return callee.name;
  if (callee.type === 'MemberExpression' && !callee.computed && callee.property.type === 'Identifier') return callee.property.name;
  return null;
};

export const litUnsafe = {
  create(/** @type {any} */ context) {
    /** @param {any} node @param {string} what */
    const report = (node, what) => context.report({ node, message: `LIT-UNSAFE: ${what} parses a string as HTML again - innerHTML under another name, and the end of lit's guarantee that only template literals become markup. Bind the value (text, attribute, property) or build the node; see docs/frontend-templates.md.` });
    /** @type {Set<string>} */
    let tags = new Set();
    return {
      Program(/** @type {any} */ node) { tags = litNames(node).tags; },
      TaggedTemplateExpression(/** @type {any} */ node) {
        if (!isTemplate(node, tags)) return;
        node.quasi.expressions.forEach((/** @type {any} */ expression, /** @type {number} */ i) => {
          const sink = HTML_SINK.exec(node.quasi.quasis[i].value.raw);
          if (sink) report(expression, `a binding to ${sink[1]}`);
        });
      },
      ImportDeclaration(/** @type {any} */ node) {
        const source = String(node.source.value);
        if (UNSAFE_MODULE.test(source)) { report(node, `importing ${source}`); return; }
        if (!LIT_MODULE.test(source)) return;
        for (const spec of node.specifiers) {
          const imported = spec.type === 'ImportSpecifier' ? (spec.imported.name ?? spec.imported.value) : null;
          if (imported && /^unsafe/.test(imported)) report(spec, imported);
        }
      },
      ExportNamedDeclaration(/** @type {any} */ node) {
        if (node.source && UNSAFE_MODULE.test(String(node.source.value))) report(node, `re-exporting ${node.source.value}`);
      },
      ExportAllDeclaration(/** @type {any} */ node) {
        if (UNSAFE_MODULE.test(String(node.source.value))) report(node, `re-exporting ${node.source.value}`);
      },
    };
  },
};

export const litUrl = {
  create(/** @type {any} */ context) {
    /** @type {Set<string>} */
    let tags = new Set();
    return {
      Program(/** @type {any} */ node) { tags = litNames(node).tags; },
      TaggedTemplateExpression(/** @type {any} */ node) {
        if (!isTemplate(node, tags)) return;
        node.quasi.expressions.forEach((/** @type {any} */ expression, /** @type {number} */ i) => {
          const before = node.quasi.quasis[i].value.raw;
          const handler = HANDLER_ATTRIBUTE.exec(before);
          if (handler) {
            context.report({ node: expression, message: `LIT-URL: a value bound to the handler attribute ${handler[1]} is code from a string; bind the function as an event (@${handler[1].slice(2)}=\${fn}).` });
            return;
          }
          const url = URL_ATTRIBUTES.exec(before);
          if (!url) return;
          if (expression.type === 'CallExpression' && calleeName(expression.callee) === 'safeUrl') return;
          context.report({ node: expression, message: `LIT-URL: lit sets ${url[1]} as it is and does not filter javascript: - pass the value through safeUrl() from utils/safe-url.ts.` });
        });
      },
    };
  },
};

export const litEsc = {
  create(/** @type {any} */ context) {
    /** @type {Set<string>} */
    let tags = new Set();
    return {
      Program(/** @type {any} */ node) { tags = litNames(node).tags; },
      CallExpression(/** @type {any} */ node) {
        if (tags.size === 0 || calleeName(node.callee) !== 'esc') return;
        const ancestors = context.sourceCode.getAncestors(node);
        const inBinding = ancestors.some((/** @type {any} */ a, /** @type {number} */ i) => a.type === 'TemplateLiteral'
          && isTemplate(ancestors[i - 1], tags) && a.expressions.includes(ancestors[i + 1] ?? node));
        if (inBinding) context.report({ node, message: 'LIT-ESC: esc() inside a lit binding escapes twice - lit sets text, never markup, so the user sees &amp;. Bind the raw value.' });
      },
    };
  },
};

export const litContainer = {
  create(/** @type {any} */ context) {
    /** @type {Set<string>} */
    let renders = new Set();
    /** @type {Set<string>} */
    const containers = new Set();
    /** @type {{ node: any, target: string, what: string }[]} */
    const writes = [];
    const text = (/** @type {any} */ node) => context.sourceCode.getText(node);
    return {
      Program(/** @type {any} */ node) { renders = litNames(node).render; },
      CallExpression(/** @type {any} */ node) {
        if (renders.size === 0) return;
        if (node.callee.type === 'Identifier' && renders.has(node.callee.name) && node.arguments.length >= 2) {
          containers.add(text(node.arguments[1]));
          return;
        }
        const name = calleeName(node.callee);
        if (node.callee.type === 'MemberExpression' && name && WRITERS.has(name)) writes.push({ node, target: text(node.callee.object), what: `${name}()` });
      },
      AssignmentExpression(/** @type {any} */ node) {
        const left = node.left;
        if (renders.size === 0 || left.type !== 'MemberExpression' || left.computed) return;
        if (WRITTEN_PROPERTIES.has(left.property.name)) writes.push({ node, target: text(left.object), what: `${left.property.name} =` });
      },
      'Program:exit'() {
        for (const { node, target, what } of writes) {
          if (!containers.has(target)) continue;
          context.report({ node, message: `LIT-CONTAINER: ${target} is a container of lit's render() and ${what} writes into it as well; lit's parts break on the next render. Give what sits beside lit's content an element of its own.` });
        }
      },
    };
  },
};
