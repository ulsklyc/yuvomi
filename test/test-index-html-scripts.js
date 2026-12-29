/**
 * Modul: Test-Infrastruktur - jeder Skriptpfad aus index.html zeigt auf eine Datei
 * Zweck: public/index.html nennt seine Modul-Skripte beim QUELLNAMEN, auch eine `.ts`-Quelle
 *        (/sw-register.ts). Drei Welten lesen die Seite, und in jeder muss jeder Pfad aufgehen:
 *          - roher Baum: Quelldatei unter public/, eine `.ts` liefert serveTs() als JavaScript;
 *          - modules-Build (YUVOMI_BUILD_LAYOUT=modules, die Browser-Suiten): jedes Modul liegt
 *            unter `.js`. Kopiert der Build index.html unveraendert, ist `/sw-register.ts` dort ein
 *            404, und die App startet ohne das Skript, ohne dass eine Suite es merkt;
 *          - Produktions-Build: Vite setzt den Pfad des gehashten Eintrags ein.
 *        Beide Builds laufen hier in ein eigenes Temp-Verzeichnis: das Ergebnis haengt nicht daran,
 *        welcher Build zuletzt in dist/ lag, und dist/ bleibt, wie es ist.
 *        Dazu: ein Build mit NODE_ENV=development oder test bricht ab, statt die App still ohne
 *        Service Worker zu bauen (public/sw-register.ts registriert ihn dort nicht).
 *
 * Ausfuehren: npm run test:index-html-scripts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { packageFiles } from '../scripts/build/vite-plugins.ts';
import { serveTs } from './serve-public.js';
import { withoutHtmlComments } from './source-text.js';
import { tempDir } from './tmp-dir.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const PUBLIC = join(ROOT, 'public');
const VITE = join(ROOT, 'node_modules/vite/bin/vite.js');

/**
 * Jedes `<script src>` einer Seite, ohne auskommentierte: withoutHtmlComments() liest die Kommentare
 * wie der Browser, auch einen offenen (er reicht bis zum Ende der Seite).
 * @param {string} html
 * @returns {{ src: string, module: boolean }[]}
 */
function scripts(html) {
  return [...withoutHtmlComments(html).matchAll(/<script\b([^>]*)>/gi)]
    .map((m) => ({ src: /\bsrc="([^"]+)"/i.exec(m[1])?.[1] ?? '', module: /\btype="module"/i.test(m[1]) }))
    .filter((s) => s.src);
}

/**
 * Baut in ein Temp-Verzeichnis und liest die Seite, die dabei herauskommt.
 * @param {Record<string, string>} env
 */
function build(env) {
  const out = tempDir('yuvomi-index-html-');
  const base = { ...process.env };
  delete base.YUVOMI_BUILD_LAYOUT;
  const run = spawnSync(process.execPath, [VITE, 'build', '--outDir', out, '--emptyOutDir', '--logLevel', 'error'], {
    cwd: ROOT, encoding: 'utf8', env: { ...base, ...env },
  });
  assert.equal(run.status, 0, run.stderr || run.stdout);
  return { out, scripts: scripts(readFileSync(join(out, 'index.html'), 'utf8')) };
}

/**
 * Die Skriptpfade, unter denen im Verzeichnis keine (oder eine leere) Datei liegt.
 * @param {string} dir
 * @param {{ src: string }[]} list
 */
const missing = (dir, list) => list.map((s) => s.src.split('?')[0])
  .filter((src) => !existsSync(join(dir, src)) || statSync(join(dir, src)).size === 0);

const source = scripts(readFileSync(join(PUBLIC, 'index.html'), 'utf8'));
const sourceModules = source.filter((s) => s.module);

test('Leser: ein auskommentiertes Skript zaehlt nicht, auch hinter einem offenen Kommentar (erfundene Faelle)', () => {
  assert.deepEqual(scripts([
    '<script src="/classic.js"></script>',
    '<!-- <script src="/commented.js"></script> -->',
    '<script type="module" src="/module.ts"></script>',
    '<!-- nie geschlossen',
    '<script type="module" src="/after-open-comment.js"></script>',
  ].join('\n')), [{ src: '/classic.js', module: false }, { src: '/module.ts', module: true }]);
});

test('Reichweite: index.html nennt klassische und Modul-Skripte, darunter eine .ts-Quelle', () => {
  assert.ok(sourceModules.length >= 5, `nur ${sourceModules.length} Modul-Skripte gelesen`);
  assert.ok(source.length > sourceModules.length, 'kein klassisches Skript gelesen');
  assert.ok(sourceModules.some((s) => s.src.endsWith('.ts')),
    'ohne .ts-Quelle prueft diese Suite nicht, wofuer sie da ist');
});

test('roher Baum: jeder Pfad ist eine Quelldatei oder kommt aus einem npm-Paket, eine .ts kommt als JavaScript', () => {
  // Ein Skript aus einem npm-Paket (lucide) liegt nicht unter public/: der Dev-Server und der Build holen es dort.
  const packages = packageFiles(ROOT);
  assert.deepEqual(missing(PUBLIC, source.filter((s) => !packages.has(s.src.slice(1)))), []);
  const serve = serveTs(PUBLIC);
  for (const { src } of source.filter((s) => s.src.endsWith('.ts'))) {
    let type = '';
    let body = '';
    serve({ method: 'GET', path: src },
      { type(t) { type = t; return { send(b) { body = b; } }; } },
      () => assert.fail(`${src}: serveTs() kennt die Datei nicht`));
    assert.equal(type, 'text/javascript');
    assert.ok(body.length > 0, `${src}: leer`);
  }
});

test('modules-Build: jeder Pfad geht auf, und jedes Modul-Skript behaelt seinen Platz', () => {
  const built = build({ YUVOMI_BUILD_LAYOUT: 'modules' });
  assert.deepEqual(missing(built.out, built.scripts), [], 'diese Skripte gibt es im modules-Build nicht (404 beim Start)');
  assert.deepEqual(built.scripts, source.map((s) => (s.module ? { ...s, src: s.src.replace(/\.ts$/, '.js') } : s)),
    'dieselben Skripte in derselben Reihenfolge, eine .ts-Quelle unter .js');
});

test('Produktions-Build: jeder Pfad geht auf, die Modul-Skripte sind ein Eintrag', () => {
  const built = build({});
  assert.deepEqual(missing(built.out, built.scripts), []);
  assert.equal(built.scripts.filter((s) => s.module).length, 1, 'ein gebuendelter Eintrag');
  // Each under its versioned address (scripts/build/file-versions.ts), otherwise unchanged.
  const classic = built.scripts.filter((s) => !s.module);
  assert.deepEqual(classic.map((s) => s.src).filter((src) => !/\?v=[\w-]{12}$/.test(src)), []);
  assert.deepEqual(classic.map((s) => ({ ...s, src: s.src.split('?')[0] })), source.filter((s) => !s.module), 'die klassischen Skripte unveraendert');
});

test('ein Build mit NODE_ENV=development oder test bricht ab und nennt den Grund', () => {
  for (const layout of ['', 'modules']) {
    for (const value of ['development', 'test']) {
      const out = tempDir('yuvomi-node-env-');
      const run = spawnSync(process.execPath, [VITE, 'build', '--outDir', out, '--emptyOutDir', '--logLevel', 'error'], {
        cwd: ROOT, encoding: 'utf8', env: { ...process.env, YUVOMI_BUILD_LAYOUT: layout, NODE_ENV: value },
      });
      assert.notEqual(run.status, 0, `NODE_ENV=${value} (Layout "${layout}") baut durch`);
      assert.match(run.stderr, new RegExp(`NODE_ENV is "${value}".*service worker`));
      assert.equal(existsSync(join(out, 'index.html')), false, 'der abgebrochene Build hat geschrieben');
    }
  }
});
