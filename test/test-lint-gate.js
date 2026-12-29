/**
 * Module: test infrastructure - the lint gate's knip entries and its --rename (#2686)
 * Purpose: scripts/check-lint-baseline.ts stops when knip.json names an entry file that does not
 *          exist, in every spelling knip accepts: a list, a single string, below `workspaces`
 *          (relative to the workspace), with the `!` of production mode; a glob or a negated
 *          pattern is no file name. `--rename <old> <new>` moves the keys of a renamed file in
 *          the baseline and the reasons, count for count, and refuses everything that is no plain
 *          rename. Also TX-ASYNC-FN over an overloaded function (#3979). In a file of its own:
 *          test/test-lint-baseline.js stands at its line limit.
 * Run:     npm run test:lint-baseline
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { baselineOf, markedFixture, project, run } from './lint-harness.js';

const NONE = 'export function f(db) { return db; }\n';
const UTC = 'oxlint/no-restricted-syntax/UTC-DAY-KEY';
const MANUAL = 'oxlint/no-restricted-syntax/TX-MANUAL';

/** @param {string} dir @param {object} config */
function knipConfig(dir, config) {
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'fixture', private: true, type: 'module' }));
  writeFileSync(join(dir, 'server', 'index.js'), "import { f } from './x.js';\nexport const start = f;\n");
  writeFileSync(join(dir, 'knip.json'), JSON.stringify(config));
}

test('a knip entry that names no file stops the gate in every spelling (#2686)', () => {
  const dir = project(NONE);
  const files = ['server/**/*.js'];
  try {
    /** @type {[string, object, string][]} */
    const gone = [
      ['a single string', { entry: 'server/gone.js', project: files }, 'server/gone.js'],
      ['with the production mark', { entry: ['server/index.js', 'server/gone.js!'], project: files }, 'server/gone.js'],
      ['a workspace, a list', { workspaces: { '.': { entry: ['server/gone.js'], project: files } } }, 'server/gone.js'],
      ['a workspace, a string', { workspaces: { server: { entry: 'gone.js', project: ['*.js'] } } }, 'server/gone.js'],
    ];
    for (const [name, config, file] of gone) {
      knipConfig(dir, config);
      const r = run(dir, '--init');
      assert.equal(r.code, 2, `${name}: ${r.out}`);
      assert.ok(r.out.includes(`knip.json names entry files that do not exist: ${file}.`), `${name}: ${r.out}`);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a knip entry that is a glob or a negation is no missing file (#2686)', () => {
  const dir = project(NONE);
  try {
    knipConfig(dir, {
      entry: ['server/@(index|main).js', 'server/+(index).js', 'server/(index|main).js', '!server/gone.js', 'server/index.js!'],
      project: ['server/**/*.js'],
    });
    const r = run(dir, '--init');
    assert.equal(r.code, 0, r.out);
    knipConfig(dir, { workspaces: { '.': { entry: 'server/index.js', project: ['server/**/*.js'] }, 'packages/*': { entry: 'gone.js' } } });
    assert.doesNotMatch(run(dir).out, /do not exist/, 'a workspace named by a glob is no folder to look in');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('--rename moves the keys of a file, counts and reasons as they were, and the run judges the result (#2686)', () => {
  const dir = project("export const f = (d) => [d.toISOString().slice(0, 10), d.toISOString().slice(0, 10)];\nexport const g = (db) => db.exec('BEGIN');\n");
  const reasons = join(dir, 'lint-baseline-reasons.json');
  const why = 'a fixture that writes its own transaction by hand';
  try {
    writeFileSync(reasons, JSON.stringify({ [`server/x.js\t${MANUAL}`]: why }));
    assert.equal(run(dir, '--init').code, 0);
    mkdirSync(join(dir, 'server', 'sub'));
    renameSync(join(dir, 'server', 'x.js'), join(dir, 'server', 'sub', 'y.js'));
    assert.equal(run(dir).code, 1, 'without the option the new path is a new key');
    const r = run(dir, '--rename', './server/x.js', 'server/sub/y.js');
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /Moved 2 baseline keys and 1 reason from server\/x\.js to server\/sub\/y\.js/);
    assert.deepEqual(baselineOf(dir), { [`server/sub/y.js\t${MANUAL}`]: 1, [`server/sub/y.js\t${UTC}`]: 2 });
    assert.equal(readFileSync(reasons, 'utf8'), `${JSON.stringify({ [`server/sub/y.js\t${MANUAL}`]: why }, null, 1)}\n`);
    assert.equal(run(dir).code, 0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('--rename never raises a count: a finding added on the way is still red (#2686)', () => {
  const dir = project('export const f = (d) => d.toISOString().slice(0, 10);\n');
  try {
    assert.equal(run(dir, '--init').code, 0);
    rmSync(join(dir, 'server', 'x.js'));
    writeFileSync(join(dir, 'server', 'y.js'), 'export const f = (d) => [d.toISOString().slice(0, 10), d.toISOString().slice(0, 10)];\n');
    const r = run(dir, '--rename', 'server/x.js', 'server/y.js');
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /server\/y\.js\s+\S+UTC-DAY-KEY\s+1 -> 2/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('--rename refuses what is no plain rename and leaves the baseline alone (#2686)', () => {
  const dir = project('export const f = (d) => d.toISOString().slice(0, 10);\n');
  const x = join(dir, 'server', 'x.js');
  const y = join(dir, 'server', 'y.js');
  try {
    copyFileSync(x, y);
    assert.equal(run(dir, '--init').code, 0);
    const before = readFileSync(join(dir, 'lint-baseline.json'), 'utf8');
    /** @param {RegExp} message @param {...string} args */
    const refused = (message, ...args) => {
      const r = run(dir, ...args);
      assert.equal(r.code, 2, r.out);
      assert.match(r.out, message);
      assert.equal(readFileSync(join(dir, 'lint-baseline.json'), 'utf8'), before);
    };
    refused(/--rename needs two paths/, '--rename', 'server/x.js');
    refused(/--rename needs two paths/, '--rename', 'server/x.js', '--update');
    refused(/one file at a time/, '--rename', 'server/x.js', 'server/z.js', '--rename', 'server/a.js', 'server/b.js');
    refused(/one file at a time/, '--rename', 'server/x.js', 'server/z.js', '--init');
    refused(/server\/x\.js still exists/, '--rename', 'server/x.js', 'server/y.js');
    rmSync(x);
    refused(/server\/z\.js does not exist/, '--rename', 'server/x.js', 'server/z.js');
    refused(/server\/y\.js already has keys/, '--rename', 'server/x.js', 'server/y.js');
    refused(/no baseline key names server\/w\.js/, '--rename', 'server/w.js', 'server/y.js');
    assert.equal(existsSync(join(dir, 'lint-baseline-reasons.json')), false, 'no reasons file appears');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('--rename takes a change of upper and lower case, also where the disk does not tell them apart (#2686)', () => {
  const dir = project('export const f = (d) => d.toISOString().slice(0, 10);\n');
  try {
    assert.equal(run(dir, '--init').code, 0);
    renameSync(join(dir, 'server', 'x.js'), join(dir, 'server', 'X.js'));
    const r = run(dir, '--rename', 'server/x.js', 'server/X.js');
    assert.equal(r.code, 0, r.out);
    assert.deepEqual(baselineOf(dir), { [`server/X.js\t${UTC}`]: 1 });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('an async overload passed by name to withTx() is reported at the argument, a synchronous one is not (#3979)', () => {
  const { marked, found } = markedFixture('tx-overload', 'tx-overload', 'TX-ASYNC-FN');
  assert.equal(marked.length, 1);
  assert.deepEqual(found, marked);
});
