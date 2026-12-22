/**
 * Modul: Test-Infrastruktur - ein Specifier im Browser zeigt auf eine Datei, die der Server dort hat
 * Zweck: Eine Browser-Suite wertet Pfade wie `import('/shared/timezone.js')` IN der Seite aus
 *        (page.evaluate, Specifier-Listen fuer prepareRouterContext). Welche Endung dort stimmt,
 *        haengt davon ab, was der Server der Suite ausliefert - es gibt zwei Welten:
 *          - modules-Build (YUVOMI_BUILD_LAYOUT=modules, `entryFileNames '[name].js'`): jede
 *            Quelle liegt unter `.js`, auch eine `.ts`. `/shared/timezone.ts` gibt es dort nicht.
 *          - roher Baum (`serveTs()` aus test/serve-public.js): der Pfad ist der Quellname, eine
 *            `.ts`-Quelle gibt es nur unter `.ts`, ihr `.js`-Name ist ein 404.
 *        Diese Suite liest jede Browser-Suite unter test/, ordnet sie ihrer Welt zu und meldet
 *        jeden App-Pfad, den es in dieser Welt nicht gibt, mit Datei und Zeile. Was eine Suite
 *        laedt, erbt ihre Welt: statische relative Importe (auch ueber Zwischenstufen) und Ordner,
 *        die sie per readdir und import() einliest - so die Specs test/page-golden/<page>.js mit
 *        ihrem Feld `module:`, die selbst kein page.evaluate haben (Luecke bis 2026-12-21: dort
 *        blieb `/pages/login/index.ts` gruen und machte 84 Zustaende im schweren Lauf rot).
 *
 *        Anlass (2026-12-21, #3445): die Umbenennung von public/shared nach .ts hatte vier
 *        Specifier im Seitenkontext mit umbenannt. page-golden fiel in allen fuenf CI-Teilen mit
 *        "Failed to fetch dynamically imported module" - sichtbar erst nach 2 Minuten CI, lokal
 *        nur im schweren Lauf. Die Wellen R5 2b-2f sind dieselbe mechanische Umbenennung; im
 *        Stapel steckten fuenf weitere Faelle. Diese Suite faellt in der test-Kette in Sekunden.
 *
 *        WARUM KEIN ALIAS (der Test-Server liefert dieselbe Datei auch unter `.ts`): der Browser
 *        fuehrt Module nach URL. `/shared/timezone.ts` und `/shared/timezone.js` waeren zwei
 *        Instanzen; setDisplayTimeZone() der Suite traefe eine andere als die der App, und die
 *        Suite liefe still falsch statt laut rot. Auch eine Umleitung hilft nicht: die Modul-Map
 *        haelt die angefragte URL.
 *
 *        WAS NICHT ZAEHLT: Node-seitige Importe der Tests (`import ... from '../public/x.ts'`)
 *        sind relative Pfade, die dieses Muster nicht trifft; sie loest Node selbst auf. Ein
 *        Wurzelpfad ohne App-Ordner davor (`/api/...`, `/node_modules/...`) ebenso nicht.
 *
 * Ausfuehren: npm run test:browser-specifiers
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const PUBLIC = join(ROOT, 'public');
const TEST = join(ROOT, 'test');

/** Eine Datei ist eine Browser-Suite, wenn sie Code in einer Seite ausfuehrt. */
const BROWSER = /page\.evaluate|evaluateHandle|addScriptTag|openComponentPage|launchBrowser|waitForFunction|\$eval/;
/** Der rohe Baum: wer test/serve-public.js einbindet, liefert die Quellnamen aus. */
const RAW = /serve-public\.js/;
/** Ein Wurzelpfad mit .js/.ts in Anfuehrungszeichen, eine Query darf folgen. */
const SPEC = /(['"`])(\/([a-z][\w-]*)\/[\w./-]+?\.(ts|js))(?:\?[^'"`\n]*)?\1/g;

/**
 * Was bewusst Quellnamen nennt, die keine Specifier sind, mit Grund.
 * @type {Record<string, string>}
 */
const EXEMPT = {
  'test/test-built-app-browser.js':
    'liest das Manifest des Produktions-Builds; dessen Schluessel sind die Quellnamen (/pages/tasks/index.ts), kein Pfad, den die Seite laedt',
};

/**
 * Die App-Pfade einer Datei, die es in ihrer Welt nicht gibt.
 * @param {string} source
 * @param {'raw' | 'built'} world
 * @param {(path: string) => boolean} exists  ob public/<path> existiert
 * @param {Set<string>} appDirs  die Ordner unter public/
 * @returns {Array<{ line: number, spec: string, reason: string }>}
 */
function mismatches(source, world, exists, appDirs) {
  /** @type {Array<{ line: number, spec: string, reason: string }>} */
  const found = [];
  source.split('\n').forEach((text, i) => {
    for (const [, , spec, top, ext] of text.matchAll(SPEC)) {
      if (!appDirs.has(top)) continue;
      const base = spec.slice(0, -'.ts'.length);
      const hasTs = exists(`${base}.ts`);
      const hasJs = exists(`${base}.js`);
      let reason = '';
      if (world === 'built' && ext === 'ts' && hasTs) reason = `das modules-Build liefert ${base}.js, nicht ${spec}`;
      // Das modules-Build liefert nie eine .ts-Datei, auch nicht eine, die es als Quelle gar nicht gibt.
      if (world === 'built' && ext === 'ts' && !hasTs) reason = `${spec} gibt es im modules-Build nicht (Quelle ${hasJs ? `${base}.js` : 'fehlt'})`;
      if (world === 'raw' && ext === 'js' && !hasJs && hasTs) reason = `der rohe Baum liefert ${base}.ts, nicht ${spec}`;
      if (world === 'raw' && ext === 'ts' && !hasTs) reason = `${spec} gibt es unter public/ nicht`;
      if (reason) found.push({ line: i + 1, spec, reason });
    }
  });
  return found;
}

/** @returns {string[]} die Suiten und Helfer unter test/, ohne Fixtures, als Repo-Pfade */
function testFiles() {
  return readdirSync(TEST, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile() && /\.m?js$/.test(e.name))
    .map((e) => relative(ROOT, join(e.parentPath, e.name)).split(sep).join('/'))
    .filter((f) => !f.startsWith('test/fixtures/'))
    .sort();
}

/** Ein statischer relativer Import oder Re-Export einer Datei unter test/. */
const STATIC_IMPORT = /\b(?:import|export)\s+(?:[^'"`;]*?\sfrom\s+)?['"](\.{1,2}\/[^'"]+\.m?js)['"]/g;
/** Ein dynamischer Import mit festem relativem Pfad (`await import('./mini-dom.js')`). */
const DYNAMIC_IMPORT = /\bimport\(\s*['"](\.{1,2}\/[^'"]+\.m?js)['"]\s*\)/g;
/** Ein Ordner-Lader: `new URL('./<ordner>/', import.meta.url)`, per readdirSync gelesen und per import() geladen. */
const DIR_LOADER = /new URL\(\s*['"]\.\/([\w-]+)\/['"]\s*,\s*import\.meta\.url\s*\)/g;

/**
 * Was eine Datei unter test/ laedt: ihre relativen Importe (statisch und `import('./x.js')` mit
 * festem Pfad; ein Treffer im Kommentar zieht hoechstens eine Datei zu viel in die Pruefung) und, wenn sie einen
 * Ordner per readdir und import() einliest, jede .js-Datei darin (test/page-golden/<page>.js).
 * @param {string} file  Repo-Pfad
 * @param {string} source
 * @param {Set<string>} known  alle Repo-Pfade unter test/
 * @returns {string[]}
 */
function loads(file, source, known) {
  const dir = file.slice(0, file.lastIndexOf('/') + 1);
  const norm = (/** @type {string} */ p) => relative(ROOT, join(ROOT, dir, p)).split(sep).join('/');
  const out = [...source.matchAll(STATIC_IMPORT), ...source.matchAll(DYNAMIC_IMPORT)].map((m) => norm(m[1]));
  if (/\breaddirSync\b/.test(source) && /\bimport\(/.test(source)) {
    for (const [, sub] of source.matchAll(DIR_LOADER)) {
      const prefix = norm(sub) + '/';
      for (const k of known) if (k.startsWith(prefix) && !k.slice(prefix.length).includes('/')) out.push(k);
    }
  }
  return out.filter((f) => known.has(f));
}

/**
 * Die Welt jeder Datei, die im Browser landet. Eine Browser-Suite traegt ihre Welt; jede Datei,
 * die sie (auch ueber Zwischenstufen) laedt, erbt sie: Spec-Felder wie `module: '/pages/x/index.js'`
 * in test/page-golden/*.js oder Pfadlisten in test/page-golden.js wertet die Seite der Suite aus,
 * obwohl diese Dateien selbst kein page.evaluate haben.
 *
 * Anlass (2026-12-21): `module: '/pages/login/index.ts'` in test/page-golden/login.js blieb hier
 * gruen und machte im schweren Lauf 84 Zustaende rot ("Failed to fetch dynamically imported module").
 * @param {Map<string, string>} sources  Repo-Pfad -> Quelltext
 * @returns {Map<string, Set<'raw' | 'built'>>}
 */
function browserWorlds(sources) {
  const known = new Set(sources.keys());
  /** @type {Map<string, Set<'raw' | 'built'>>} */
  const worlds = new Map();
  for (const [file, source] of sources) {
    if (file === 'test/test-browser-specifiers.js' || !BROWSER.test(source)) continue;
    /** @type {'raw' | 'built'} */
    const world = RAW.test(source) ? 'raw' : 'built';
    const queue = [file];
    while (queue.length) {
      const f = /** @type {string} */ (queue.pop());
      const seen = worlds.get(f) ?? new Set();
      if (seen.has(world)) continue;
      seen.add(world);
      worlds.set(f, seen);
      queue.push(...loads(f, /** @type {string} */ (sources.get(f)), known));
    }
  }
  return worlds;
}

const appDirs = new Set(readdirSync(PUBLIC, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name));
const inPublic = (/** @type {string} */ p) => existsSync(join(PUBLIC, p));

test('die Regel: modules-Build will .js, der rohe Baum den Quellnamen', () => {
  const files = new Set(['/shared/timezone.ts', '/utils/old.js']);
  const exists = (/** @type {string} */ p) => files.has(p);
  const dirs = new Set(['shared', 'utils']);
  const one = (/** @type {string} */ src, /** @type {'raw' | 'built'} */ world) => mismatches(src, world, exists, dirs).map((m) => m.spec);

  assert.deepEqual(one("await import('/shared/timezone.ts')", 'built'), ['/shared/timezone.ts'], 'built: .ts einer .ts-Quelle ist rot');
  assert.deepEqual(one("await import('/shared/timezone.js')", 'built'), [], 'built: der gebaute .js-Name ist gruen');
  assert.deepEqual(one("prepare('/api.js', '/shared/timezone.ts', [])", 'built'), ['/shared/timezone.ts'], 'built: auch ein Specifier als Argument, nicht nur in import()');
  assert.deepEqual(one("['/utils/old.ts']", 'built'), ['/utils/old.ts'], 'built: .ts einer .js-Quelle ist rot');
  assert.deepEqual(one("await import('/shared/timezone.js')", 'raw'), ['/shared/timezone.js'], 'raw: .js einer .ts-Quelle ist rot');
  assert.deepEqual(one("await import('/shared/timezone.ts')", 'raw'), [], 'raw: der Quellname ist gruen');
  assert.deepEqual(one("await import('/shared/missing.ts')", 'raw'), ['/shared/missing.ts'], 'raw: ein .ts ohne Datei ist rot');
  assert.deepEqual(one("await import('/utils/old.js?echt')", 'raw'), [], 'raw: eine echte .js-Quelle mit Query ist gruen');
  assert.deepEqual(one("import { x } from '../public/shared/timezone.ts';", 'built'), [], 'Node-seitige relative Importe zaehlen nicht');
  assert.deepEqual(one("fetch('/api/v1/tasks.ts')", 'built'), [], 'kein App-Ordner, kein Befund');
});

test('eine Datei erbt die Welt der Browser-Suite, die sie laedt', () => {
  const sources = new Map([
    ['test/test-a-browser.js', "import { h } from './a-harness.js';\nimport { PAGES } from './pages.js';\nawait page.evaluate(() => 1);"],
    ['test/test-b-browser.js', "import { serveTs } from './serve-public.js';\nexport { h } from './a-harness.js';\nconst { d } = await import('./dyn.js');\nlaunchBrowser();"],
    ['test/dyn.js', "export const d = '/shared/y.js';"],
    ['test/a-harness.js', "export const h = '/shared/x.js';"],
    ['test/serve-public.js', 'export const serveTs = 1;'],
    ['test/pages.js', "import { readdirSync } from 'node:fs';\nconst DIR = new URL('./specs/', import.meta.url);\nfor (const f of readdirSync(DIR)) await import(new URL(f, DIR).href);"],
    ['test/specs/one.js', "export const spec = { module: '/pages/one/index.js' };"],
    ['test/specs/deep/two.js', "export const spec = { module: '/pages/two/index.js' };"],
    ['test/test-node-only.js', "import { h } from './lonely.js';"],
    ['test/lonely.js', "export const h = '/shared/x.ts';"],
  ]);
  const worlds = browserWorlds(sources);
  const of = (/** @type {string} */ f) => [...(worlds.get(f) ?? [])].sort();
  assert.deepEqual(of('test/a-harness.js'), ['built', 'raw'], 'ein Helfer zweier Suiten traegt beide Welten (auch ueber export ... from)');
  assert.deepEqual(of('test/dyn.js'), ['raw'], 'ein dynamischer Import mit festem Pfad vererbt wie ein statischer');
  assert.deepEqual(of('test/specs/one.js'), ['built'], 'ein per readdir und import() geladener Ordner gehoert zur Welt der Suite');
  assert.deepEqual(of('test/specs/deep/two.js'), [], 'nur die direkte Ebene des Ordners, wie readdirSync ohne recursive');
  assert.deepEqual(of('test/lonely.js'), [], 'was nur eine Node-Suite laedt, ist keine Browser-Welt');
});

test('jede Browser-Suite nennt nur Pfade, die ihr Server ausliefert', () => {
  /** @type {string[]} */
  const problems = [];
  const sources = new Map(testFiles().map((f) => [f, readFileSync(join(ROOT, f), 'utf8')]));
  const worlds = browserWorlds(sources);
  const suites = [...worlds.keys()].filter((f) => BROWSER.test(/** @type {string} */ (sources.get(f)))).length;
  for (const [file, inWorlds] of worlds) {
    if (EXEMPT[file]) continue;
    for (const world of inWorlds) {
      for (const m of mismatches(/** @type {string} */ (sources.get(file)), world, inPublic, appDirs)) problems.push(`${file}:${m.line} [${world}] ${m.reason}`);
    }
  }
  assert.ok(suites >= 30, `nur ${suites} Browser-Suiten erkannt - stimmt das Muster BROWSER noch?`);
  const specs = [...worlds.keys()].filter((f) => f.startsWith('test/page-golden/')).length;
  assert.ok(specs >= 20, `nur ${specs} Dateien unter test/page-golden/ in der Browser-Welt - laedt test/page-golden-pages.js sie noch per readdir?`);
  assert.deepEqual(problems, [], `Specifier, die der Server der Suite nicht hat:\n${problems.join('\n')}`);
});

test('jede Ausnahme besteht noch und nennt wirklich Quellnamen', () => {
  for (const [file, why] of Object.entries(EXEMPT)) {
    assert.ok(existsSync(join(ROOT, file)), `${file} ist weg - die Ausnahme (${why}) streichen`);
    const source = readFileSync(join(ROOT, file), 'utf8');
    assert.ok(mismatches(source, 'built', inPublic, appDirs).length > 0, `${file} nennt keine Quellnamen mehr - die Ausnahme streichen`);
  }
});
