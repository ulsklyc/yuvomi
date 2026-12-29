/**
 * Test: Overview golden master - the full mixed answers of GET /dashboard and GET /search
 *       (phase 2, section D, step 1)
 * Purpose: a CHARACTERISATION, not a target. Section D cuts the dashboard
 *          route and the search into one slice per module; every cut must
 *          leave both answers byte-identical. This suite records them TODAY,
 *          on the visibility matrix seed plus a small extension
 *          (test/overview-golden-seed.js), for every matrix role:
 *
 *            <role>.session.json    GET /dashboard
 *            <role>.household.json  GET /dashboard?audience=household (the wall)
 *            <role>.search.json     ten GET /search queries
 *            admin.options.json     GET /dashboard with 51 `shopping_list` and
 *                                   51 `notes_category` values (the widget
 *                                   options; the only answer with `shoppingTile`)
 *
 *          The seed puts cap + 2 visible rows behind every capped list of
 *          both answers, so the caps and the order that decides which rows
 *          fall out are part of the master (sweep in the PR: every fixed
 *          `LIMIT n` and `.slice(0, n)` lowered by one turns the suite red).
 *
 *          under test/fixtures/overview-golden/, and compares them byte for
 *          byte: `JSON.stringify(value, null, 2)` plus a final newline, keys
 *          in the order the answer carries them. Each entry is
 *          `{ status, body }`, so a refusal (403, 401) is part of the master.
 *
 *          Rewrite the files after a deliberate change:
 *            UPDATE_GOLDEN=1 npm run test:overview-golden
 *          Without the switch the suite never writes.
 *
 * DETERMINISM - what is held and how (the start lives in test/golden-server.js,
 * shared with test:page-golden):
 *   - Clock: `mock.timers` fakes `Date` (the same seam test:session-sliding
 *     and test:budget-month-zone use) at FROZEN_NOW, before the server is
 *     imported. Nothing in production changes; `setTimeout` stays real.
 *   - Zone: `household_timezone` is Europe/Berlin, so the household day is
 *     the same whatever `TZ` the process runs in (checked with TZ=UTC,
 *     Pacific/Auckland and America/Los_Angeles).
 *   - IDs: a fresh in-memory database on the cipher driver, seeded strictly
 *     one write after the other: AUTOINCREMENT ids are the same every run.
 *   - SQLite's own clock: column defaults and the `trg_*_updated_at`
 *     triggers stamp `strftime(..., 'now')`, which no JavaScript fake
 *     reaches. After seeding, `settleSqliteClock()` rewrites every text
 *     value stamped since the process started to FROZEN_NOW minus two days
 *     plus `rowid` seconds, in the value's own format (insert order is
 *     kept, no two rows of a table tie on `ORDER BY updated_at`). The update
 *     triggers are dropped for that one statement batch and recreated from
 *     their stored SQL. A value in an unknown format fails the suite instead
 *     of passing through.
 *   - Random member colours: `POST /auth/users` draws `avatar_color` at
 *     random; the seed sets one colour per account from a fixed list.
 *   - Rate limits: every role reads from its own `X-Forwarded-For`.
 *   - Background schedulers start after 10 s (server/index.js); the suite
 *     reads after about 1 s. Should a slow runner reach them, none changes
 *     an answer: the ICS sync stops before its first write (private network
 *     off), push has no subscription, pocket money has no allowance, and the
 *     medication scheduler only adds `pending` logs, which the dose count
 *     treats like a missing log.
 *
 * MASKING: none. No field of either answer is masked or dropped.
 *
 * A block whose query throws is logged as `[Dashboard] ...` and answers in
 * its empty form - that would land in the master as a quiet empty block. The
 * suite collects those log lines and fails on any.
 *
 * Run: npm run test:overview-golden
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';

import { ROLES } from './visibility-matrix-seed.js';
import { GOLDEN_TOKEN, INFIX_TOKEN } from './overview-golden-seed.js';
// Server, seed, clock and the SQLite settle pass live in test/golden-server.js,
// shared with test:page-golden (the markup the pages draw from these answers).
import { settleSqliteClock, startGoldenServer } from './golden-server.js';

const FIXTURE_DIR = new URL('./fixtures/overview-golden/', import.meta.url);
const UPDATE = process.env.UPDATE_GOLDEN === '1';

// The golden server runs on ':memory:' as well; set here, test:db-isolation
// reads it in the suite that loads server/db.js.
process.env.DB_PATH = process.env.DB_PATH || ':memory:';
const { db, http, authHeaders, optionsQuery, settledCells, seen429 } = await startGoldenServer({ name: 'overview-golden' });

// --------------------------------------------------------------------------
// Roles, forms, queries
// --------------------------------------------------------------------------

/** The two audiences of the overview. */
const FORMS = Object.freeze({ session: '/dashboard', household: '/dashboard?audience=household' });

/**
 * Ten searches per role. Each hit type of the search is found by at least
 * one; the last one finds nothing.
 */
const QUERIES = Object.freeze([
  'private',
  'mxtaskmember',
  'mxevtchild',
  'mxnoteadmin',
  'mxdocchild',
  'mxbudgetmember',
  'mxmedmember',
  INFIX_TOKEN,
  GOLDEN_TOKEN,
  'zzqxnohitzz',
]);
/** The role whose overview is also read with widget options. */
const OPTIONS_ROLE = 'admin';
const NO_HIT_QUERY = QUERIES[QUERIES.length - 1];

/** @type {(role: string, slot: number) => string} */
const xffOf = (role, slot) => `10.30.${ROLES.indexOf(role) + 1}.${slot}`;

// --------------------------------------------------------------------------
// Measure (blocks that fail log `[Dashboard]`; collected while reading)
// --------------------------------------------------------------------------

/** @type {string[]} */
const blockErrors = [];
const originalError = console.error;
console.error = (...args) => {
  if (typeof args[0] === 'string' && /^\[(Dashboard|Search)\]/.test(args[0])) blockErrors.push(args.map(String).join(' '));
  originalError(...args);
};

/** @type {Map<string, any>} file name -> value */
const answers = new Map();
// `performance.now()` is not faked: the real time the reads took.
const started = performance.now();
for (const role of ROLES) {
  for (const [form, url] of Object.entries(FORMS)) {
    const res = await http(xffOf(role, form === 'session' ? 1 : 2), 'GET', `/api/v1${url}`, { headers: authHeaders(role) });
    answers.set(`${role}.${form}.json`, { status: res.status, body: res.body });
  }
  /** @type {Record<string, { status: number, body: any }>} */
  const searches = {};
  for (const q of QUERIES) {
    const res = await http(xffOf(role, 3), 'GET', `/api/v1/search?q=${encodeURIComponent(q)}`, { headers: authHeaders(role) });
    searches[q] = { status: res.status, body: res.body };
  }
  answers.set(`${role}.search.json`, searches);
}
// The widget options of the overview (shopping list and note category
// selection, each one value above its cap of 50), read once by the admin:
// the only answer that carries `shoppingTile`.
{
  const res = await http(xffOf(OPTIONS_ROLE, 4), 'GET', `/api/v1/dashboard?${optionsQuery}`, { headers: authHeaders(OPTIONS_ROLE) });
  answers.set(`${OPTIONS_ROLE}.options.json`, { status: res.status, body: res.body });
}
const measureMs = Math.round(performance.now() - started);
console.error = originalError;

/** @param {unknown} value */
const serialize = (value) => `${JSON.stringify(value, null, 2)}\n`;

if (UPDATE) {
  mkdirSync(FIXTURE_DIR, { recursive: true });
  for (const [file, value] of answers) writeFileSync(new URL(file, FIXTURE_DIR), serialize(value));
}

// --------------------------------------------------------------------------
// Tests
// --------------------------------------------------------------------------

test('setup: no 429, no block error, every SQLite clock stamp settled', (t) => {
  assert.deepEqual(seen429, [], 'no request ran into a rate limit');
  assert.deepEqual(blockErrors, [], 'no dashboard block fell back to its empty form through an error');
  assert.ok(settledCells > 0, 'the settle pass found the stamps it exists for');
  t.diagnostic(`settled cells: ${settledCells}, ${answers.size} answers read in ${measureMs} ms`);
});

test('the settle pass moves only what SQLite stamped: a fixed day of the seed stays when the real calendar reaches it', () => {
  const copy = new db.constructor(':memory:');
  try {
    copy.exec(`CREATE TABLE t (id INTEGER PRIMARY KEY, fixed TEXT, fixed_at TEXT,
      day TEXT DEFAULT (strftime('%Y-%m-%d', 'now')), at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')))`);
    const add = copy.prepare("INSERT INTO t (fixed, fixed_at) VALUES (date('now', ?), strftime('%Y-%m-%dT%H:%M:%SZ', 'now', ?))");
    for (const days of ['-1 day', '+0 days', '+1 day', '+2 days']) add.run(days, days === '+0 days' ? '+1 hour' : days);
    const read = () => copy.prepare('SELECT fixed, fixed_at FROM t ORDER BY id').all();
    const before = read();
    assert.equal(settleSqliteClock(copy), 8, 'the two stamps of each row');
    assert.deepEqual(read(), before);
    const settled = '2026-03-09'; // FROZEN_NOW minus two days
    for (const row of copy.prepare('SELECT day, at FROM t').all()) assert.deepEqual([row.day, row.at.slice(0, 10)], [settled, settled]);
  } finally { copy.close(); }
});

test('the fixture directory holds exactly one file per role and form', () => {
  assert.ok(existsSync(FIXTURE_DIR), 'test/fixtures/overview-golden/ exists (UPDATE_GOLDEN=1 writes it)');
  const onDisk = readdirSync(FIXTURE_DIR).filter((f) => f.endsWith('.json')).sort();
  assert.deepEqual(onDisk, [...answers.keys()].sort());
});

for (const [file, value] of answers) {
  test(`golden: ${file}`, () => {
    const url = new URL(file, FIXTURE_DIR);
    assert.ok(existsSync(url), `${file} exists (UPDATE_GOLDEN=1 writes it)`);
    assert.equal(serialize(value), readFileSync(url, 'utf8'), `${file} differs from the golden master`);
  });
}

/**
 * Strings that stand in a block even when it is empty: the month of the
 * budget, the clock and zone mode of the fasting widget, the day of the
 * nutrition balance.
 */
const FRAME_KEYS = new Set(['month', 'clock_mode', 'zone_mode', 'date']);

/**
 * True when a block carries anything: a non-empty list, a non-zero number,
 * `true` or a non-empty string outside FRAME_KEYS somewhere inside.
 * @param {unknown} value
 * @param {string} [key]
 * @returns {boolean}
 */
function carries(value, key = '') {
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === 'number') return value !== 0;
  if (typeof value === 'string') return value !== '' && !FRAME_KEYS.has(key);
  if (value === true) return true;
  if (value && typeof value === 'object') return Object.entries(value).some(([k, v]) => carries(v, k));
  return false;
}

test('seed coverage: every dashboard block carries data for at least one role and form', () => {
  /** @type {Set<string>} */
  const keys = new Set();
  /** @type {Set<string>} */
  const filled = new Set();
  for (const [file, value] of answers) {
    if (file.endsWith('.search.json') || value.status !== 200) continue;
    for (const [key, block] of Object.entries(value.body)) {
      keys.add(key);
      if (carries(block, key)) filled.add(key);
    }
  }
  assert.ok(keys.size > 0, 'at least one dashboard answer is a 200');
  assert.deepEqual([...keys].filter((k) => !filled.has(k)).sort(), [], 'blocks without data in any answer');
});

test('seed coverage: every search hit type is found at least once, the last query never', () => {
  /** @type {Set<string>} */
  const buckets = new Set();
  /** @type {Set<string>} */
  const hit = new Set();
  for (const [file, searches] of answers) {
    if (!file.endsWith('.search.json')) continue;
    for (const [q, res] of Object.entries(searches)) {
      if (res.status !== 200) continue;
      for (const [bucket, list] of Object.entries(res.body)) {
        buckets.add(bucket);
        if (q === NO_HIT_QUERY) assert.deepEqual(list, [], `${file} / ${q} / ${bucket} stays empty`);
        else if (Array.isArray(list) && list.length) hit.add(bucket);
      }
    }
  }
  assert.ok(buckets.size > 0, 'at least one search answer is a 200');
  assert.deepEqual([...buckets].filter((b) => !hit.has(b)).sort(), [], 'hit types never found');
});
