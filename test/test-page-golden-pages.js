/**
 * Test: the page files of the page golden master (test/page-golden/<page>.js)
 * Purpose: what the files must hold, checked without a browser, so the `test` chain
 *          catches it before the long hand run of test:page-golden:
 *          - every page draws `admin-tablet` on the tablet (#3274): between the phone
 *            (375) and the desktop (1280) lie the width steps of the page sheets, and a
 *            page without the state leaves them unseen;
 *          - every `navModule` names a page (test/page-golden-pages.js checkNavModules):
 *            public/permissions.ts answers an unknown module with `write`, so a typo
 *            draws the read-only states without `html[data-module-readonly]` (#3284);
 *          - the CI parts (`page-golden` in .github/workflows/ci.yml, its matrix
 *            `shard`) draw every page in exactly one part: a part missing from the
 *            matrix drops its pages unseen, a part named twice or a job that does not
 *            pass PAGE_GOLDEN_SHARD draws pages twice; and no part holds more than
 *            MAX_DRAWS_PER_SHARD draws (test/page-golden-pages.js, PARTS);
 *          - every settings sheet (SETTINGS_LEAVES, public/settings/registry.ts, the list
 *            test/document-guards-harness.js derives SETTINGS_ROUTES from) has its page file
 *            `settings-<leaf id>.js`, drawn at the sheet's address (test/settings-golden.js):
 *            a sheet added to the registry without one would go uncut-proof.
 *          - no master names the address of the test server (127.0.0.1, localhost, [::1] or
 *            any host with a port): the server takes a free port each run, so such a master
 *            matches only the run that wrote it. The serializer writes the page's own address
 *            as `golden.host` (test/page-golden.js); an address that reaches the markup another
 *            way (a server answer) needs a fixed stub (test/settings-golden-stubs.js).
 * Run: npm run test:page-golden-pages
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
// The registry itself, not SETTINGS_ROUTES of the harness: that module starts a browser
// and reads source text, and this suite runs in the `test` chain without either.
import { SETTINGS_LEAVES } from '../public/settings/registry.ts';
import { SETTINGS_MODULE } from './settings-golden.js';
import { PAGES, PAGE_FILES, checkNavModules, parseShard, assignShards, pagesOfShard, drawsOf, MAX_DRAWS_PER_SHARD } from './page-golden-pages.js';
import { readFileSync } from './read-source.js';
import { SETTLE_QUIET_MS, waitSettled } from './page-golden.js';

// The loader imports the page files by a computed path; test:db-isolation cannot
// follow it and asks for DB_PATH, though no page file reaches server/db.js.
process.env.DB_PATH = process.env.DB_PATH || ':memory:';

test('every page draws admin-tablet on the tablet (a page before the sign-in: anonymous-tablet)', () => {
  assert.ok(Object.keys(PAGES).length > 0, 'the page files are loaded');
  for (const [name, spec] of Object.entries(PAGES)) {
    // The pages before the sign-in (R4) have no admin; their width state is signed out.
    const role = spec.states['admin-tablet'] ? 'admin' : 'anonymous';
    assert.equal(spec.states[`${role}-tablet`]?.device, 'tablet', `${name}: ${role}-tablet on the tablet`);
    assert.equal(spec.states[`${role}-tablet`]?.role, role, `${name}: ${role}-tablet as ${role}`);
  }
});

test('every navModule of the page files names a page', () => {
  for (const { name, spec } of PAGE_FILES) {
    // null: a route without a module of its own (login, setup, the shell states, R4).
    assert.ok(spec.navModule === null || (spec.navModule && spec.navModule in PAGES), `${name}: navModule ${spec.navModule}`);
  }
  assert.equal(PAGES.login.navModule, null, 'the sign-in page has no module the router could mark read-only');
  assert.equal(PAGES['split-expenses'].navModule, 'budget', 'split expenses are drawn inside the budget');
  assert.equal(PAGES.subscriptions.navModule, 'budget', 'subscriptions are drawn inside the budget');
  assert.equal(PAGES.notes.navModule, 'notes', 'a page without navModule takes its own name');
});

test('checkNavModules refuses a navModule that names no page', () => {
  const page = (/** @type {string} */ name, /** @type {string | undefined} */ navModule) => ({
    name, spec: { module: `/pages/${name}.js`, style: `/styles/${name}.css`, navModule, states: {} },
  });
  assert.doesNotThrow(() => checkNavModules([page('budget', 'budget'), page('split-expenses', 'budget')]));
  assert.doesNotThrow(() => checkNavModules([{ name: 'login', spec: { module: '/pages/login/index.js', style: '/styles/auth.css', navModule: null, states: {} } }]));
  assert.throws(() => checkNavModules([page('budget', 'budget'), page('split-expenses', 'buget')]),
    /split-expenses\.js: `navModule` 'buget' is no page/);
});

const CI = readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8');

/**
 * The `page-golden` job of a workflow: its matrix `shard` entries and whether its run step
 * passes the entry on as PAGE_GOLDEN_SHARD. Read by line, as test-workflow-timeouts.js reads
 * the jobs: the job key at indent 2, its lines up to the next key there. A job or matrix
 * that is not found throws instead of passing.
 * @param {string} source
 * @returns {{ shards: string[], passesShard: boolean }}
 */
function ciParts(source) {
  const lines = source.split('\n');
  const start = lines.indexOf('  page-golden:');
  if (start === -1) throw new Error('ci.yml has no job `page-golden`');
  const end = lines.findIndex((line, i) => i > start && /^ {2}\S/.test(line));
  const job = lines.slice(start + 1, end === -1 ? undefined : end);
  const row = job.map((line) => /^ {8}shard: \[(.*)\]\s*$/.exec(line)).find(Boolean);
  if (!row) throw new Error('the job `page-golden` has no matrix line `shard: [...]`');
  const shards = row[1].split(',').map((entry) => entry.trim().replace(/^'(.*)'$/, '$1')).filter(Boolean);
  const passesShard = job.some((line) => /^ {10}PAGE_GOLDEN_SHARD: \$\{\{ matrix\.shard \}\}\s*$/.test(line));
  return { shards, passesShard };
}

/**
 * What goes wrong with a set of parts: each page that no part draws or that more than one
 * draws, and each part over the budget. Empty when the parts are right.
 * @param {Record<string, import('./page-golden-pages.js').PageSpec>} pages
 * @param {{ shards: string[], passesShard: boolean }} parts
 */
function partProblems(pages, parts) {
  /** @type {string[]} */
  const problems = [];
  const counts = new Set(parts.shards.map((entry) => parseShard(entry)?.count));
  if (counts.size !== 1) problems.push(`the parts name different counts: ${parts.shards.join(', ')}`);
  /** @type {Map<string, string[]>} */
  const drawnIn = new Map(Object.keys(pages).map((name) => [name, []]));
  for (const entry of parts.shards) {
    // A job that does not pass its entry on draws every page.
    const drawn = pagesOfShard(pages, parts.passesShard ? parseShard(entry) : null);
    const draws = Object.values(drawn).reduce((sum, spec) => sum + drawsOf(spec), 0);
    if (draws > MAX_DRAWS_PER_SHARD) problems.push(`part ${entry} holds ${draws} draws, more than ${MAX_DRAWS_PER_SHARD}: add a part`);
    for (const name of Object.keys(drawn)) drawnIn.get(name)?.push(entry);
  }
  for (const [name, entries] of drawnIn) {
    if (entries.length === 0) problems.push(`${name} is drawn in no part`);
    if (entries.length > 1) problems.push(`${name} is drawn in ${entries.length} parts (${entries.join(', ')})`);
  }
  return problems;
}

test('the CI parts of page-golden draw every page in exactly one part, each within its budget', () => {
  const parts = ciParts(CI);
  assert.ok(parts.shards.length > 1, 'ci.yml runs the golden master in parts');
  assert.ok(parts.passesShard, 'the run step passes PAGE_GOLDEN_SHARD: ${{ matrix.shard }}');
  assert.deepEqual(partProblems(PAGES, parts), []);
});

test('partProblems names a page in no part, a page in two parts and a part over budget', () => {
  const page = (/** @type {number} */ states) => ({
    module: '/pages/x.js', style: '/styles/x.css', states: Object.fromEntries(Array.from({ length: states }, (_, i) => [`s${i}`, { role: 'admin' }])),
  });
  const pages = { a: page(3), b: page(2), c: page(1) };
  assert.deepEqual(partProblems(pages, { shards: ['1/2', '2/2'], passesShard: true }), []);
  assert.deepEqual(partProblems(pages, { shards: ['1/2'], passesShard: true }), ['b is drawn in no part', 'c is drawn in no part']);
  assert.deepEqual(partProblems(pages, { shards: ['1/2', '1/2', '2/2'], passesShard: true }), ['a is drawn in 2 parts (1/2, 1/2)']);
  assert.deepEqual(partProblems(pages, { shards: ['1/2', '2/2'], passesShard: false }),
    ['a is drawn in 2 parts (1/2, 2/2)', 'b is drawn in 2 parts (1/2, 2/2)', 'c is drawn in 2 parts (1/2, 2/2)']);
  assert.match(partProblems(pages, { shards: ['1/2', '2/3', '3/3'], passesShard: true })[0], /different counts/);
  const big = { a: page(MAX_DRAWS_PER_SHARD / 2 + 1) };
  assert.match(partProblems(big, { shards: ['1/1'], passesShard: true })[0], /part 1\/1 holds \d+ draws, more than/);
});

test('assignShards levels the parts by draws, the larger page first, a tie to the lower part', () => {
  const page = (/** @type {number} */ states) => ({
    module: '/pages/x.js', style: '/styles/x.css', states: Object.fromEntries(Array.from({ length: states }, (_, i) => [`s${i}`, { role: 'admin' }])),
  });
  const parts = assignShards({ a: page(5), b: page(4), c: page(3), d: page(2) }, 2);
  assert.deepEqual(Object.fromEntries(parts), { a: 1, b: 2, c: 2, d: 1 });
});

test('parseShard reads <index>/<count> and refuses anything else', () => {
  assert.equal(parseShard(undefined), null);
  assert.equal(parseShard(''), null);
  assert.deepEqual(parseShard('2/4'), { index: 2, count: 4 });
  for (const bad of ['0/4', '5/4', '1/0', '2', 'a/b', '1/4 ']) assert.throws(() => parseShard(bad), /PAGE_GOLDEN_SHARD/, bad);
});

test('every settings sheet of SETTINGS_ROUTES has its page file, drawn at its address', () => {
  /** @type {Array<[string, string]>} */
  const sheets = SETTINGS_LEAVES.map((/** @type {{ id: string, path: string }} */ leaf) => [`settings/${leaf.id}`, leaf.path]);
  assert.ok(sheets.length > 0, 'the registry names the sheets');
  for (const [route, path] of sheets) {
    const name = route.replace(/^settings\//, 'settings-');
    const spec = PAGES[name];
    assert.ok(spec, `${route}: test/page-golden/${name}.js draws the sheet ${path}`);
    assert.equal(spec.module, SETTINGS_MODULE, `${name}: drawn by the router's settings page`);
    assert.equal(spec.navModule, 'settings', `${name}: read-only as the settings route`);
    for (const [stateName, state] of Object.entries(spec.states)) {
      assert.equal(state.path, path, `${name} / ${stateName}: at the sheet's address`);
    }
  }
  const files = Object.keys(PAGES).filter((name) => name.startsWith('settings-'));
  assert.deepEqual(files.sort(), sheets.map(([route]) => route.replace(/^settings\//, 'settings-')).sort(),
    'no settings page file without its sheet');
});

/** Where a master names a real address of the test server: 127.0.0.1, localhost, [::1] or a host with a port. */
const SERVER_ADDRESS = /127\.0\.0\.1|\blocalhost\b|\[::1\]|\/\/[\w.-]+:\d{2,5}\b/;

/**
 * The lines of a master that name the address of the test server.
 * @param {string} text
 * @returns {string[]}
 */
function addressLines(text) {
  return text.split('\n').filter((line) => SERVER_ADDRESS.test(line)).map((line) => line.trim());
}

test('addressLines finds the server\'s address in every spelling, not a fixed name', () => {
  assert.deepEqual(addressLines('<a href="http://127.0.0.1:50826/pair">'), ['<a href="http://127.0.0.1:50826/pair">']);
  assert.deepEqual(addressLines('webcal://localhost/feed.ics'), ['webcal://localhost/feed.ics']);
  assert.deepEqual(addressLines('http://[::1]/x'), ['http://[::1]/x']);
  assert.deepEqual(addressLines('http://box.lan:3000/api'), ['http://box.lan:3000/api']);
  assert.deepEqual(addressLines('http://golden.host/pair\nhttps://dav.example.test/caldav/\nhttps://...'), []);
});

test('no master names the address of the test server', () => {
  const root = fileURLToPath(new URL('./fixtures/', import.meta.url));
  /** @type {string[]} */
  const found = [];
  for (const kind of ['page-golden', 'page-computed-style']) {
    for (const page of readdirSync(join(root, kind))) {
      for (const file of readdirSync(join(root, kind, page))) {
        for (const line of addressLines(readFileSync(join(root, kind, page, file), 'utf8'))) {
          found.push(`${kind}/${page}/${file}: ${line}`);
        }
      }
    }
  }
  assert.deepEqual(found, [], 'a port of one run in a master: normalise it (test/page-golden.js) or stub the answer');
});

test('settled: the quiet window starts when the last request ended, not at the last DOM change before it (#3213)', async () => {
  // A loading state stands for longer than the quiet window, two chained requests answer,
  // and the page draws a little after the second answer.
  const start = performance.now();
  const at = () => performance.now() - start;
  const first = 2 * SETTLE_QUIET_MS;
  const second = first + SETTLE_QUIET_MS / 3;
  const drawn = second + 2 * SETTLE_QUIET_MS / 3;
  const page = /** @type {import('puppeteer').Page} */ (/** @type {unknown} */ ({
    evaluate: async () => ({ quietFor: at() >= drawn ? at() - drawn : at(), transitions: 0, animations: [] }),
  }));
  await waitSettled(page, () => (at() < first || (at() > first + 50 && at() < second) ? ['GET /api/v1/health/activities'] : []));
  assert.ok(at() >= drawn, `settled after ${Math.round(at())} ms, the page drew at ${drawn} ms`);
});
