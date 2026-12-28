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
import { readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { SHARED_DIR, SHARED_MODULES } from '../.dependency-cruiser.mjs';
import { eachRule } from './css-rules.js';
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
  const src = css.replace(/\/\*[\s\S]*?\*\//g, '');
  return [...src.matchAll(/@layer\s+([^{;]+);/g)].map((m) => m[1].split(',').map((/** @type {string} */ n) => n.trim()));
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
  const order = layerStatements(readFileSync(path.join(STYLES_DIR, 'tokens.css'), 'utf8'))[0] ?? [];
  assert.equal(order[0], layer, `the order in tokens.css starts with ${layer}`);
});

test('one @layer order, as the first rule of tokens.css, the first stylesheet of index.html', () => {
  const found = [];
  for (const file of styleSheets()) {
    for (const names of layerStatements(readFileSync(path.join(STYLES_DIR, file), 'utf8'))) found.push({ file, names });
  }
  assert.deepEqual(found, [{ file: 'tokens.css', names: LAYER_ORDER }],
    'the layer order stands once, in tokens.css; a second statement could add or reorder a layer');
  const tokens = readFileSync(path.join(STYLES_DIR, 'tokens.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').trim();
  assert.ok(tokens.startsWith(`@layer ${LAYER_ORDER.join(', ')};`), 'the order is the first rule of tokens.css');
  const html = readFileSync(path.join(PUBLIC_DIR, 'index.html'), 'utf8');
  const first = /<link\s+rel="stylesheet"\s+href="([^"]+)"/.exec(html)?.[1];
  assert.equal(first, '/styles/tokens.css', 'tokens.css is the first stylesheet, so its order is the first one');
  // Strip comments until nothing changes: one pass can leave a comment that two
  // overlapping ones spell out (CodeQL js/incomplete-multi-character-sanitization).
  let markup = html;
  for (let prev = ''; prev !== markup;) { prev = markup; markup = markup.replace(/<!--[\s\S]*?-->/g, ''); }
  assert.ok(!/<style[\s>]/.test(markup), 'no inline <style> in index.html ahead of the order');
});

test('every rule of every app stylesheet stands in a layer of the order', () => {
  const files = styleSheets();
  assert.ok(files.length >= 40, `only ${files.length} stylesheets found - the search no longer reaches public/styles`);
  const outside = [];
  const unknown = new Set();
  for (const file of files) {
    for (const rule of eachRule(readFileSync(path.join(STYLES_DIR, file), 'utf8'))) {
      if (!rule.layer) outside.push(`${file}: ${rule.selector}`);
      else if (!LAYER_ORDER.includes(rule.layer.split('.')[0])) unknown.add(`${file}: @layer ${rule.layer}`);
    }
  }
  assert.deepEqual(outside.slice(0, 10), [], `rules outside any layer beat every layered rule (${outside.length}); wrap the sheet in @layer components { ... } (shared) or @layer pages { ... } (one page) after its @import lines`);
  assert.deepEqual([...unknown], [], 'a layer outside the order is appended after extensions and beats all of them');
});

test('a <style> the app injects puts its rules in a layer too', () => {
  // Shadow roots have their own cascade and stay as they are (yuvomi-install-prompt).
  const offenders = [];
  let seen = 0;
  for (const file of sourceFiles(PUBLIC_DIR)) {
    if (file.includes(`${path.sep}vendor${path.sep}`)) continue;
    const code = readFileSync(file, 'utf8');
    if (!/createElement\(\s*['"]style['"]\s*\)/.test(code) || /attachShadow\(/.test(code)) continue;
    for (const m of code.matchAll(/\.textContent\s*=\s*`\s*([^`]{0,120})/g)) {
      seen += 1;
      const layer = /^(?:@layer\s+([\w-]+)\s*\{|@import\s+url\([^)]*\)\s+layer\(([\w-]+)\))/.exec(m[1]);
      if (!layer || !LAYER_ORDER.includes(layer[1] ?? layer[2])) {
        offenders.push(`${path.relative(ROOT, file)}: ${m[1].slice(0, 40).replace(/\s+/g, ' ')}`);
      }
    }
  }
  assert.ok(seen >= 2, `only ${seen} injected styles found (avatar-crop, router extension sheet) - the search no longer reaches them`);
  assert.deepEqual(offenders, []);
});
