/**
 * Test: a scheduler tick reads the connection once and hands it down (strand 4S, S1b)
 * Purpose: a restore swaps the connection behind db.get() (handle.setDb in
 *          server/db.js). It waits for runExternalJob and skips ticks while it
 *          runs, so one tick sees one database - but only if the tick reads the
 *          connection ONCE at its entry and passes that one down. A tick that
 *          calls db.get() again further down (a default parameter, a helper, a
 *          service that falls back to the module connection) reads the handle
 *          at a second point in time; that is the late binding S-E3 retires.
 *          This suite counts the calls to db.get() during one tick of each
 *          scheduler that runs without the network: exactly one.
 * Run: npm run test:scheduler-connection
 */
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret';
process.env.DB_PATH = ':memory:';
// The ICS feed below is served on 127.0.0.1.
process.env.ICS_SUBSCRIPTION_ALLOW_PRIVATE_NETWORK = 'true';

import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

const DB_URL = new URL('../server/db.js', import.meta.url).href;
const realDb = await import(DB_URL);

let reads = 0;
// A read that throws stands for a closed connection ("[DB] Not initialized",
// before init or after the shutdown close).
let failReads = false;
mock.module(DB_URL, {
  namedExports: {
    ...realDb,
    get: () => {
      reads += 1;
      if (failReads) throw new Error('[DB] Not initialized');
      return realDb.get();
    },
  },
});

const { runDueRecurringExpenses } = await import('../server/services/split-expenses-scheduler.js');
const { runDueWasteSourceRefreshes } = await import('../server/services/waste-source-scheduler.js');
const { scheduledSync } = await import('../server/services/recipe-provider-sync.js');
const { runDueMedications } = await import('../server/services/medication-scheduler.js');
const { runDuePushes } = await import('../server/services/push-scheduler.js');
const { runDueAllowances } = await import('../server/services/reward-money-scheduler.js');
const icsSubscription = await import('../server/services/ics-subscription.js');

const db = realDb.get();

/**
 * Calls to db.get() while `tick` runs.
 * @param {() => unknown} tick
 */
async function readsDuring(tick) {
  reads = 0;
  await tick();
  return reads;
}

function seedDueRecurringExpense() {
  const user = db.prepare(`
    INSERT INTO users (username, display_name, password_hash, role) VALUES ('sched', 'Sched', 'x', 'member')
  `).run().lastInsertRowid;
  const group = db.prepare(`
    INSERT INTO expense_groups (name, type, default_currency, created_by) VALUES ('Flat', 'household', 'EUR', ?)
  `).run(user).lastInsertRowid;
  db.prepare(`
    INSERT INTO recurring_expenses
      (group_id, title, amount_minor, currency, payer_id, split_snapshot, frequency, next_run_date, created_by)
    VALUES (?, 'Rent', 90000, 'EUR', ?, '{}', 'monthly', '2026-01-01', ?)
  `).run(group, user, user);
}

test('the split-expense tick reads the connection once, with nothing due', async () => {
  assert.equal(await readsDuring(() => runDueRecurringExpenses()), 1);
});

test('the split-expense tick reads the connection once while it books', async () => {
  seedDueRecurringExpense();
  /** @type {any} */
  let result;
  assert.equal(await readsDuring(async () => { result = await runDueRecurringExpenses(); }), 1);
  assert.ok(result.generated + result.paused + result.failed >= 1, 'the seeded series was due');
});

test('the waste-source tick reads the connection once', async () => {
  // A fresh household starts with waste switched off; the tick would stop at
  // its first question.
  db.prepare("UPDATE sync_config SET value = '[]' WHERE key = 'disabled_modules'").run();
  assert.equal(await readsDuring(() => runDueWasteSourceRefreshes()), 1);
});

test('the scheduled recipe-provider sync reads the connection once', async () => {
  assert.equal(await readsDuring(() => scheduledSync()), 1);
});

test('the medication tick reads the connection once', async () => {
  assert.equal(await readsDuring(() => runDueMedications()), 1);
});

test('the medication tick reads the connection once while it notifies', async () => {
  // The default push service and channel store: the dose is due, so the tick
  // asks both for the person's targets - with the connection it read, not with
  // one of their own.
  const user = db.prepare(`
    INSERT INTO users (username, display_name, password_hash, role, family_role)
    VALUES ('med', 'Med', 'x', 'member', 'other')
  `).run().lastInsertRowid;
  const med = db.prepare(`
    INSERT INTO medications (user_id, name, active, visibility) VALUES (?, 'Ibuprofen', 1, 'private')
  `).run(user).lastInsertRowid;
  db.prepare(`
    INSERT INTO medication_schedules (medication_id, time_of_day, days_mask, dose_qty, start_date, end_date, active)
    VALUES (?, '08:00', NULL, 1, NULL, NULL, 1)
  `).run(med);
  /** @type {any} */
  let result;
  const count = await readsDuring(async () => {
    result = await runDueMedications({ now: new Date(2026, 5, 15, 9, 0, 0) });
  });
  assert.equal(result.due, 1, 'the seeded dose was due');
  assert.equal(count, 1);
});

test('the push tick reads the connection once', async () => {
  /** @type {any} */
  let result;
  assert.equal(await readsDuring(async () => { result = await runDuePushes(); }), 1);
  assert.equal(typeof result.pushed, 'number', 'the tick ran to its count');
});

test('the pocket-money tick reads the connection once', async () => {
  assert.equal(await readsDuring(() => runDueAllowances()), 1);
});

for (const [name, tick] of /** @type {const} */ ([
  ['split-expense', () => runDueRecurringExpenses()],
  ['pocket-money', () => runDueAllowances()],
])) {
  test(`the ${name} tick settles when the connection read fails`, async () => {
    // Its timer has no catch of its own: the tick logs the failure and settles.
    failReads = true;
    try {
      assert.equal(await tick(), null);
    } finally {
      failReads = false;
    }
  });
}

/**
 * YYYYMMDD of a moment in UTC, as an ICS DTSTART with a Z suffix wants it.
 * @param {Date} d
 */
const utcDay = (d) => `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}${String(d.getUTCDate()).padStart(2, '0')}`;

test('the ICS sync reads the connection once while it stores a feed', async (t) => {
  // A run that fetches a feed and writes its events: list, upsert, default
  // people and the subscription row all go through the connection it read.
  // The event lies 30 days ahead: the sync only stores events inside its
  // rolling window (six months back, twelve ahead).
  const feed = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/calendar' });
    res.end([
      'BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VEVENT', 'UID:sched-ics-1@test',
      `DTSTART:${utcDay(new Date(Date.now() + 30 * 86_400_000))}T090000Z`, 'SUMMARY:Feed', 'END:VEVENT', 'END:VCALENDAR', '',
    ].join('\r\n'));
  });
  await new Promise((resolve) => { feed.listen(0, '127.0.0.1', () => resolve(undefined)); });
  t.after(() => feed.close());
  const user = db.prepare(`
    INSERT INTO users (username, display_name, password_hash, role) VALUES ('ics', 'Ics', 'x', 'member')
  `).run().lastInsertRowid;
  const port = /** @type {import('node:net').AddressInfo} */ (feed.address()).port;
  db.prepare(`
    INSERT INTO ics_subscriptions (name, url, color, shared, created_by) VALUES ('Feed', ?, '#112233', 1, ?)
  `).run(`http://127.0.0.1:${port}/feed.ics`, user);
  assert.equal(await readsDuring(() => icsSubscription.sync()), 1);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM calendar_events WHERE external_calendar_id = 'sched-ics-1@test'").get().n, 1,
    'the run stored the feed');
});
