#!/usr/bin/env node
/**
 * Module: lint baseline - lint findings against a baseline that only sinks (phase 1b, section D)
 * Purpose: Runs the lint tools, counts findings per `file<TAB>tool/rule` and compares them with
 *          lint-baseline.json. Exit 1 when a key rises or is new, or when a hard rule fires at
 *          all; exit 2 when a tool did not run. The baseline is a debt register, not a licence.
 *          One mechanism for every tool (pattern: scripts/check-tsc-baseline.ts).
 * Tools:   oxlint (`.oxlintrc.json`, the pattern rules are keyed by the tag at the start of their
 *          message, e.g. `oxlint/no-restricted-syntax/LOG-PLUS-500`, although each tag is a
 *          rule of its own, `yv/<tag>` from scripts/oxlint-tags.mjs);
 *          dependency-cruiser (`.dependency-cruiser.mjs`, one key per violating module and rule,
 *          e.g. `depcruise/no-circular`, plus `depcruise/unresolved-import` for a local import
 *          it cannot resolve; a missing parser is exit 2);
 *          knip (`knip.json`, one key per file and issue type, e.g. `knip/exports`, `knip/files`;
 *          an entry that names no file is exit 2);
 *          CSS tombstones (phase 4, K11): a comment block under public/styles/ that records a
 *          removal, one key per file, `css/tombstone` (TOMBSTONE below says how it is counted).
 *          In the repository every tool must run; under
 *          `--root` (fixture projects) a tool other than oxlint runs only when its config file is there.
 * Inline:  oxlint obeys `eslint-disable` and `oxlint-disable` comments and has no switch to
 *          ignore them, so a comment would hide a finding from this gate. Every such directive
 *          in a linted file is counted as `directive/disable` under the same ratchet; one without
 *          a rule list or one naming `no-restricted-syntax` or a pattern rule (`yv/...`) is a hard key. knip skips an export
 *          whose JSDoc tags it public, beta or alias; each such tag is `directive/knip-tag`.
 * Reasons: a baseline key of a rule in REASONED may stand only with a reason of at least twenty
 *          characters in lint-baseline-reasons.json (same key -> why the finding is no debt to
 *          pay off, e.g. the text is our own behind an instanceof gate). A missing or short
 *          reason is exit 1, and so is a reason whose key is not in the baseline.
 *          Limits: a key is a file, not a function, so a new place in a file that has a key
 *          stays green while the count does not rise; and the reason is free text, nothing
 *          checks it against the places it names.
 * Run:     node scripts/check-lint-baseline.ts [--update | --init] [--rename <old> <new>] [--root <dir>]
 *   --update  writes back ONLY lower or vanished counts, never higher ones; the reason of a
 *             key it removes goes with it.
 *   --init    fills a missing or empty baseline completely (one-time start).
 *   --rename  first moves the keys of a renamed file to its new path, in the baseline and in the
 *             reasons, counts unchanged. Only a plain rename: the old file is gone, the new one
 *             has no key yet. A split is moved by hand. Not checked: that the new file is new.
 * Erasable TS syntax only (runs through type stripping on Node 24.12+ and 26, no build).
 */

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

type Counts = Record<string, number>;
type OxlintDiagnostic = { filename?: string; code?: string; message?: string };

const repo = fileURLToPath(new URL('..', import.meta.url));
const args = process.argv.slice(2);
const rootIdx = args.indexOf('--root');
const root = rootIdx >= 0 ? resolve(String(args[rootIdx + 1])) : repo;
const baselinePath = resolve(root, 'lint-baseline.json');
const reasonsPath = resolve(root, 'lint-baseline-reasons.json');
const oxlintBin = resolve(repo, 'node_modules', 'oxlint', 'bin', 'oxlint');
const depcruiseBin = resolve(repo, 'node_modules', 'dependency-cruiser', 'bin', 'dependency-cruiser.mjs');
const DEPCRUISE_CONFIG = '.dependency-cruiser.mjs';
const knipBin = resolve(repo, 'node_modules', 'knip', 'bin', 'knip.js');
const KNIP_CONFIG = 'knip.json';
// What dependency-cruiser walks: the app, the build and maintenance code, no tests (a test
// imports whatever it checks, and its imports are not a layer).
const DEPCRUISE_TARGETS = ['server', 'public', 'scripts', 'tools', 'vite.config.ts', 'setup.js'];

// Rules with no debt: they stand at zero, and no baseline may ever carry them.
// The transaction rules guard a driver behaviour (better-sqlite3 throws on a returned
// promise and rolls back; code after the first await runs outside any transaction);
// the HTML rule is hard constraint 1. The sender rules keep household data from
// reaching a device or an outside service past a recipient check (#2602, #2598): who
// sends is named in .dependency-cruiser.mjs, the calls are held by CHANNEL-SEND and
// PUSH-SEND. The rights rules keep the SQL visibility rules and the module verdict in
// server/authorize/ (phase 2, B5): RIGHTS-MODULE (a module level compared with 'none'), the one door
// (rights-only-through-authorize) and a permission module that never opens the database
// (authorize-not-to-db). The settings registry stays a leaf under the services (phase 2,
// C3: settings-is-a-leaf). The app never imports the html facade shim (phase 4, R5:
// app-not-to-facade-shim): two files would claim utils/html.js in the modules build. The shared dialog is reached
// through its door and named parts (phase 4, R3: modal-private, modal-lifecycle-router-only).
// A blanket or no-restricted-syntax suppression would switch them
// off, so it is hard as well; so is one that names a pattern rule (`yv/tx-driver`), since every
// tag is a rule key of its own. SYNC-ONLY (phase 2, F6c) keeps async/await out of the
// permission module, the migrations, the database core and the read slices: the driver is
// synchronous, and an await between a read and its write lets another request in.
// TX-DRIVER (phase 2, F6d) keeps every server transaction on withTx(db, fn): no call of a
// `transaction` method under server/, so the driver's forgotten second call cannot happen.
// DOC-CONTENT (#2956) keeps the content columns of a family_documents row fixed once it is
// created; the calendar's attachment copies reuse what they read across planning rounds.
// HOUSEHOLD-ZONE (F16) keeps "today" on the household zone: a server reading TZ, a null
// that skips the setting or a fixed zone puts a day key on the neighbour day.
// F16, package 4: the server text guards that became pattern rules, each with no finding
// outside its home (scripts/generate-oxlint-overrides.mjs says what each one keeps).
// F16, package 5: TASK-STATUS and CAL-UPLOAD-FLAG, written as code in scripts/oxlint-rules/,
// with no finding at all, and GERMAN-TEXT, once the two German sentences it found that the
// line reader it replaced did not see were put into English.
const HARD = new Set([
  'oxlint/no-restricted-syntax/RRULE-LINE',
  'oxlint/no-restricted-syntax/CASE-REASONS',
  'oxlint/no-restricted-syntax/CAL-COLOR-HOME',
  'oxlint/no-restricted-syntax/CAL-NAME-TRIM',
  'oxlint/no-restricted-syntax/CALDAV-CLIENT',
  'oxlint/no-restricted-syntax/CALDAV-WRAP',
  'oxlint/no-restricted-syntax/STORAGE-REDOS',
  'oxlint/no-restricted-syntax/UPLOAD-LIMIT',
  'oxlint/no-restricted-syntax/NODE-VERSION',
  'oxlint/no-restricted-syntax/SESSION-USERID',
  'oxlint/no-restricted-syntax/HEALTH-SCOPE',
  'oxlint/no-restricted-syntax/DRIVER-GATE',
  'oxlint/no-restricted-syntax/BOOKED-ONLY',
  'oxlint/no-restricted-syntax/PENDING-LITERAL',
  'oxlint/no-restricted-syntax/CAL-COLOR-GATE',
  'oxlint/no-restricted-syntax/CAL-COLOR-OWN',
  'oxlint/no-restricted-syntax/CAL-COLOR-READ',
  'oxlint/no-restricted-syntax/SERIES-AUTHORED',
  'oxlint/no-restricted-syntax/SYNC-WIRING',
  'oxlint/no-restricted-syntax/CAL-SELECTION',
  'oxlint/no-restricted-syntax/NOTE-NAME-LIMIT',
  'oxlint/no-restricted-syntax/UPLOAD-CONTENT',
  'oxlint/no-restricted-syntax/SSRF-BOUND',
  'oxlint/no-restricted-syntax/REMOTE-FETCH',
  'oxlint/no-restricted-syntax/HOUSEHOLD-ZONE',
  'oxlint/no-restricted-syntax/TASK-STATUS',
  'oxlint/no-restricted-syntax/CAL-UPLOAD-FLAG',
  'oxlint/no-restricted-syntax/LIT-UNSAFE',
  'oxlint/no-restricted-syntax/LIT-URL',
  'oxlint/no-restricted-syntax/LIT-ESC',
  'oxlint/no-restricted-syntax/LIT-CONTAINER',
  'oxlint/no-restricted-syntax/LIT-BINDING',
  'oxlint/no-restricted-syntax/SHARED-DOM',
  'oxlint/no-restricted-syntax/DRAW-ICONS',
  'oxlint/no-restricted-syntax/BROWSER-CLOCK',
  'oxlint/no-restricted-syntax/ZONE-FORMATTER',
  'oxlint/no-restricted-syntax/ENTER-IME',
  'oxlint/no-restricted-syntax/STAGGER-HOST',
  'oxlint/no-restricted-syntax/MONEY-NUMBER',
  'oxlint/no-restricted-syntax/MONEY-FORMAT',
  'oxlint/no-restricted-syntax/DECIMAL-SWAP',
  'oxlint/no-restricted-syntax/GERMAN-TEXT',
  'oxlint/no-restricted-syntax/DOC-CONTENT',
  'oxlint/no-restricted-syntax/SYNC-ONLY',
  'oxlint/no-restricted-syntax/HTML-STRING-WRITE',
  'oxlint/no-restricted-syntax/TX-ASYNC-FN',
  'oxlint/no-restricted-syntax/TX-AWAIT-INSIDE',
  'oxlint/no-restricted-syntax/TX-DRIVER',
  'oxlint/no-restricted-syntax/CHANNEL-SEND',
  'oxlint/no-restricted-syntax/PUSH-SEND',
  'depcruise/push-service-importers',
  'depcruise/web-push-only-in-push-service',
  'depcruise/channel-delivery-importers',
  'depcruise/providers-only-in-channel-delivery',
  'oxlint/no-restricted-syntax/RIGHTS-MODULE',
  'depcruise/rights-only-through-authorize',
  'depcruise/authorize-not-to-db',
  'depcruise/settings-is-a-leaf',
  'depcruise/server-not-to-public-except-shared',
  'depcruise/shared-is-self-contained',
  'depcruise/page-private',
  'depcruise/app-not-to-facade-shim',
  'depcruise/modal-private',
  'depcruise/modal-lifecycle-router-only',
  'depcruise/page-private-across',
  'directive/blanket-disable',
  'directive/disable-no-restricted-syntax',
]);

// Rules whose baseline is not a debt list but a list of exceptions: every key says in
// lint-baseline-reasons.json why it may stand. ERROR-TEXT took over the allow-list of
// test-client-error-text-guard.js (phase 1b, section E): the text in the response is our own.
// RIGHTS-SQL (phase 2, B5; scope literals #2988): a visibility or scope literal in SQL outside
// server/authorize/ stands only as a write, never a read. RIGHTS-ROW (phase 2, B8c): a visibility level compared in
// JavaScript there stands only as a write filter or data upkeep, never a read rule.
// SQL-IN-LIST (Refs #2810): a fixed column list built with one placeholder per column
// stands only with its reason; a list of values goes through sqlInList().
// TX-MANUAL (phase 2, F6b): a transaction statement written by hand (exec or prepare, string
// or template literal) stands only where withTx() cannot be the tool: its own implementation
// (server/db/tx.ts), the instance lock (server/utils/instance-lock.js: BEGIN EXCLUSIVE on a
// lock file of its own, which the plain BEGIN of withTx() does not take), and two kinds of
// test instrument: a second
// connection that holds a lock or transaction open across several steps on purpose, and
// fixture rows that are rolled back in every case (SAVEPOINT ... ROLLBACK TO; withTx commits
// on return). Everything else runs through withTx().
// MEMBER-ORDER and ACCOUNT-ACTIVE (F16): an ORDER BY display_name stands only where the list
// is no list of members; deactivated_at stands only as a field of the user answer.
// F16, package 5 (scripts/oxlint-rules/): FLOATING-JOB stands only where the floating promise
// touches no database or the restore waits for it anyway (#1532); GET-LATE-WRITE only where the
// restore waits for the write (#1551); GET-AWAIT only where the route writes nothing to the
// database after its await; PEOPLE-LIST and PEOPLE-LIST-ACTIVE only where a list must see every
// row of users, staff, guests and displays included, and say what it does with a deactivated
// account (#1207, #1381). Each key counts the places of its file.
// A new key of any of them is red like any new key, and --update never takes one in (it only
// lowers), so the list grows only by hand, with its reason.
const REASONED = new Set([
  'oxlint/no-restricted-syntax/ERROR-TEXT',
  'oxlint/no-restricted-syntax/RIGHTS-SQL',
  'oxlint/no-restricted-syntax/RIGHTS-ROW',
  'oxlint/no-restricted-syntax/SQL-IN-LIST',
  'oxlint/no-restricted-syntax/TX-MANUAL',
  'oxlint/no-restricted-syntax/MEMBER-ORDER',
  'oxlint/no-restricted-syntax/ACCOUNT-ACTIVE',
  'oxlint/no-restricted-syntax/FLOATING-JOB',
  'oxlint/no-restricted-syntax/GET-LATE-WRITE',
  'oxlint/no-restricted-syntax/GET-AWAIT',
  'oxlint/no-restricted-syntax/PEOPLE-LIST',
  'oxlint/no-restricted-syntax/PEOPLE-LIST-ACTIVE',
]);
const MIN_REASON = 20;

// The plugin of the pattern rules (scripts/oxlint-tags.mjs): one rule per tag, `yv/<tag>`.
const PATTERN_PLUGIN = 'yv';
const PATTERN_RULE = /(^|[\s,])yv\/[\w-]/;

// Line and block comments with eslint-disable, -line or -next-line (or oxlint-...); the rule list is
// what follows the directive up to `--` and the end of the comment: the end of the line for `//`,
// the closing `*/` for a block, which may span lines.
// Matched as text over the files oxlint lints: wider than the tool's own parser (a directive
// spelled inside a string counts too), which errs on the side of a red gate.
// knip leaves out an export whose JSDoc carries @public, @beta or @alias, with no switch
// against it: the same hole as a disable comment, counted as `directive/knip-tag`.
const JSDOC = /\/\*\*[\s\S]*?\*\//g;
const KNIP_TAG = /@(?:public|beta|alias)(?![\w-])/g;
// CSS tombstones (phase 4, K11; decision 18 of the roadmap: a ratchet against comments that
// only record what used to be there). A block `/* ... */` in a .css file under public/styles/
// counts once when it carries one of these words, case as written: the counting of the phase 4
// contract (297 blocks on main c0be36d09), fixed here so that the number can only sink until R6
// takes it to zero. Limits: a word in another sense counts too ("1100px vom Wort entfernt",
// "is used to"), and a tombstone without one of the words does not; a sample of the hits found
// both kinds rare, and the gate errs on the side of red.
const STYLES_DIR = 'public/styles';
const CSS_BLOCK = /\/\*[\s\S]*?\*\//g;
const TOMBSTONE = /\b(entfallen|entfällt|entfernt|gestrichen|Hier stand|hier stand|stand hier|früher|frueher|ehemals|removed|used to)\b/;

const DIRECTIVE = /\/\/\s*(?:eslint|oxlint)-disable(?:-next-line|-line)?(?![\w-])([^\n]*)|\/\*\s*(?:eslint|oxlint)-disable(?:-next-line|-line)?(?![\w-])([\s\S]*?)(?:\*\/|$(?![\s\S]))/g;

function fail(message: string): never {
  console.error(message);
  process.exit(2);
}

/**
 * `eslint(max-lines)` -> `max-lines`, `import(namespace)` -> `import/namespace`. A pattern rule
 * (`yv(tx-driver)`, one rule per tag) keeps the key it had as one no-restricted-syntax rule:
 * `no-restricted-syntax/<TAG>`, the tag read from the message.
 */
function oxlintRule(code: string, message: string): string {
  const m = /^([\w-]+)\(([\w/-]+)\)$/.exec(code);
  if (!m) return code;
  const [, plugin, rule] = m as unknown as [string, string, string];
  const pattern = plugin === PATTERN_PLUGIN;
  const name = pattern ? 'no-restricted-syntax' : plugin === 'eslint' || plugin === 'eslint-js' ? rule : `${plugin}/${rule}`;
  if (!pattern && rule !== 'no-restricted-syntax') return name;
  const tag = /^([A-Z0-9][A-Z0-9-]*):/.exec(message);
  return tag ? `${name}/${tag[1]}` : name;
}

const posix = (file: string) => relative(root, resolve(root, file)).split(sep).join('/');

function directives(counts: Counts) {
  const run = spawnSync(process.execPath, [oxlintBin, '--debug=files', '.'], {
    cwd: root, encoding: 'utf8', maxBuffer: 1 << 29,
  });
  const files = `${run.stdout}`.split('\n').map((l) => l.trim()).filter(Boolean);
  if (run.status !== 0 || files.length === 0) fail(`oxlint listed no files (exit ${run.status}): ${`${run.stderr}`.slice(0, 400)}`);
  for (const file of files) {
    const source = readFileSync(resolve(root, file), 'utf8');
    for (const m of source.matchAll(DIRECTIVE)) {
      const rules = String(m[1] ?? m[2]).split('--')[0]!.trim();
      const kind = rules === '' ? 'blanket-disable'
        : /(^|[\s,/])no-restricted-syntax\b/.test(rules) || PATTERN_RULE.test(rules) ? 'disable-no-restricted-syntax' : 'disable';
      const key = `${posix(file)}\tdirective/${kind}`;
      counts[key] = (counts[key] ?? 0) + 1;
    }
    for (const doc of source.matchAll(JSDOC)) {
      const n = [...doc[0].matchAll(KNIP_TAG)].length;
      if (n === 0) continue;
      const key = `${posix(file)}\tdirective/knip-tag`;
      counts[key] = (counts[key] ?? 0) + n;
    }
  }
}

function tombstones(counts: Counts) {
  const dir = resolve(root, STYLES_DIR);
  if (!existsSync(dir)) return;
  for (const name of readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.css')).sort()) {
    const file = resolve(dir, name);
    const n = [...readFileSync(file, 'utf8').matchAll(CSS_BLOCK)].filter((m) => TOMBSTONE.test(m[0])).length;
    if (n > 0) counts[`${posix(file)}\tcss/tombstone`] = n;
  }
}

function oxlint(counts: Counts) {
  const run = spawnSync(process.execPath, [oxlintBin, '--format', 'json', '.'], {
    cwd: root, encoding: 'utf8', maxBuffer: 1 << 29,
  });
  let report: { diagnostics?: OxlintDiagnostic[]; number_of_files?: number };
  try {
    report = JSON.parse(run.stdout);
  } catch {
    fail(`oxlint did not run (exit ${run.status}):\n${`${run.stdout}${run.stderr}`.slice(0, 600)}`);
  }
  if (!Array.isArray(report.diagnostics)) fail('oxlint gave no diagnostics list.');
  for (const d of report.diagnostics) {
    // A parse error or a crashed JS plugin comes without a rule code.
    const rule = d.code ? oxlintRule(String(d.code), String(d.message ?? '')) : 'parse-error';
    const key = `${posix(String(d.filename))}\toxlint/${rule}`;
    counts[key] = (counts[key] ?? 0) + 1;
  }
}

type DepcruiseViolation = { from?: string; rule?: { name?: string } };
type DepcruiseModule = { source?: string; dependencies?: { module?: string; couldNotResolve?: boolean }[] };
type DepcruiseReport = {
  modules?: DepcruiseModule[];
  summary?: { violations?: DepcruiseViolation[]; environment?: { issues?: { name?: string }[] } };
};

function depcruise(counts: Counts) {
  if (!existsSync(resolve(root, DEPCRUISE_CONFIG))) {
    if (root === repo) fail(`${DEPCRUISE_CONFIG} is missing.`);
    return;
  }
  if (!existsSync(depcruiseBin)) fail(`dependency-cruiser is not installed (${depcruiseBin}); run npm ci.`);
  const missing = DEPCRUISE_TARGETS.filter((t) => !existsSync(resolve(root, t)));
  // In the repository a renamed target would silently leave the graph; fixture projects
  // bring only the directories they need.
  if (root === repo && missing.length > 0) fail(`dependency-cruiser targets are missing: ${missing.join(', ')} (update DEPCRUISE_TARGETS).`);
  const targets = DEPCRUISE_TARGETS.filter((t) => !missing.includes(t));
  const run = spawnSync(process.execPath, [depcruiseBin, '--config', DEPCRUISE_CONFIG, '--output-type', 'json', ...targets], {
    cwd: root, encoding: 'utf8', maxBuffer: 1 << 29,
  });
  let report: DepcruiseReport;
  try {
    report = JSON.parse(run.stdout);
  } catch {
    fail(`dependency-cruiser did not run (exit ${run.status}):\n${`${run.stdout}${run.stderr}`.slice(0, 600)}`);
  }
  const violations = report.summary?.violations;
  const modules = report.modules;
  if (!Array.isArray(violations) || !Array.isArray(modules)) fail('dependency-cruiser gave no module list.');
  // Without its parser the tool skips or guesses at .ts files and still exits 0.
  const issues = (report.summary?.environment?.issues ?? []).filter((i) => /transpiler/.test(String(i.name)));
  if (issues.length > 0) fail(`dependency-cruiser cannot read every source: ${issues.map((i) => i.name).join(', ')}; run npm ci.`);
  if (root === repo) {
    for (const dir of ['server/', 'public/']) {
      const n = modules.filter((m) => String(m.source).startsWith(dir)).length;
      if (n < 100) fail(`dependency-cruiser read only ${n} modules under ${dir}; the graph is not the app.`);
    }
  }
  for (const v of violations) {
    const key = `${posix(String(v.from))}\tdepcruise/${String(v.rule?.name)}`;
    counts[key] = (counts[key] ?? 0) + 1;
  }
  // A local import the tool cannot resolve is an edge it does not see: every layer rule
  // and the cycle check are blind to it. Package imports (vite, dotenv/config) are not keyed.
  for (const m of modules) {
    for (const d of m.dependencies ?? []) {
      if (!d.couldNotResolve || !/^[./]/.test(String(d.module))) continue;
      const key = `${posix(String(m.source))}\tdepcruise/unresolved-import`;
      counts[key] = (counts[key] ?? 0) + 1;
    }
  }
}

type KnipIssue = { file?: string } & Record<string, unknown>;

type KnipConfig = { entry?: unknown; workspaces?: Record<string, { entry?: unknown }> };

// The glob spellings of knip: *, ?, {a,b}, [ab], the extglobs @(a|b), +(a), !(a) and (a|b).
const GLOB = /[*?{[]|[@+!]\(|\([^)]*\|/;

/**
 * The entry files knip.json names, relative to the root: a list or a single string, at the top
 * and in every workspace (relative to it). A trailing `!` marks an entry for production mode and
 * is no part of the name; a glob, a negated pattern and a workspace named by a glob name no file.
 */
function knipEntryFiles(config: KnipConfig): string[] {
  const areas = [['.', config.entry], ...Object.entries(config.workspaces ?? {}).map(([dir, w]) => [dir, w.entry])] as [string, unknown][];
  return areas.filter(([dir]) => !GLOB.test(dir)).flatMap(([dir, entry]) => (Array.isArray(entry) ? entry : [entry])
    .filter((e): e is string => typeof e === 'string' && !e.startsWith('!') && !GLOB.test(e))
    .map((e) => join(dir, e.replace(/!$/, '')).split(sep).join('/')));
}

function knip(counts: Counts) {
  const configPath = resolve(root, KNIP_CONFIG);
  if (!existsSync(configPath)) {
    if (root === repo) fail(`${KNIP_CONFIG} is missing.`);
    return;
  }
  if (!existsSync(knipBin)) fail(`knip is not installed (${knipBin}); run npm ci.`);
  // knip skips an entry that names no file without a word: after a rename the files behind a
  // CLI entry would count as dead, or a static page's exports would go unchecked.
  let config: KnipConfig = {};
  try {
    config = JSON.parse(readFileSync(configPath, 'utf8'));
  } catch {
    fail(`${KNIP_CONFIG} is not valid JSON.`);
  }
  const gone = knipEntryFiles(config).filter((e) => !existsSync(resolve(root, e)));
  if (gone.length > 0) fail(`${KNIP_CONFIG} names entry files that do not exist: ${gone.join(', ')}.`);
  const run = spawnSync(process.execPath, [knipBin, '--config', KNIP_CONFIG, '--reporter', 'json', '--no-exit-code', '--no-progress'], {
    cwd: root, encoding: 'utf8', maxBuffer: 1 << 29,
  });
  // With --no-exit-code a non-zero exit is an error: a plugin that cannot load its config
  // (vite.config.ts) leaves part of the graph out.
  let report: { issues?: KnipIssue[] } = {};
  try {
    report = JSON.parse(run.stdout);
  } catch {
    fail(`knip did not run (exit ${run.status}):\n${`${run.stdout}${run.stderr}`.slice(0, 600)}`);
  }
  if (run.status !== 0 || !Array.isArray(report.issues)) {
    fail(`knip did not run cleanly (exit ${run.status}):\n${run.stderr.slice(0, 600)}`);
  }
  for (const issue of report.issues) {
    for (const [type, list] of Object.entries(issue)) {
      // `owners` (from a CODEOWNERS file) describes the row, it is not an issue type.
      if (type === 'owners' || !Array.isArray(list) || list.length === 0) continue;
      const key = `${posix(String(issue.file))}\tknip/${type}`;
      counts[key] = (counts[key] ?? 0) + list.length;
    }
  }
}

function measure(): Counts {
  if (!existsSync(oxlintBin)) fail(`oxlint is not installed (${oxlintBin}); run npm ci.`);
  const counts: Counts = {};
  oxlint(counts);
  directives(counts);
  tombstones(counts);
  depcruise(counts);
  knip(counts);
  return counts;
}

function sorted(counts: Counts): Counts {
  return Object.fromEntries(Object.entries(counts).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

function write(counts: Counts) {
  writeFileSync(baselinePath, `${JSON.stringify(sorted(counts), null, 1)}\n`);
}

const ruleOf = (key: string) => key.slice(key.indexOf('\t') + 1);
const total = (counts: Counts) => Object.values(counts).reduce((a, b) => a + b, 0);

type Reasons = Record<string, unknown>;

function readReasons(): Reasons {
  if (!existsSync(reasonsPath)) return {};
  try {
    const parsed: unknown = JSON.parse(readFileSync(reasonsPath, 'utf8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Reasons;
  } catch { /* reported below */ }
  return fail('lint-baseline-reasons.json is not a JSON object.');
}

/** Exit 1 when a key of a reasoned rule has no reason, or a reason has no key. */
function checkReasons(counts: Counts, reasons: Reasons) {
  const problems: string[] = [];
  for (const key of Object.keys(counts)) {
    if (!REASONED.has(ruleOf(key))) continue;
    const reason = reasons[key];
    if (typeof reason !== 'string' || reason.trim().length < MIN_REASON) problems.push(`${key.split('\t').join('  ')}  no reason`);
  }
  for (const key of Object.keys(reasons)) {
    if (!(key in counts)) problems.push(`${key.split('\t').join('  ')}  reason without a baseline key`);
  }
  if (problems.length === 0) return;
  console.error(`lint-baseline-reasons.json does not match the baseline (${problems.length} keys):`);
  for (const line of problems) console.error(`  ${line}`);
  console.error(`A key of ${[...REASONED].join(', ')} needs a reason of at least ${MIN_REASON} characters; a reason needs its key (CONTRIBUTING.md, "Linting").`);
  process.exit(1);
}

/** Moves the keys of a renamed file, or stops with exit 2 and writes nothing. */
function rename(from: string | undefined, to: string | undefined) {
  if (!from || !to || from.startsWith('--') || to.startsWith('--')) return fail('--rename needs two paths: --rename <old> <new>.');
  if (args.indexOf('--rename') !== args.lastIndexOf('--rename') || args.includes('--init')) fail('--rename moves one file at a time and does not go with --init.');
  const [old, next] = [posix(from), posix(to)];
  // By the listing of the folder: on a disk that ignores case, x.js still "exists" as X.js.
  const oldPath = resolve(root, old);
  if (existsSync(oldPath) && readdirSync(dirname(oldPath)).includes(basename(oldPath))) fail(`${old} still exists; --rename moves the keys of a file that is gone, a split is moved by hand.`);
  if (!existsSync(resolve(root, next))) fail(`${next} does not exist.`);
  if (!existsSync(baselinePath)) fail('lint-baseline.json is missing (one-time: --init).');
  const move = <T>(entries: Record<string, T>, name: string) => {
    let moved = 0;
    const result: Record<string, T> = {};
    for (const [key, value] of Object.entries(entries)) {
      const own = key.startsWith(`${old}\t`);
      if (key.startsWith(`${next}\t`)) fail(`${next} already has keys in ${name}; move them by hand.`);
      if (own) moved += 1;
      result[own ? `${next}\t${ruleOf(key)}` : key] = value;
    }
    return { moved, result: Object.fromEntries(Object.entries(result).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) };
  };
  const counts: Counts = JSON.parse(readFileSync(baselinePath, 'utf8'));
  if (!Object.keys(counts).some((key) => key.startsWith(`${old}\t`))) fail(`no baseline key names ${old}.`);
  const keys = move(counts, 'lint-baseline.json');
  const why = move(readReasons(), 'lint-baseline-reasons.json');
  write(keys.result);
  if (why.moved > 0) writeFileSync(reasonsPath, `${JSON.stringify(why.result, null, 1)}\n`);
  const count = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
  console.log(`Moved ${count(keys.moved, 'baseline key')} and ${count(why.moved, 'reason')} from ${old} to ${next}.`);
}

const renameIdx = args.indexOf('--rename');
if (renameIdx >= 0) rename(args[renameIdx + 1], args[renameIdx + 2]);

const current = measure();
const exists = existsSync(baselinePath);
const baseline: Counts = exists ? JSON.parse(readFileSync(baselinePath, 'utf8')) : {};

const hard = Object.entries(current).filter(([key]) => HARD.has(ruleOf(key)));
if (hard.length > 0) {
  console.error(`Hard rules have no baseline; fix these (${hard.length} keys):`);
  for (const [key, n] of hard) {
    const [file, rule] = key.split('\t');
    console.error(`  ${file}  ${rule}  ${n}`);
  }
  process.exit(1);
}

if (args.includes('--init')) {
  if (Object.keys(baseline).length > 0) fail('--init only fills a missing or empty baseline; --update lowers an existing one.');
  write(current);
  console.log(`Baseline created: ${Object.keys(current).length} keys, ${total(current)} findings.`);
  checkReasons(current, readReasons());
  process.exit(0);
}
if (!exists) fail('lint-baseline.json is missing (one-time: --init).');
const reasons = readReasons();

const worse = Object.entries(current).filter(([key, n]) => n > (baseline[key] ?? 0));
const better = Object.entries(baseline).filter(([key, n]) => (current[key] ?? 0) < n);

if (worse.length > 0) {
  console.error(`New or more lint findings than the baseline (${worse.length} keys):`);
  for (const [key, n] of worse.slice(0, 40)) {
    const [file, rule] = key.split('\t');
    console.error(`  ${file}  ${rule}  ${baseline[key] ?? 0} -> ${n}`);
  }
  if (worse.length > 40) console.error(`  ... and ${worse.length - 40} more`);
  console.error('Fix the new findings; the baseline only sinks (CONTRIBUTING.md, "Linting").');
  process.exit(1);
}

if (args.includes('--update')) {
  const next: Counts = {};
  for (const key of Object.keys(baseline)) if ((current[key] ?? 0) > 0) next[key] = current[key] as number;
  write(next);
  // The reason of a key that just sank away goes with it; any other stray reason stays red.
  const kept = Object.fromEntries(Object.entries(reasons).filter(([key]) => !(key in baseline) || key in next));
  if (Object.keys(kept).length < Object.keys(reasons).length) writeFileSync(reasonsPath, `${JSON.stringify(kept, null, 1)}\n`);
  console.log(`Baseline lowered: ${better.length} keys changed or removed.`);
  checkReasons(next, kept);
} else {
  if (better.length > 0) console.log(`Baseline can sink: ${better.length} keys (node scripts/check-lint-baseline.ts --update).`);
  checkReasons(baseline, reasons);
}
console.log(`Lint ok: ${Object.keys(current).length} keys, ${total(current)} findings (baseline ${Object.keys(baseline).length} keys, ${total(baseline)}).`);
