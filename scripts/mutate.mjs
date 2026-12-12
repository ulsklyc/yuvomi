#!/usr/bin/env node
/**
 * Module: mutation runner - one shared tool for "was this test seen red?"
 * Purpose: Applies one source mutant at a time, rebuilds what the test
 *          commands read, runs the commands and records KILLED, SURVIVED or
 *          ERROR. Phase 4 sessions wrote their own runners in scratchpads and
 *          kept falling into the same traps, each of which makes a run blind:
 *            - golden mutants without `npm run build:browser-tests` per mutant
 *              ran against the unmutated dist/ (59 of 59 SURVIVED);
 *            - a run without `npm run build` died at frontend-audit
 *              (APP_RELEASE) and every mutant looked KILLED;
 *            - a mutant left in the tree after an abort.
 *          This runner closes each: it derives the build from package.json
 *          and the suites' imports instead of trusting the caller, a failed
 *          build is ERROR (never KILLED), the unmutated tree must be green
 *          first (baseline), a probe mutant that must be KILLED runs before
 *          the list, every file is restored by copy (also on SIGINT/SIGTERM),
 *          and the tree must be clean at the end.
 *
 * Run:
 *   node scripts/mutate.mjs --mutants <list.json> --report <out.json> \
 *        --run test:a [--run test:b ...] [--timeout <s>] [--cwd <repo>] [--plan]
 *
 *   list.json  { "probe": Mutant, "mutants": Mutant[] }
 *              Mutant = { "name"?: string, "file": "public/x.js",
 *                         "search": "text found exactly once", "replace": "..." }
 *   --run      an npm script of the repo, in the order given; a mutant is
 *              KILLED by the first command that exits non-zero, later ones
 *              are skipped
 *   --report   JSON report; the same table goes to <out>.md and to stdout,
 *              every command's output to <out>.logs/
 *   --timeout  per command in seconds (default 1800); a timeout is ERROR
 *   --plan     print the derived builds per command and exit
 *
 * BUILDS. Each command gets the builds it needs, run by this script before the
 * command (so a broken build is ERROR, not a red test), derived in this order:
 *   1. the command's `pre<name>` hook names `npm run build` or
 *      `npm run build:browser-tests` (then only that, the hook is the
 *      script's own declaration);
 *   2. otherwise its own text names one of them, or `npm run <other>` (followed);
 *   3. a test file it runs reaches, directly or through helpers anywhere
 *      under test/ (subfolders included), one of the files in READS_DIST:
 *      test/dist-build.js or the server itself (server/index.js imported,
 *      or started as a process: a path built from 'server', 'index.js', as
 *      test/helpers/server-process.js and the start suites do; a text reader
 *      names 'server/index.js' in one piece) read the shipped build (`build`; the server refuses the test layout without
 *      YUVOMI_BUILD_LAYOUT=modules, server/utils/frontend-dir.js); a browser
 *      harness (test/component-harness.js, test/document-guards-harness.js)
 *      reads the test layout (`build:browser-tests`).
 * The command itself runs as `npm run -s <name>`, hooks included (a build is
 * one to two seconds; building twice is cheaper than a blind run).
 *
 * Exit: 0 the run is complete (survivors included - read the report),
 *       1 aborted (dirty tree, red baseline, probe not KILLED, signal,
 *         tree not clean at the end), 2 usage error.
 * One run per worktree at a time: dist/ and the mutated file are shared.
 * Dependencies: node:child_process, node:fs, node:os, node:path
 */

import { spawn, execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, openSync, closeSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * @typedef {{ name?: string, file: string, search: string, replace: string }} Mutant
 * @typedef {{ name: string, builds: string[] }} Step
 * @typedef {{ status: 'KILLED' | 'SURVIVED' | 'ERROR', by?: string, reason?: string, log?: string, tail?: string, fatal?: boolean }} Outcome
 * @typedef {{ run: string[], timeout: number, cwd: string, plan: boolean, mutants?: string, report?: string }} Options
 */

const BUILDS = ['build', 'build:browser-tests'];
/**
 * The files that read dist/, by path from the repository root, and the build each needs.
 * @type {Record<string, string>}
 */
const READS_DIST = {
  'test/dist-build.js': 'build',
  'server/index.js': 'build',
  'test/component-harness.js': 'build:browser-tests',
  'test/document-guards-harness.js': 'build:browser-tests',
};
const TAIL_LINES = 40;
const USAGE = 'Usage: node scripts/mutate.mjs --mutants <list.json> --report <out.json> --run <npm-script> [--run ...] [--timeout <s>] [--cwd <repo>] [--plan]';

class UsageError extends Error {}

/**
 * Scripts named by `npm run` in a script text, in order.
 * @param {string} text
 */
function namedBuilds(text) {
  return [...text.matchAll(/npm run(?: -s)? ([\w:.-]+)/g)].map((m) => m[1]);
}

/**
 * A file and what it reaches by relative import (static or `import()`): every target,
 * followed further only while it lies under test/ (app code is a leaf: of it only
 * server/index.js reads dist/, and that is in READS_DIST).
 * @param {string} file
 * @param {string} testDir absolute path of test/ with a trailing separator
 * @param {Set<string>} [seen]
 * @returns {Set<string>}
 */
function importsOf(file, testDir, seen = new Set()) {
  if (seen.has(file)) return seen;
  seen.add(file);
  if (!file.startsWith(testDir) || !existsSync(file)) return seen;
  const src = readFileSync(file, 'utf8');
  // Starts the server as a child process: join(ROOT, 'server', 'index.js').
  if (/['"]server['"]\s*,\s*['"]index\.js['"]/.test(src)) seen.add(path.join(path.dirname(testDir), 'server', 'index.js'));
  for (const m of src.matchAll(/(?:from|import)\s*\(?\s*['"](\.\.?\/[^'"]+)['"]/g)) {
    importsOf(path.resolve(path.dirname(file), m[1]), testDir, seen);
  }
  return seen;
}

/**
 * The builds an npm script needs before it runs, derived (see BUILDS above).
 * @param {string} name
 * @param {Record<string, string>} scripts
 * @param {string} cwd
 * @param {Set<string>} [seen]
 * @returns {string[]}
 */
export function buildsFor(name, scripts, cwd, seen = new Set()) {
  if (seen.has(name)) return [];
  seen.add(name);
  /** @type {string[]} */
  const out = [];
  /** @param {string} b */
  const add = (b) => { if (!out.includes(b)) out.push(b); };
  // A hook that builds is the script's own declaration and wins: npm runs it
  // right before the script, so whatever its files import reads that build.
  const pre = scripts[`pre${name}`] ?? '';
  const hookBuilds = namedBuilds(pre).filter((ref) => BUILDS.includes(ref));
  if (hookBuilds.length) return hookBuilds;
  for (const text of [pre, scripts[name]]) {
    if (!text) continue;
    for (const ref of namedBuilds(text)) {
      if (BUILDS.includes(ref)) add(ref);
      else if (scripts[ref]) for (const b of buildsFor(ref, scripts, cwd, seen)) add(b);
    }
    for (const m of text.matchAll(/\btest\/[\w./-]+\.m?js\b/g)) {
      if (/test-browser-loader\.mjs$/.test(m[0])) continue;
      for (const file of importsOf(path.join(cwd, m[0]), path.join(cwd, 'test') + path.sep)) {
        const b = READS_DIST[path.relative(cwd, file).split(path.sep).join('/')];
        if (b) add(b);
      }
    }
  }
  return out;
}

/**
 * @param {string[]} argv
 * @returns {Options}
 */
function parseArgs(argv) {
  /** @type {Options} */
  const opts = { run: [], timeout: 1800, cwd: process.cwd(), plan: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const value = () => {
      if (i + 1 >= argv.length) throw new UsageError(`${arg} needs a value`);
      return argv[++i];
    };
    if (arg === '--mutants') opts.mutants = value();
    else if (arg === '--report') opts.report = value();
    else if (arg === '--run') opts.run.push(value());
    else if (arg === '--timeout') opts.timeout = Number(value());
    else if (arg === '--cwd') opts.cwd = value();
    else if (arg === '--plan') opts.plan = true;
    else throw new UsageError(`unknown argument ${arg}`);
  }
  if (!opts.run.length) throw new UsageError('at least one --run');
  if (!opts.plan && (!opts.mutants || !opts.report)) throw new UsageError('--mutants and --report are required');
  if (!(opts.timeout > 0)) throw new UsageError('--timeout must be a positive number of seconds');
  opts.cwd = path.resolve(opts.cwd);
  return opts;
}

/**
 * Validates a mutant; returns an error text or null.
 * @param {Mutant} m
 * @param {string} cwd
 */
function checkMutant(m, cwd) {
  if (!m || typeof m.file !== 'string' || typeof m.search !== 'string' || typeof m.replace !== 'string') return 'needs file, search and replace (strings)';
  if (!m.search) return 'empty search';
  if (m.search === m.replace) return 'replace equals search';
  const abs = path.resolve(cwd, m.file);
  if (!abs.startsWith(cwd + path.sep)) return 'file outside the repository';
  if (!existsSync(abs)) return 'file not found';
  const count = readFileSync(abs, 'utf8').split(m.search).length - 1;
  if (count !== 1) return `search occurs ${count} times, needs exactly 1`;
  return null;
}

/** @param {string} cwd */
function gitDirty(cwd) {
  return execFileSync('git', ['status', '--porcelain'], { cwd, encoding: 'utf8' }).trim();
}

/** @param {string} text */
const tail = (text) => text.split('\n').slice(-TAIL_LINES).join('\n');

/**
 * A Markdown table cell: backslash first, then the pipe, one line.
 * @param {string} text
 */
const cell = (text) => text.replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');

/**
 * @param {string[]} argv
 * @returns {Promise<number>}
 */
function main(argv) {
  /** @type {Options} */
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (err) {
    if (!(err instanceof UsageError)) throw err;
    console.error(`${err.message}\n${USAGE}`);
    return Promise.resolve(2);
  }
  const { cwd } = opts;
  const scripts = JSON.parse(readFileSync(path.join(cwd, 'package.json'), 'utf8')).scripts ?? {};
  for (const name of opts.run) {
    if (!scripts[name]) {
      console.error(`unknown npm script ${name}\n${USAGE}`);
      return Promise.resolve(2);
    }
  }
  const plan = opts.run.map((name) => ({ name, builds: buildsFor(name, scripts, cwd) }));
  for (const p of plan) console.log(`plan: ${p.name} <- ${p.builds.length ? p.builds.map((b) => `npm run ${b}`).join(', ') : 'no build'}`);
  if (opts.plan) return Promise.resolve(0);
  return run(opts, plan);
}

/**
 * @param {Options} opts
 * @param {Step[]} plan
 * @returns {Promise<number>}
 */
async function run(opts, plan) {
  const { cwd } = opts;
  let list;
  try {
    list = JSON.parse(readFileSync(path.resolve(String(opts.mutants)), 'utf8'));
  } catch (err) {
    console.error(`cannot read ${opts.mutants}: ${err instanceof Error ? err.message : err}`);
    return 2;
  }
  if (!list.probe || !Array.isArray(list.mutants)) {
    console.error('the list needs "probe" (a mutant that must be KILLED) and "mutants" (an array)');
    return 2;
  }
  const probeError = checkMutant(list.probe, cwd);
  if (probeError) {
    console.error(`probe: ${probeError}`);
    return 2;
  }
  const dirty = gitDirty(cwd);
  if (dirty) {
    console.error(`the tree is not clean - commit or move these first, the end check needs a clean start:\n${dirty}`);
    return 1;
  }

  const reportPath = path.resolve(String(opts.report));
  const logDir = `${reportPath.replace(/\.json$/, '')}.logs`;
  mkdirSync(logDir, { recursive: true });
  const backupDir = mkdtempSync(path.join(os.tmpdir(), 'yuvomi-mutate-'));
  const timeoutMs = opts.timeout * 1000;

  // The state an interrupt must undo: the file under mutation and the running child.
  /** @type {{ abs: string, backup: string } | null} */
  let applied = null;
  /** @type {import('node:child_process').ChildProcess | null} */
  let child = null;
  let builtFromMutant = false;
  let logSeq = 0;

  const restore = () => {
    if (!applied) return;
    copyFileSync(applied.backup, applied.abs);
    applied = null;
  };

  /** @param {NodeJS.Signals} signal */
  const onSignal = (signal) => {
    console.error(`\n${signal}: restoring the mutated file`);
    if (child?.pid) {
      try { process.kill(-child.pid, 'SIGKILL'); } catch { /* group already gone */ }
    }
    restore();
    rmSync(backupDir, { recursive: true, force: true });
    if (builtFromMutant) console.error('dist/ was built from a mutant - run `npm run build` before reading it');
    process.exit(signal === 'SIGTERM' ? 143 : 130);
  };
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);

  /**
   * Runs `npm run -s <name>` in its own process group; output to a log file.
   * @param {string} name
   * @param {string} label
   * @returns {Promise<{ code: number | null, signal: string | null, error: string | null, timedOut: boolean, logPath: string, tail: string }>}
   */
  const npm = (name, label) => new Promise((resolve) => {
    const logPath = path.join(logDir, `${String(++logSeq).padStart(4, '0')}-${label.replace(/[^\w.-]+/g, '_').slice(0, 60)}-${name.replace(/[^\w.-]+/g, '_')}.log`);
    const fd = openSync(logPath, 'w');
    let timedOut = false;
    const proc = spawn('npm', ['run', '-s', name], { cwd, stdio: ['ignore', fd, fd], detached: true });
    child = proc;
    closeSync(fd);
    const timer = setTimeout(() => {
      timedOut = true;
      try { process.kill(-Number(proc.pid), 'SIGKILL'); } catch { /* group already gone */ }
    }, timeoutMs);
    /**
     * @param {number | null} code
     * @param {string | null} signal
     * @param {string | null} error
     */
    const finish = (code, signal, error) => {
      clearTimeout(timer);
      child = null;
      resolve({ code, signal, error, timedOut, logPath, tail: tail(readFileSync(logPath, 'utf8')) });
    };
    proc.once('error', (err) => finish(null, null, err.message));
    proc.once('exit', (code, signal) => finish(code, signal, null));
  });

  /**
   * One pass over the commands.
   * @param {string} label
   * @returns {Promise<Outcome>}
   */
  const pass = async (label) => {
    for (const { name, builds } of plan) {
      for (const b of builds) {
        const r = await npm(b, label);
        if (applied) builtFromMutant = true;
        if (r.code !== 0) return { status: 'ERROR', by: name, reason: r.timedOut ? `build ${b} timed out` : `build ${b} failed`, log: r.logPath, tail: r.tail };
      }
      const r = await npm(name, label);
      if (r.error) return { status: 'ERROR', by: name, reason: `could not start: ${r.error}`, log: r.logPath, tail: r.tail };
      if (r.timedOut) return { status: 'ERROR', by: name, reason: `timed out after ${opts.timeout} s`, log: r.logPath, tail: r.tail };
      if (r.code !== 0) return { status: 'KILLED', by: name, reason: r.signal ? `died on ${r.signal}` : `exit ${r.code}`, log: r.logPath, tail: r.tail };
    }
    return { status: 'SURVIVED' };
  };

  /**
   * Applies a mutant, runs a pass, restores by copy and checks the bytes.
   * @param {Mutant} m
   * @param {string} label
   * @returns {Promise<Outcome>}
   */
  const runMutant = async (m, label) => {
    const error = checkMutant(m, cwd);
    if (error) return { status: 'ERROR', reason: error };
    const abs = path.resolve(cwd, m.file);
    const backup = path.join(backupDir, 'original');
    copyFileSync(abs, backup);
    const original = readFileSync(abs, 'utf8');
    applied = { abs, backup };
    writeFileSync(abs, original.replace(m.search, () => m.replace));
    let outcome;
    try {
      outcome = await pass(label);
    } finally {
      restore();
    }
    // Nothing after this may run on a tree that is not the original: the caller aborts.
    if (readFileSync(abs, 'utf8') !== original) return { status: 'ERROR', reason: `${m.file} differs from its backup after the restore`, fatal: true };
    return outcome;
  };

  /** @type {Array<{ role: string, name: string, file?: string, status: string, by?: string, reason?: string, log?: string, tail?: string }>} */
  const results = [];
  /**
   * @param {number} code
   * @param {string} [abort]
   */
  const finish = async (code, abort) => {
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    rmSync(backupDir, { recursive: true, force: true });
    // dist/ must not stay built from the last mutant: the next suite would read it.
    if (builtFromMutant) {
      const last = plan.flatMap((p) => p.builds).at(-1);
      const rebuilt = last ? await npm(last, 'rebuild-unmutated') : null;
      if (rebuilt && rebuilt.code !== 0) {
        abort = `${abort ? `${abort}; ` : ''}the unmutated rebuild (npm run ${last}) failed - dist/ may still hold a mutant, see ${rebuilt.logPath}`;
        code = 1;
      }
    }
    const leftover = gitDirty(cwd);
    if (leftover) {
      abort = `${abort ? `${abort}; ` : ''}tree not clean after the run:\n${leftover}`;
      code = 1;
    }
    const report = {
      commands: plan, aborted: abort ?? null, results,
      counts: Object.fromEntries(['KILLED', 'SURVIVED', 'ERROR'].map((s) => [s, results.filter((r) => r.role === 'mutant' && r.status === s).length])),
    };
    writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
    const rows = results.map((r) => `| ${r.role} | ${cell(r.name)} | ${r.status} | ${r.by ?? ''} | ${cell(r.reason ?? '')} |`);
    const table = ['| role | mutant | status | command | reason |', '| --- | --- | --- | --- | --- |', ...rows].join('\n');
    const summary = `KILLED ${report.counts.KILLED}, SURVIVED ${report.counts.SURVIVED}, ERROR ${report.counts.ERROR}${abort ? `\nABORTED: ${abort}` : ''}`;
    writeFileSync(`${reportPath.replace(/\.json$/, '')}.md`, `${table}\n\n${summary}\n`);
    console.log(`\n${table}\n\n${summary}\nreport: ${reportPath}\nlogs: ${logDir}`);
    return code;
  };

  console.log('baseline: the unmutated tree');
  const baseline = await pass('baseline');
  // A pass without a red command is SURVIVED for a mutant and GREEN for the baseline.
  const green = baseline.status === 'SURVIVED';
  results.push({ role: 'baseline', name: 'unmutated', ...baseline, status: green ? 'GREEN' : baseline.status === 'KILLED' ? 'RED' : 'ERROR' });
  if (!green) {
    console.error(baseline.tail ?? '');
    return finish(1, `baseline is not green: ${baseline.status === 'KILLED' ? 'red' : 'ERROR'} at ${baseline.by} (${baseline.reason}) - every mutant would look KILLED`);
  }

  const probeName = list.probe.name ?? 'probe';
  console.log(`probe: ${probeName}`);
  const probe = await runMutant(list.probe, 'probe');
  results.push({ role: 'probe', name: probeName, file: list.probe.file, ...probe });
  if (probe.fatal) return finish(1, probe.reason);
  if (probe.status !== 'KILLED') {
    return finish(1, `probe is ${probe.status}, not KILLED - the commands do not see the mutated file, every SURVIVED would be blind`);
  }

  for (const [i, m] of list.mutants.entries()) {
    const name = m?.name ?? `#${i + 1}`;
    const r = await runMutant(m, name);
    console.log(`${String(i + 1).padStart(3)}/${list.mutants.length} ${r.status.padEnd(8)} ${name}`);
    results.push({ role: 'mutant', name, file: m?.file, ...r });
    if (r.fatal) return finish(1, r.reason);
  }
  return finish(0);
}

function startedAsProgram() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (startedAsProgram()) {
  process.exitCode = await main(process.argv.slice(2));
}
