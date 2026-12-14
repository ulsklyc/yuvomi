/**
 * The fixture harness of test:lint-baseline: the real rule set in a temporary project, the
 * ratchet script run against it, and a fixture's marked lines next to what oxlint reports.
 * Split from test/test-lint-baseline.js (phase 4, B1) when the suite reached its own line limit.
 */
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { tempDir } from './tmp-dir.js';
import { PLUGIN, RULES } from '../scripts/generate-oxlint-overrides.mjs';

export const REPO = fileURLToPath(new URL('..', import.meta.url));
export const SCRIPT = join(REPO, 'scripts', 'check-lint-baseline.ts');
export const OXLINT = join(REPO, 'node_modules', 'oxlint', 'bin', 'oxlint');
export const FIXTURE = join(REPO, 'test', 'fixtures', 'lint');
export const CONFIG = JSON.parse(readFileSync(join(REPO, '.oxlintrc.json'), 'utf8'));

// A plain debt rule (no reason, not hard) for the ratchet itself: UTC-DAY-KEY.
export const TWO_DEBT = 'export const f = (d) => [d.toISOString().slice(0, 10), d.toISOString().slice(0, 10)];\n';

export /** The real rule set for a directory outside the repo: no fixture ignore, plugin by absolute URL. */
function portableConfig() {
  const config = structuredClone(CONFIG);
  delete config.$schema;
  config.ignorePatterns = config.ignorePatterns.filter((/** @type {string} */ p) => p !== 'test/fixtures/lint/**');
  // The pattern plugin is a repository file named relative to .oxlintrc.json.
  config.jsPlugins = config.jsPlugins.map((/** @type {{ name: string, specifier: string }} */ p) => ({
    ...p, specifier: p.specifier.startsWith('./') ? pathToFileURL(join(REPO, p.specifier)).href : import.meta.resolve(p.specifier),
  }));
  return config;
}

export function project(source = TWO_DEBT) {
  const dir = tempDir('yuvomi-lint-baseline-');
  writeFileSync(join(dir, '.oxlintrc.json'), JSON.stringify(portableConfig()));
  mkdirSync(join(dir, 'server'));
  writeFileSync(join(dir, 'server', 'x.js'), source);
  return dir;
}


/**
 * @param {string} dir
 * @param {...string} args
 */
export function run(dir, ...args) {
  const r = spawnSync(process.execPath, [SCRIPT, '--root', dir, ...args], { encoding: 'utf8' });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

/** @param {string} dir */
export const baselineOf = (dir) => JSON.parse(readFileSync(join(dir, 'lint-baseline.json'), 'utf8'));

const CODE_TAGS = RULES.filter((r) => r.code).map((r) => r.tag);

/**
 * Lints a copy of a fixture project with the real rule set; returns the marked lines (`// <mark>-N`)
 * and the no-restricted-syntax findings, both as `file:line TAG`.
 * @param {string} name @param {string} mark @param {string} tag
 */
export function markedFixture(name, mark, tag) {
  const dir = tempDir(`yuvomi-${name}-fixture-`);
  try {
    cpSync(join(FIXTURE, name), dir, { recursive: true });
    writeFileSync(join(dir, '.oxlintrc.json'), JSON.stringify(portableConfig()));
    const files = readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((f) => /\.(js|ts)$/.test(f)).map((f) => f.split('\\').join('/'));
    const marked = files.flatMap((file) => readFileSync(join(dir, file), 'utf8').split('\n')
      .flatMap((line, i) => (new RegExp(`// ${mark}-\\d+$`).test(line) ? [`${file}:${i + 1} ${tag}`] : []))).sort();
    const r = spawnSync(process.execPath, [OXLINT, '--format', 'json', '.'], { cwd: dir, encoding: 'utf8' });
    // The rules written as code (scripts/oxlint-rules/) read whole statements or the whole
    // tree; in another rule's fixture their findings are not its near misses, they have
    // fixtures of their own (F16, package 5).
    const found = JSON.parse(r.stdout).diagnostics
      .filter((/** @type {{ code: string }} */ d) => d.code.startsWith(`${PLUGIN}(`))
      .map((/** @type {{ filename: string, message: string, labels: { span: { line: number } }[] }} */ d) => `${d.filename}:${d.labels[0].span.line} ${d.message.split(':')[0]}`)
      .filter((/** @type {string} */ f) => { const t = f.split(' ').at(-1); return t === tag || !CODE_TAGS.includes(t ?? ''); })
      .sort();
    return { marked, found };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
