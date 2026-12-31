/**
 * Tests: Regeln ueber den ganzen Baum (JavaScript und TypeScript).
 *
 * Hier steht nur, was keine einzelne Datei zeigt: die Aussage entsteht erst aus
 * allen Dateien zusammen oder aus einer Datei und einer Tabelle anderswo. Was
 * eine Datei allein verraet, ist eine Lint-Regel (scripts/oxlint-rules/); was
 * sich fahren laesst, ein Verhaltenstest.
 *
 * Jede Regel nennt eine Mindestzahl gepruefter Stellen, damit ein Muster, das
 * nicht mehr greift, rot wird, und wurde mit einem Mutanten rot gesehen
 * (docs/test-suites.md, "Text-Leser-Inventar", `stays:tree-rule`).
 *
 * Ausfuehren: npm run test:tree-rules-js
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { appSources } from './app-sources.js';
import { useLivePublic } from './live-public-loader.js';
import { withStage } from './overview-harness/stage.js';
import { readFileSync } from './read-source.js';

useLivePublic();

// Seit #1607 fuehrt eine unbekannte Adresse auf ihren naechsten Vorfahren, mit
// Hinweis. Ein totes Ziel im eigenen Code faellt damit auf - vorher landete es
// still auf der Uebersicht (`/health/medications` war so eines, die Route heisst
// `/health/meds`).
test('jedes woertliche navigate()-Ziel in public/ ist eine Route', async () => {
  const routes = new Set(await withStage({}, async () => (await import('../public/shell/router/routes.ts')).allRoutes().map((r) => r.path)));
  const targets = appSources().flatMap((file) => [...readFileSync(new URL(`../public/${file}`, import.meta.url), 'utf8')
    .matchAll(/navigate\(\s*['"`](\/[^'"`?#$]*)/g)].map((m) => ({ file, path: m[1] })));
  assert.ok(targets.length > 30, `zu wenige Ziele gelesen (${targets.length}) - das Muster greift nicht mehr`);
  assert.deepEqual(targets.filter(({ path }) => !routes.has(path)), [], 'navigate() auf eine Adresse, die es nicht gibt');
});

// A push message carries its address to a device that may not even have the page open. An address
// without a route lands on the nearest ancestor, and the message is about something else.
test('every address a push message names is a route', async () => {
  const routes = new Set(await withStage({}, async () => (await import('../public/shell/router/routes.ts')).allRoutes().map((r) => r.path)));
  const root = fileURLToPath(new URL('../server/services/', import.meta.url));
  const targets = appSources({ root }).flatMap((file) => [...readFileSync(join(root, file), 'utf8')
    .matchAll(/\burl:\s*['"`](\/[^'"`?#$]*)/g)].map((m) => ({ file, path: m[1] })));
  assert.ok(targets.length >= 21, `only ${targets.length} addresses read - the pattern no longer finds them`);
  assert.deepEqual(targets.filter(({ path }) => !routes.has(path)), [], 'an address no route answers');
});
