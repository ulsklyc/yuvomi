/**
 * Module: the golden server - one seeded household at one frozen instant
 * Purpose: the start that both golden masters share. test:overview-golden
 *          records the mixed answers of GET /dashboard and GET /search;
 *          test:page-golden records the markup a page draws from the same
 *          answers. Both need the same household and the same clock, so
 *          neither may own them: this module starts the server in this
 *          process with a fake `Date`, seeds the visibility matrix plus the
 *          overview extras and the page extras (the seed of each page file
 *          under test/page-golden/, collected by test/page-golden-pages.js),
 *          settles SQLite's own clock stamps and hands back
 *          the handles a suite reads with.
 *
 * DETERMINISM (moved here unchanged from test/test-overview-golden.js):
 *   - Clock: `mock.timers` fakes `Date` at FROZEN_NOW before the server is
 *     imported. Nothing in production changes; `setTimeout` stays real.
 *   - Zone: `household_timezone` is Europe/Berlin, so the household day is
 *     the same whatever `TZ` the process runs in.
 *   - IDs: a fresh in-memory database on the cipher driver, seeded strictly
 *     one write after the other: AUTOINCREMENT ids are the same every run.
 *   - SQLite's own clock: column defaults and the `trg_*_updated_at` triggers
 *     stamp `strftime(..., 'now')`, which no JavaScript fake reaches.
 *     `settleSqliteClock()` rewrites every text value stamped since this process
 *     started to FROZEN_NOW minus two days plus `rowid` seconds, in the value's
 *     own format. A value in an unknown format fails the start. A plain day
 *     counts only in a column whose default writes one: anywhere else it is a
 *     fixed day of the seed, and the real calendar reaches those one by one.
 *   - Random member colours: one colour per account from a fixed list.
 *
 * Call `startGoldenServer()` once per process, before anything imports the
 * server: the fake clock has to be in place first, and the server's database
 * is a process-wide singleton.
 */
import { mock } from 'node:test';
import assert from 'node:assert/strict';

// None of these loads the server or reads the clock at import time:
// server/index.js is imported inside startTestServer(), after the fake below.
import { startTestServer } from './server-ready.js';
import { seedMatrix } from './visibility-matrix-seed.js';
import { seedOverviewExtras } from './overview-golden-seed.js';
import { seedPageExtras } from './page-golden-pages.js';

/** The one instant the golden masters live in: a Wednesday, 10:30 in Berlin. */
export const FROZEN_NOW = Date.parse('2026-03-11T09:30:00.000Z');
export const HOUSEHOLD_ZONE = 'Europe/Berlin';

/** Fixed member colours instead of the random draw of `POST /auth/users`. */
const PALETTE = ['#2563EB', '#DB2777', '#059669', '#D97706', '#7C3AED', '#0891B2', '#DC2626', '#4B5563', '#65A30D', '#9333EA', '#EA580C'];

const DAY_GLOB = '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]';

/**
 * Formats a SQLite clock stamp can have, and the strftime pattern that writes
 * the settled value in the same shape.
 * @type {Array<[string, string]>}
 */
const STAMP_FORMATS = [
  ['[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z', '%Y-%m-%dT%H:%M:%fZ'],
  ['[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9]Z', '%Y-%m-%dT%H:%M:%SZ'],
  ['[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9] [0-9][0-9]:[0-9][0-9]:[0-9][0-9]', '%Y-%m-%d %H:%M:%S'],
  [DAY_GLOB, '%Y-%m-%d'],
];

/** A column default that writes the day of SQLite's clock, without a time. */
const stampsDay = (/** @type {string | null} */ written) => /'now'/.test(written ?? '') && !/%[HMSfsT]|datetime|julianday|unixepoch/.test(written ?? '');

/**
 * Rewrites every value SQLite stamped with its real clock (see the header).
 * @param {any} db
 * @returns {number} the number of settled cells
 */
export function settleSqliteClock(db) {
  const base = new Date(FROZEN_NOW - 2 * 24 * 60 * 60 * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
  // `performance` keeps the real clock while `Date` is faked. A minute to spare for cut-off seconds.
  const since = Math.floor(performance.timeOrigin / 1000) - 60;
  const stamped = (/** @type {string} */ col, /** @type {boolean} */ day) => `typeof("${col}") = 'text' AND (CASE
    WHEN "${col}" GLOB '${DAY_GLOB}' THEN ${day ? `"${col}" BETWEEN date(@since, 'unixepoch') AND date('now')` : '0'}
    ELSE julianday("${col}") BETWEEN julianday(@since, 'unixepoch') AND julianday('now', '+1 minute') END)`;
  const triggers = db.prepare(`
    SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND sql LIKE '%''now''%' ORDER BY name
  `).all();
  /** @type {string[]} */
  const virtual = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND sql LIKE 'CREATE VIRTUAL TABLE%'").all()
    .map((/** @type {any} */ r) => r.name);
  const tables = db.prepare(`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name
  `).all().map((/** @type {any} */ r) => r.name)
    .filter((/** @type {string} */ name) => !virtual.some((v) => name === v || name.startsWith(`${v}_`)));
  let settled = 0;
  /** @type {string[]} */
  const unknown = [];
  db.transaction(() => {
    for (const t of triggers) db.prepare(`DROP TRIGGER "${t.name}"`).run();
    for (const table of tables) {
      for (const { name: col, dflt_value: written } of db.prepare(`PRAGMA table_info("${table}")`).all()) {
        const where = stamped(col, stampsDay(written));
        const cases = STAMP_FORMATS
          .map(([glob, fmt]) => `WHEN "${col}" GLOB '${glob}' THEN strftime('${fmt}', @base, '+' || rowid || ' seconds')`)
          .join(' ');
        settled += db.prepare(`UPDATE "${table}" SET "${col}" = CASE ${cases} ELSE "${col}" END WHERE ${where}`)
          .run({ base, since }).changes;
        const left = db.prepare(`SELECT COUNT(*) AS n FROM "${table}" WHERE ${where}`).get({ since }).n;
        if (left) unknown.push(`${table}.${col}: ${left} value(s) in an unknown stamp format`);
      }
    }
    for (const t of triggers) db.prepare(t.sql).run();
  })();
  assert.deepEqual(unknown, [], 'every SQLite clock stamp is settled');
  return settled;
}

/**
 * Starts the server in this process at FROZEN_NOW and seeds the household.
 * @param {{ name: string, env?: Record<string, string> }} options
 */
export async function startGoldenServer({ name, env = {} }) {
  mock.timers.enable({ apis: ['Date'], now: FROZEN_NOW });

  const { baseUrl } = await startTestServer({
    name,
    env: {
      SESSION_SECRET: 'test-overview-golden-secret-32chars!',
      DB_PATH: ':memory:',
      // Same pins as test:visibility-matrix: the seeded ICS subscriptions and
      // the Outlook target can never reach the network.
      ICS_SUBSCRIPTION_ALLOW_PRIVATE_NETWORK: 'false',
      MS_CLIENT_ID: '',
      MS_CLIENT_SECRET: '',
      MS_REDIRECT_URI: '',
      ...env,
    },
  });
  process.env.MCP_INTERNAL_BASE_URL = baseUrl;

  const db = (await import('../server/db.js')).get();
  const { todayKey, shiftDateKey } = await import('../server/utils/timezone.js');
  const { PERMISSION_MODULES } = await import('../server/authorize/index.ts');
  const { MODULE_KEYS } = await import('../server/scopes.js');
  const { DISPLAY_COOKIE } = await import('../server/services/display-accounts.js');

  db.prepare(`
    INSERT INTO sync_config (key, value) VALUES ('household_timezone', ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `).run(HOUSEHOLD_ZONE);

  /** @type {string[]} */
  const seen429 = [];

  /**
   * @param {string} xff
   * @param {string} method
   * @param {string} path
   * @param {{ headers?: Record<string, string>, body?: unknown }} [options]
   * @returns {Promise<{ status: number, body: any, headers: Headers }>}
   */
  async function http(xff, method, path, { headers = {}, body } = {}) {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'X-Forwarded-For': xff, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    if (res.status === 429) seen429.push(`${method} ${path} (${xff})`);
    const text = await res.text();
    /** @type {any} */
    let parsed;
    try { parsed = JSON.parse(text); } catch { parsed = text; }
    return { status: res.status, body: parsed, headers: res.headers };
  }

  const today = todayKey(db);
  assert.equal(today, '2026-03-11', 'the frozen clock and the household zone give the expected day');
  const nowIso = new Date(FROZEN_NOW).toISOString();
  const dates = {
    today,
    inTwoDays: shiftDateKey(today, 2),
    inTenDays: shiftDateKey(today, 10),
    month: today.slice(0, 7),
    dueInstant: new Date(FROZEN_NOW - 24 * 60 * 60 * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z'),
  };
  const seed = await seedMatrix({
    db, http, dates,
    permissionModules: PERMISSION_MODULES.map((m) => m.key),
    scopeModules: MODULE_KEYS,
    displayCookie: DISPLAY_COOKIE,
  });
  let extraIp = 0;
  const { optionsQuery } = await seedOverviewExtras({
    db,
    call: (method, path, options) => http(`10.31.250.${++extraIp}`, method, path, options),
    adminHeaders: { Cookie: seed.sessions.admin.cookie, 'X-CSRF-Token': seed.sessions.admin.csrf },
    ids: seed.ids,
    rows: seed.rows,
    shift: shiftDateKey,
    dates: {
      today,
      yesterday: shiftDateKey(today, -1),
      monthStart: `${today.slice(0, 7)}-01`,
      inThreeDays: shiftDateKey(today, 3),
      nowIso,
      oneHourAgoIso: new Date(FROZEN_NOW - 60 * 60 * 1000).toISOString(),
    },
  });

  // Rows only a page reads (no reader of the overview or the search touches them).
  seedPageExtras({ db, ids: seed.ids, shift: shiftDateKey, dates: { today } });

  // The birthday sync writes as it reads: the first read of reminders (or the
  // notification scheduler) gives each birthday its yearly calendar event. A
  // running household did that long ago; left to the first reader, an event
  // exists in a page's state only when an earlier state happened to read
  // reminders, and a state drawn alone missed it. Same loop as the scheduler
  // (services/notifications.js), once, before the clock stamps settle.
  const { syncAllBirthdayReminders } = await import('../server/services/birthdays.js');
  const { activeAccountSql } = await import('../server/services/account-state.js');
  for (const { id } of db.prepare(`SELECT id FROM users WHERE ${activeAccountSql('users')} ORDER BY id`).all()) {
    syncAllBirthdayReminders(db, id, new Date(FROZEN_NOW));
  }
  // The scheduler's first tick (services/push-scheduler.js, 10 s after the
  // start) syncs the cycle and prevention reminders of the page extras too:
  // left to it, a reminder appeared in the middle of a run. Same loop, once.
  const { syncAllCycleReminders } = await import('../server/services/cycle-reminders.js');
  const { syncAllPreventionReminders } = await import('../server/services/prevention-reminders.js');
  syncAllCycleReminders(db, new Date(FROZEN_NOW));
  syncAllPreventionReminders(db, new Date(FROZEN_NOW));

  for (const { id } of db.prepare('SELECT id FROM users ORDER BY id').all()) {
    db.prepare('UPDATE users SET avatar_color = ? WHERE id = ?').run(PALETTE[id % PALETTE.length], id);
  }

  const settledCells = settleSqliteClock(db);

  /**
   * Auth headers of a role (tokens act for the member).
   * @param {string} role
   * @returns {Record<string, string>}
   */
  function authHeaders(role) {
    if (role.startsWith('token_')) return { Authorization: `Bearer ${seed.tokens[role]}` };
    if (role === 'display') return { Cookie: `${DISPLAY_COOKIE}=${seed.displayToken}` };
    const session = seed.sessions[role];
    return { Cookie: session.cookie, 'X-CSRF-Token': session.csrf };
  }

  return { baseUrl, db, seed, http, authHeaders, optionsQuery, settledCells, seen429, today };
}
