/**
 * Modul: Jede Datei unter public/ kommt in den Build - gebuendelt, kopiert oder mit Grund nicht
 * Zweck: `publicDir` ist im Build aus (Phase 1a, E9); was die App per Adresse
 *        laedt statt per `import` (klassische Skripte, Seitenblaetter,
 *        Sprachdateien, Icons, Handkopien unter vendor/), kopiert die benannte
 *        Liste in scripts/build/static-files.ts. Eine neue Datei, die weder im
 *        Modulgraphen landet noch auf der Liste steht, fehlte im Image und im
 *        Tarball - online ein 404 (bzw. index.html aus dem SPA-Fallback),
 *        offline ein Loch. Dieser Guard haelt Liste und Verzeichnis zusammen.
 * Ausfuehren: npm run build && node --test test/test-static-copy-list.js
 * Abhaengigkeiten: dist/.vite/modules.json (npm run build)
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { CLASSIC_SCRIPTS, COPY_LIST, FACADES, NOT_COPIED, OFFLINE_EXCLUDED, matchesEntry } from '../scripts/build/static-files.ts';
import { isStylePart } from '../scripts/build/css-parts.ts';
import { copiedFiles, sourceFiles } from '../scripts/build/vite-plugins.ts';
import { parseHtml, select } from './css-cascade.js';
import { DIST, distModules } from './dist-build.js';

const PUBLIC = fileURLToPath(new URL('../public/', import.meta.url));
// Was git kennt oder nicht ignoriert - dieselbe Sicht wie das Kopier-Plugin.
const files = sourceFiles(PUBLIC);

// Teile eines geschnittenen Blatts (styles/<name>/<teil>.css) gehen in ihrem Blatt auf; dass jedes
// Teil in einer Liste steht, prueft der Einsetzer selbst (test:css-parts).
test('jede Datei unter public/ ist gebuendelt, kopiert oder als nicht kopiert benannt', () => {
  const bundled = new Set(distModules().filter((m) => m.startsWith('public/')).map((m) => m.slice('public/'.length)));
  assert.ok(bundled.size >= 250, `nur ${bundled.size} gebuendelte Quellmodule - modules.json wird nicht mehr geschrieben`);
  const notCopied = new Set(NOT_COPIED.map((e) => e.path));
  const copied = new Set(copiedFiles(PUBLIC));
  const orphans = files.filter((rel) => !bundled.has(rel) && !copied.has(rel) && !notCopied.has(rel) && !isStylePart(rel));
  assert.deepEqual(orphans, [],
    'Diese Dateien erreicht weder ein `import` noch die Kopierliste (scripts/build/static-files.ts) - '
    + 'sie fehlten in dist/, im Image und im Tarball. Auf die Liste setzen oder nach NOT_COPIED mit Grund');
});

test('kein Eintrag der Kopierliste ist leer, jede Ausnahme gibt es', () => {
  const stale = COPY_LIST.filter((entry) => !files.some((rel) => matchesEntry(entry, rel))).map((e) => e.path);
  assert.deepEqual(stale, [], 'diese Eintraege treffen keine Datei mehr');
  for (const entry of COPY_LIST) assert.ok(entry.why.length > 10, `${entry.path}: ohne Grund`);
  const missing = [...NOT_COPIED.map((e) => e.path), ...OFFLINE_EXCLUDED].filter((rel) => !existsSync(PUBLIC + rel));
  assert.deepEqual(missing, [], 'diese Ausnahmen nennen Dateien, die es nicht gibt');
});

/**
 * Gebuendelt UND kopiert mit Grund. Beide Enden geprueft: das Modul bringt die
 * Datei mit (sonst ist die Ausnahme ueberfluessig) und sie steht noch im Kopf.
 */
const BOTH = [
  {
    file: 'night-hours.js',
    from: 'utils/night-hours.ts',
    sets: 'yuvomiNightHours',
    why: 'theme-init.js im <head> fragt die Nachtstunden vor dem ersten Bild (klassisch, also kopiert); '
      + 'utils/night-hours.ts importiert dieselbe Datei fuer die Module (gebuendelt). Beide setzen '
      + 'globalThis.yuvomiNightHours auf dasselbe - vor dem Build lief die Datei ebenfalls zweimal, als Skript und als Modul.',
  },
];

test('ein JS-Modul wird gebuendelt, nicht kopiert - ausser mit benanntem Grund', async () => {
  // Kopiert und zugleich gebuendelt hiesse sonst: zwei Fassungen desselben
  // Codes unter zwei Adressen, und wer die kopierte laedt, bekommt eine zweite Instanz.
  const bundled = new Set(distModules().filter((m) => m.startsWith('public/')).map((m) => m.slice('public/'.length)));
  const allowed = new Set(BOTH.map((b) => b.file));
  const both = copiedFiles(PUBLIC).filter((rel) => bundled.has(rel));
  assert.deepEqual(both.filter((rel) => !allowed.has(rel)), [], 'diese Dateien liegen gebuendelt UND kopiert in dist/');
  for (const b of BOTH) {
    assert.ok(both.includes(b.file), `${b.file}: nicht mehr beides - Ausnahme streichen`);
    assert.equal(Reflect.get(globalThis, b.sets), undefined, `${b.sets} steht schon vor dem Import`);
    await import(`../public/${b.from}`);
    assert.ok(Reflect.get(globalThis, b.sets), `${b.from} laedt ${b.file} nicht mehr`);
  }
});

test('was die Kopierliste nennt, liegt in dist/', () => {
  const absent = copiedFiles(PUBLIC).filter((rel) => !existsSync(DIST + rel));
  assert.deepEqual(absent, [], 'das Kopier-Plugin hat diese Dateien nicht geschrieben');
});

test('jeder Verweis von index.html und offline.html ausser Modulen zeigt auf eine kopierte Datei, auch gebaut', () => {
  // Vite laesst diese Tags stehen (markNonModuleTags, scripts/build/vite-plugins.ts);
  // ihre Adresse muss dann als Datei in dist/ liegen. /manifest.webmanifest ist eine Server-Route.
  const SERVER_ROUTES = new Set(['/manifest.webmanifest']);
  const copied = new Set(copiedFiles(PUBLIC).map((rel) => `/${rel}`));
  /** @param {string} html */
  const refsOf = (html) => select(parseHtml(html), 'link, script')
    .filter((el) => el.getAttribute('type') !== 'module' && el.getAttribute('rel') !== 'modulepreload')
    .map((el) => String(el.getAttribute('href') ?? el.getAttribute('src') ?? ''))
    .filter((url) => url.startsWith('/'));
  const refs = [];
  for (const page of ['index.html', 'offline.html']) {
    for (const url of refsOf(readFileSync(PUBLIC + page, 'utf8'))) refs.push({ page, url });
  }
  assert.ok(refs.length >= 25, `nur ${refs.length} Verweise gelesen - das Muster greift nicht`);
  const dangling = refs.filter((r) => !SERVER_ROUTES.has(r.url) && !copied.has(r.url)).map((r) => `${r.page}: ${r.url}`);
  assert.deepEqual(dangling, [], 'diese Adressen liegen nicht in dist/');
  // Gebaut: dieselben Adressen in derselben Reihenfolge - Vite hat keines davon
  // gebuendelt oder gehasht (sonst kaeme die Kaskade aus einer anderen Datei).
  const source = refsOf(readFileSync(PUBLIC + 'index.html', 'utf8'));
  // The build adds `?v=<content hash>` (scripts/build/file-versions.ts); the file is the same.
  const built = refsOf(readFileSync(DIST + 'index.html', 'utf8')).filter((url) => !url.startsWith('/assets/')).map((url) => url.split('?')[0]);
  assert.deepEqual(built, source, 'dist/index.html laedt andere Blaetter, Icons oder Skripte als die Quelle');
  const hashed = refsOf(readFileSync(DIST + 'index.html', 'utf8')).filter((url) => url.startsWith('/assets/'));
  assert.deepEqual(hashed, [], 'Vite hat Tags aus <head> verarbeitet, die die Kopierliste liefert');
});

test('sw.js: genau ein Projekt prueft den Service Worker, mit checkJs und strict', () => {
  /** @param {string} rel */
  const json = (rel) => JSON.parse(readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8'));
  /** @type {Array<{ path: string }>} */
  const references = json('../tsconfig.json').references;
  // Der Worker kennt kein DOM. Faellt er aus public/tsconfig.json heraus, ohne dass ein anderes
  // Projekt ihn nimmt, sinkt die Baseline, weil niemand mehr hinsieht.
  const naming = references.map((r) => r.path).filter((path) => path.startsWith('./public/'))
    .filter((path) => json(`../${path}`).files.includes('./sw.js'));
  assert.deepEqual(naming, ['./public/tsconfig.sw.json'], 'npm run typecheck (tsc --build) erreicht sw.js nicht in genau einem eigenen Projekt');
  assert.ok(json('../public/tsconfig.json').exclude.includes('./sw.js'), 'public/tsconfig.json prueft sw.js ein zweites Mal, gegen das DOM');
  const { compilerOptions } = json('../public/tsconfig.sw.json');
  assert.deepEqual([compilerOptions.checkJs, compilerOptions.strict], [true, true], 'tsconfig.sw.json: checkJs und strict');
  assert.deepEqual(compilerOptions.lib, ['esnext', 'webworker'], 'tsconfig.sw.json: ein Worker hat kein DOM');
});

test('die klassischen Skripte: eine Liste fuer Typpruefung, HTML-Seiten und Kopierliste', () => {
  /** @param {string} rel */
  const json = (rel) => JSON.parse(readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8'));
  // Das eigene Projekt prueft genau diese Dateien mit checkJs, gegen lib es2015 (die
  // Typen der APIs); die ES5-Grenze fuer Syntax und APIs setzt test-browser-floor-page.js.
  const classic = json('../public/tsconfig.classic.json');
  /** @type {string[]} */
  const projectFiles = classic.files;
  assert.deepEqual(projectFiles.filter((f) => f.endsWith('.js')).map((f) => f.replace(/^\.\//, '')).sort(), [...CLASSIC_SCRIPTS].sort(),
    'public/tsconfig.classic.json prueft andere Dateien als CLASSIC_SCRIPTS (scripts/build/static-files.ts)');
  assert.equal(classic.compilerOptions.checkJs, true, 'tsconfig.classic.json: checkJs');
  assert.equal(classic.compilerOptions.strict, true, 'tsconfig.classic.json: strict');
  assert.deepEqual(classic.compilerOptions.lib, ['es2015', 'dom'], 'tsconfig.classic.json: die Skripte vor der Untergrenze laufen auch auf einem alten Browser, keine API juenger als ES2015');
  /** @type {Array<{ path: string }>} */
  const references = json('../tsconfig.json').references;
  assert.ok(references.some((r) => r.path === './public/tsconfig.classic.json'), 'npm run typecheck (tsc --build) erreicht tsconfig.classic.json nicht');
  /** @type {string[]} */
  const appExclude = json('../public/tsconfig.json').exclude;
  for (const file of CLASSIC_SCRIPTS) {
    assert.ok(appExclude.includes(`./${file}`), `${file}: public/tsconfig.json prueft es ein zweites Mal, gegen esnext`);
    assert.ok(COPY_LIST.some((entry) => entry.path === file), `${file}: nicht auf der Kopierliste`);
  }
  // Was die HTML-Seiten klassisch laden, steht auf der Liste - und umgekehrt.
  const loaded = new Set();
  for (const page of ['index.html', 'offline.html', 'browser-too-old.html']) {
    for (const el of select(parseHtml(readFileSync(PUBLIC + page, 'utf8')), 'script')) {
      if (el.getAttribute('type') === 'module') continue;
      const src = String(el.getAttribute('src') ?? '');
      assert.ok(src.startsWith('/'), `${page}: ein klassisches Skript ohne src: ${el.textContent.slice(0, 60)}`);
      loaded.add(src.slice(1));
    }
  }
  assert.deepEqual([...loaded].sort(), [...CLASSIC_SCRIPTS, 'lucide.min.js'].sort(),
    'die HTML-Seiten laden andere klassische Skripte als CLASSIC_SCRIPTS (plus das Icon-Buendel)');
});

// Phase 4, R7 (criterion K12). With allowJs off tsc never opens a .js file. A .ts that takes a name
// from one gets TS7016, but `import './x.js'` for its side effect stays silent.
test('public/ is TypeScript: allowJs is off, and exactly eleven .js files stay', () => {
  const { compilerOptions } = JSON.parse(readFileSync(PUBLIC + 'tsconfig.json', 'utf8'));
  assert.equal(compilerOptions.allowJs, false, 'public/tsconfig.json: allowJs');
  assert.equal(compilerOptions.checkJs, undefined, 'public/tsconfig.json: checkJs has nothing to check without allowJs');
  assert.deepEqual(compilerOptions.lib, ['esnext', 'dom', 'dom.iterable'],
    'public/tsconfig.json: the page has no worker globals, sw.js has its own project');
  // Classic scripts and the worker have projects of their own; the facades are the fixed paths of
  // the third-party contract, test:module-facades holds what they export.
  const allowed = [...CLASSIC_SCRIPTS, ...FACADES, 'sw.js'];
  assert.equal(allowed.length, 11, 'the list of .js files under public/ only changes with a reason');
  assert.deepEqual(files.filter((rel) => /\.(?:js|mjs|cjs|jsx)$/.test(rel)).sort(), allowed.sort(),
    'a .js file under public/ is not type-checked: write a module as .ts; a classic script belongs in CLASSIC_SCRIPTS');
});
