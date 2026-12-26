/**
 * Test: a stylesheet cut into parts comes back as one text (phase 4, R6)
 * Purpose: scripts/build/css-parts.ts joins public/styles/<name>/ into the sheet the app
 *          ships. Every rule of the app passes through it, so it refuses what it does not
 *          know. Each refusal has a case here: the list, the folder, the part.
 *          The last cases hold the real tree: each cut sheet joins, and each part is short.
 * Run: node --test test/test-css-parts.js
 * Dependencies: scripts/build/css-parts.ts, test/tmp-dir.js
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertPartsHaveSheet, isStylePart, readStylesheet } from '../scripts/build/css-parts.ts';
import { tempDir } from './tmp-dir.js';

const STYLES = fileURLToPath(new URL('../public/styles/', import.meta.url));

/** @param {string} body @param {string} [layer] */
const part = (body, layer = 'components') => `/* a part */\n@layer ${layer} {\n${body}\n}\n`;
const LIST = "/* the list */\n@import url('/styles/big/a.css');\n@import url('/styles/big/b.css');\n";

/**
 * Joins a sheet `big.css` written to a temporary folder.
 * @param {Record<string, string>} files path below styles/ -> text
 */
function join1(files) {
  const dir = tempDir('css-parts');
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), text);
  }
  return readStylesheet(join(dir, 'big.css'));
}
const TWO = { 'big/a.css': part('.a { color: red; }'), 'big/b.css': part('.b { color: blue; }') };

test('the parts stand in the order of the list, and neighbours of one layer become one block', () => {
  assert.equal(join1({ 'big.css': LIST, ...TWO }),
    '/* the list */\n@layer components {\n.a { color: red; }\n.b { color: blue; }\n}\n');
});

test('only neighbours merge: a layer in between keeps the blocks apart', () => {
  const css = join1({
    'big.css': "@import url('/styles/big/a.css');\n@import url('/styles/big/b.css');\n@import url('/styles/big/c.css');\n",
    'big/a.css': part('.a { top: 0; }'), 'big/b.css': part('.b { top: 0; }', 'pages'), 'big/c.css': part('.c { top: 0; }'),
  });
  assert.equal(css, '@layer components {\n.a { top: 0; }\n}\n@layer pages {\n.b { top: 0; }\n}\n@layer components {\n.c { top: 0; }\n}\n');
});

test('the order statement and the imports of shared sheets stay in front', () => {
  const head = "@layer tokens, components;\n@import url('/styles/shared.css');\n";
  assert.ok(join1({ 'big.css': head + LIST, ...TWO }).startsWith(`${head}/* the list */\n@layer components {`));
});

test('braces, semicolons and comment marks inside strings, urls and comments are text', () => {
  const body = '.a::before { content: "} /* ; \\" {"; background: url(data:x;y/*{z); } /* } @import "x"; */';
  assert.ok(join1({ 'big.css': LIST, ...TWO, 'big/a.css': part(body) }).includes(body));
});

test('a sheet that is not cut comes back as it is', () => {
  const css = "@import url('/styles/x.css') screen;\n.a { top: 0; }\n";
  assert.equal(join1({ 'big.css': css }), css);
});

/** @type {Array<[string, Record<string, string>, RegExp]>} */
const REFUSED = [
  ['an import with a media condition', { 'big.css': LIST.replace("b.css');", "b.css') screen;") }, /holds only "@import/],
  ['an import with layer()', { 'big.css': LIST.replace("b.css');", "b.css') layer(pages);") }, /holds only "@import/],
  ['an import with supports()', { 'big.css': LIST.replace("b.css');", "b.css') supports(display: grid);") }, /holds only "@import/],
  ['an import in another spelling', { 'big.css': LIST.replace("url('/styles/big/b.css')", '"/styles/big/b.css"') }, /holds only "@import/],
  ['a relative import', { 'big.css': LIST.replace("'/styles/big/b.css'", "'./big/b.css'") }, /holds only "@import/],
  ['a rule in the list', { 'big.css': `${LIST}.c { top: 0; }\n` }, /holds only "@import/],
  ['a layer block in the list', { 'big.css': LIST + part('.c { top: 0; }') }, /holds only "@import/],
  ['an order statement after an import', { 'big.css': `${LIST}@layer a, b;\n` }, /holds only "@import/],
  ['a part listed twice', { 'big.css': `${LIST}@import url('/styles/big/a.css');\n` }, /a\.css is listed twice/],
  ['a part that does not exist', { 'big.css': `${LIST}@import url('/styles/big/c.css');\n` }, /c\.css is in the list and does not exist/],
  ['a part nobody lists', { 'big/c.css': part('.c { top: 0; }') }, /c\.css is not in the list/],
  ['a part of another sheet', { 'big.css': `${LIST}@import url('/styles/other/c.css');\n` }, /part of another sheet/],
  ['a shared sheet after a part', { 'big.css': `${LIST}@import url('/styles/shared.css');\n` }, /imported after a part/],
  ['a folder inside the folder', { 'big/deep/c.css': part('.c { top: 0; }') }, /deep is no part/],
  ['another file in the folder', { 'big/notes.md': 'x' }, /notes\.md is no part/],
  ['a list that imports nothing', { 'big.css': '/* nothing */\n' }, /not in the list/],
  ['a statement without its end', { 'big.css': LIST.trimEnd().slice(0, -1) }, /the last rule does not end/],
  ['a part with an import', { 'big/a.css': `@import url('/styles/big/b.css');\n${TWO['big/a.css']}` }, /a part holds only/],
  ['a part with an import inside its layer', { 'big/a.css': part("@import url('/styles/big/b.css');") }, /not allowed inside the layer/],
  ['a part with a layer inside its layer', { 'big/a.css': part('@layer pages { .a { top: 0; } }') }, /not allowed inside the layer/],
  ['a rule outside the layer of a part', { 'big/a.css': `${TWO['big/a.css']}.c { top: 0; }\n` }, /a part holds only/],
  ['an empty part', { 'big/a.css': '/* later */\n' }, /an empty part/],
  ['a part with one brace too few', { 'big/a.css': '@layer components {\n.a { top: 0;\n}\n' }, /the last rule does not end/],
  ['a part with one brace too many', { 'big/a.css': `${TWO['big/a.css']}}\n` }, /without its "\{"/],
  ['a comment that does not end', { 'big/a.css': `${TWO['big/a.css']}/* open` }, /a comment does not end/],
  ['a string that does not end', { 'big/a.css': part('.a { content: "x; }') }, /a string does not end/],
];
for (const [what, files, error] of REFUSED) {
  test(`refused: ${what}`, () => {
    assert.throws(() => join1({ 'big.css': LIST, ...TWO, ...files }), error);
  });
}

test('a list whose folder is gone is refused, not shipped as a list', () => {
  assert.throws(() => join1({ 'big.css': LIST }), /a\.css is in the list and does not exist/);
});

test('refused: parts without their sheet', () => {
  assert.doesNotThrow(() => assertPartsHaveSheet(['styles/big.css', 'styles/big/a.css', 'index.html']));
  assert.throws(() => assertPartsHaveSheet(['styles/big/a.css']), /no styles\/big\.css/);
  assert.equal(isStylePart('styles/big.css'), false);
  assert.equal(isStylePart('styles/big/a.css'), true);
});

test('no suite reads a stylesheet around test/read-source.js', () => {
  // node:fs answers for a cut sheet with its list: a guard that looks for a rule finds none, and one
  // that forbids a rule stays green for ever.
  /** @type {Record<string, string>} */
  const allowed = {
    'read-source.js': 'the reader itself',
    'test-css-parts.js': 'writes and reads the sheets of its own cases',
    'test-dist-css.js': 'reads the built sheets of dist/',
    'test-text-reader-inventory.js': 'names stylesheet paths in the sources of its own cases',
  };
  const TESTS = fileURLToPath(new URL('.', import.meta.url));
  const files = readdirSync(TESTS, { recursive: true }).map(String).filter((f) => /\.(?:m?js|ts)$/.test(f));
  const around = files.filter((f) => {
    const code = readFileSync(join(TESTS, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    return /styles\/|['"]styles['"]/.test(code)
      && /\breadFile(?:Sync)?\b[^;]*?(?:from\s*|=\s*await import\()['"](?:node:)?fs(?:\/promises)?['"]|import\(['"]node:fs['"]\)\)\.readFile|\bfs\.(?:promises\.)?readFile/.test(code);
  });
  assert.ok(files.length > 500, `only ${files.length} files read`);
  assert.deepEqual(around.filter((f) => !(f in allowed)), [], 'take readFileSync from ./read-source.js');
  const byFile = files.filter((f) => /pathToFileURL\([^\n]*public\/styles/.test(readFileSync(join(TESTS, f), 'utf8')));
  assert.deepEqual(byFile, [], 'a file:// page loads no part of a cut sheet: take styleTags() from ./read-source.js');
});

test('every sheet under public/styles joins, and none is left as a list', () => {
  const sheets = readdirSync(STYLES).filter((f) => f.endsWith('.css'));
  assert.ok(sheets.length >= 40, `only ${sheets.length} sheets read`);
  for (const sheet of sheets) assert.match(readStylesheet(join(STYLES, sheet)), /@layer [\w-]+ \{/, sheet);
});

// --------------------------------------------------------
// Ratchets: what the cut won must not grow back
// --------------------------------------------------------

/** Every .css file of public/styles as it lies in the source: lists, parts and uncut sheets. */
const SOURCES = readdirSync(STYLES, { recursive: true }).map(String).filter((f) => f.endsWith('.css')).sort()
  .map((file) => ({ file, css: readFileSync(join(STYLES, file), 'utf8') }));

test('no CSS file reaches 1500 lines', () => {
  const LIMIT = 1500;
  /** @type {Record<string, string>} cut later, with the reason; an entry that is short enough goes */
  const LATER = { 'settings.css': 'the open settings pull requests of R1 and R2 change it; cut with the layers in the next step of R6' };
  assert.ok(SOURCES.length >= 100, `only ${SOURCES.length} files read`);
  const lines = (/** @type {string} */ css) => css.split('\n').length - 1;
  const long = SOURCES.filter(({ css }) => lines(css) >= LIMIT).map(({ file }) => file);
  assert.deepEqual(long, Object.keys(LATER), 'cut a long sheet into parts (CONTRIBUTING.md), and strike an exemption that is no longer needed');
});

test('the number of !important only sinks', () => {
  const found = SOURCES.flatMap(({ file, css }) => (css.replace(/\/\*[\s\S]*?\*\//g, '').match(/!\s*important/g) ?? []).map(() => file));
  assert.equal(found.length, 15, `a rule wins by its layer, not by !important; if one went, lower the number here: ${found.join(', ')}`);
});
