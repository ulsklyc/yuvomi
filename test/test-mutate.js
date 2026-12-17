/**
 * Module: mutation runner (scripts/mutate.mjs)
 * Purpose: The runner is what tells a session "this test sees the change".
 *          A blind runner says SURVIVED or KILLED for the wrong reason, so
 *          this suite runs the real script against a throwaway git repository
 *          whose only test reads a BUILT copy of the source (dist/): a
 *          mutant is KILLED there only if the runner rebuilt after applying
 *          it. Seen here: KILLED, SURVIVED, ERROR (failed build, search not
 *          found once), the probe abort, the red-baseline abort, the dirty
 *          start, the restore after a run and after SIGINT, and the builds it
 *          derives for the repository's own scripts.
 * Run: npm run test:mutate
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildsFor } from '../scripts/mutate.mjs';
import { isRunning } from '../scripts/process-state.mjs';
import { tempDir } from './tmp-dir.js';
import { waitForPid } from './helpers/pid-file.js';

const SCRIPT = fileURLToPath(new URL('../scripts/mutate.mjs', import.meta.url));
const REPO = fileURLToPath(new URL('..', import.meta.url));

// Git must see only the fixture: a hook or a parent process can export these.
const env = { ...process.env };
for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY']) delete env[key];

const repo = tempDir('yuvomi-mutate-repo-');
const out = tempDir('yuvomi-mutate-out-');
const marker = join(out, 'slow-started');

const SOURCE = "export const value = 1;\nexport const other = 'a';\n";

/** @param {string[]} args */
function git(args) {
  return execFileSync('git', [
    '-c', 'user.name=Mutate Test', '-c', 'user.email=mutate@example.invalid',
    '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args,
  ], { cwd: repo, env, encoding: 'utf8' }).trim();
}

const files = {
  '.gitignore': 'dist/\n',
  'package.json': `${JSON.stringify({
    name: 'mutate-fixture', private: true, type: 'module',
    scripts: {
      build: 'node build.js',
      'pretest:dist': 'npm run build',
      'test:dist': 'node check-dist.js',
      'test:blind': 'node -e ""',
      'test:red': 'node -e "process.exit(1)"',
      'test:slow': 'node slow.js',
      'test:chain': 'npm run test:blind && npm run test:dist',
      'test:deep': 'node --test test/test-deep.js',
      'test:spawn': 'node --test test/test-spawn.js',
      'test:text': 'node --test test/test-text.js',
      'test:litter': 'node -e "require(\'node:fs\').writeFileSync(\'litter.txt\', \'x\')"',
    },
  }, null, 2)}\n`,
  'src/value.js': SOURCE,
  // For the derivation only (never run): a reader of the build two helpers deep, in a
  // subfolder of test/; a start of the server as a child process; a text reader of it.
  'test/dist-build.js': 'export const DIST = 1;\n',
  'test/helpers/deep.js': "export { DIST } from '../dist-build.js';\n",
  'test/test-deep.js': "import { DIST } from './helpers/deep.js';\n",
  'test/test-spawn.js': "const SERVER = join(ROOT, 'server', 'index.js');\n",
  'test/test-text.js': "const INDEX = readFileSync(resolve(ROOT, 'server/index.js'), 'utf8');\n",
  // The "build": a copy into dist/, and a refusal the runner must call ERROR.
  'build.js': [
    "import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';",
    "const src = readFileSync('src/value.js', 'utf8');",
    // Counts its runs when asked to and refuses from the n-th on (the rebuild at the end).
    'const count = process.env.MUTATE_BUILD_COUNT;',
    "if (count) { const n = (existsSync(count) ? Number(readFileSync(count, 'utf8')) : 0) + 1; writeFileSync(count, String(n));",
    "  if (n >= Number(process.env.MUTATE_FAIL_BUILD_AT)) { console.error('build refused at run', n); process.exit(1); } }",
    "if (src.includes('BREAK_BUILD')) { console.error('build refused'); process.exit(1); }",
    "mkdirSync('dist', { recursive: true });",
    "writeFileSync('dist/value.js', src);",
    '',
  ].join('\n'),
  // Reads the build, never the source: blind without a build per mutant.
  'check-dist.js': [
    "const { value } = await import(new URL('./dist/value.js', import.meta.url).href + '?' + Date.now());",
    "if (value !== 1) { console.error('dist value is', value); process.exit(1); }",
    '',
  ].join('\n'),
  // Hangs only once the source is mutated, after leaving a marker.
  'slow.js': [
    "import { readFileSync, writeFileSync } from 'node:fs';",
    "if (readFileSync('src/value.js', 'utf8').includes('value = 1;')) process.exit(0);",
    'writeFileSync(process.env.MUTATE_MARK, String(process.pid));',
    'setInterval(() => {}, 1000);',
    '',
  ].join('\n'),
};

git(['init', '-q', '-b', 'main']);
for (const [file, text] of Object.entries(files)) {
  mkdirSync(join(repo, file, '..'), { recursive: true });
  writeFileSync(join(repo, file), text);
}
git(['add', '-A']);
git(['commit', '-q', '-m', 'fixture']);

const PROBE = { name: 'value 1 -> 2', file: 'src/value.js', search: 'value = 1;', replace: 'value = 2;' };

/**
 * @param {string} name
 * @param {unknown} list
 */
function writeList(name, list) {
  const path = join(out, `${name}.json`);
  writeFileSync(path, JSON.stringify(list));
  return path;
}

/**
 * @param {string[]} args
 * @param {Record<string, string>} [extraEnv]
 */
function runMutate(args, extraEnv = {}) {
  return spawnSync(process.execPath, [SCRIPT, '--cwd', repo, ...args], { env: { ...env, ...extraEnv }, encoding: 'utf8', timeout: 120_000 });
}

const readSource = () => readFileSync(join(repo, 'src/value.js'), 'utf8');

test('derives the builds from hooks, script text and the suites\' imports', () => {
  const fixture = JSON.parse(files['package.json']).scripts;
  assert.deepEqual(buildsFor('test:dist', fixture, repo), ['build'], 'a hook that builds');
  assert.deepEqual(buildsFor('test:blind', fixture, repo), [], 'nothing to build');
  assert.deepEqual(buildsFor('test:chain', fixture, repo), ['build'], 'a nested npm run is followed to its hook');
  assert.deepEqual(buildsFor('test:deep', fixture, repo), ['build'], 'a helper in a subfolder of test/ is followed');
  assert.deepEqual(buildsFor('test:spawn', fixture, repo), ['build'], 'the server started as a process reads the build');
  assert.deepEqual(buildsFor('test:text', fixture, repo), [], 'a text reader of server/index.js starts nothing');
  const real = JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8')).scripts;
  assert.deepEqual(buildsFor('test:page-golden', real, REPO), ['build:browser-tests'], 'the golden master reads the test layout');
  assert.deepEqual(buildsFor('test:frontend-audit', real, REPO), ['build'], 'imports test/dist-build.js, no hook');
  assert.deepEqual(buildsFor('test:built-app-browser', real, REPO), ['build'], 'the hook wins over the harness import');
  assert.deepEqual(buildsFor('test:with-env', real, REPO), [], 'a script test');
  assert.deepEqual(buildsFor('test:overview-golden', real, REPO), ['build'], 'the golden server imports server/index.js (test/server-ready.js)');
  assert.deepEqual(buildsFor('test:graceful-shutdown', real, REPO), ['build'], 'starts server/index.js as a child process');
});

test('KILLED, SURVIVED and ERROR, every file restored and the tree clean', () => {
  const list = writeList('full', {
    probe: PROBE,
    mutants: [
      { name: 'seen through the build', file: 'src/value.js', search: 'value = 1;', replace: 'value = 3;' },
      { name: 'not seen', file: 'src/value.js', search: "other = 'a'", replace: "other = 'b'" },
      { name: 'a|b \\ c\nd', file: 'src/value.js', search: "other = 'a'", replace: "other = 'c'" },
      { name: 'build breaks', file: 'src/value.js', search: "other = 'a'", replace: "other = 'BREAK_BUILD'" },
      { name: 'search twice', file: 'src/value.js', search: 'export const', replace: 'const' },
    ],
  });
  const report = join(out, 'full-report.json');
  const r = runMutate(['--mutants', list, '--report', report, '--run', 'test:dist']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  /** @type {{ results: Array<{ role: string, name: string, status: string, reason?: string }>, counts: object, aborted: string | null }} */
  const { results, counts, aborted } = JSON.parse(readFileSync(report, 'utf8'));
  assert.equal(aborted, null);
  assert.deepEqual(results.map((x) => [x.role, x.name, x.status]), [
    ['baseline', 'unmutated', 'GREEN'],
    ['probe', 'value 1 -> 2', 'KILLED'],
    ['mutant', 'seen through the build', 'KILLED'],
    ['mutant', 'not seen', 'SURVIVED'],
    ['mutant', 'a|b \\ c\nd', 'SURVIVED'],
    ['mutant', 'build breaks', 'ERROR'],
    ['mutant', 'search twice', 'ERROR'],
  ]);
  assert.match(String(results[5].reason), /build build failed/);
  assert.match(String(results[6].reason), /occurs 2 times/);
  assert.deepEqual(counts, { KILLED: 1, SURVIVED: 2, ERROR: 2 });
  assert.match(readFileSync(join(out, 'full-report.md'), 'utf8'), /\| mutant \| not seen \| SURVIVED \|/);
  assert.ok(readFileSync(join(out, 'full-report.md'), 'utf8').includes('| mutant | a\\|b \\\\ c d | SURVIVED |'), 'pipe, backslash and line break escaped in a cell');
  assert.equal(readSource(), SOURCE, 'the source is back byte for byte');
  assert.equal(readFileSync(join(repo, 'dist/value.js'), 'utf8'), SOURCE, 'dist/ rebuilt from the unmutated source');
  assert.equal(git(['status', '--porcelain']), '');
});

test('a probe that survives aborts before the list: the commands are blind', () => {
  const list = writeList('blind', { probe: PROBE, mutants: [{ file: 'src/value.js', search: "other = 'a'", replace: "other = 'b'" }] });
  const report = join(out, 'blind-report.json');
  const r = runMutate(['--mutants', list, '--report', report, '--run', 'test:blind']);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  /** @type {{ results: Array<{ role: string }>, aborted: string }} */
  const { results, aborted } = JSON.parse(readFileSync(report, 'utf8'));
  assert.match(aborted, /probe is SURVIVED, not KILLED/);
  assert.deepEqual(results.map((x) => x.role), ['baseline', 'probe'], 'no mutant ran');
  assert.equal(readSource(), SOURCE);
  assert.equal(git(['status', '--porcelain']), '');
});

test('a red baseline aborts: every mutant would look KILLED', () => {
  const list = writeList('red', { probe: PROBE, mutants: [] });
  const report = join(out, 'red-report.json');
  const r = runMutate(['--mutants', list, '--report', report, '--run', 'test:red']);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(JSON.parse(readFileSync(report, 'utf8')).aborted, /baseline is not green: red at test:red/);
});

test('a command that leaves a file behind fails the end check', () => {
  const report = join(out, 'litter-report.json');
  try {
    const r = runMutate(['--mutants', writeList('litter', { probe: PROBE, mutants: [] }), '--report', report, '--run', 'test:litter']);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(JSON.parse(readFileSync(report, 'utf8')).aborted, /tree not clean after the run:\n\?\? litter\.txt/);
  } finally {
    rmSync(join(repo, 'litter.txt'), { force: true });
  }
});

test('a failed rebuild of the unmutated tree at the end aborts the run', () => {
  // Builds: baseline (runner, hook), probe (runner, hook), then the rebuild at the end: the fifth.
  const count = join(out, 'build-count');
  rmSync(count, { force: true });
  const report = join(out, 'rebuild-report.json');
  const r = runMutate(['--mutants', writeList('rebuild', { probe: PROBE, mutants: [] }), '--report', report, '--run', 'test:dist'],
    { MUTATE_BUILD_COUNT: count, MUTATE_FAIL_BUILD_AT: '5' });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.equal(readFileSync(count, 'utf8'), '5', 'the fifth build is the rebuild at the end');
  const { results, aborted } = JSON.parse(readFileSync(report, 'utf8'));
  assert.deepEqual(results.map((/** @type {{ status: string }} */ x) => x.status), ['GREEN', 'KILLED']);
  assert.match(aborted, /the unmutated rebuild \(npm run build\) failed - dist\/ may still hold a mutant/);
  assert.equal(readSource(), SOURCE);
});

test('a dirty tree is refused before anything runs', () => {
  const stray = join(repo, 'stray.txt');
  writeFileSync(stray, 'x');
  try {
    const report = join(out, 'dirty-report.json');
    const r = runMutate(['--mutants', writeList('dirty', { probe: PROBE, mutants: [] }), '--report', report, '--run', 'test:dist']);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /not clean/);
    assert.equal(existsSync(report), false);
  } finally {
    rmSync(stray);
  }
});

test('usage errors exit 2', () => {
  assert.equal(runMutate(['--run', 'test:nope', '--plan']).status, 2, 'unknown npm script');
  assert.equal(runMutate(['--run', 'test:dist']).status, 2, 'no list, no report');
  const noProbe = runMutate(['--mutants', writeList('noprobe', { mutants: [] }), '--report', join(out, 'np.json'), '--run', 'test:dist']);
  assert.equal(noProbe.status, 2);
  assert.match(noProbe.stderr, /needs "probe"/);
});

test('SIGINT while a mutant runs restores the file and ends with 130', async () => {
  rmSync(marker, { force: true });
  const list = writeList('slow', { probe: PROBE, mutants: [] });
  const child = spawn(process.execPath, [SCRIPT, '--cwd', repo, '--mutants', list, '--report', join(out, 'slow-report.json'), '--run', 'test:slow'], {
    env: { ...env, MUTATE_MARK: marker }, stdio: 'ignore',
  });
  const exited = new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })));
  // The marker exists before it holds the pid; an empty read was pid 0, and the
  // group check below passed on it without looking at anything (#3375).
  const slowPid = await waitForPid(marker, 60_000, 'the probe never reached the slow command');
  assert.match(readSource(), /value = 2;/, 'the probe is applied while the command runs');
  child.kill('SIGINT');
  const { code } = await exited;
  assert.equal(code, 130);
  assert.equal(readSource(), SOURCE, 'restored by the signal handler');
  assert.equal(git(['status', '--porcelain']), '');
  // A killed orphan can stand as a zombie for a moment; read its state, not kill(0).
  for (const deadline = Date.now() + 10_000; isRunning(slowPid);) {
    assert.ok(Date.now() < deadline, 'the command\'s process group is gone');
    await new Promise((r) => setTimeout(r, 50));
  }
});
