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
 *        wirklich - gruen nur, wenn jedes Ergebnis `success` ist. Der Job
 *        `renderer-browser` faehrt nach einer roten Suite die uebrigen weiter
 *        und ist am Ende rot.
 * Ausfuehren: node --test test/test-ci-gate.js
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { tempDir } from './tmp-dir.js';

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

test('renderer-browser faehrt jede Suite, auch nach einer roten, und ist dann rot', () => {
  const at = jobsSection.search(/^ {2}renderer-browser:/m);
  const job = jobsSection.slice(at, jobsSection.indexOf('\n  page-golden:', at));
  const script = job.match(/^ {8}run: \|\n((?: {10}.*\n?)+)/m)?.[1].replace(/^ {10}/gm, '');
  assert.ok(script, 'run-Block der Suiten nicht gefunden');
  const suites = [...script.matchAll(/\btest:[\w-]+/g)].map((m) => m[0]);
  assert.ok(suites.length >= 19, `nur ${suites.length} Suiten gelesen`);
  const dir = tempDir('yuvomi-ci-suites-');
  try {
    // Attrappe von npm: schreibt mit, was sie fahren soll, und ist fuer RED rot.
    writeFileSync(join(dir, 'npm'), '#!/bin/sh\necho "ran $*"\nfor last; do :; done\ncase " $RED " in *" $last "*) exit 1;; esac\n');
    chmodSync(join(dir, 'npm'), 0o755);
    /** @param {string[]} red */
    const run = (red) => {
      const r = spawnSync('bash', ['-e', '-c', script], { encoding: 'utf8', env: { ...process.env, PATH: `${dir}${delimiter}${process.env.PATH}`, RED: red.join(' ') } });
      return { status: r.status, out: r.stdout, ran: [...r.stdout.matchAll(/^ran run --ignore-scripts (\S+)$/gm)].map((m) => m[1]) };
    };
    const green = run([]);
    assert.deepEqual([green.status, green.ran], [0, suites]);
    const red = [suites[0], suites[suites.length - 1]];
    const some = run(red);
    assert.deepEqual(some.ran, suites, 'nach einer roten Suite liefen die uebrigen nicht');
    assert.equal(some.status, 1, 'der Job ist trotz roter Suiten gruen');
    assert.match(some.out, new RegExp(`^::error::.*${red.join(' ')}$`, 'm'), 'die roten Suiten stehen nicht gesammelt am Ende');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
