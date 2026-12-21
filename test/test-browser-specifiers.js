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
 *        jeden App-Pfad, den es in dieser Welt nicht gibt, mit Datei und Zeile.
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
  assert.deepEqual(one("await import('/shared/timezone.js')", 'raw'), ['/shared/timezone.js'], 'raw: .js einer .ts-Quelle ist rot');
  assert.deepEqual(one("await import('/shared/timezone.ts')", 'raw'), [], 'raw: der Quellname ist gruen');
  assert.deepEqual(one("await import('/shared/missing.ts')", 'raw'), ['/shared/missing.ts'], 'raw: ein .ts ohne Datei ist rot');
  assert.deepEqual(one("await import('/utils/old.js?echt')", 'raw'), [], 'raw: eine echte .js-Quelle mit Query ist gruen');
  assert.deepEqual(one("import { x } from '../public/shared/timezone.ts';", 'built'), [], 'Node-seitige relative Importe zaehlen nicht');
  assert.deepEqual(one("fetch('/api/v1/tasks.ts')", 'built'), [], 'kein App-Ordner, kein Befund');
});

test('jede Browser-Suite nennt nur Pfade, die ihr Server ausliefert', () => {
  /** @type {string[]} */
  const problems = [];
  let suites = 0;
  for (const file of testFiles()) {
    if (file === 'test/test-browser-specifiers.js' || EXEMPT[file]) continue;
    const source = readFileSync(join(ROOT, file), 'utf8');
    if (!BROWSER.test(source)) continue;
    suites += 1;
    const world = RAW.test(source) ? 'raw' : 'built';
    for (const m of mismatches(source, world, inPublic, appDirs)) problems.push(`${file}:${m.line} [${world}] ${m.reason}`);
  }
  assert.ok(suites >= 30, `nur ${suites} Browser-Suiten erkannt - stimmt das Muster BROWSER noch?`);
  assert.deepEqual(problems, [], `Specifier, die der Server der Suite nicht hat:\n${problems.join('\n')}`);
});

test('jede Ausnahme besteht noch und nennt wirklich Quellnamen', () => {
  for (const [file, why] of Object.entries(EXEMPT)) {
    assert.ok(existsSync(join(ROOT, file)), `${file} ist weg - die Ausnahme (${why}) streichen`);
    const source = readFileSync(join(ROOT, file), 'utf8');
    assert.ok(mismatches(source, 'built', inPublic, appDirs).length > 0, `${file} nennt keine Quellnamen mehr - die Ausnahme streichen`);
  }
});
