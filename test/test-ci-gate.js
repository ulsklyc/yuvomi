/**
 * Modul: Test-Infrastruktur - CI-Gate
 * Zweck: Der Branch-Schutz nennt Pflicht-Checks beim Namen. Ein umbenannter Job
 *        oder ein weiterer Teil des Golden Masters liesse dort einen Check
 *        stehen, den niemand mehr meldet, oder einen Job, auf den niemand
 *        wartet: bis zum 22.12.2026 behauptete ci.yml, die Fasting-Suite sei
 *        Pflicht, und sie war es nicht. Der Job `ci-gate` buendelt deshalb alle
 *        Jobs unter einem festen Namen.
 * Gehalten wird: jeder Job in ci.yml steht in `needs` des Gates oder mit Grund
 *        in NOT_IN_GATE, der Name bleibt, und das Skript des Gates laeuft hier
 *        wirklich - gruen nur, wenn jedes Ergebnis `success` ist.
 * Ausfuehren: node --test test/test-ci-gate.js
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8');

/** Jobs, die das Gate bewusst nicht abwartet, je mit Grund. */
const NOT_IN_GATE = new Map([
  ['ci-gate', 'das Gate selbst'],
  ['restore-drill', 'haengt an den Korpus-Assets der Releases, nicht nur am Diff'],
]);

const jobsSection = source.slice(source.indexOf('\njobs:\n') + '\njobs:\n'.length);
const jobs = [...jobsSection.matchAll(/^ {2}([\w-]+):[ \t]*(?:#.*)?$/gm)].map((m) => m[1]);
const gate = jobsSection.slice(jobsSection.search(/^ {2}ci-gate:/m));

test('jeder Job in ci.yml steht im Gate oder hat einen Grund, nicht darin zu stehen', () => {
  assert.ok(jobs.includes('test') && jobs.includes('ci-gate'), `Jobs nicht erkannt: ${jobs.join(', ')}`);
  const needs = gate.match(/^ {4}needs: \[([^\]]+)\]$/m)?.[1].split(',').map((s) => s.trim());
  assert.ok(needs, 'ci-gate traegt kein `needs: [...]` in einer Zeile');
  assert.deepEqual([...needs].sort(), jobs.filter((j) => !NOT_IN_GATE.has(j)).sort());
  for (const job of NOT_IN_GATE.keys()) assert.ok(jobs.includes(job), `${job} gibt es in ci.yml nicht mehr`);
});

test('das Gate behaelt seinen Namen und laeuft auch nach einem roten Job', () => {
  assert.match(gate, /^ {4}name: CI gate$/m, 'der Branch-Schutz kennt den Job unter diesem Namen');
  // Ohne always() wird der Job nach einem roten `needs` uebersprungen, und der
  // Branch-Schutz liest einen uebersprungenen Pflicht-Check als bestanden.
  assert.match(gate, /^ {4}if: \$\{\{ always\(\) \}\}$/m);
});

test('das Skript des Gates ist nur gruen, wenn jedes Ergebnis success ist', (t) => {
  try {
    execFileSync('jq', ['--version'], { stdio: 'ignore' });
  } catch {
    t.skip('jq ist nicht installiert');
    return;
  }
  const script = gate.match(/^ {8}run: \|\n((?: {10}.*\n?)+)/m)?.[1].replace(/^ {10}/gm, '');
  assert.ok(script, 'run-Block des Gates nicht gefunden');
  /** @param {Record<string, string>} results */
  const run = (results) => spawnSync('bash', ['-eo', 'pipefail', '-c', script], {
    encoding: 'utf8',
    env: { ...process.env, RESULTS: JSON.stringify(Object.fromEntries(Object.entries(results).map(([k, result]) => [k, { result, outputs: {} }]))) },
  });
  const green = run({ test: 'success', lint: 'success' });
  assert.equal(green.status, 0, green.stderr);
  assert.match(green.stdout, /^lint: success$/m);
  for (const result of ['failure', 'cancelled', 'skipped']) {
    assert.notEqual(run({ test: 'success', lint: result }).status, 0, `${result} ging als gruen durch`);
  }
  assert.notEqual(run({}).status, 0, 'ein leeres Ergebnis ging als gruen durch');
});
