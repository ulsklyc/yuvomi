/**
 * Module: oxlint rules LIT-UNSAFE, LIT-URL, LIT-ESC, LIT-CONTAINER, LIT-BINDING - the conventions of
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
 *          - LIT-BINDING: a binding only where lit keeps a part (lit.dev, "Valid expression
 *            locations"; lit throws in development and renders nonsense in production): not where
 *            a tag or attribute name belongs, not in a comment, not in the content of <template>
 *            or <textarea>, not as child content of a contenteditable element (a descendant's
 *            attribute, property and event parts survive an edit, contenteditable="false" ends
 *            it); not on an attribute the element names twice
 *            (the parser keeps the first); not `value=` on <input> (the default value; bind
 *            `.value`). It stands in for eslint-plugin-lit (#3047: binding-positions,
 *            no-duplicate-template-bindings, no-value-attribute) without eslint as a peer.
 *          A template is a tagged template whose tag is `html`, `svg` or `mathml` from lit-html
 *          (`lit-html`, the only entry its package exports for them): a named import under any local name, a
 *          namespace import (`lit.html`), or a const alias of either; render() the same way.
 *          A facade that re-exports them is red (LIT-UNSAFE), since it would hide every
 *          template behind it: an export specifier (also one before its alias), `export *`,
 *          `export const h = html`, `export default render`. Where a binding sits is read with a
 *          small HTML state machine over the static strings (templateBindings), not from the text
 *          just before it: `href=` in running text, in a comment or inside another attribute's
 *          value is text, and an HTML sink is red wherever the binding sits in its value.
 *          All four compare variables, not spellings: a name counts as lit's tag, render() or
 *          safeUrl() only where it resolves (scope analysis) to the import or a const alias of
 *          it; a parameter or local that shadows it is another variable (#3046).
 *          LIT-URL takes safeUrl() only as imported from public/utils/safe-url (root-absolute or
 *          relative, resolved from the file; a lookalike module is not it, #3050) and reads the whole
 *          value: a binding at its start (after spaces too) goes through safeUrl(), and only a
 *          path, query or fragment may follow it directly (`${safeUrl(x)}:y` or `\t:y` makes a
 *          scheme of a relative "javascript"); static text before a binding must decide the
 *          scheme, by an allowlist (http, https, mailto, tel, webcal, or a relative start), never by a
 *          pattern of bad schemes (`java${x}`, `jav\tascript:`, `&#106;ava` are red); a second binding right after safeUrl() is red; srcset; the to/from/by of
 *          an <set>/<animate> whose static attributeName is href (or holds a character
 *          reference, read as href), before or after it, and
 *          its values (a list of URLs, red like srcset).
 *          Every check waits for the end of the file: an alias declared after the function that
 *          uses it (`function f() { return h`...`; } const h = html;`) is known by then.
 *          LIT-CONTAINER compares elements, not spellings: the root of the expression resolves
 *          through scope analysis to its variable, `this` to its class; a computed member
 *          (`el['textContent']`) is a writer, an insertion beside it (beforebegin, afterend) not.
 *          Files that do not import lit-html are never read by LIT-URL, LIT-ESC, LIT-CONTAINER and LIT-BINDING.
 * Blind:   LIT-URL: an attributeName that is itself bound; a write outside the template text (a
 *          directive or ref() callback calling setAttribute, `el.href = v`); `style=${...}`
 *          (prose rule in the docs; CSP covers script, not CSS); an alias made by reassignment
 *          or destructuring; `<style>` content is read as markup (`<textarea>` content is text).
 *          LIT-BINDING: markup the parser repairs (no-invalid-html is not checked);
 *          `contenteditable` set by a binding (decided at run time, so silent) or by code.
 *          LIT-ESC: esc() called in a helper whose result is bound; a callback whose result lit
 *          renders counts only as the argument of map/flatMap/repeat with esc() in what it
 *          returns (#3050) - any other function in a binding is a handler and stays silent. LIT-CONTAINER: the container
 *          reached under another expression (an alias, a parameter, `this.el` vs. `el`), a writer
 *          on a descendant of the container (`host.querySelector('ul').append(x)`), a writer in
 *          another file. LIT-UNSAFE: a dynamic import(); an exported function that wraps a tag
 *          (an unsafe directive inside it is red at its import). The package `lit` (which
 *          re-exports lit-html) is not read: it is not a dependency, and adding it goes through
 *          IMPORTED_PACKAGES (test:vendor-policy), where this list has to follow.
 * WHY: Phase 3, P3 (plan K9: every convention with a lint rule seen red).
 */

// Attribute names as the template writes them (`.` marks a property binding).
const URL_ATTRIBUTE = /^\.?(href|src|action|formaction|xlink:href|poster|ping|background|cite|codebase|data|manifest|longdesc|usemap|icon)$/i;
// srcset is a list of URLs: safeUrl() reads it as one relative URL and proves nothing.
const LIST_ATTRIBUTE = /^\.?(srcset|imagesrcset)$/i;
// <set>/<animate> write an attribute named by attributeName; with href they write a URL.
const ANIMATION_VALUE = /^(to|values|from|by)$/i;
const ANIMATED_HREF = /^\s*(?:xlink:)?href\s*$/i;

/**
 * Whether a static attributeName names href. The HTML parser decodes character references in
 * the value (`&#104;ref` is href, Codex on #3045); a name that holds one is not read further and
 * counts as href, so the rule fails closed. No attribute name needs a reference.
 * @param {string | undefined} name
 */
const animatesHref = (name) => name !== undefined && (name.includes('&') || ANIMATED_HREF.test(name));
const HANDLER_ATTRIBUTE = /^on[a-z]+$/i;
const HTML_SINK = /^(\.(?:innerHTML|outerHTML)|\.?srcdoc)$/i;
// Static text before a binding decides the scheme only in two shapes: a fixed scheme from this
// list, or a relative reference whose first delimiter (/ ? #) follows nothing but scheme
// characters. An allowlist, not a pattern of what is bad: the browser drops tab, CR and LF in a
// URL and decodes character references, so `jav\tascript:` and `&#106;ava` are `javascript`;
// both fall out of it (a tab or `&` is neither a scheme character nor a delimiter), as does
// `java${x}`.
const FIXED_SCHEME = /^(?:https?|mailto|tel|webcal):/i;
const RELATIVE_START = /^[a-z0-9+.-]*[/?#]/i;
// After a URL from safeUrl() only a path, query or fragment may follow (`${safeUrl(x)}:y`,
// `${safeUrl(x)}\t:y` turn a relative "javascript" into a scheme), or whitespace that ends the
// value (the parser trims it).
const SAFE_SUFFIX = /^[/?#]/;
import { posix, sep } from 'node:path';

const UNSAFE_MODULE = /^lit-html\/(?:static\.js|directives\/unsafe-(?:html|svg|mathml)\.js)$/;
const LIT_MODULE = /^lit-html(?:\/|$)/;
// The modules that export lit's tags and render(): the package root and its main file.
const LIT_CORE = /^lit-html$/;

/**
 * Whether an import source names public/utils/safe-url, resolved from the importing file the way
 * the app resolves it: root-absolute (`/utils/safe-url.ts`) against the `public/` the file sits
 * in, relative against its folder. Another module of the same name is not the checked
 * implementation (Mistral on #3045, #3050).
 * @param {string} source @param {string} filename
 */
function isSafeUrlModule(source, filename) {
  const file = filename.split(sep).join('/');
  const at = file.lastIndexOf('/public/');
  if (at < 0) return false;
  const root = file.slice(0, at + '/public'.length);
  const target = source.startsWith('/') ? posix.join(root, source)
    : source.startsWith('.') ? posix.join(posix.dirname(file), source) : null;
  return target !== null && target.replace(/\.(?:ts|js)$/, '') === `${root}/utils/safe-url`;
}
const TAG_EXPORTS = new Set(['html', 'svg', 'mathml']);
const WRITERS = new Set(['replaceChildren', 'append', 'appendChild', 'prepend', 'insertBefore', 'removeChild', 'replaceChild', 'insertAdjacentHTML', 'insertAdjacentElement', 'insertAdjacentText', 'setHTMLUnsafe']);
const WRITTEN_PROPERTIES = new Set(['innerHTML', 'outerHTML', 'textContent', 'innerText']);

/**
 * @typedef {'tags' | 'namespaces' | 'render' | 'safeUrl'} Kind
 * @typedef {{ tags: Set<string>, namespaces: Set<string>, render: Set<string>, safeUrl: Set<string>,
 *   vars: Record<Kind, Set<unknown>>, resolve: (id: any) => unknown, imports: { kind: Kind, id: any }[] }} LitNames
 * @typedef {{ name: string, attrs: Map<string, string>, names: string[], bound: Set<string> }} Tag
 * @typedef {{ attr: string, tag: Tag, parts: (string | number)[], repeated: boolean }} Value
 * @typedef {'text' | 'attribute' | 'element' | 'tag-name' | 'attribute-name' | 'comment' | 'template' | 'textarea' | 'contenteditable'} Place
 * @typedef {{ index: number, value: Value | null, place: Place }} Binding
 */

/**
 * The static strings as lit receives them: cooked, so `\n` is a newline and `\u0069` an "i"
 * (Codex on #3045: the raw source let `.\u0069nnerHTML=` and `href="\n${x}"` through). A tagged
 * template keeps an invalid escape as `cooked: null`; its raw text is the best reading then.
 * @param {any} node a TaggedTemplateExpression
 * @returns {string[]}
 */
const templateStrings = (node) => node.quasi.quasis.map((/** @type {any} */ q) => q.value.cooked ?? q.value.raw);

// HTML void elements have no content and no end tag: they open no element on the stack.
// The contenteditable values that make an element editable (HTML, the contenteditable attribute).
const EDITABLE = new Set(['', 'true', 'plaintext-only']);
/**
 * A static contenteditable value as the parser reads it: numeric character references decoded
 * (also without `;`, as in an attribute value), lower case (an enumerated attribute). A named
 * reference never yields an ASCII letter or `-`, so a value with one matches no keyword and
 * inherits, as in the browser (Codex on #3055).
 * @param {string | undefined} value
 */
function editableValue(value) {
  if (value === undefined) return undefined;
  return value.replace(/&#(?:[xX]([0-9a-fA-F]+)|([0-9]+));?/g, (_, hex, dec) => {
    const n = hex ? parseInt(hex, 16) : parseInt(dec, 10);
    return n > 0 && n <= 0x10ffff && (n < 0xd800 || n > 0xdfff) ? String.fromCodePoint(n) : '\uFFFD';
  }).toLowerCase();
}

const VOID_ELEMENTS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);

/**
 * Where each binding of a template sits, read with a small HTML state machine over the static
 * strings: an attribute value (with its attribute, element and the value's parts), text, an
 * element binding (`<p ${ref()}>`), or a place where lit keeps no part - a tag or attribute
 * name, a comment, or the content of <template>, <textarea> or a contenteditable element (the
 * content of <textarea> is raw text: no tag inside it opens).
 * @param {string[]} quasis
 * @returns {Binding[]}
 */
function templateBindings(quasis) {
  /** @type {Binding[]} */
  const bindings = [];
  let mode = 'text';
  /** @type {Tag | null} */
  let tag = null;
  /** @type {Value | null} */
  let value = null;
  let name = '';
  /** @type {string | null} */
  let pending = null;
  let quote = '';
  // The open elements, each with the place its content gives a binding (null: lit keeps parts).
  // <template> content stays <template> all the way down (lit does not walk it); contenteditable
  // holds until a descendant sets "false"; a bound contenteditable is decided at run time (null).
  /** @type {{ name: string, place: Place | null }[]} */
  const open = [];
  // Inside <textarea> content: raw text up to </textarea, wherever the textarea sits.
  let raw = false;
  // A value for the attribute just named; repeated when the element named it before.
  const newValue = () => {
    const attr = pending ?? '';
    const named = (tag?.names ?? []).filter((n) => n === attr.toLowerCase()).length;
    return { attr, tag: /** @type {Tag} */ (tag), parts: [], repeated: named > 1 };
  };
  /** @param {string} c */
  const addStatic = (c) => {
    const parts = /** @type {Value} */ (value).parts;
    if (typeof parts.at(-1) === 'string') parts[parts.length - 1] += c;
    else parts.push(c);
  };
  const endValue = () => {
    if (tag && value) {
      // The parser keeps the first of two equal attribute names.
      const key = value.attr.toLowerCase();
      if (!tag.attrs.has(key)) tag.attrs.set(key, value.parts.filter((p) => typeof p === 'string').join(''));
      if (value.parts.some((p) => typeof p === 'number')) tag.bound.add(value.attr.toLowerCase());
    }
    value = null;
    pending = null;
  };
  // An attribute without a value (`<div contenteditable>`) is known once the next one starts.
  const endBare = () => {
    if (tag && pending !== null && !tag.attrs.has(pending.toLowerCase())) tag.attrs.set(pending.toLowerCase(), '');
    pending = null;
  };
  /** The tag just closed with `>`: push or pop it on the stack of open elements. */
  const closeTag = () => {
    const tagName = (tag?.name ?? '').toLowerCase();
    const closing = tagName.startsWith('/');
    const bare = closing ? tagName.slice(1) : tagName;
    if (closing) {
      raw = false;
      // An end tag closes its element and whatever was left open inside it.
      const at = open.map((e) => e.name).lastIndexOf(bare);
      if (at !== -1) open.length = at;
      return;
    }
    if (!tag || !bare || VOID_ELEMENTS.has(bare)) return;
    const parent = open.at(-1)?.place ?? null;
    const editable = editableValue(tag.attrs.get('contenteditable'));
    const bound = tag.bound;
    /** @type {Place | null} */
    let place = parent;
    if (parent === 'template' || bare === 'template') place = 'template';
    else if (bare === 'textarea') place = 'textarea';
    // Bound as attribute, boolean or property (.contentEditable), it is decided at run time.
    else if (['contenteditable', '?contenteditable', '.contenteditable'].some((n) => bound.has(n))) place = null;
    // HTML: "", "true" and "plaintext-only" edit, "false" stops; any other value inherits.
    else if (EDITABLE.has(editable ?? '-')) place = 'contenteditable';
    else if (editable === 'false') place = null;
    if (bare === 'textarea') raw = true;
    open.push({ name: bare, place });
  };
  quasis.forEach((text, q) => {
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (mode === 'text') {
        if (raw) {
          if (/^<\/textarea[\s/>]/i.test(text.slice(i, i + 11))) { mode = 'tagname'; tag = { name: '', attrs: new Map(), names: [], bound: new Set() }; }
        } else if (text.startsWith('<!--', i)) { mode = 'comment'; i += 3; }
        else if (c === '<' && /[a-z/]/i.test(text[i + 1] ?? '')) { mode = 'tagname'; tag = { name: '', attrs: new Map(), names: [], bound: new Set() }; }
      } else if (mode === 'comment') {
        if (text.startsWith('-->', i)) { mode = 'text'; i += 2; }
      } else if (mode === 'tagname') {
        if (/[\s>]/.test(c) || (c === '/' && tag?.name)) { mode = 'tag'; i--; } else if (tag) tag.name += c;
      } else if (mode === 'tag') {
        if (c === '>') { endBare(); closeTag(); mode = 'text'; }
        else if (c === '=' && pending !== null) mode = 'before';
        else if (!/[\s/]/.test(c)) { endBare(); name = c; mode = 'attrname'; }
      } else if (mode === 'attrname') {
        if (c === '=') { pending = name; tag?.names.push(name.toLowerCase()); mode = 'before'; }
        else if (/[\s/>]/.test(c)) { pending = name; tag?.names.push(name.toLowerCase()); mode = 'tag'; i--; }
        else name += c;
      } else if (mode === 'before') {
        if (/\s/.test(c)) continue;
        if (c === '>') { endBare(); closeTag(); mode = 'text'; continue; }
        value = newValue();
        quote = c === '"' || c === "'" ? c : '';
        if (!quote) addStatic(c);
        mode = 'value';
      } else if (mode === 'value') {
        if (quote ? c === quote : /[\s>]/.test(c)) { endValue(); mode = 'tag'; if (!quote) i--; }
        else addStatic(c);
      }
    }
    if (q === quasis.length - 1) return;
    if (mode === 'before') {
      value = newValue();
      quote = '';
      mode = 'value';
    }
    /** @type {Place} */
    let place = 'text';
    if (mode === 'value') place = 'attribute';
    else if (mode === 'comment') place = 'comment';
    else if (mode === 'tagname' || (mode === 'text' && !raw && /<\/?$/.test(text))) place = 'tag-name';
    else if (mode === 'attrname') place = 'attribute-name';
    // In a tag, a binding followed by a name character or `=` is part of an attribute name.
    else if (mode === 'tag') place = /^[^\s/>]/.test(quasis[q + 1] ?? '') ? 'attribute-name' : 'element';
    // lit does not walk <template>/<textarea> content at all; in a contenteditable element only
    // child content is lost to an edit, parts on a descendant's attributes stay (Codex on #3055).
    const region = open.at(-1)?.place ?? null;
    if (region && place !== 'tag-name' && (region !== 'contenteditable' || place === 'text')) place = region;
    if (mode === 'value' && value) {
      /** @type {Value} */ (value).parts.push(q);
      bindings.push({ index: q, value, place });
    } else bindings.push({ index: q, value: null, place });
  });
  return bindings;
}

/**
 * The local names a file gives lit-html's tags and render() (named, aliased, or through a
 * namespace import) and the import of safeUrl(). Aliases made later (`const h = html`) are added
 * by `followAlias` once every check runs (resolveAliases). Each name is kept with the variable
 * its import declares, resolved when the checks run.
 * @param {any} program
 * @param {any} [context] the rule context (scope analysis, filename); none before Program
 * @returns {LitNames}
 */
function litNames(program, context = undefined) {
  /** @type {LitNames} */
  const names = {
    tags: new Set(), namespaces: new Set(), render: new Set(), safeUrl: new Set(),
    vars: { tags: new Set(), namespaces: new Set(), render: new Set(), safeUrl: new Set() },
    resolve: context ? (id) => resolveName(context, id) : () => null,
    imports: [],
  };
  /** @param {Kind} kind @param {any} id */
  const add = (kind, id) => { names[kind].add(id.name); names.imports.push({ kind, id }); };
  for (const statement of program.body) {
    if (statement.type !== 'ImportDeclaration' || statement.importKind === 'type') continue;
    const source = String(statement.source.value);
    if (context && isSafeUrlModule(source, context.filename)) {
      for (const spec of statement.specifiers) {
        if (spec.type === 'ImportSpecifier' && (spec.imported.name ?? spec.imported.value) === 'safeUrl') add('safeUrl', spec.local);
      }
      continue;
    }
    if (!LIT_CORE.test(source)) continue;
    for (const spec of statement.specifiers) {
      if (spec.type === 'ImportNamespaceSpecifier') { add('namespaces', spec.local); continue; }
      if (spec.type !== 'ImportSpecifier' || spec.importKind === 'type') continue;
      const imported = spec.imported.name ?? spec.imported.value;
      if (TAG_EXPORTS.has(imported)) add('tags', spec.local);
      if (imported === 'render') add('render', spec.local);
    }
  }
  return names;
}

/**
 * The variable an identifier names, found through scope analysis (null for a global). The rules
 * compare variables, not spellings: a parameter or local that shadows lit's `html` or the
 * imported safeUrl is another variable (Codex on #3045, #3046).
 * @param {any} context @param {any} id
 */
function resolveName(context, id) {
  for (let scope = context.sourceCode.getScope(id); scope; scope = scope.upper) {
    const variable = scope.set.get(id.name);
    if (variable) return variable;
  }
  return null;
}

/**
 * `const h = html` (or `= lit.html`) makes `h` a tag as well.
 * @param {any} node a VariableDeclarator @param {LitNames} names
 */
function followAlias(node, names) {
  if (node.id.type !== 'Identifier' || !node.init) return;
  /** @type {Kind | null} */
  const kind = isTag(node.init, names) ? 'tags' : isRender(node.init, names) ? 'render' : null;
  if (!kind) return;
  names[kind].add(node.id.name);
  names.vars[kind].add(names.resolve(node.id));
}

/**
 * Every alias of the file, whatever the order: a declarator may name an alias declared later.
 * Repeated until nothing new turns up, so chains resolve as well.
 * @param {any[]} declarators @param {LitNames} names
 */
function resolveAliases(declarators, names) {
  for (const { kind, id } of names.imports) names.vars[kind].add(names.resolve(id));
  let size = -1;
  while (size !== names.vars.tags.size + names.vars.render.size) {
    size = names.vars.tags.size + names.vars.render.size;
    for (const declarator of declarators) followAlias(declarator, names);
  }
}

/**
 * The checks of a rule wait for Program:exit, when resolveAliases has seen every alias (Codex on
 * #3045: a function before `const h = html` was checked while `h` was still unknown).
 * @param {() => LitNames} names
 */
function deferred(names) {
  /** @type {any[]} */
  const declarators = [];
  /** @type {(() => void)[]} */
  const checks = [];
  return {
    /** @param {any} node */
    alias(node) { declarators.push(node); },
    /** @param {() => void} check */
    later(check) { checks.push(check); },
    run() {
      resolveAliases(declarators, names());
      for (const check of checks) check();
    },
  };
}

/**
 * An identifier that names one of lit's variables of this kind: the spelling first (cheap), then
 * the variable it resolves to.
 * @param {any} node @param {Kind} kind @param {LitNames} names
 */
const isLitVariable = (node, kind, names) => node?.type === 'Identifier' && names[kind].has(node.name) && names.vars[kind].has(names.resolve(node));

/** @param {any} node @param {Kind} kind @param {LitNames} names @param {(name: string) => boolean} exported */
const isLitName = (node, kind, names, exported) => isLitVariable(node, kind, names)
  || (node.type === 'MemberExpression' && !node.computed && isLitVariable(node.object, 'namespaces', names) && exported(node.property.name));

/** @param {any} node @param {LitNames} names */
const isTag = (node, names) => isLitName(node, 'tags', names, (n) => TAG_EXPORTS.has(n));

/** @param {any} node @param {LitNames} names */
const isRender = (node, names) => isLitName(node, 'render', names, (n) => n === 'render');

/** @param {any} node @param {LitNames} names */
const isTemplate = (node, names) => node?.type === 'TaggedTemplateExpression' && isTag(node.tag, names);

/** A tag, render() or the namespace itself: what a facade would hand on. @param {any} node @param {LitNames} names */
const isLitValue = (node, names) => isTag(node, names) || isRender(node, names) || isLitVariable(node, 'namespaces', names);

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
    /** @type {any[]} */
    const ownExports = [];
    const defer = deferred(() => names);
    return {
      Program(/** @type {any} */ node) { names = litNames(node, context); },
      VariableDeclarator(/** @type {any} */ node) { defer.alias(node); },
      TaggedTemplateExpression(/** @type {any} */ node) {
        defer.later(() => {
          if (!isTemplate(node, names)) return;
          // Anywhere in the value: `.innerHTML="<b>${x}</b>"` hands the whole string to innerHTML.
          for (const { index, value } of templateBindings(templateStrings(node))) {
            if (value && HTML_SINK.test(value.attr)) report(node.quasi.expressions[index], `a binding to ${value.attr}`);
          }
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
        // `export const h = html`: the declaration is the facade.
        for (const declarator of node.declaration?.type === 'VariableDeclaration' ? node.declaration.declarations : []) {
          defer.later(() => { if (declarator.init && isLitValue(declarator.init, names)) reportFacade(declarator); });
        }
        for (const spec of node.specifiers ?? []) {
          const local = spec.local.name ?? spec.local.value;
          if (source !== null) { if (LIT_CORE.test(source) && (TAG_EXPORTS.has(local) || local === 'render')) reportFacade(spec); }
          // `export { h }` may stand before `const h = html`: decided once every alias is known.
          else ownExports.push(spec);
        }
      },
      ExportDefaultDeclaration(/** @type {any} */ node) {
        defer.later(() => { if (isLitValue(node.declaration, names)) reportFacade(node); });
      },
      'Program:exit'() {
        defer.run();
        for (const spec of ownExports) {
          if (['tags', 'render', 'namespaces'].some((kind) => isLitVariable(spec.local, /** @type {Kind} */ (kind), names))) reportFacade(spec);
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
    /**
     * A call of the imported safeUrl(): the callee resolves to the import's variable, not to a
     * parameter or local that shadows it (Codex on #3045).
     * @param {any} expression
     */
    const isSafeUrl = (expression) => expression.type === 'CallExpression' && isLitVariable(expression.callee, 'safeUrl', names);
    const defer = deferred(() => names);
    /** @param {any} node */
    const check = (node) => {
      if (!isTemplate(node, names)) return;
      const expressions = node.quasi.expressions;
      /** @param {number} index @param {string} message */
      const report = (index, message) => context.report({ node: expressions[index], message: `LIT-URL: ${message}` });
      /** @type {Set<Value>} */
      const seen = new Set();
      for (const { value } of templateBindings(templateStrings(node))) {
        if (!value || seen.has(value)) continue;
        seen.add(value);
        const bound = /** @type {number[]} */ (value.parts.filter((p) => typeof p === 'number'));
        if (HANDLER_ATTRIBUTE.test(value.attr)) {
          for (const i of bound) report(i, `a value bound to the handler attribute ${value.attr} is code from a string; bind the function as an event (@${value.attr.slice(2)}=\${fn}).`);
          continue;
        }
        if (LIST_ATTRIBUTE.test(value.attr)) {
          for (const i of bound) report(i, `${value.attr.replace(/^\./, '')} is a list of URLs, which safeUrl() cannot check as one; bind src through safeUrl() instead.`);
          continue;
        }
        const animated = ANIMATION_VALUE.test(value.attr) && animatesHref(value.tag.attrs.get('attributename'));
        if (animated && /^values$/i.test(value.attr)) {
          for (const i of bound) report(i, 'values of an animation on href is a list of URLs (separated by ;), which safeUrl() cannot check as one; bind to= through safeUrl() instead.');
          continue;
        }
        if (!URL_ATTRIBUTE.test(value.attr) && !animated) continue;
        // The start of the value decides the scheme: a binding there, or static text before it.
        const parts = value.parts;
        const first = parts.findIndex((p) => typeof p === 'number' || p.trim() !== '');
        const start = parts[first];
        if (typeof start === 'string') {
          const next = parts[first + 1];
          const prefix = start.trimStart();
          const decided = FIXED_SCHEME.test(prefix) || RELATIVE_START.test(prefix);
          if (typeof next === 'number' && !decided) report(next, `the static text "${start.trim()}" before this binding does not fix the scheme of ${value.attr.replace(/^\./, '')} (only http:, https:, mailto:, tel:, webcal: or a path, query or fragment do, written out plainly); the value can finish it (javascript:). Build the whole URL and bind it once through safeUrl().`);
          continue;
        }
        if (start === undefined) continue;
        if (!isSafeUrl(expressions[start])) {
          report(start, `lit sets ${value.attr.replace(/^\./, '')} as it is and does not filter javascript: - pass the value through safeUrl() imported from utils/safe-url.ts.`);
          continue;
        }
        const after = parts[first + 1];
        const following = typeof after === 'string' && after.trim() === '' ? parts[first + 2] : after;
        // safeUrl('') is '', so a second binding would choose the scheme.
        if (typeof following === 'number') report(following, 'a second binding in the same URL value can choose the scheme (safeUrl() of an empty value is empty); build the whole URL first and bind it once through safeUrl().');
        else if (typeof after === 'string' && after.trim() !== '' && !SAFE_SUFFIX.test(after)) report(start, `safeUrl() checks only its own value, and the static text "${after}" after it can turn a relative URL into a scheme (javascript + :alert(1)); bind the whole URL through safeUrl(), or follow it directly with a path, query or fragment.`);
      }
    };
    return {
      Program(/** @type {any} */ node) { names = litNames(node, context); },
      VariableDeclarator(/** @type {any} */ node) { defer.alias(node); },
      TaggedTemplateExpression(/** @type {any} */ node) { defer.later(() => check(node)); },
      'Program:exit'() { defer.run(); },
    };
  },
};

/** @type {Partial<Record<Place, string>>} */
const NO_PART = {
  'tag-name': 'a binding where a tag name belongs: lit keeps no part there (it throws in development, renders a broken tag in production). Choose the tag in code and write each template out.',
  'attribute-name': 'a binding where an attribute name belongs: lit keeps no part there. Bind the value of a fixed attribute, or a property (.name=${v}).',
  comment: 'a binding inside an HTML comment is never updated (lit renders its marker); take it out of the comment or delete it.',
  template: 'a binding inside <template> content: lit does not reach into it. Render the content with lit where it is shown.',
  textarea: 'a binding inside <textarea> content: the first edit by the user breaks lit\'s part. Bind .value=${live(v)} on the textarea.',
  contenteditable: 'a binding inside a contenteditable element: an edit by the user breaks lit\'s parts. Bind .innerText or keep the editable element free of bindings.',
};

export const litBinding = {
  create(/** @type {any} */ context) {
    /** @type {LitNames} */
    let names = litNames({ body: [] });
    const defer = deferred(() => names);
    /** @param {any} node */
    const check = (node) => {
      if (!isTemplate(node, names)) return;
      const expressions = node.quasi.expressions;
      /** @param {number} index @param {string} message */
      const report = (index, message) => context.report({ node: expressions[index], message: `LIT-BINDING: ${message}` });
      for (const { index, value, place } of templateBindings(templateStrings(node))) {
        const problem = NO_PART[place];
        if (problem) { report(index, problem); continue; }
        if (!value) continue;
        if (value.repeated) report(index, `${value.attr} appears twice on <${value.tag.name}>; the HTML parser keeps the first, so lit cannot bind the second. Keep one.`);
        else if (/^value$/i.test(value.attr) && /^input$/i.test(value.tag.name)) report(index, 'value= on <input> is the default value: once the user types, a new value no longer shows. Bind the property: .value=${live(v)}.');
      }
    };
    return {
      Program(/** @type {any} */ node) { names = litNames(node, context); },
      VariableDeclarator(/** @type {any} */ node) { defer.alias(node); },
      TaggedTemplateExpression(/** @type {any} */ node) { defer.later(() => check(node)); },
      'Program:exit'() { defer.run(); },
    };
  },
};

// Calls whose callback returns what lit renders: Array map/flatMap and lit's repeat()/map().
const VALUE_CALLBACK = new Set(['map', 'flatMap', 'repeat']);

/**
 * Whether a function between a binding and esc() hands its result to lit: it is an argument of a
 * VALUE_CALLBACK call (not repeat's key function), and esc() sits in what it returns (an
 * expression body, or a return statement).
 * @param {any} fn @param {any} parent @param {any[]} inner the path below fn down to esc()
 */
function rendersResult(fn, parent, inner) {
  if (parent?.type !== 'CallExpression') return false;
  const callee = calleeName(parent.callee) ?? '';
  if (!VALUE_CALLBACK.has(callee) || !parent.arguments.includes(fn)) return false;
  // repeat(items, keyFn, template): the key only names rows, lit renders the template.
  if (callee === 'repeat' && parent.arguments.length === 3 && parent.arguments[1] === fn) return false;
  // A nested function on the way is checked on its own by the caller.
  return fn.body.type !== 'BlockStatement' || inner.some((/** @type {any} */ a) => a.type === 'ReturnStatement');
}

export const litEsc = {
  create(/** @type {any} */ context) {
    /** @type {LitNames} */
    let names = litNames({ body: [] });
    const defer = deferred(() => names);
    return {
      Program(/** @type {any} */ node) { names = litNames(node, context); },
      VariableDeclarator(/** @type {any} */ node) { defer.alias(node); },
      'Program:exit'() { defer.run(); },
      CallExpression(/** @type {any} */ node) {
        if (calleeName(node.callee) === 'esc') defer.later(() => checkEsc(node));
      },
    };
    /** @param {any} node */
    function checkEsc(node) {
      if (!usesLit(names)) return;
      const ancestors = context.sourceCode.getAncestors(node);
      // The nearest lit binding around the call. A function between them is a handler
      // (`@click=${() => toast(esc(x))}` builds a string for a string API at click time) unless
      // it is a callback whose result lit renders (`items.map((i) => esc(i))`, #3050).
      const binding = ancestors.findLastIndex((/** @type {any} */ a, /** @type {number} */ i) => a.type === 'TemplateLiteral'
        && isTemplate(ancestors[i - 1], names) && a.expressions.includes(ancestors[i + 1] ?? node));
      const path = [...ancestors.slice(binding + 1), node];
      const inBinding = binding >= 0 && path.every((/** @type {any} */ a, /** @type {number} */ k) => !/Function/.test(a.type)
        || rendersResult(a, k === 0 ? ancestors[binding] : path[k - 1], path.slice(k + 1)));
      if (inBinding) context.report({ node, message: 'LIT-ESC: esc() inside a lit binding escapes twice - lit sets text, never markup, so the user sees &amp;. Bind the raw value.' });
    }
  },
};

export const litContainer = {
  create(/** @type {any} */ context) {
    /** @type {LitNames} */
    let names = litNames({ body: [] });
    /** @type {Set<string>} */
    const containers = new Set();
    /** @type {{ node: any, target: string, key: string, what: string }[]} */
    const writes = [];
    const text = (/** @type {any} */ node) => context.sourceCode.getText(node);
    /** `el.x` or `el['x']`: the member's name, else null. @param {any} member */
    const memberName = (member) => {
      if (member.type !== 'MemberExpression') return null;
      if (!member.computed && member.property.type === 'Identifier') return member.property.name;
      return member.computed && member.property.type === 'Literal' && typeof member.property.value === 'string' ? member.property.value : null;
    };
    /** @type {Map<unknown, number>} */
    const owners = new Map();
    /**
     * The element an expression names: its spelling plus what its root resolves to - the
     * declared variable (scope analysis), or for `this` the class around it. The same `host` in
     * two functions, or `this.body` in two classes, are two elements (Codex on #3045).
     * @param {any} expression
     */
    const keyOf = (expression) => {
      let root = expression;
      while (root.type === 'MemberExpression') root = root.object;
      /** @type {unknown} */
      let owner = null;
      if (root.type === 'Identifier') {
        for (let scope = context.sourceCode.getScope(root); scope && !owner; scope = scope.upper) owner = scope.set.get(root.name) ?? null;
        owner ??= `global ${root.name}`;
      } else if (root.type === 'ThisExpression') {
        const ancestors = context.sourceCode.getAncestors(root);
        owner = ancestors.findLast((/** @type {any} */ a) => /^Class(Declaration|Expression)$/.test(a.type))
          ?? ancestors.findLast((/** @type {any} */ a) => a.type === 'FunctionDeclaration' || a.type === 'FunctionExpression')
          ?? ancestors[0];
      }
      if (!owners.has(owner)) owners.set(owner, owners.size);
      return `${owners.get(owner)} ${text(expression)}`;
    };
    const defer = deferred(() => names);
    return {
      Program(/** @type {any} */ node) { names = litNames(node, context); },
      VariableDeclarator(/** @type {any} */ node) { defer.alias(node); },
      CallExpression(/** @type {any} */ node) { defer.later(() => call(node)); },
      AssignmentExpression(/** @type {any} */ node) { defer.later(() => assignment(node)); },
      'Program:exit'() {
        defer.run();
        for (const { node, target, key, what } of writes) {
          if (!containers.has(key)) continue;
          context.report({ node, message: `LIT-CONTAINER: ${target} is a container of lit's render() and ${what} writes into it as well; lit's parts break on the next render. Give what sits beside lit's content an element of its own.` });
        }
      },
    };
    /** @param {any} node */
    function call(node) {
      if (!usesLit(names)) return;
      if (isRender(node.callee, names) && node.arguments.length >= 2) {
        containers.add(keyOf(node.arguments[1]));
        return;
      }
      const name = memberName(node.callee);
      // insertAdjacent*('beforebegin' | 'afterend') writes into the parent, beside the container.
      const position = node.arguments[0]?.type === 'Literal' ? String(node.arguments[0].value).toLowerCase() : null;
      if (name?.startsWith('insertAdjacent') && (position === 'beforebegin' || position === 'afterend')) return;
      if (name && WRITERS.has(name)) writes.push({ node, target: text(node.callee.object), key: keyOf(node.callee.object), what: `${name}()` });
    }
    /** @param {any} node */
    function assignment(node) {
      const left = node.left;
      const name = memberName(left);
      if (!usesLit(names) || !name) return;
      if (WRITTEN_PROPERTIES.has(name)) writes.push({ node, target: text(left.object), key: keyOf(left.object), what: `${name} =` });
    }
  },
};
