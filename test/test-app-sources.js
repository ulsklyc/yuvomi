/**
 * test:app-sources - a scan of public/ reads `.js` and `.ts`, and cannot get quieter by a rename.
 *
 * Phase 4 turns public/ into TypeScript file by file. A suite with its own extension filter stays
 * green through that while it reads less: on 2026-12-22 `test:lucide-icons` saw no page at all and
 * `test:hidden-cascade` half of the `.hidden =` sites. This suite holds:
 *   - test/app-sources.js lists both extensions, and a rename does not change the count;
 *   - its floors are close to the tree and bite when a scan loses files;
 *   - no file in test/ or scripts/ filters a directory listing for `.js` without `.ts`, and none
 *     walks public/ with a filter of its own. An exception stands below with its number and reason.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FLOOR, appSourceAsJs, appSourceDirs, appSources, readAppSource } from './app-sources.js';
import { tempDir } from './tmp-dir.js';
import { readFileSync } from './read-source.js';

const REPO = fileURLToPath(new URL('..', import.meta.url));

/** @param {string[]} files @param {(dir: string) => void} run */
function withTree(files, run) {
  const dir = tempDir('yuvomi-app-sources-');
  try {
    for (const file of files) { mkdirSync(dirname(join(dir, file)), { recursive: true }); writeFileSync(join(dir, file), ''); }
    run(dir);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

test('the list has both extensions at every depth, without third-party code and declarations', () => {
  withTree(['router.js', 'lucide.min.js', 'globals.d.ts', 'index.html', 'styles/a.css', 'vendor/pdf/pdf.js',
    'pages/flat.js', 'pages/tasks/index.ts', 'pages/tasks/views/list.ts', 'locales/de.json'], (root) => {
    assert.deepEqual(appSources({ root }), ['pages/flat.js', 'pages/tasks/index.ts', 'pages/tasks/views/list.ts', 'router.js']);
    assert.deepEqual(appSources({ root, dirs: ['pages/'] }), ['pages/flat.js', 'pages/tasks/index.ts', 'pages/tasks/views/list.ts']);
    assert.deepEqual(appSources({ root, html: true, css: true }).filter((f) => !/\.(js|ts)$/.test(f)), ['index.html', 'styles/a.css']);
  });
});

test('a rename from .js to .ts keeps the file in the list', () => {
  withTree(['utils/a.js', 'utils/b.js', 'pages/x.js'], (root) => {
    const before = appSources({ root }).length;
    renameSync(join(root, 'utils/a.js'), join(root, 'utils/a.ts'));
    assert.deepEqual(appSources({ root }), ['pages/x.js', 'utils/a.ts', 'utils/b.js']);
    assert.equal(appSources({ root }).length, before);
  });
});

test('each floor stands close to the tree and bites', () => {
  for (const [dir, floor] of Object.entries(FLOOR)) {
    const count = appSources({ dirs: [dir] }).length;
    assert.ok(floor >= Math.floor(count * 0.85), `public/${dir}: ${count} files, floor ${floor} - raise it, it would let a scan lose files`);
    FLOOR[dir] = count + 1;
    try { assert.throws(() => appSources({ dirs: [dir] }), /the scan lost files/); } finally { FLOOR[dir] = floor; }
  }
  assert.throws(() => appSources({ dirs: ['styles'] }), /no floor/, 'a directory without a floor is not scanned silently');
});

test('the directories are derived, and a new folder is among them', () => {
  assert.deepEqual(appSourceDirs('settings'), ['settings', 'settings/pages', 'settings/pages/admin-backup', 'settings/pages/admin-family', 'settings/pages/modules-active', 'settings/pages/modules-calendar', 'settings/pages/modules-navigation', 'settings/pages/personal-account', 'settings/pages/personal-appearance', 'settings/pages/sync-calendar', 'settings/shell']);
});

test('TypeScript without its types keeps every line where it was', () => {
  const file = appSources().find((f) => f.endsWith('.ts') && /^import type /m.test(readAppSource(f))) ?? '';
  const [ts, js] = [readAppSource(file).split('\n'), appSourceAsJs(file).split('\n')];
  assert.equal(js.length, ts.length);
  assert.ok(file, 'precondition: a file with an `import type` line');
  assert.ok(!js.some((l) => /^import type /.test(l)));
});

const LISTING = /\breaddir(?:Sync)?\(|\bglobSync\(|\bopendir(?:Sync)?\(/;
const COLLECTED = /\b(?:appSources|walkJsFiles|walkFrontendFiles|pageSourceFiles|pageEntries)\(/;
/**
 * An extension filter that lets JavaScript through: endsWith('.js'), /\.(m?js|ts)$/, '**\/*.js'.
 * Not one: a fixed name before the dot (/lucide\.js$/), and `.json`.
 */
const JS_FILTER = /endsWith\(\s*['"`]\.m?js['"`]\s*\)|(?<![\w)?])\\\.(?:\((?:\?:)?[^)]*\bm?\??c?js\b[^)]*\)|\[[a-z]*j[a-z]*\]s|m\?js|js)\$|\*\.(?:\{[^}]*\bjs\b[^}]*\}|js\b)/;
/** A regex handed to replace() cuts the name of a file, it does not choose files. */
const withoutRenames = (/** @type {string} */ line) => line.replace(/\.replace\(\s*\/(?:\\.|[^/\\])*\/\w*/g, '');
const TAKES_TS = /\.ts\b|\bts[|,)}]|[|,(]ts\b|\[[a-z]*t[a-z]*\]s/;
const NEAR = 15;

/**
 * The extension filters of a source that stand next to a directory listing.
 * @param {string} source
 * @returns {Array<{ line: number, kind: 'js-only' | 'own-walk' }>}
 */
export function extensionFilters(source) {
  const lines = source.split('\n');
  const comment = (/** @type {string} */ l) => /^\s*(?:\*|\/\/|\/\*)/.test(l);
  /** @type {Array<{ line: number, kind: 'js-only' | 'own-walk' }>} */
  const found = [];
  lines.forEach((raw, i) => {
    const line = withoutRenames(raw);
    if (comment(line) || !JS_FILTER.test(line)) return;
    const near = lines.slice(Math.max(0, i - NEAR), i + NEAR + 1).filter((l) => !comment(l));
    const lists = near.some((l) => LISTING.test(l));
    if (!TAKES_TS.test(line)) {
      if (lists || near.some((l) => COLLECTED.test(l))) found.push({ line: i + 1, kind: 'js-only' });
    } else if (lists && near.some((l) => /public/i.test(l))) found.push({ line: i + 1, kind: 'own-walk' });
  });
  return found;
}

test('the detector tells the filters apart', () => {
  const kinds = (/** @type {string[]} */ ...lines) => extensionFilters(lines.join('\n')).map((f) => f.kind);
  const list = "const all = readdirSync(new URL('../public/utils/', import.meta.url));";
  assert.deepEqual(kinds(list, "all.filter((f) => f.endsWith('.js'))"), ['js-only']);
  assert.deepEqual(kinds(list, 'all.filter((f) => /\\.js$/.test(f))'), ['js-only']);
  assert.deepEqual(kinds(list, 'all.filter((f) => /\\.(?:js|html)$/.test(f))'), ['js-only']);
  assert.deepEqual(kinds(list, 'all.filter((f) => /\\.(m?js|ts)$/.test(f))'), ['own-walk']);
  assert.deepEqual(kinds("globSync('public/**/*.js')"), ['js-only']);
  assert.deepEqual(kinds("globSync('public/**/*.{js,ts}')"), ['own-walk']);
  assert.deepEqual(kinds("appSources().filter((f) => f.endsWith('.js'))"), ['js-only'], 'a filter behind the collector counts too');
  assert.deepEqual(kinds('const s = readdirSync(serverDir);', 's.filter((f) => /\\.(js|ts)$/.test(f))'), [], 'server code, both extensions');
  assert.deepEqual(kinds(list, "all.filter((f) => f.endsWith('.json'))"), []);
  assert.deepEqual(kinds(list, "all.map((f) => f.replace(/\\.js$/, ''))"), [], 'a cut name is no filter');
  assert.deepEqual(kinds(list, 'all.filter((f) => !/lucide\\.js$/.test(f))'), [], 'one named file');
  assert.deepEqual(kinds("const js = (f) => f.endsWith('.js');"), [], 'no listing near');
});

const escapeRe = (/** @type {string} */ s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** A directory under public/ that holds no source code. */
const NO_CODE = /styles|locales|icons|vendor|fonts|images|widgets/;

/**
 * The places that list a source directory of public/ themselves: a flat list loses every file that
 * moves into a folder (public/components/datepicker/), a recursive one belongs to appSources().
 * @param {string} source
 * @returns {number[]} line numbers
 */
export function ownListings(source) {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' ')).replace(/^[ \t]*\/\/.*$/gm, '');
  /** @type {number[]} */
  const lines = [];
  for (const m of code.matchAll(/\b(?:readdir(?:Sync)?|globSync)\(\s*([^;{]*)/g)) {
    let names = m[1];
    const ident = /^([A-Za-z_$][\w$]*)/.exec(names)?.[1];
    const decl = ident && [...code.slice(0, m.index).matchAll(new RegExp(`(?:const|let|var)\\s+${escapeRe(ident)}\\s*=\\s*([^;\\n]*)`, 'g'))].at(-1)?.[1];
    if (decl) names = `${names} ${decl}`;
    if (/['"`/]public\b|\bPUBLIC(?:_DIR)?\b/.test(names) && !NO_CODE.test(names)) lines.push(code.slice(0, m.index).split('\n').length);
  }
  return lines;
}

/**
 * The places that read a source file and go on when it is missing: a rename then turns the check off.
 * @param {string} source
 * @returns {number[]} line numbers
 */
export function swallowedReads(source) {
  /** @type {number[]} */
  const lines = [];
  for (const m of source.matchAll(/\btry\s*\{((?:[^{}]|\{[^{}]*\})*)\}\s*catch\s*(?:\([^)]*\))?\s*\{([^{}]*)\}/g)) {
    const [, body, answer] = m;
    if (!/\b(?:read|readFileSync|readFile|pageSource|readAppSource)\(/.test(body) || !/public|pageSource|\.file\b/.test(body)) continue;
    if (/\bthrow\b|assert|push\(/.test(answer)) continue;
    lines.push(source.slice(0, m.index).split('\n').length);
  }
  return lines;
}

test('the detectors for own listings and swallowed reads', () => {
  const at = (/** @type {string[]} */ ...l) => ownListings(l.join('\n'));
  assert.deepEqual(at("for (const f of readdirSync(new URL('../public/components/', import.meta.url))) {}"), [1]);
  assert.deepEqual(at("const dir = join(ROOT, 'public', 'utils');", 'readdirSync(dir).map(read);'), [2]);
  assert.deepEqual(at("const $dir$ = join(ROOT, 'public', 'utils');", 'readdirSync($dir$).map(read);'), [2]);
  assert.deepEqual(at("readdirSync(new URL('../public/styles/', import.meta.url))", "readdirSync('../server/routes')", "// readdirSync('../public/utils/')"), []);
  const swallow = (/** @type {string} */ s) => swallowedReads(s).length;
  assert.equal(swallow("try { src = readFileSync(new URL('../public/pages/a.js', b), 'utf8'); } catch { continue; }"), 1);
  assert.equal(swallow('try { return pageSource(`${name}`); } catch { return []; }'), 1);
  assert.equal(swallow(`try { ${'${}'.repeat(5000)}`), 0, 'many holes and no end: linear, not exponential');
  assert.equal(swallow("try { src = read('../public/a.js'); } catch (err) { throw new Error(`gone: ${err}`); }"), 0);
  assert.equal(swallow("try { readFileSync(tmp); } catch { /* not there yet */ }"), 0);
});

/**
 * Filters that are right as they stand: how many, and why. A new one in the same file is red.
 * @type {Record<string, [number, string]>}
 */
const EXEMPT = {
  'scripts/measure-chunk-gzip.mjs': [1, 'measures the built chunks in dist/, all of them .js'],
  'scripts/test-inventory.mjs': [2, 'lists the suites and helpers in test/, which stay JavaScript'],
  'test/page-golden-pages.js': [1, 'loads the page specs in test/page-golden/, which stay JavaScript'],
  'test/serve-public.js': [1, 'reads the lit-html package in node_modules'],
  'test/test-browser-specifiers.js': [1, 'lists the suites in test/, which stay JavaScript'],
  'test/test-css-parts.js': [1, 'lists the suites and helpers in test/'],
  'test/test-docs-landing.js': [1, 'walks server/, with .ts'],
  'test/test-frontend-audit.js': [1, 'lists tools/installer/, with .ts and .html, next to appSources()'],
  'test/test-language-lists.js': [1, 'walks server/, public/ and tools/ in one go, with .ts'],
  'test/test-layer-boundary.js': [2, 'walks server/, public/, tools/ and test/ in one go, with .ts'],
  'test/test-lint-baseline.js': [1, 'copies its own fixture directory'],
  'test/test-oidc.js': [1, 'walks server/, public/ and tools/ in one go, with .ts'],
  'test/test-page-folders.js': [2, 'its detector samples, and the list of test/ and scripts/'],
  'test/test-page-golden.js': [1, 'lists the page specs in test/page-golden/, which stay JavaScript'],
  'test/test-plain-harness.js': [1, 'lists the suites in test/, which stay JavaScript'],
  'test/test-settings-navigation.js': [3, 'two walks over public/ and server/ in one go, with .ts'],
  'test/test-suite-chain.js': [5, 'lists the suites in test/ and samples of its own detector'],
  'test/test-suite-exit-code.js': [2, 'lists the suites in test/, which stay JavaScript'],
  'test/test-tmp-clean.js': [1, 'lists test/, which stays JavaScript'],
};

/** Listings of public/ that read no source files. @type {Record<string, string>} */
const OWN_LISTING = {
  'test/test-browser-specifiers.js': 'reads the names of the directories, no file',
  'test/test-old-browser-fallbacks.js': 'lists the .css files, recursive',
  'test/test-page-folders.js': 'samples of its own detector',
  'test/test-suite-chain.js': 'a sample of its own detector',
};

test('no scan filters for .js alone, and none walks public/ on its own', () => {
  const own = new Set(['test/app-sources.js', 'test/page-files.js', 'test/test-app-sources.js']);
  const files = ['test', 'scripts'].flatMap((dir) => readdirSync(join(REPO, dir), { recursive: true, encoding: 'utf8' })
    .map((f) => `${dir}/${f.split('\\').join('/')}`))
    .filter((f) => /\.(js|mjs|ts)$/.test(f) && !f.startsWith('test/fixtures/') && !own.has(f));
  assert.ok(files.length > 900, `only ${files.length} files of test/ and scripts/ read`);
  /** @type {string[]} */
  const problems = [];
  for (const file of files) {
    const source = readFileSync(join(REPO, file), 'utf8');
    for (const line of swallowedReads(source)) problems.push(`${file}:${line}: goes on when the source file is missing - read it plainly`);
    if (!OWN_LISTING[file]) for (const line of ownListings(source)) problems.push(`${file}:${line}: lists public/ itself`);
    const hits = extensionFilters(source);
    const [allowed, why] = EXEMPT[file] ?? [0, ''];
    if (hits.length === allowed) continue;
    problems.push(`${file}: ${hits.length} filters, ${allowed} allowed${why ? ` (${why})` : ''}: ${hits.map((h) => `${h.line} ${h.kind}`).join(', ')}`);
  }
  for (const file of Object.keys(OWN_LISTING)) assert.ok(ownListings(readFileSync(join(REPO, file), 'utf8')).length > 0, `${file} no longer lists public/ - drop its exception`);
  for (const file of Object.keys(EXEMPT)) assert.ok(files.includes(file), `${file} is gone - drop its exception`);
  assert.deepEqual(problems, [], `take appSources() from test/app-sources.js, or name the reason in EXEMPT:\n${problems.join('\n')}`);
});
