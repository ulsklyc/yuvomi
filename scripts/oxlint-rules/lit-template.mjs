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
 *          A template is a tagged template whose tag is `html`, `svg` or `mathml` from lit-html
 *          (`lit-html`, the only entry its package exports for them): a named import under any local name, a
 *          namespace import (`lit.html`), or a const alias of either; render() the same way.
 *          A facade that re-exports them is red (LIT-UNSAFE), since it would hide every
 *          template behind it. LIT-URL takes safeUrl() only as imported from utils/safe-url,
 *          and reads a value with spaces after its quote, a second binding in the same URL
 *          value, srcset, and the to/values/from/by of an <set>/<animate> on href. Files that
 *          do not import lit-html are never read by LIT-URL, LIT-ESC and LIT-CONTAINER.
 * Blind:   LIT-URL: a URL attribute whose value starts with static text (`href="/x/${id}"`);
 *          a write outside the template text (a directive or ref() callback calling
 *          setAttribute, `el.href = v`); `style=${...}` (prose rule in the docs; CSP covers
 *          script, not CSS); an alias made by reassignment or destructuring.
 *          LIT-ESC: esc() called in a helper whose result is bound (esc() inside a function in a
 *          binding is a handler and stays silent on purpose). LIT-CONTAINER: the container
 *          reached under another expression (an alias, `this.el` vs. `el`), a writer on a
 *          descendant of the container (`host.querySelector('ul').append(x)`), a writer in
 *          another file. LIT-UNSAFE: a dynamic import().
 * WHY: Phase 3, P3 (plan K9: every convention with a lint rule seen red).
 */

const URL_ATTRIBUTES = /(?:^|[\s"'])\.?(href|src|action|formaction|xlink:href|poster|ping|background|cite|codebase|data|manifest|longdesc|usemap|icon)\s*=\s*["']?\s*$/i;
// srcset is a list of URLs: safeUrl() reads it as one relative URL and proves nothing.
const LIST_ATTRIBUTE = /(?:^|[\s"'])\.?(srcset|imagesrcset)\s*=\s*["']?\s*$/i;
// <set>/<animate> write an attribute named by attributeName; with href they write a URL.
const ANIMATION_VALUE = /(?:^|[\s"'])(to|values|from|by)\s*=\s*["']?\s*$/i;
const ANIMATES_HREF = /\battributeName\s*=\s*["']?\s*(?:xlink:)?href\b/i;
const HANDLER_ATTRIBUTE = /(?:^|[\s"'])(on[a-z]+)\s*=\s*["']?\s*$/i;
const HTML_SINK = /(?:^|[\s"'])(\.(?:innerHTML|outerHTML)|\.?srcdoc)\s*=\s*["']?\s*$/i;
const UNSAFE_MODULE = /^lit-html\/(?:static\.js|directives\/unsafe-(?:html|svg|mathml)\.js)$/;
const LIT_MODULE = /^lit-html(?:\/|$)/;
// The modules that export lit's tags and render(): the package root and its main file.
const LIT_CORE = /^lit-html$/;
const SAFE_URL_MODULE = /(?:^|\/)safe-url(?:\.ts|\.js)?$/;
const TAG_EXPORTS = new Set(['html', 'svg', 'mathml']);
const WRITERS = new Set(['replaceChildren', 'append', 'appendChild', 'prepend', 'insertBefore', 'removeChild', 'replaceChild', 'insertAdjacentHTML', 'insertAdjacentElement', 'insertAdjacentText', 'setHTMLUnsafe']);
const WRITTEN_PROPERTIES = new Set(['innerHTML', 'outerHTML', 'textContent', 'innerText']);

/**
 * @typedef {{ tags: Set<string>, namespaces: Set<string>, render: Set<string>, safeUrl: Set<string> }} LitNames
 */

/**
 * The local names a file gives lit-html's tags and render() (named, aliased, or through a
 * namespace import) and the import of safeUrl(). Aliases made later (`const h = html`) are added
 * by `followAlias` as the visitor reaches them.
 * @param {any} program
 * @returns {LitNames}
 */
function litNames(program) {
  /** @type {LitNames} */
  const names = { tags: new Set(), namespaces: new Set(), render: new Set(), safeUrl: new Set() };
  for (const statement of program.body) {
    if (statement.type !== 'ImportDeclaration' || statement.importKind === 'type') continue;
    const source = String(statement.source.value);
    if (SAFE_URL_MODULE.test(source)) {
      for (const spec of statement.specifiers) {
        if (spec.type === 'ImportSpecifier' && (spec.imported.name ?? spec.imported.value) === 'safeUrl') names.safeUrl.add(spec.local.name);
      }
      continue;
    }
    if (!LIT_CORE.test(source)) continue;
    for (const spec of statement.specifiers) {
      if (spec.type === 'ImportNamespaceSpecifier') { names.namespaces.add(spec.local.name); continue; }
      if (spec.type !== 'ImportSpecifier' || spec.importKind === 'type') continue;
      const imported = spec.imported.name ?? spec.imported.value;
      if (TAG_EXPORTS.has(imported)) names.tags.add(spec.local.name);
      if (imported === 'render') names.render.add(spec.local.name);
    }
  }
  return names;
}

/**
 * `const h = html` (or `= lit.html`) makes `h` a tag as well.
 * @param {any} node a VariableDeclarator @param {LitNames} names
 */
function followAlias(node, names) {
  if (node.id.type !== 'Identifier' || !node.init) return;
  if (isTag(node.init, names)) names.tags.add(node.id.name);
  else if (isRender(node.init, names)) names.render.add(node.id.name);
}

/** @param {any} node @param {Set<string>} locals @param {Set<string>} namespaces @param {(name: string) => boolean} exported */
const isLitName = (node, locals, namespaces, exported) => (node.type === 'Identifier' && locals.has(node.name))
  || (node.type === 'MemberExpression' && !node.computed && node.object.type === 'Identifier' && namespaces.has(node.object.name) && exported(node.property.name));

/** @param {any} node @param {LitNames} names */
const isTag = (node, names) => isLitName(node, names.tags, names.namespaces, (n) => TAG_EXPORTS.has(n));

/** @param {any} node @param {LitNames} names */
const isRender = (node, names) => isLitName(node, names.render, names.namespaces, (n) => n === 'render');

/** @param {any} node @param {LitNames} names */
const isTemplate = (node, names) => node?.type === 'TaggedTemplateExpression' && isTag(node.tag, names);

/** @param {LitNames} names */
const usesLit = (names) => names.tags.size + names.namespaces.size + names.render.size > 0;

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
    /** @param {any} node */
    const reportFacade = (node) => context.report({ node, message: 'LIT-UNSAFE: re-exporting lit\'s tags or render() makes a facade, and the template rules (LIT-URL, LIT-ESC, LIT-CONTAINER, LIT-UNSAFE) do not see the templates of the files that import it. Import them from lit-html directly.' });
    /** @type {LitNames} */
    let names = litNames({ body: [] });
    return {
      Program(/** @type {any} */ node) { names = litNames(node); },
      VariableDeclarator(/** @type {any} */ node) { followAlias(node, names); },
      TaggedTemplateExpression(/** @type {any} */ node) {
        if (!isTemplate(node, names)) return;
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
        const source = node.source ? String(node.source.value) : null;
        if (source && UNSAFE_MODULE.test(source)) { report(node, `re-exporting ${source}`); return; }
        for (const spec of node.specifiers ?? []) {
          const local = spec.local.name ?? spec.local.value;
          const fromLit = source !== null && LIT_CORE.test(source) && (TAG_EXPORTS.has(local) || local === 'render');
          const ownName = source === null && (names.tags.has(local) || names.render.has(local) || names.namespaces.has(local));
          if (fromLit || ownName) reportFacade(spec);
        }
      },
      ExportAllDeclaration(/** @type {any} */ node) {
        const source = String(node.source.value);
        if (UNSAFE_MODULE.test(source)) report(node, `re-exporting ${source}`);
        else if (LIT_CORE.test(source)) reportFacade(node);
      },
    };
  },
};

export const litUrl = {
  create(/** @type {any} */ context) {
    /** @type {LitNames} */
    let names = litNames({ body: [] });
    /** @param {any} expression */
    const isSafeUrl = (expression) => expression.type === 'CallExpression' && expression.callee.type === 'Identifier' && names.safeUrl.has(expression.callee.name);
    return {
      Program(/** @type {any} */ node) { names = litNames(node); },
      VariableDeclarator(/** @type {any} */ node) { followAlias(node, names); },
      TaggedTemplateExpression(/** @type {any} */ node) {
        if (!isTemplate(node, names)) return;
        const quasis = node.quasi.quasis.map((/** @type {any} */ q) => q.value.raw);
        let inUrl = false;
        node.quasi.expressions.forEach((/** @type {any} */ expression, /** @type {number} */ i) => {
          const before = quasis[i];
          // A second binding right after one in a URL value (nothing or only spaces between):
          // safeUrl('') is '', so the next value would choose the scheme.
          if (inUrl && /^\s*$/.test(before)) {
            context.report({ node: expression, message: 'LIT-URL: a second binding in the same URL value can choose the scheme (safeUrl() of an empty value is empty); build the whole URL first and bind it once through safeUrl().' });
            return;
          }
          inUrl = false;
          const handler = HANDLER_ATTRIBUTE.exec(before);
          if (handler) {
            context.report({ node: expression, message: `LIT-URL: a value bound to the handler attribute ${handler[1]} is code from a string; bind the function as an event (@${handler[1].slice(2)}=\${fn}).` });
            return;
          }
          const list = LIST_ATTRIBUTE.exec(before);
          if (list) {
            context.report({ node: expression, message: `LIT-URL: ${list[1]} is a list of URLs, which safeUrl() cannot check as one; bind src through safeUrl() instead.` });
            return;
          }
          const element = quasis.slice(0, i + 1).join('\u0000');
          const animation = ANIMATION_VALUE.exec(before);
          const url = URL_ATTRIBUTES.exec(before) ?? (animation && ANIMATES_HREF.test(element.slice(element.lastIndexOf('<'))) ? animation : null);
          if (!url) return;
          inUrl = true;
          if (isSafeUrl(expression)) return;
          context.report({ node: expression, message: `LIT-URL: lit sets ${url[1]} as it is and does not filter javascript: - pass the value through safeUrl() imported from utils/safe-url.ts.` });
        });
      },
    };
  },
};

export const litEsc = {
  create(/** @type {any} */ context) {
    /** @type {LitNames} */
    let names = litNames({ body: [] });
    return {
      Program(/** @type {any} */ node) { names = litNames(node); },
      VariableDeclarator(/** @type {any} */ node) { followAlias(node, names); },
      CallExpression(/** @type {any} */ node) {
        if (!usesLit(names) || calleeName(node.callee) !== 'esc') return;
        const ancestors = context.sourceCode.getAncestors(node);
        // The nearest lit binding around the call, and no function between them: esc()
        // inside a handler (`@click=${() => toast(esc(x))}`) builds a string for a string
        // API at click time, not a value lit draws.
        const binding = ancestors.findLastIndex((/** @type {any} */ a, /** @type {number} */ i) => a.type === 'TemplateLiteral'
          && isTemplate(ancestors[i - 1], names) && a.expressions.includes(ancestors[i + 1] ?? node));
        const inBinding = binding >= 0 && !ancestors.slice(binding + 1).some((/** @type {any} */ a) => /Function/.test(a.type));
        if (inBinding) context.report({ node, message: 'LIT-ESC: esc() inside a lit binding escapes twice - lit sets text, never markup, so the user sees &amp;. Bind the raw value.' });
      },
    };
  },
};

export const litContainer = {
  create(/** @type {any} */ context) {
    /** @type {LitNames} */
    let names = litNames({ body: [] });
    /** @type {Set<string>} */
    const containers = new Set();
    /** @type {{ node: any, target: string, what: string }[]} */
    const writes = [];
    const text = (/** @type {any} */ node) => context.sourceCode.getText(node);
    return {
      Program(/** @type {any} */ node) { names = litNames(node); },
      VariableDeclarator(/** @type {any} */ node) { followAlias(node, names); },
      CallExpression(/** @type {any} */ node) {
        if (!usesLit(names)) return;
        if (isRender(node.callee, names) && node.arguments.length >= 2) {
          containers.add(text(node.arguments[1]));
          return;
        }
        const name = calleeName(node.callee);
        if (node.callee.type === 'MemberExpression' && name && WRITERS.has(name)) writes.push({ node, target: text(node.callee.object), what: `${name}()` });
      },
      AssignmentExpression(/** @type {any} */ node) {
        const left = node.left;
        if (!usesLit(names) || left.type !== 'MemberExpression' || left.computed) return;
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
