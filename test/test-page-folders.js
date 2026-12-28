/**
 * test:page-folders - a page as one file or as one folder, never both (phase 4, B4, decision E1).
 *
 * A page is `public/pages/<module>.js` or `public/pages/<module>/index.ts`; the router globs
 * the folder form only, since no flat page is left (`import.meta.glob` in
 * public/shell/router/page-loader.ts). The folder is private behind its index.ts (depcruise
 * `page-private` and `page-private-across`, hard keys of the lint baseline).
 * This suite holds:
 *   - both depcruise rules fire on an outside or cross-folder import of a private part;
 *   - the shared dialog folder is held the same way (`modal-private`, `modal-lifecycle-router-only`, R3);
 *   - no module stands in both forms (the route table would load one, the other would be dead
 *     code that guards keep reading);
 *   - test/page-files.js lists both forms;
 *   - the router glob loads page entries only, and every page there is;
 *   - no suite lists public/pages/ itself: `readdirSync()` or `readdir()` there keeps the flat files and drops
 *     a folder page out of its guard without an error.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, globSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  pageEntries, pageSourceFiles, pagesInBothForms, joinRouterParts, ROUTER_LANDMARKS, routerFiles, routerSource,
} from './page-files.js';
import { baselineOf, project, run } from './lint-harness.js';
import { tempDir } from './tmp-dir.js';
import { readFileSync } from './read-source.js';

const REPO = fileURLToPath(new URL('..', import.meta.url));
const DEPCRUISE_CONFIG = join(REPO, '.dependency-cruiser.mjs');

/** @param {Record<string, string>} files */
function pagesDir(files) {
  const dir = tempDir('yuvomi-pages-');
  for (const [file, body] of Object.entries(files)) {
    mkdirSync(join(dir, file, '..'), { recursive: true });
    writeFileSync(join(dir, file), body);
  }
  return dir;
}

test('no page stands as <module>.js and <module>/index.ts at once', () => {
  assert.deepEqual(pagesInBothForms(), []);
});

test('the page lists know both forms', () => {
  const dir = pagesDir({
    'budget.js': '', 'notes.js': '', 'notes/index.ts': '', 'notes/grid.ts': '',
    'tasks/index.ts': '', 'tasks/parts/list.ts': '', 'tasks/README.md': '',
  });
  try {
    assert.deepEqual(pageSourceFiles(dir), ['budget.js', 'notes.js', 'notes/grid.ts', 'notes/index.ts', 'tasks/index.ts', 'tasks/parts/list.ts']);
    assert.deepEqual(pageEntries(dir), ['budget.js', 'notes.js', 'notes/index.ts', 'tasks/index.ts']);
    assert.deepEqual(pagesInBothForms(dir), ['notes']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the built page table names the entries only, not the private parts of a folder', async () => {
  // #yuvomi-page-urls in dist/index.html maps the source path of a page to its chunk; a part a
  // folder page loads with import() is a chunk under pages/ too, but no route names it.
  const { isPageEntry } = await import('../scripts/build/vite-plugins.ts');
  const dir = pagesDir({ 'budget.js': '', 'notes/index.ts': '', 'notes/grid.ts': '', 'tasks/parts/list.ts': '', 'tasks/index.js': '' });
  try {
    const all = pageSourceFiles(dir);
    assert.deepEqual(all.filter((file) => isPageEntry(file)), pageEntries(dir));
    assert.deepEqual(all.filter((file) => isPageEntry(file)), ['budget.js', 'notes/index.ts']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

/**
 * The patterns of the one `import.meta.glob()` call in the page loader, relative to public/. Vite reads
 * them at build time, so they are literals; anything this cannot read fails instead of matching nothing.
 * @returns {string[]}
 */
function routerGlobPatterns() {
  const source = readFileSync(join(REPO, 'public', 'shell', 'router', 'page-loader.ts'), 'utf8');
  const calls = source.match(/\bimport\.meta\.glob\w*\s*[(<]/g) ?? [];
  assert.equal(calls.length, 1, `public/shell/router/page-loader.ts: expected one import.meta.glob() call, found ${calls.length}`);
  const arg = /\bimport\.meta\.glob\(\s*('[^'\n]*'|\[\s*(?:'[^'\n]*'(?:\s*,\s*'[^'\n]*')*\s*,?\s*)?\])\s*\)/.exec(source)?.[1];
  assert.ok(arg, 'public/shell/router/page-loader.ts: import.meta.glob() must take quoted patterns and no options');
  const patterns = [...arg.matchAll(/'([^'\n]*)'/g)].map((m) => m[1]);
  // Vite reads a leading `!` as an exclusion, Node's globSync does not.
  for (const pattern of patterns) assert.ok(pattern.startsWith('../../pages/'), `public/shell/router/page-loader.ts: unsupported glob pattern ${pattern}`);
  return patterns.map((pattern) => pattern.slice('../../'.length));
}

/** @param {string} root the folder that holds pages/ @returns {string[]} paths below pages/ */
function routerLoads(root) {
  return globSync(routerGlobPatterns(), { cwd: root })
    .map((file) => file.split('\\').join('/').replace(/^pages\//, ''))
    .sort();
}

test('the router glob loads page entries only, the folder form among them', () => {
  // A file the glob loads and pageEntries() leaves out has no line in #yuvomi-page-urls. The
  // flat form is allowed but not required: the router dropped it with the last flat page.
  const dir = pagesDir({
    'pages/budget.js': '', 'pages/stray.ts': '', 'pages/notes/index.ts': '', 'pages/notes/grid.ts': '',
    'pages/notes/deep/index.ts': '', 'pages/tasks/index.js': '', 'pages/tasks/parts/list.ts': '',
  });
  try {
    const entries = pageEntries(join(dir, 'pages'));
    const loaded = routerLoads(dir);
    assert.deepEqual(loaded.filter((file) => !entries.includes(file)), [], 'the router glob loads files that are no page entry');
    assert.deepEqual(entries.filter((file) => file.includes('/') && !loaded.includes(file)), [], 'the router glob misses folder pages');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the router glob loads every page under public/pages/ and nothing else there', () => {
  const loaded = routerLoads(join(REPO, 'public'));
  assert.deepEqual(loaded.filter((file) => !pageEntries().includes(file)), [], 'public/shell/router/page-loader.ts loads files that are no page entry');
  assert.deepEqual(pageEntries().filter((file) => !loaded.includes(file)), [], 'no pattern in public/shell/router/page-loader.ts loads these pages');
});

/**
 * The places in a source that list public/pages/ with readdirSync or readdir: the argument names the
 * directory, or is a variable whose nearest declaration above does.
 * @param {string} source
 * @returns {number[]} line numbers
 */
export function pageListings(source) {
  const namesPages = (/** @type {string} */ text) => /public\/pages\b|['"]pages['"]/.test(text);
  const lines = [];
  for (const m of source.matchAll(/\breaddir(?:Sync)?\(\s*([^)]*)/g)) {
    const arg = m[1];
    let hit = namesPages(arg);
    const ident = /^([A-Za-z_$][\w$]*)\s*(?:,|$)/.exec(arg)?.[1];
    if (!hit && ident) {
      const before = source.slice(0, m.index);
      const decls = [...before.matchAll(new RegExp(`(?:const|let|var)\\s+${ident}\\s*=\\s*([^;\\n]*)`, 'g'))];
      hit = decls.length > 0 && namesPages(decls[decls.length - 1][1]);
    }
    if (hit) lines.push(source.slice(0, m.index).split('\n').length);
  }
  return lines;
}

test('the listing detector finds the directory by name and through a variable', () => {
  const src = [
    "const a = readdirSync(new URL('../public/pages/', import.meta.url));", // 1
    "const b = readdirSync(join(ROOT, 'public', 'pages')).filter((f) => f.endsWith('.js'));", // 2
    "const pagesDir = new URL('../public/pages/', import.meta.url);", // 3
    'for (const f of readdirSync(pagesDir)) {}', // 4
    "const dir = new URL('../public/locales/', import.meta.url);", // 5
    'for (const f of readdirSync(dir)) {}', // 6: locales, not pages
    "const dir2 = join(REPO, 'public', 'pages');", // 7
    'const c = readdirSync(dir2, { withFileTypes: true });', // 8
    "const styles = readdirSync(new URL('../public/styles/', import.meta.url));", // 9
    "const d = await readdir(new URL('../public/pages/', import.meta.url));", // 10: the promise form
    "const e = await readdir(new URL('../public/settings/pages/', import.meta.url));", // 11: another pages folder
  ].join('\n');
  assert.deepEqual(pageListings(src), [1, 2, 4, 8, 10]);
});

/** @param {string} dir @returns {string[]} */
function sources(dir) {
  return readdirSync(join(REPO, dir), { recursive: true, encoding: 'utf8' })
    .map((file) => `${dir}/${file.split('\\').join('/')}`)
    .filter((file) => /\.(js|mjs|ts)$/.test(file) && !file.startsWith('test/fixtures/') && !file.includes('/node_modules/'));
}

test('no suite or script lists public/pages/ itself; they take test/page-files.js', () => {
  const own = new Set(['test/page-files.js', 'test/test-page-folders.js']);
  const found = [];
  for (const file of [...sources('test'), ...sources('scripts')]) {
    if (own.has(file)) continue;
    for (const line of pageListings(readFileSync(join(REPO, file), 'utf8'))) found.push(`${relative(REPO, join(REPO, file))}:${line}`);
  }
  assert.deepEqual(found, [], 'list the pages with pageSourceFiles() from test/page-files.js');
});

test('a page folder is reached only through its index.ts, a hard rule (phase 4, B4)', () => {
  // Decision E1: public/pages/<module>/index.ts is the one entry of a page; its other files are
  // private to the folder, so a page can be cut into parts without a second public surface.
  const dir = project('export function f(db) { return db; }\n');
  try {
    copyFileSync(DEPCRUISE_CONFIG, join(dir, '.dependency-cruiser.mjs'));
    for (const d of ['public/pages/notes', 'public/pages/tasks', 'public/utils']) mkdirSync(join(dir, d), { recursive: true });
    writeFileSync(join(dir, 'public', 'pages', 'notes', 'grid.ts'), 'export const grid = 1;\n');
    writeFileSync(join(dir, 'public', 'pages', 'notes', 'index.ts'), "import { grid } from './grid.ts';\nexport const render = () => grid;\n");
    writeFileSync(join(dir, 'public', 'pages', 'tasks', 'list.ts'), 'export const list = 1;\n');
    writeFileSync(join(dir, 'public', 'pages', 'tasks', 'index.ts'), "import { list } from './list.ts';\nimport { render } from '../notes/index.ts';\nexport const r = () => list + render();\n");
    writeFileSync(join(dir, 'public', 'pages', 'flat.js'), "import { render } from './notes/index.ts';\nexport const f = render;\n");
    writeFileSync(join(dir, 'public', 'utils', 'u.js'), "import { render } from '../pages/tasks/index.ts';\nexport const u = render;\n");
    assert.equal(run(dir, '--init').code, 0);
    assert.deepEqual(baselineOf(dir), {}, 'a neighbour inside the folder and the index.ts of another page are allowed');
    writeFileSync(join(dir, 'public', 'utils', 'peek.js'), "import { grid } from '../pages/notes/grid.ts';\nexport const p = grid;\n");
    writeFileSync(join(dir, 'public', 'pages', 'flat2.js'), "import { list } from './tasks/list.ts';\nexport const f2 = list;\n");
    writeFileSync(join(dir, 'public', 'pages', 'tasks', 'board.ts'), "import { grid } from '../notes/grid.ts';\nexport const b = grid;\n");
    const r = run(dir);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /Hard rules[\s\S]*public\/utils\/peek\.js\s+depcruise\/page-private\s+1/);
    assert.match(r.out, /Hard rules[\s\S]*public\/pages\/flat2\.js\s+depcruise\/page-private\s+1/);
    assert.match(r.out, /Hard rules[\s\S]*public\/pages\/tasks\/board\.ts\s+depcruise\/page-private-across\s+1/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the dialog folder is reached through its door and six named parts, hard rules (phase 4, R3, K6)', () => {
  const dir = project('export function f(db) { return db; }\n');
  /** @param {string} file @param {string} text */
  const put = (file, text) => {
    mkdirSync(join(dir, file, '..'), { recursive: true });
    writeFileSync(join(dir, file), text);
  };
  try {
    copyFileSync(DEPCRUISE_CONFIG, join(dir, '.dependency-cruiser.mjs'));
    for (const part of ['index', 'backdrop', 'footer', 'dirty', 'dock', 'advanced-section', 'lifecycle', 'dialog']) {
      put(`public/components/modal/${part}.ts`, 'export const x = 1;\n');
    }
    put('public/components/modal/inner.ts', "export { x } from './dialog.ts';\nexport { x as y } from './lifecycle.ts';\n");
    for (const part of ['index', 'backdrop', 'footer', 'dirty', 'dock', 'advanced-section']) {
      put(`public/pages/ok/${part}.ts`, `export { x } from '../../components/modal/${part}.ts';\n`);
    }
    put('public/router.ts', "export { x } from './components/modal/lifecycle.ts';\n");
    put('public/shell/router/page.ts', "export { x } from '../../components/modal/lifecycle.ts';\n");
    assert.equal(run(dir, '--init').code, 0);
    assert.deepEqual(baselineOf(dir), {}, 'the door, its parts, the folder itself and the router pass');
    put('public/pages/late/index.ts', "export { x } from '../../components/modal/lifecycle.ts';\n");
    put('public/shell/other.ts', "export { x } from '../components/modal/lifecycle.ts';\n");
    put('public/utils/deep.ts', "export { x } from '../components/modal/dialog.ts';\n");
    const bad = run(dir);
    assert.equal(bad.code, 1, bad.out);
    assert.match(bad.out, /Hard rules[\s\S]*public\/pages\/late\/index\.ts\s+depcruise\/modal-lifecycle-router-only\s+1/);
    assert.match(bad.out, /Hard rules[\s\S]*public\/shell\/other\.ts\s+depcruise\/modal-lifecycle-router-only\s+1/);
    assert.match(bad.out, /Hard rules[\s\S]*public\/utils\/deep\.ts\s+depcruise\/modal-private\s+1/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('routerSource() reads the entry of the router and its parts, and names a function that left the text or stands in it twice', () => {
  assert.equal(routerFiles()[0], 'router.ts', 'the entry comes first');
  assert.ok(routerFiles().slice(1).every((file) => file.startsWith('shell/router/')), 'then the parts, nothing else');
  assert.ok(routerSource().length > 100_000, 'the whole router');

  const parts = ROUTER_LANDMARKS.map((name) => `function ${name}() {}`);
  assert.equal(joinRouterParts(parts), parts.join('\n'));
  assert.throws(() => joinRouterParts(parts.slice(1)), new RegExp(`${ROUTER_LANDMARKS[0]} \\(0x\\)`));
  assert.throws(() => joinRouterParts([...parts, `export async function ${ROUTER_LANDMARKS[1]}() {}`]), new RegExp(`${ROUTER_LANDMARKS[1]} \\(2x\\)`));
});
