/**
 * Schicht-Guard (Frontend/Backend-Grenze).
 * Hält die Architektur-Invariante dauerhaft:
 *
 *   - `public/` (Browser-Frontend) importiert NIEMALS aus `server/`.
 *     Frontend-Code läuft im Browser; ein Server-Modul (node:*, better-sqlite3,
 *     Middleware) dort zu importieren bricht zur Laufzeit und vermischt die Schichten.
 *   - `server/` (Node-Backend) importiert aus `public/` NUR den Ordner
 *     `public/shared/` (Phase 4, B1, Entscheidung E9): reine Funktionen ohne
 *     DOM/Node-Abhängigkeit, die Front- und Backend identisch nutzen sollen. Jedes
 *     Modul dort steht mit seinem Grund in SHARED_MODULES (`.dependency-cruiser.mjs`);
 *     dieser Test hält Ordner und Liste deckungsgleich.
 *
 * Motivation: Ein AST-Namensauflöser (z. B. graphify) band gleichnamige Funktionen
 * (`num()`, `save()`) über die Schichtgrenze hinweg falsch aneinander. Die Regel
 * „public/ ruft nie server/ direkt auf, außer über geteilte isomorphe Utils" ist der
 * zuverlässige Filter dafür — und zugleich eine echte Architektur-Invariante des
 * Produkts. Dieser Guard erzwingt sie an der Quelle statt am regenerierten Graphen.
 *
 * Eine neue geteilte isomorphe Util wird bewusst durch Aufnahme in
 * SHARED_MODULES samt Grund freigegeben - nicht durch Aufweichen der Regel.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { parse } from 'acorn';
import { SHARED_DIR, SHARED_MODULES } from '../.dependency-cruiser.mjs';
import { eachRule, stripComments } from './css-rules.js';
import { withoutHtmlComments } from './source-text.js';
import { tempDir } from './tmp-dir.js';
import { readFileSync } from './read-source.js';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const PUBLIC_DIR = path.join(ROOT, 'public');
const SERVER_DIR = path.join(ROOT, 'server');

// The shared isomorphic modules server/ may import from public/ lie under public/shared/
// (decision E9, phase 4 B1), each named with the reason it is shared in SHARED_MODULES in
// .dependency-cruiser.mjs. Names without extension: a rename to TypeScript is no new target.
const SHARED_ISOMORPHIC = new Set(SHARED_MODULES.map((name) => `${SHARED_DIR}${name}`));
// A name can be a folder (health-cycle/): the reason covers its parts, one level deep.
const isShared = (/** @type {string} */ rel) => SHARED_ISOMORPHIC.has(rel.replace(/\.[jt]s$/, '')) || SHARED_ISOMORPHIC.has(path.posix.dirname(rel));

const SOURCE_EXT = /\.(js|mjs|ts)$/;

/** Alle .js/.mjs-Dateien unter dir (rekursiv), als absolute Pfade. */
function sourceFiles(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) out.push(...sourceFiles(full));
    else if (SOURCE_EXT.test(name)) out.push(full);
  }
  return out;
}

/**
 * Liefert je import/export-from und dynamischem import() das Modul-Specifier
 * samt Zeilennummer. Deckt statische ES-Module und `import('…')` ab.
 */
function importSpecifiers(code) {
  const out = [];
  // static: import ... from '…'  |  export ... from '…'  |  import '…'
  const staticRe = /\b(?:import|export)\b[^;'"]*?\bfrom\s*['"]([^'"]+)['"]|\bimport\s*['"]([^'"]+)['"]/g;
  // dynamic: import('…')  — nur String-Literale (variable Specifier sind hier ohnehin selten)
  const dynRe = /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
  for (const re of [staticRe, dynRe]) {
    let m;
    while ((m = re.exec(code)) !== null) {
      const spec = m[1] ?? m[2];
      if (!spec) continue;
      const line = code.slice(0, m.index).split('\n').length;
      out.push({ spec, line });
    }
  }
  return out;
}

/** 'public' | 'server' | null für einen absoluten Pfad. */
function layerOf(absPath) {
  const rel = path.relative(ROOT, absPath);
  if (rel === 'public' || rel.startsWith('public' + path.sep)) return 'public';
  if (rel === 'server' || rel.startsWith('server' + path.sep)) return 'server';
  return null;
}

/**
 * Löst einen relativen Specifier gegen die Datei auf und liefert den absoluten
 * Zielpfad — oder null für nicht-relative Specifier (node:*, npm, Browser-Root `/…`).
 * Nur relative Pfade können die Schichtgrenze überqueren; alles andere ist irrelevant.
 */
function resolveRelative(fromFile, spec) {
  if (!spec.startsWith('.')) return null;
  return path.resolve(path.dirname(fromFile), spec);
}

test('public/ importiert niemals aus server/', () => {
  const violations = [];
  for (const file of sourceFiles(PUBLIC_DIR)) {
    const code = readFileSync(file, 'utf8');
    for (const { spec, line } of importSpecifiers(code)) {
      const target = resolveRelative(file, spec);
      if (target && layerOf(target) === 'server') {
        violations.push(`${path.relative(ROOT, file)}:${line} → importiert '${spec}' (server/)`);
      }
    }
  }
  assert.deepEqual(
    violations,
    [],
    'Frontend-Code darf keine Server-Module importieren — die Logik gehört hinter die API:\n' +
      violations.join('\n'),
  );
});

test('server/ importiert aus public/ nur geteilte isomorphe Utils (Allowlist)', () => {
  const violations = [];
  for (const file of sourceFiles(SERVER_DIR)) {
    const code = readFileSync(file, 'utf8');
    for (const { spec, line } of importSpecifiers(code)) {
      const target = resolveRelative(file, spec);
      if (target && layerOf(target) === 'public') {
        const relTarget = path.relative(ROOT, target).split(path.sep).join('/');
        if (!isShared(relTarget)) {
          violations.push(
            `${path.relative(ROOT, file)}:${line} → importiert '${spec}' (${relTarget})`,
          );
        }
      }
    }
  }
  assert.deepEqual(
    violations,
    [],
    'Backend darf aus public/ nur bewusst freigegebene isomorphe Utils importieren.\n' +
      'Ist das Modul wirklich isomorph (rein, ohne DOM/Node), ist das eine Entwurfsentscheidung:\n' +
      'Datei nach public/shared/ und Name samt Grund in SHARED_MODULES (.dependency-cruiser.mjs) -\n' +
      'sonst die Logik ins Backend verschieben:\n' +
      violations.join('\n'),
  );
});

test('public/shared/ holds exactly the modules SHARED_MODULES names with their reason', () => {
  // The rule reads the folder (phase 4, B1); the list is where each module says why it is
  // shared. A file dropped into the folder without a reason, or a name left behind after a
  // module moved out, is red here.
  const inFolder = readdirSync(path.join(ROOT, SHARED_DIR), { withFileTypes: true })
    .filter((e) => e.isDirectory() || SOURCE_EXT.test(e.name)).map((e) => e.name.replace(SOURCE_EXT, '')).sort();
  assert.deepEqual(inFolder, [...SHARED_MODULES].sort());
  assert.equal(new Set(SHARED_MODULES).size, SHARED_MODULES.length, 'a name stands twice in SHARED_MODULES');
});

// ── Keine Quelldatei ist fuer Textwerkzeuge unsichtbar ───────────────────────
//
// Ein rohes NUL-Byte im Quelltext laeuft zur Laufzeit einwandfrei - JavaScript
// erlaubt das Zeichen im String, und beide Fundstellen benutzten es bewusst als
// Trennzeichen in einem Map-Schluessel. Fuer Unix-Werkzeuge macht es die Datei
// aber zur BINAERDATEI: `file` meldet "data", und `grep` schweigt ohne `-a`,
// statt "keine Treffer" auch nur zu behaupten.
//
// Gefunden wurde das, weil eine Suche nach `sync` in server/services/holidays.js
// leer zurueckkam - bei einer Datei mit 33 Treffern. Der falsche Schluss daraus
// ("der Service liest diese Konfiguration nicht") war schon gezogen. Jeder
// Guard dieses Repos, der ueber Textsuche arbeitet, haette dieselbe Luecke
// gehabt, ohne je rot zu werden.
//
// Die Escape-Sequenz `\x00` erzeugt exakt dasselbe Zeichen; geprueft wird
// deshalb die SCHREIBWEISE, nicht die Absicht.

test('keine Quelldatei enthaelt ein rohes NUL-Byte', () => {
  const roots = ['server', 'public', 'tools', 'test'];
  const files = [];
  const walk = (/** @type {string} */ dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(js|mjs|ts|json|css|html)$/.test(entry.name)) files.push(full);
    }
  };
  for (const r of roots) walk(path.join(ROOT, r));

  assert.ok(files.length >= 200, `nur ${files.length} Quelldateien gefunden - die Suche greift nicht mehr`);

  const binary = files
    .filter((f) => readFileSync(f).includes(0x00))
    .map((f) => path.relative(ROOT, f));
  assert.deepEqual(binary, [],
    'Diese Dateien enthalten ein rohes NUL-Byte und gelten damit als Binaerdateien - '
    + 'grep und Konsorten ueberspringen sie stumm. Schreib das Zeichen als \\x00:\n  '
    + binary.join('\n  '));
});

// --------------------------------------------------------
// CSS cascade layers (phase 4, D1, decision E4, K8)
// --------------------------------------------------------
// One layer order, declared once as the first rule of tokens.css, the first stylesheet of
// index.html: the first `@layer a, b;` a browser meets fixes the order for the document.
// Every app rule stands in a layer. A rule outside any layer beats every layered rule
// whatever its specificity, so one unwrapped sheet - or one injected <style> - turns the
// cascade round for all the others. The sheets of a page stand in `pages`, the shared parts in
// `components`. `legacy`, where phase 4 kept every sheet on its way there, is gone: a sheet that
// names it again would create a layer after `extensions`, above the whole app.

const LAYER_ORDER = ['popover-polyfill', 'tokens', 'reset', 'base', 'components', 'pages', 'utilities', 'extensions'];
const STYLES_DIR = path.join(PUBLIC_DIR, 'styles');
const styleSheets = () => readdirSync(STYLES_DIR).filter((f) => f.endsWith('.css')).sort();

/**
 * The `@layer a, b, c;` statements of a sheet (comments stripped), as name lists.
 * @param {string} css
 * @returns {string[][]}
 */
function layerStatements(css) {
  const src = stripComments(css);
  return [...src.matchAll(/@layer\s+([^{;]+);/g)].map((m) => m[1].split(',').map((/** @type {string} */ n) => n.trim()));
}

/**
 * @param {string} tokensCss
 * @returns {string[]}
 */
function declaredLayers(tokensCss) {
  return layerStatements(tokensCss)[0] ?? [];
}

/**
 * @param {string} name
 * @param {Set<string>} validLayers
 * @returns {boolean}
 */
function isDeclaredLayer(name, validLayers) {
  const root = name.trim().split('.')[0];
  return Boolean(root) && validLayers.has(root);
}

/**
 * Walks `dir` recursively and returns absolute paths matching `predicate`.
 * @param {string} dir
 * @param {(name: string) => boolean} predicate
 * @returns {string[]}
 */
function walkFiles(dir, predicate) {
  /** @type {string[]} */
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkFiles(full, predicate));
    else if (predicate(entry.name)) out.push(full);
  }
  return out.sort();
}

/**
 * Extracts every `<link>` href whose `rel` token list includes `stylesheet`.
 * @param {string} html
 * @returns {string[]}
 */
function stylesheetLinks(html) {
  const markup = withoutHtmlComments(html);
  /** @type {string[]} */
  const hrefs = [];
  for (const m of markup.matchAll(/<link\b([^>]*)>/gi)) {
    const attrs = m[1];
    const relMatch = /\brel\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/i.exec(attrs);
    const relTokens = (relMatch?.[1] ?? relMatch?.[2] ?? relMatch?.[3] ?? '').toLowerCase().split(/\s+/);
    if (!relTokens.includes('stylesheet')) continue;
    const hrefMatch = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/i.exec(attrs);
    const href = hrefMatch?.[1] ?? hrefMatch?.[2] ?? hrefMatch?.[3] ?? '';
    if (href) hrefs.push(href);
  }
  return hrefs;
}

const IMPORT_RE = /@import\s+(?:url\(\s*(?:"([^"]*)"|'([^']*)'|([^)\s]+))\s*\)|"([^"]*)"|'([^']*)')([^;]*);/gi;

/**
 * Extracts every `@import` statement from a stylesheet (comments stripped).
 * @param {string} css
 * @returns {Array<{ raw: string, target: string, layer: string | null, anonymousLayer: boolean }>}
 */
function cssImports(css) {
  const src = stripComments(css);
  /** @type {Array<{ raw: string, target: string, layer: string | null, anonymousLayer: boolean }>} */
  const out = [];
  for (const m of src.matchAll(new RegExp(IMPORT_RE.source, IMPORT_RE.flags))) {
    const target = (m[1] ?? m[2] ?? m[3] ?? m[4] ?? m[5] ?? '').trim();
    const rest = (m[6] ?? '').trim();
    const layerCall = /\blayer\s*\(\s*([^)]*)\s*\)/i.exec(rest);
    const anonymousLayer = !layerCall && /\blayer\b/i.test(rest);
    out.push({
      raw: m[0].replace(/\s+/g, ' ').trim(),
      target,
      layer: layerCall ? layerCall[1].trim() : null,
      anonymousLayer,
    });
  }
  return out;
}

/**
 * Resolves a stylesheet href or `@import` target against `publicDir` and `fromFile`.
 * @param {string} rawTarget
 * @param {string} publicDir
 * @param {string} fromFile
 * @returns {{ kind: 'external' | 'escape' | 'local', absPath?: string }}
 */
function resolveStyleTarget(rawTarget, publicDir, fromFile) {
  const clean = rawTarget.split(/[?#]/)[0].trim();
  if (/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(clean)) return { kind: 'external' };
  const baseDir = clean.startsWith('/') ? publicDir : path.dirname(fromFile);
  const absPath = path.resolve(baseDir, clean.startsWith('/') ? clean.slice(1) : clean);
  const rel = path.relative(publicDir, absPath);
  if (rel.startsWith('..') || path.isAbsolute(rel)) return { kind: 'escape' };
  return { kind: 'local', absPath };
}

/**
 * Validates every `<link rel="stylesheet">` across `htmlFiles`, every file in `cssFiles`,
 * and every recursive `@import` target (including targets outside `public/styles/`).
 * @param {{ publicDir: string, htmlFiles: string[], cssFiles: string[], layerOrder: string[] }} opts
 */
function checkStylesheetGraph({ publicDir, htmlFiles, cssFiles, layerOrder }) {
  const validLayers = new Set(layerOrder);
  /** @type {string[]} */
  const outside = [];
  /** @type {Set<string>} */
  const unknown = new Set();
  /** @type {string[]} */
  const problems = [];
  /** @type {Set<string>} */
  const visited = new Set();
  /** @type {string[]} */
  const queue = [...cssFiles];
  /** @type {Array<{ file: string, names: string[] }>} */
  const statements = [];

  for (const htmlFile of htmlFiles) {
    const label = path.relative(publicDir, htmlFile);
    for (const href of stylesheetLinks(readFileSync(htmlFile, 'utf8'))) {
      const resolved = resolveStyleTarget(href, publicDir, htmlFile);
      if (resolved.kind === 'external') {
        problems.push(`${label}: external stylesheet link ${href}`);
      } else if (resolved.kind === 'escape' || !resolved.absPath || !existsSync(resolved.absPath)) {
        problems.push(`${label}: missing or escaping stylesheet link ${href}`);
      } else {
        queue.push(resolved.absPath);
      }
    }
  }

  while (queue.length > 0) {
    const file = /** @type {string} */ (queue.shift());
    if (visited.has(file)) continue;
    visited.add(file);
    const label = path.relative(publicDir, file);
    const css = readFileSync(file, 'utf8');

    for (const names of layerStatements(css)) statements.push({ file: label, names });

    for (const imp of cssImports(css)) {
      if (imp.anonymousLayer) {
        unknown.add(`${label}: anonymous @import layer (${imp.raw})`);
      } else if (imp.layer !== null && !isDeclaredLayer(imp.layer, validLayers)) {
        unknown.add(`${label}: @import layer(${imp.layer})`);
      }
      const resolved = resolveStyleTarget(imp.target, publicDir, file);
      if (resolved.kind === 'external') {
        problems.push(`${label}: external @import ${imp.target}`);
      } else if (resolved.kind === 'escape' || !resolved.absPath || !existsSync(resolved.absPath)) {
        problems.push(`${label}: missing or escaping @import ${imp.target}`);
      } else if (imp.layer === null || imp.anonymousLayer) {
        queue.push(resolved.absPath);
      }
    }

    for (const rule of eachRule(css)) {
      if (!rule.layer) outside.push(`${label}: ${rule.selector}`);
      else if (!isDeclaredLayer(rule.layer, validLayers)) unknown.add(`${label}: @layer ${rule.layer}`);
    }
  }

  return { outside, unknown: [...unknown], problems, statements, visitedCount: visited.size };
}

/**
 * Checks whether a CSS string (possibly containing `EXPR` for
 * template/concat expressions) keeps every rule and `@import` inside declared layers.
 * @param {string} css
 * @param {Set<string>} validLayers
 * @returns {{ ok: boolean, reason?: string }}
 */
function checkCssFragment(css, validLayers) {
  const trimmed = stripComments(css).trim();
  if (!trimmed) return { ok: false, reason: 'empty or dynamic-only style content' };

  const imports = cssImports(css);
  for (const imp of imports) {
    if (imp.anonymousLayer) return { ok: false, reason: `anonymous @import layer: ${imp.raw}` };
    if (imp.layer === null) return { ok: false, reason: `unlayered @import: ${imp.raw}` };
    if (!isDeclaredLayer(imp.layer, validLayers)) return { ok: false, reason: `unknown @import layer(${imp.layer})` };
  }

  const withoutImports = stripComments(css).replace(new RegExp(IMPORT_RE.source, IMPORT_RE.flags), '').trim();
  if (!withoutImports) {
    return imports.length > 0 ? { ok: true } : { ok: false, reason: 'no CSS rules or imports found' };
  }

  const hasLayerBlock = /@layer\s+([^\s{;]+)\s*\{/i.exec(withoutImports);
  if (!hasLayerBlock) return { ok: false, reason: `unlayered CSS: ${withoutImports.slice(0, 60).replace(/\s+/g, ' ')}` };

  // Walk top-level blocks with brace depth so rules before/after `@layer` are rejected
  // and dynamic-only `@layer declared { __EXPR__ }` bodies are accepted.
  let i = 0;
  let seenBlock = false;
  while (i < withoutImports.length) {
    while (i < withoutImports.length && /\s/.test(withoutImports[i])) i += 1;
    if (i >= withoutImports.length) break;
    const openBrace = withoutImports.indexOf('{', i);
    if (openBrace < 0) return { ok: false, reason: `unlayered trailing CSS: ${withoutImports.slice(i, i + 60).replace(/\s+/g, ' ')}` };
    const preamble = withoutImports.slice(i, openBrace).trim();
    const layerMatch = /^@layer\s+([^\s{;]+)$/i.exec(preamble);
    if (!layerMatch) {
      return { ok: false, reason: `unlayered block: ${preamble.slice(0, 60).replace(/\s+/g, ' ')}` };
    }
    if (!isDeclaredLayer(layerMatch[1], validLayers)) {
      return { ok: false, reason: `unknown @layer ${layerMatch[1]}` };
    }
    let depth = 1;
    let j = openBrace + 1;
    while (j < withoutImports.length && depth > 0) {
      const ch = withoutImports[j];
      if (ch === '"' || ch === "'") {
        j += 1;
        while (j < withoutImports.length) {
          if (withoutImports[j] === '\\') { j += 2; continue; }
          if (withoutImports[j] === ch) { j += 1; break; }
          j += 1;
        }
        continue;
      }
      if (ch === '{') depth += 1;
      else if (ch === '}') depth -= 1;
      j += 1;
    }
    if (depth !== 0) return { ok: false, reason: `unclosed @layer ${layerMatch[1]}` };
    seenBlock = true;
    i = j;
  }

  if (!seenBlock) return { ok: false, reason: 'no @layer block found' };
  for (const rule of eachRule(css)) {
    if (!rule.layer) return { ok: false, reason: `rule outside any layer: ${rule.selector}` };
    if (!isDeclaredLayer(rule.layer, validLayers)) return { ok: false, reason: `unknown @layer ${rule.layer}` };
  }
  return { ok: true };
}

/**
 * Returns a canonical key for an identifier or `this.prop` member expression, else null.
 * @param {any} node
 * @returns {string | null}
 */
function bindingKey(node) {
  if (!node) return null;
  if (node.type === 'Identifier') return node.name;
  if (node.type === 'MemberExpression' && !node.computed && node.object?.type === 'ThisExpression' && node.property?.type === 'Identifier') {
    return `this.${node.property.name}`;
  }
  if (node.type === 'MemberExpression' && !node.computed && node.object?.type === 'Identifier' && node.property?.type === 'Identifier') {
    return `${node.object.name}.${node.property.name}`;
  }
  return null;
}

/**
 * @param {any} node
 * @returns {boolean}
 */
function isCreateStyleCall(node) {
  if (!node || node.type !== 'CallExpression') return false;
  const callee = node.callee;
  if (!callee || callee.type !== 'MemberExpression' || callee.computed || callee.property?.type !== 'Identifier') return false;
  if (callee.property.name !== 'createElement') return false;
  const arg = node.arguments?.[0];
  if (!arg) return false;
  if (arg.type === 'Literal') return String(arg.value).toLowerCase() === 'style';
  if (arg.type === 'TemplateLiteral' && arg.expressions.length === 0) {
    return String(arg.quasis[0]?.value?.cooked ?? '').toLowerCase() === 'style';
  }
  return false;
}

/**
 * @param {any} node
 * @returns {boolean}
 */
function containsCreateStyleCall(node) {
  if (isCreateStyleCall(node)) return true;
  if (node?.type === 'LogicalExpression' && (node.operator === '??' || node.operator === '||')) {
    return containsCreateStyleCall(node.left) || containsCreateStyleCall(node.right);
  }
  return false;
}

/**
 * @param {any} node
 * @returns {boolean}
 */
function isAttachShadowCall(node) {
  return Boolean(
    node
    && node.type === 'CallExpression'
    && node.callee?.type === 'MemberExpression'
    && !node.callee.computed
    && node.callee.property?.type === 'Identifier'
    && node.callee.property.name === 'attachShadow',
  );
}

/**
 * Returns true if `targetNode` is the direct RHS of an identifier or member assignment.
 * @param {any} ast
 * @param {any} targetNode
 * @returns {boolean}
 */
function isStyleContainerAssigned(ast, targetNode) {
  let found = false;
  walkAst(ast, (node) => {
    if (found) return;
    if (node.type === 'VariableDeclarator' && node.id?.type === 'Identifier' && node.init === targetNode) {
      found = true;
    } else if (node.type === 'AssignmentExpression' && node.operator === '=' && bindingKey(node.left) && node.right === targetNode) {
      found = true;
    }
  });
  return found;
}

/**
 * Walks an ESTree AST node and calls `visitor(node, parent)` for each node.
 * @param {any} node
 * @param {(node: any, parent: any) => void} visitor
 * @param {any} [parent]
 */
function walkAst(node, visitor, parent = null) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const item of node) walkAst(item, visitor, parent);
    return;
  }
  if (typeof node.type !== 'string') return;
  visitor(node, parent);
  for (const key of Object.keys(node)) {
    if (key === 'loc' || key === 'range' || key === 'start' || key === 'end') continue;
    const value = node[key];
    if (value && typeof value === 'object') walkAst(value, visitor, node);
  }
}

// Stands for a value the check cannot read. Not a comment, so it survives the comment
// stripping and counts as CSS: outside a `@layer` block it may be an unlayered rule.
const EXPR = '__EXPR__';

/**
 * Evaluates a JS string expression to one or more candidate CSS fragments, replacing
 * unknown dynamic sub-expressions with `EXPR`.
 * @param {any} node
 * @param {Map<string, any>} constEnv
 * @returns {string[] | null}
 */
function evalCssExpr(node, constEnv) {
  if (!node) return null;
  if (node.type === 'Literal' && typeof node.value === 'string') return [node.value];
  if (node.type === 'TemplateLiteral') {
    let out = '';
    for (let i = 0; i < node.quasis.length; i += 1) {
      out += node.quasis[i].value.cooked ?? node.quasis[i].value.raw ?? '';
      if (i < node.expressions.length) out += EXPR;
    }
    return [out];
  }
  if (node.type === 'BinaryExpression' && node.operator === '+') {
    const left = evalCssExpr(node.left, constEnv);
    const right = evalCssExpr(node.right, constEnv);
    if (left === null && right === null) return null;
    const lVals = left ?? [EXPR];
    const rVals = right ?? [EXPR];
    return lVals.flatMap((l) => rVals.map((r) => l + r));
  }
  if (node.type === 'Identifier' && constEnv.has(node.name)) {
    return evalCssExpr(constEnv.get(node.name), constEnv);
  }
  if (node.type === 'ConditionalExpression') {
    const cons = evalCssExpr(node.consequent, constEnv) ?? [EXPR];
    const alt = evalCssExpr(node.alternate, constEnv) ?? [EXPR];
    return [...cons, ...alt];
  }
  if (node.type === 'CallExpression'
    && node.callee?.type === 'MemberExpression'
    && !node.callee.computed
    && node.callee.property?.type === 'Identifier'
    && node.callee.property.name === 'createTextNode'
    && node.arguments?.length === 1) {
    return evalCssExpr(node.arguments[0], constEnv);
  }
  return null;
}

/**
 * Parses JS/TS source into an ESTree AST using Node's type stripping + acorn.
 * @param {string} code
 * @param {string} file
 * @returns {any}
 */
function parseModuleAst(code, file) {
  const js = file.endsWith('.ts') ? stripTypeScriptTypes(code, { mode: 'strip' }) : code;
  try {
    return parse(js, { ecmaVersion: 'latest', sourceType: 'module' });
  } catch {
    return parse(js, { ecmaVersion: 'latest', sourceType: 'script' });
  }
}

/**
 * Inspects every `createElement('style')` in `code`. Shadow-root-only `<style>` elements
 * (appended to a value returned by `attachShadow(...)` and never appended to light DOM or
 * returned) are exempt; every other `<style>` element must place all CSS inside declared layers.
 * @param {string} code
 * @param {string} file
 * @param {string[]} layerOrder
 * @returns {{ seen: number, shadowSkipped: number, offenders: string[] }}
 */
function checkInjectedStyles(code, file, layerOrder) {
  const validLayers = new Set(layerOrder);
  const ast = parseModuleAst(code, file);
  /** @type {Set<string>} */
  const shadowRoots = new Set();
  /** @type {Map<string, any>} */
  const constEnv = new Map();
  /** @type {Set<string>} */
  const styleVars = new Set();
  /** @type {Map<string, { shadowAppended: boolean, lightAppended: boolean, escaped: boolean, chunks: Array<{ parts: Array<string[] | null> }>, standalone: Array<string[] | null> }>} */
  const tracked = new Map();
  /** @type {string[]} */
  const offenders = [];

  /** @param {string} key */
  const ensure = (key) => {
    let entry = tracked.get(key);
    if (!entry) {
      entry = { shadowAppended: false, lightAppended: false, escaped: false, chunks: [], standalone: [] };
      tracked.set(key, entry);
    }
    return entry;
  };

  walkAst(ast, (node, parent) => {
    if (node.type === 'VariableDeclarator' && node.id?.type === 'Identifier' && node.init) {
      if (isAttachShadowCall(node.init)) shadowRoots.add(node.id.name);
      if (containsCreateStyleCall(node.init)) {
        styleVars.add(node.id.name);
        ensure(node.id.name);
      }
      // This map is file-wide. A second initializer makes the name ambiguous,
      // even when one of the two expressions cannot be evaluated as CSS.
      const readable = ['Literal', 'TemplateLiteral', 'BinaryExpression'].includes(node.init.type);
      constEnv.set(node.id.name, readable && !constEnv.has(node.id.name) ? node.init : null);
    }
    if (node.type === 'AssignmentExpression' && node.operator === '=') {
      const target = bindingKey(node.left);
      if (target && isAttachShadowCall(node.right)) shadowRoots.add(target);
      if (target && containsCreateStyleCall(node.right)) {
        styleVars.add(target);
        ensure(target);
      }
    }
    if (isCreateStyleCall(node)) {
      const assigned = (parent?.type === 'VariableDeclarator' && parent.id?.type === 'Identifier')
        || (parent?.type === 'AssignmentExpression' && bindingKey(parent.left))
        || (parent?.type === 'LogicalExpression' && (parent.operator === '??' || parent.operator === '||') && isStyleContainerAssigned(ast, parent));
      if (!assigned) offenders.push(`${file}: unverified createElement('style')`);
    }
  });

  if (styleVars.size === 0) return { seen: 0, shadowSkipped: 0, offenders };

  walkAst(ast, (node) => {
    // Writes through a second name would bypass the checks on the original binding.
    if (node.type === 'VariableDeclarator' || (node.type === 'AssignmentExpression' && node.operator === '=')) {
      const source = bindingKey(node.type === 'VariableDeclarator' ? node.init : node.right);
      const target = node.type === 'VariableDeclarator' ? node.id : node.left;
      const assignsElement = target.type === 'Identifier' || target.type === 'MemberExpression';
      if (source && styleVars.has(source) && assignsElement && bindingKey(target) !== source) {
        offenders.push(`${file}: ${source} has an unverified style alias`);
      }
    }
    if (node.type === 'ReturnStatement' && node.argument) {
      const retKey = bindingKey(node.argument);
      if (retKey && styleVars.has(retKey)) ensure(retKey).escaped = true;
    }
    if (node.type === 'AssignmentExpression' && node.left?.type === 'MemberExpression' && !node.left.computed) {
      const objKey = bindingKey(node.left.object);
      const prop = node.left.property?.type === 'Identifier' ? node.left.property.name : null;
      if (objKey && styleVars.has(objKey) && (prop === 'textContent' || prop === 'innerText' || prop === 'innerHTML')) {
        const entry = ensure(objKey);
        const val = evalCssExpr(node.right, constEnv);
        if (node.operator === '+=') {
          if (entry.chunks.length === 0) entry.chunks.push({ parts: [] });
          entry.chunks[entry.chunks.length - 1].parts.push(val);
        } else {
          entry.chunks.push({ parts: [val] });
        }
      }
    }
    // Handed to anything but an append: where the element goes is not readable here, so it counts
    // as light DOM and its content is checked.
    if (node.type === 'CallExpression' && !['appendChild', 'append', 'prepend', 'replaceChildren', 'insertBefore'].includes(node.callee?.property?.name)) {
      for (const arg of node.arguments ?? []) {
        const argKey = bindingKey(arg);
        if (argKey && styleVars.has(argKey)) ensure(argKey).escaped = true;
      }
    }
    if (node.type === 'CallExpression' && node.callee?.type === 'MemberExpression' && !node.callee.computed) {
      const method = node.callee.property?.type === 'Identifier' ? node.callee.property.name : null;
      const receiver = node.callee.object;
      const receiverKey = bindingKey(receiver);

      if (method && ['appendChild', 'append', 'prepend', 'replaceChildren', 'insertBefore'].includes(method)) {
        for (const arg of node.arguments ?? []) {
          const argKey = bindingKey(arg);
          if (argKey && styleVars.has(argKey)) {
            const entry = ensure(argKey);
            if (receiverKey && shadowRoots.has(receiverKey)) entry.shadowAppended = true;
            else entry.lightAppended = true;
          } else if (receiverKey && styleVars.has(receiverKey)) {
            const entry = ensure(receiverKey);
            const val = evalCssExpr(arg, constEnv);
            if (method === 'replaceChildren' || entry.chunks.length === 0) entry.chunks.push({ parts: [val] });
            else entry.chunks[entry.chunks.length - 1].parts.push(val);
          }
        }
      }

      if (method === 'insertRule') {
        const sheetOwner = receiver?.type === 'MemberExpression' && !receiver.computed && receiver.property?.name === 'sheet'
          ? bindingKey(receiver.object)
          : receiverKey;
        if (sheetOwner && styleVars.has(sheetOwner)) {
          ensure(sheetOwner).standalone.push(evalCssExpr(node.arguments?.[0], constEnv));
        }
      }
    }
  });

  let seen = 0;
  let shadowSkipped = 0;
  for (const [key, entry] of tracked) {
    if (entry.shadowAppended && !entry.lightAppended && !entry.escaped) {
      shadowSkipped += 1;
      continue;
    }
    seen += 1;
    /** @type {string[]} */
    const candidates = [];
    let hasUnresolvable = false;
    for (const chunk of entry.chunks) {
      if (chunk.parts.some((p) => p === null)) {
        hasUnresolvable = true;
        continue;
      }
      /** @type {string[]} */
      let combined = [''];
      for (const part of chunk.parts) {
        const options = /** @type {string[]} */ (part);
        combined = combined.flatMap((prefix) => options.map((opt) => prefix + opt));
      }
      candidates.push(...combined);
    }
    for (const item of entry.standalone) {
      if (item === null) hasUnresolvable = true;
      else candidates.push(...item);
    }

    if (candidates.length === 0 || hasUnresolvable) {
      offenders.push(`${file}: ${key} has dynamic or missing CSS content`);
      continue;
    }
    for (const css of candidates) {
      const check = checkCssFragment(css, validLayers);
      if (!check.ok) offenders.push(`${file}: ${key}: ${check.reason}`);
    }
  }

  return { seen, shadowSkipped, offenders };
}

test('the popover polyfill layer comes before every app layer', () => {
  // @oddbird/popover-polyfill adopts a sheet in its own layer (DEFAULT_LAYER_NAME) where the
  // browser lacks native popovers (Chrome 105-113, Firefox 115). A layer the order does not name
  // is appended after all of them, so its zero-specificity defaults would beat .popover-menu.
  const polyfill = readFileSync(path.join(PUBLIC_DIR, '..', 'node_modules/@oddbird/popover-polyfill/dist/popover-fn.js'), 'utf8');
  const layer = /DEFAULT_LAYER_NAME = "([^"]+)"/.exec(polyfill)?.[1];
  assert.ok(layer, 'the polyfill no longer names its layer in DEFAULT_LAYER_NAME - read where it puts its sheet');
  const support = readFileSync(path.join(PUBLIC_DIR, 'utils/popover-support.ts'), 'utf8');
  assert.match(support, /\bapply\(\);/, 'popover-support.js calls apply() without a layerName - the default layer is the one in use');
  const order = declaredLayers(readFileSync(path.join(STYLES_DIR, 'tokens.css'), 'utf8'));
  assert.equal(order[0], layer, `the order in tokens.css starts with ${layer}`);
});

test('one @layer order, as the first rule of tokens.css, the first stylesheet of index.html', () => {
  const found = [];
  for (const file of styleSheets()) {
    for (const names of layerStatements(readFileSync(path.join(STYLES_DIR, file), 'utf8'))) found.push({ file, names });
  }
  assert.deepEqual(found, [{ file: 'tokens.css', names: LAYER_ORDER }],
    'the layer order stands once, in tokens.css; a second statement could add or reorder a layer');
  const tokens = stripComments(readFileSync(path.join(STYLES_DIR, 'tokens.css'), 'utf8')).trim();
  assert.ok(tokens.startsWith(`@layer ${LAYER_ORDER.join(', ')};`), 'the order is the first rule of tokens.css');
  const html = readFileSync(path.join(PUBLIC_DIR, 'index.html'), 'utf8');
  const links = stylesheetLinks(html);
  assert.ok(links.length >= 10, `only ${links.length} stylesheet links found in index.html`);
  assert.equal(links[0], '/styles/tokens.css', 'tokens.css is the first stylesheet, so its order is the first one');
  const markup = withoutHtmlComments(html);
  assert.ok(!/<style[\s>]/.test(markup), 'no inline <style> in index.html ahead of the order');
});

test('every rule of every app stylesheet stands in a layer of the order', () => {
  const files = styleSheets();
  assert.ok(files.length >= 40, `only ${files.length} stylesheets found - the search no longer reaches public/styles`);
  const htmlFiles = walkFiles(PUBLIC_DIR, (name) => name.endsWith('.html'));
  const cssFiles = walkFiles(PUBLIC_DIR, (name) => name.endsWith('.css'));
  const order = declaredLayers(readFileSync(path.join(STYLES_DIR, 'tokens.css'), 'utf8'));
  assert.deepEqual(order, LAYER_ORDER, 'tokens.css order matches LAYER_ORDER');
  const { outside, unknown, problems, statements } = checkStylesheetGraph({
    publicDir: PUBLIC_DIR,
    htmlFiles,
    cssFiles,
    layerOrder: order,
  });
  assert.deepEqual(problems, [], `broken or external stylesheet links / @imports:\n${problems.join('\n')}`);
  assert.deepEqual(statements, [{ file: path.join('styles', 'tokens.css'), names: LAYER_ORDER }],
    'the layer order stands once across every linked and imported stylesheet');
  assert.deepEqual(outside.slice(0, 10), [], `rules outside any layer beat every layered rule (${outside.length}); wrap the sheet in @layer components { ... } (shared) or @layer pages { ... } (one page) after its @import lines`);
  assert.deepEqual(unknown, [], 'a layer outside the order is appended after extensions and beats all of them');
});

test('a <style> the app injects puts its rules in a layer too', () => {
  const order = declaredLayers(readFileSync(path.join(STYLES_DIR, 'tokens.css'), 'utf8'));
  /** @type {string[]} */
  const offenders = [];
  let seen = 0;
  let shadowSkipped = 0;
  for (const file of sourceFiles(PUBLIC_DIR)) {
    if (file.includes(`${path.sep}vendor${path.sep}`)) continue;
    const code = readFileSync(file, 'utf8');
    if (!code.includes('createElement') || !code.includes('style')) continue;
    const rel = path.relative(ROOT, file);
    const res = checkInjectedStyles(code, rel, order);
    seen += res.seen;
    shadowSkipped += res.shadowSkipped;
    offenders.push(...res.offenders);
  }
  assert.ok(seen >= 3, `only ${seen} injected light-DOM styles found (avatar-crop, router extension sheet, module-color-overrides) - the search no longer reaches them`);
  assert.ok(shadowSkipped >= 1, `expected at least 1 shadow-root <style> (yuvomi-install-prompt), got ${shadowSkipped}`);
  assert.deepEqual(offenders, []);
});

test('layer-boundary self-test: catches unlayered <link> and external @import targets outside styles/', () => {
  const dir = tempDir('yuvomi-layer-graph-');
  try {
    mkdirSync(path.join(dir, 'styles'), { recursive: true });
    mkdirSync(path.join(dir, 'vendor'), { recursive: true });
    writeFileSync(path.join(dir, 'styles', 'tokens.css'), '@layer reset, components, extensions;\n@layer components { :root { color: black; } }\n');
    writeFileSync(path.join(dir, 'vendor', 'lib.css'), '.vendor { color: red; }\n');
    writeFileSync(path.join(dir, 'vendor', 'imported.css'), '.imp { color: blue; }\n');
    writeFileSync(path.join(dir, 'styles', 'app.css'), "@import url('/vendor/imported.css');\n@layer components { .app { color: green; } }\n");
    writeFileSync(path.join(dir, 'index.html'), '<link rel="stylesheet" href="/styles/tokens.css"><link href="/vendor/lib.css" rel="stylesheet">');

    const res = checkStylesheetGraph({
      publicDir: dir,
      htmlFiles: [path.join(dir, 'index.html')],
      cssFiles: [path.join(dir, 'styles', 'tokens.css'), path.join(dir, 'styles', 'app.css')],
      layerOrder: ['reset', 'components', 'extensions'],
    });
    assert.ok(res.outside.some((x) => x.includes('vendor/lib.css')), `expected vendor/lib.css unlayered rule, got ${JSON.stringify(res.outside)}`);
    assert.ok(res.outside.some((x) => x.includes('vendor/imported.css')), `expected vendor/imported.css unlayered rule, got ${JSON.stringify(res.outside)}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('layer-boundary self-test: rejects unknown @layer names and anonymous @import layer', () => {
  const dir = tempDir('yuvomi-layer-names-');
  try {
    mkdirSync(path.join(dir, 'styles'), { recursive: true });
    mkdirSync(path.join(dir, 'vendor'), { recursive: true });
    writeFileSync(path.join(dir, 'vendor', 'a.css'), '.a { color: red; }\n');
    writeFileSync(path.join(dir, 'styles', 'bad.css'), "@import url('/vendor/a.css') layer(bogus);\n@import url('/vendor/a.css') layer;\n");
    const graph = checkStylesheetGraph({
      publicDir: dir,
      htmlFiles: [],
      cssFiles: [path.join(dir, 'styles', 'bad.css')],
      layerOrder: ['components', 'extensions'],
    });
    assert.ok(graph.unknown.some((x) => x.includes('layer(bogus)')), `expected unknown import layer, got ${JSON.stringify(graph.unknown)}`);
    assert.ok(graph.unknown.some((x) => x.includes('anonymous')), `expected anonymous import layer, got ${JSON.stringify(graph.unknown)}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  const bogus = checkInjectedStyles(
    "const s = document.createElement('style'); s.textContent = `@layer bogus { .x { color: red; } }`; document.head.appendChild(s);",
    'bogus.js',
    ['components', 'extensions'],
  );
  assert.ok(bogus.offenders.some((o) => o.includes('unknown @layer bogus')), `expected bogus layer rejection, got ${JSON.stringify(bogus.offenders)}`);

  const bogusImport = checkInjectedStyles(
    "const s = document.createElement('style'); s.textContent = `@import url('/x.css') layer(bogus);`; document.head.appendChild(s);",
    'bogus-import.js',
    ['components', 'extensions'],
  );
  assert.ok(bogusImport.offenders.some((o) => o.includes('unknown @import layer(bogus)')), `expected bogus import rejection, got ${JSON.stringify(bogusImport.offenders)}`);

  const ok = checkInjectedStyles(
    "const s = document.createElement('style'); s.textContent = `@layer extensions { .x { color: red; } }`; document.head.appendChild(s);",
    'ok.js',
    ['components', 'extensions'],
  );
  assert.deepEqual(ok.offenders, []);
});

test('layer-boundary self-test: catches createTextNode, concat, innerText, insertRule, and dynamic <style> fills', () => {
  const layers = ['components', 'extensions'];
  const viaTextNode = checkInjectedStyles(
    "const s = document.createElement('style'); s.appendChild(document.createTextNode('.a { color: red; }')); document.head.appendChild(s);",
    'text-node.js',
    layers,
  );
  assert.equal(viaTextNode.offenders.length, 1, JSON.stringify(viaTextNode));

  const viaConcat = checkInjectedStyles(
    "const s = document.createElement('style'); s.textContent = '.a {' + ' color: red; }'; document.head.appendChild(s);",
    'concat.js',
    layers,
  );
  assert.equal(viaConcat.offenders.length, 1, JSON.stringify(viaConcat));

  const viaInnerText = checkInjectedStyles(
    "const s = document.createElement('style'); s.innerText = '.a { color: red; }'; document.head.appendChild(s);",
    'inner-text.js',
    layers,
  );
  assert.equal(viaInnerText.offenders.length, 1, JSON.stringify(viaInnerText));

  const viaInsertRule = checkInjectedStyles(
    "const s = document.createElement('style'); document.head.appendChild(s); s.sheet.insertRule('.a { color: red; }', 0);",
    'insert-rule.js',
    layers,
  );
  assert.equal(viaInsertRule.offenders.length, 1, JSON.stringify(viaInsertRule));

  // A second fill next to a layered one: the good one must not hide it.
  for (const second of ["s.innerText = '.a { color: red; }'", "s.sheet.insertRule('.a { color: red; }', 0)"]) {
    const both = checkInjectedStyles(
      `const s = document.createElement('style'); s.textContent = '@layer components { .b { color: red; } }'; document.head.appendChild(s); ${second};`,
      'second-fill.js',
      layers,
    );
    assert.equal(both.offenders.length, 1, `${second}: ${JSON.stringify(both)}`);
  }

  const viaDynamic = checkInjectedStyles(
    "const s = document.createElement('style'); s.textContent = blocks.join('\\n'); document.head.appendChild(s);",
    'dynamic.js',
    layers,
  );
  assert.equal(viaDynamic.offenders.length, 1, JSON.stringify(viaDynamic));

  const layeredTextNode = checkInjectedStyles(
    "const s = document.createElement('style'); s.appendChild(document.createTextNode('@layer components { .a { color: red; } }')); document.head.appendChild(s);",
    'layered-text-node.js',
    layers,
  );
  assert.deepEqual(layeredTextNode.offenders, []);
});

test('layer-boundary self-test: a second name can overwrite a layered style', () => {
  for (const write of [
    "const other = s; other.textContent = '.leak {}';",
    "let other; other = s; other.innerText = '.leak {}';",
    "const box = {}; box.other = s; box.other.append('.leak {}');",
    "const box = {}; const key = 'other'; box[key] = s; box[key].textContent = '.leak {}';",
  ]) {
    const res = checkInjectedStyles(`
      const s = document.createElement('style');
      s.textContent = '@layer components { .a {} }';
      ${write}
      document.head.append(s);
    `, 'alias.js', ['components']);
    assert.equal(res.offenders.length, 1, write);
  }
});

test('layer-boundary self-test: a repeated CSS name cannot stand for the first initializer', () => {
  const layered = "'@layer components { .a {} }'";
  const leak = "'.leak {}'";
  for (const [first, second] of [[layered, leak], [leak, layered], ['getCss()', layered], [layered, 'getCss()']]) {
    const res = checkInjectedStyles(`
      function one() { const css = ${first}; }
      function two() {
        const css = ${second};
        const s = document.createElement('style');
        s.textContent = css;
        document.head.append(s);
      }
    `, 'repeated.js', ['components']);
    assert.match(res.offenders.join(), /dynamic or missing CSS content/, `${first} then ${second}`);
  }

  const unique = checkInjectedStyles(`
    const css = ${layered};
    const s = document.createElement('style');
    s.textContent = css;
    const text = s.textContent;
    const { innerText } = s;
    document.head.append(s);
  `, 'unique.js', ['components']);
  assert.deepEqual(unique.offenders, []);
});

test('layer-boundary self-test: a dynamic value stands only inside a @layer block', () => {
  const check = (/** @type {string} */ template) => checkInjectedStyles(
    `const s = document.createElement('style'); s.textContent = ${template}; document.head.appendChild(s);`,
    'dynamic-next-to-layer.js',
    ['components', 'extensions'],
  ).offenders.length;
  assert.equal(check('`${extra}\\n@layer components { .a { color: red; } }`'), 1, 'before the block');
  assert.equal(check('`@layer components { .a { color: red; } }\\n${extra}`'), 1, 'after the block');
  assert.equal(check("'@layer components { .a { color: red; } }' + extra"), 1, 'appended');
  assert.equal(check("'@layer components { .a { color: red; } }' + (dark ? extra : '')"), 1, 'in one branch of a condition');
  assert.equal(check("'@layer components { .a { color: red; } }' + (dark ? '' : extra)"), 1, 'in the other branch');
  assert.equal(check('`@layer components {\\n${extra}\\n}`'), 0, 'inside the block');
});

test('layer-boundary self-test: a comment mark inside url() opens no comment', () => {
  assert.deepEqual(
    layerStatements('@layer components { a { background: url(x/*y) } } @layer bogus, more; /* end */'),
    [['bogus', 'more']],
  );
});

test('layer-boundary self-test: checks light-DOM <style> even in a file that also calls attachShadow()', () => {
  const mixed = `
    class X extends HTMLElement {
      constructor() {
        super();
        this._shadow = this.attachShadow({ mode: 'open' });
      }
      render() {
        const shadowStyle = document.createElement('style');
        shadowStyle.textContent = ':host { display: block; }';
        this._shadow.appendChild(shadowStyle);

        const lightStyle = document.createElement('style');
        lightStyle.textContent = '.leak { color: red; }';
        document.head.appendChild(lightStyle);
      }
    }
  `;
  const res = checkInjectedStyles(mixed, 'mixed.js', ['components', 'extensions']);
  assert.equal(res.shadowSkipped, 1);
  assert.equal(res.seen, 1);
  assert.ok(res.offenders.some((o) => o.includes('lightStyle')), `expected lightStyle offender, got ${JSON.stringify(res.offenders)}`);

  // One name in two functions: the shadow root of the first says nothing about the second.
  for (const insert of ['document.head.insertBefore(style, null)', 'anchor.after(style)', 'mount(style)']) {
    const shared = checkInjectedStyles(`
      function inShadow(host) { const root = host.attachShadow({ mode: 'open' }); const style = document.createElement('style'); style.textContent = '.a { color: red; }'; root.appendChild(style); }
      function inPage(anchor) { const style = document.createElement('style'); style.textContent = '.leak { color: red; }'; ${insert}; }
    `, 'shared-name.js', ['components', 'extensions']);
    assert.ok(shared.offenders.length > 0, `${insert} passed unseen`);
  }
});
