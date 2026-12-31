/**
 * Modul: Vendor-Politik des Builds (Phase 1a, Abschnitt D9, Ticket 25, E12)
 * Zweck: Fremdcode im Browser kommt als npm-Abhaengigkeit mit EXAKTER Version
 *        (kein `^`, kein `~`; `.npmrc` save-exact=true), Lockfile und `npm ci`
 *        - und jedes Paket, das im Bundle landet, steht in
 *        dist/THIRD-PARTY-NOTICES.txt. Welche Pakete im Bundle landen, sagt
 *        der Modulgraph des Builds (dist/.vite/modules.json), nicht
 *        `dependencies`. Pakete, deren Dateien der Build nur kopiert, stehen in
 *        PACKAGE_COPIES (scripts/build/static-files.ts) und hier in
 *        COPIED_PACKAGES, mit derselben Pin-Regel und ebenfalls in den Notizen.
 * Ausfuehren: npm run build && node --test test/test-vendor-policy.js
 * Abhaengigkeiten: dist/ (npm run build)
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { bundledPackages, buildNotices, copiedPackages } from '../scripts/build-third-party-notices.mjs';
import { packageFileContent, packageFiles } from '../scripts/build/vite-plugins.ts';
import { DIST, distModules, readDist } from './dist-build.js';

const REPO = fileURLToPath(new URL('../', import.meta.url));
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

/**
 * Pakete, die App-Code importiert und die der Build buendelt. Startet leer:
 * vite, esbuild und typescript sind Werkzeuge, kein Code im Browser.
 * Wer hier eines eintraegt, hat vorher ein Issue (CONTRIBUTING, Vendor-Politik).
 */
/**
 * @oddbird/popover-polyfill: die Popover-API fuer Chrome 105-113, Firefox
 * 115-124 und Safari 15.4-16 (Phase 1a E, Entscheidung Ulas 09.11.2026), nur
 * per dynamischem Import hinter der Probe (utils/popover-support.ts,
 * test:old-browser-fallbacks).
 * lit-html: der Renderer der Phase-3-Probe (#3037, Schnellzugriff-Verwaltung,
 * components/quick-links-manager.ts). Seine einzige Abhaengigkeit
 * @types/trusted-types ist nur ein Typpaket, landet in keinem Chunk und steht
 * deshalb nicht hier.
 * libphonenumber-js: Telefonnummern im Kontaktmodul (#3604), nur in
 * utils/phone-lib.ts und erst bei Bedarf geladen. Dasselbe Paket nutzt der Server,
 * deshalb `dependencies` und EIN Pin fuer beide.
 * sortablejs: Ziehen in Listen (#3605), nur in utils/sortable.ts und erst bei Bedarf.
 * @type {string[]}
 */
const IMPORTED_PACKAGES = ['@oddbird/popover-polyfill', 'libphonenumber-js', 'lit-html', 'sortablejs'];

/**
 * Pakete, deren Dateien der Build unveraendert nach dist/ kopiert, statt sie zu
 * buendeln (PACKAGE_COPIES in scripts/build/static-files.ts): nur, was unter
 * einer eigenen Adresse liegen muss. Dieselbe Regel wie oben: Issue vorher,
 * exakter Pin, Eintrag hier. Nur `devDependencies` - der Server braucht sie nie.
 * pdfjs-dist: Dokumentansicht und Vorschaubilder (#3606); Worker und Schriften
 * laedt pdf.js selbst per Adresse.
 * lucide: das Icon-Buendel als klassisches Skript im Kopf (#3607); lucide-scope.js
 * umschliesst das Global `lucide`, bevor ein Modul laeuft.
 * @type {string[]}
 */
const COPIED_PACKAGES = ['lucide', 'pdfjs-dist'];

/**
 * Laufzeit-Helfer, die die Werkzeugkette selbst in die Chunks legt (Preload,
 * Modul-Laufzeit, Absenkung fuer die Browser-Untergrenze). Gepinnt ueber vite
 * (exakt) und dessen Lockfile-Eintraege.
 */
const TOOLCHAIN_HELPERS = ['@oxc-project/runtime', 'rolldown', 'vite'];

/**
 * Server- und Pruefpakete, die nie im Bundle landen, aber trotzdem exakt
 * gepinnt sein muessen (Phase 2 E, #2810): Ajv mit Formaten fuer die
 * Schema-Pruefung, der OpenAPI-3.1-Validator fuer test:openapi-ajv,
 * oidc-provider als Anmeldeserver fuer KI-Verbindungen (#4175).
 * Getrennt von IMPORTED_PACKAGES, das allein den Frontend-Bundle beschreibt.
 */
const PINNED_SERVER_PACKAGES = ['@seriousme/openapi-schema-validator', 'ajv', 'ajv-formats', 'oidc-provider'];

/**
 * Verstoesse gegen die Pin-Regel: ein gebuendeltes Paket, das package.json
 * nicht exakt pinnt.
 * @param {{ dependencies?: Record<string, string>, devDependencies?: Record<string, string> }} manifest
 * @param {string[]} names
 */
function pinViolations(manifest, names) {
  const all = { ...(manifest.dependencies ?? {}), ...(manifest.devDependencies ?? {}) };
  return names.filter((name) => name in all && !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(all[name]))
    .map((name) => `${name}@${all[name]}`);
}

test('der Pruefer erkennt ein Caret und ein unbekanntes gebuendeltes Paket (Fixture)', () => {
  const fixture = { dependencies: { 'lit-html': '^3.3.0' }, devDependencies: { vite: '8.3.7' } };
  assert.deepEqual(pinViolations(fixture, ['lit-html', 'vite']), ['lit-html@^3.3.0']);
  assert.deepEqual(pinViolations({ dependencies: { a: '~1.2.3' } }, ['a']), ['a@~1.2.3']);
  const found = bundledPackages(['public/router.js', 'node_modules/lit-html/lit-html.js', 'node_modules/@scope/x/index.js']).map((p) => p.name);
  assert.deepEqual(found, ['@scope/x', 'lit-html']);
});

test('.npmrc pinnt neue Abhaengigkeiten exakt', () => {
  const npmrc = readFileSync(new URL('../.npmrc', import.meta.url), 'utf8');
  assert.match(npmrc, /^save-exact=true$/m);
});

test('die Server- und Pruefpakete stehen in package.json und sind exakt gepinnt', () => {
  const all = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) };
  assert.deepEqual(PINNED_SERVER_PACKAGES.filter((name) => !(name in all)), [],
    'diese gepinnten Server-/Pruefpakete fehlen in package.json');
  assert.deepEqual(pinViolations(pkg, PINNED_SERVER_PACKAGES), [],
    'ein Server-/Pruefpaket steht mit ^ oder ~ in package.json');
});

test('was der Build buendelt, ist bekannt und exakt gepinnt', () => {
  const bundled = bundledPackages(distModules('rendered'));
  const imported = bundled.filter((p) => !p.injected && p.name !== '@oxc-project/runtime').map((p) => p.name);
  assert.deepEqual(imported, IMPORTED_PACKAGES,
    'Diese npm-Pakete landen im Bundle, stehen aber nicht in IMPORTED_PACKAGES (oder umgekehrt) - '
    + 'neue Frontend-Abhaengigkeit nur mit Issue, exaktem Pin und Eintrag hier');
  const helpers = bundled.filter((p) => p.injected || p.name === '@oxc-project/runtime').map((p) => p.name);
  assert.deepEqual(helpers, TOOLCHAIN_HELPERS, 'die Werkzeugkette legt andere Helfer in die Chunks als bekannt');
  assert.deepEqual(pinViolations(pkg, [...IMPORTED_PACKAGES, ...TOOLCHAIN_HELPERS]), [],
    'ein gebuendeltes Paket steht mit ^ oder ~ in package.json');
  assert.deepEqual(pinViolations(pkg, ['vite', 'esbuild', 'typescript']), [], 'die Build-Werkzeuge sind exakt gepinnt');
});

test('was der Build aus Paketen kopiert, ist bekannt, exakt gepinnt und liegt Byte fuer Byte in dist/', () => {
  assert.deepEqual(copiedPackages(), COPIED_PACKAGES,
    'PACKAGE_COPIES (scripts/build/static-files.ts) kopiert andere Pakete als COPIED_PACKAGES nennt - '
    + 'neues Paket nur mit Issue, exaktem Pin und Eintrag hier');
  assert.deepEqual(COPIED_PACKAGES.filter((name) => !(name in pkg.devDependencies)), [], 'ein nur kopiertes Paket gehoert nach devDependencies');
  assert.deepEqual(pinViolations(pkg, COPIED_PACKAGES), [], 'ein kopiertes Paket steht mit ^ oder ~ in package.json');
  const files = packageFiles(REPO);
  assert.ok(files.size >= 21, `nur ${files.size} kopierte Paketdateien`);
  const changed = [...files].filter(([rel, source]) => !readFileSync(DIST + rel).equals(packageFileContent(rel, source))).map(([rel]) => rel);
  assert.deepEqual(changed, [], 'diese Dateien in dist/ sind nicht die des Pakets');
  // Der einzige Eingriff: die Zeile mit der Sourcemap, die nicht mitkommt (im Browser ein 404).
  const cut = [...files].flatMap(([rel, source]) => {
    const all = readFileSync(source, 'utf8');
    const kept = packageFileContent(rel, source).toString('utf8');
    return kept === all ? [] : [[rel, all.slice(kept.length).trim()]];
  }).filter(([rel]) => !/\.(?:pfb|ttf)$/.test(rel));
  assert.deepEqual(cut, [['lucide.min.js', '//# sourceMappingURL=lucide.min.js.map']]);
});

test('THIRD-PARTY-NOTICES.txt nennt jedes gebuendelte und kopierte Paket und jede Handkopie', () => {
  const notices = readDist('THIRD-PARTY-NOTICES.txt');
  const missing = bundledPackages(distModules('rendered'))
    .filter((p) => !notices.includes(`${p.name} ${p.version} - `))
    .map((p) => `${p.name} ${p.version}`);
  assert.deepEqual(missing, [], 'diese gebuendelten Pakete fehlen in den Notizen');
  const versionOf = (/** @type {string} */ name) => JSON.parse(readFileSync(`${REPO}node_modules/${name}/package.json`, 'utf8')).version;
  assert.deepEqual(COPIED_PACKAGES.filter((name) => !notices.includes(`\n${name} ${versionOf(name)} - `)), [], 'ein kopiertes Paket fehlt in den Notizen');
  // Die Schriften von pdf.js tragen eigene Lizenzen, sie muessen mit in die Notizen.
  const licences = [...packageFiles(REPO).keys()].filter((rel) => /\/LICENSE_/.test(rel));
  assert.equal(licences.length, 2, 'die Lizenzen der Standardschriften werden nicht mehr mitkopiert');
  assert.deepEqual(licences.filter((rel) => !notices.includes(`\n--- ${rel}\n`)), [], 'eine Schriftlizenz fehlt in den Notizen');
  const vendor = readdirSync(new URL('../public/vendor/', import.meta.url)).filter((d) => !d.startsWith('.'));
  assert.ok(vendor.length >= 1, `nur ${vendor.length} Handkopien gelesen`);
  assert.deepEqual(vendor.filter((d) => !notices.includes(`\nvendor/${d}\n`)), [], 'eine Handkopie fehlt in den Notizen');
  // Der Build schreibt genau das, was das Skript aus dem Modulgraphen bildet.
  assert.equal(notices, buildNotices({ rendered: distModules('rendered') }), 'dist/THIRD-PARTY-NOTICES.txt ist nicht die Fassung des Skripts');
});
