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
// The reads whose caller sits under server/services/caldav-sync/ (strand 4S,
// group 7): the CalDAV run still calls neighbours that read the connection
// themselves (external calendars, the outbound queue), so its total says less
// than this count, which has to be zero.
let caldavSyncReads = 0;
// The same for server/services/caldav-reminders-sync.js (group 8): since
// group 9 its run hands its connection to the VTODO outbound queue too.
let remindersSyncReads = 0;
// The same for the VTODO outbound under server/services/caldav-todo-outbound/
// (group 9). Only the route wrappers in queue.js read it, one call each.
let todoOutboundReads = 0;
// The same for the event outbound to a CalDAV server (caldav-outbound.js), the
// upload notes (caldav-upload-attempts.js), the iCloud connection
// (apple-calendar.js) and the calendar rows they share (external-calendars.js),
// group 10: none of them reads a connection of its own.
let group10Reads = 0;
// A read that throws stands for a closed connection ("[DB] Not initialized",
// before init or after the shutdown close).
let failReads = false;
mock.module(DB_URL, {
  namedExports: {
    ...realDb,
    get: () => {
      reads += 1;
      // Frame 0 is this mock, frame 1 its direct caller.
      const caller = new Error().stack?.split('\n')[2] ?? '';
      if (/server\/services\/caldav-sync\//.test(caller)) caldavSyncReads += 1;
      if (/server\/services\/caldav-reminders-sync\.js/.test(caller)) remindersSyncReads += 1;
      if (/server\/services\/caldav-todo-outbound(\/|\.js)/.test(caller)) todoOutboundReads += 1;
      if (/server\/services\/(caldav-outbound|caldav-upload-attempts|apple-calendar|external-calendars)\.js/.test(caller)) group10Reads += 1;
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
const outlookCalendar = await import('../server/services/outlook-calendar.js');
const googleCalendar = await import('../server/services/google-calendar.js');
const calendarOutbound = await import('../server/services/calendar-outbound.js');
const caldavSync = await import('../server/services/caldav-sync.js');
const caldavReminders = await import('../server/services/caldav-reminders-sync.js');
const todoOutbound = await import('../server/services/caldav-todo-outbound.js');
const appleCalendar = await import('../server/services/apple-calendar.js');
const { runSerializedDb } = await import('../server/utils/sync-lock.js');
const restoreState = await import('../server/utils/restore-state.js');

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

test('the Outlook sync reads the connection once', async (t) => {
  // Configured, with one account that waits for a reconnect: the run lists the
  // accounts, prepares its statements and skips the account - all on the one
  // connection it was handed.
  const env = { MS_CLIENT_ID: 'id', MS_CLIENT_SECRET: 'secret', MS_REDIRECT_URI: 'https://x.test/cb' };
  const saved = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
  Object.assign(process.env, env);
  t.after(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  });
  const id = db.prepare(`
    INSERT INTO outlook_accounts (name, ms_user_id, access_token, refresh_token, needs_reauth) VALUES ('Sched', 'ms-sched', 'a', 'r', 1)
  `).run().lastInsertRowid;
  t.after(() => { db.prepare('DELETE FROM outlook_accounts WHERE id = ?').run(id); });
  assert.equal(await readsDuring(() => outlookCalendar.sync()), 1);
});

test('the Google sync reads the connection once', async (t) => {
  // Connected, with one enabled calendar and one local event to upload: the run
  // reads the selection, the sync token and the household zone, books the
  // upload and records the outcome - all on the one connection it was handed.
  db.prepare("INSERT OR REPLACE INTO sync_config (key, value) VALUES ('google_access_token', 'a'), ('google_refresh_token', 'r')").run();
  googleCalendar.__test.setCalendarEnabled(db, 'sched-cal', true, { name: 'Sched' });
  const user = db.prepare(`
    INSERT INTO users (username, display_name, password_hash, role) VALUES ('google', 'Google', 'x', 'member')
  `).run().lastInsertRowid;
  const event = db.prepare(`
    INSERT INTO calendar_events (title, start_datetime, end_datetime, all_day, external_source, target_google_calendar_id, created_by)
    VALUES ('Sched', '2035-07-10T14:00', '2035-07-10T15:00', 0, 'local', 'sched-cal', ?)
  `).run(user).lastInsertRowid;
  t.after(() => {
    db.prepare('DELETE FROM calendar_events WHERE id = ?').run(event);
    db.prepare("DELETE FROM sync_config WHERE key LIKE 'google_%'").run();
    db.prepare("DELETE FROM external_calendars WHERE source = 'google'").run();
    db.prepare('DELETE FROM users WHERE id = ?').run(user);
  });
  /** @type {unknown[]} */
  const inserts = [];
  const calendar = {
    calendarList: {
      get: async (/** @type {{ calendarId: string }} */ { calendarId }) => ({ data: { accessRole: 'owner', timeZone: 'Europe/Berlin', summary: calendarId } }),
    },
    colors: { get: async () => ({ data: { event: {} } }) },
    events: {
      list: async () => ({ data: { items: [], nextSyncToken: 'token-1' } }),
      insert: async (/** @type {unknown} */ params) => { inserts.push(params); return { data: { id: 'sched-created' } }; },
      patch: async () => ({}),
      delete: async () => ({}),
    },
  };
  assert.equal(await readsDuring(() => googleCalendar.sync({ createCalendar: () => /** @type {any} */ (calendar) })), 1);
  assert.equal(inserts.length, 1, 'the run uploaded the local event');
});

/**
 * One CalDAV account with one selected calendar, one object on the server and
 * one local event waiting for its upload there.
 * @param {import('node:test').TestContext} t
 */
function seedCaldavAccount(t) {
  const url = 'https://sched.dav.test/cal/';
  const account = Number(db.prepare(`
    INSERT INTO caldav_accounts (name, caldav_url, username, password) VALUES ('Sched', 'https://sched.dav.test/', 'u', 'p')
  `).run().lastInsertRowid);
  db.prepare(`
    INSERT INTO caldav_calendar_selection (account_id, calendar_url, calendar_name, calendar_color, enabled, writable)
    VALUES (?, ?, 'Sched', '#4A90E2', 1, 1)
  `).run(account, url);
  const user = db.prepare(`
    INSERT INTO users (username, display_name, password_hash, role) VALUES ('caldav', 'CalDAV', 'x', 'member')
  `).run().lastInsertRowid;
  const local = db.prepare(`
    INSERT INTO calendar_events (title, start_datetime, end_datetime, all_day, external_source,
      target_caldav_account_id, target_caldav_calendar_url, created_by)
    VALUES ('Sched local', '2035-07-10T14:00', '2035-07-10T15:00', 0, 'local', ?, ?, ?)
  `).run(account, url, user).lastInsertRowid;
  t.after(() => {
    db.prepare('DELETE FROM calendar_events WHERE id = ? OR caldav_account_id = ?').run(local, account);
    db.prepare('DELETE FROM caldav_accounts WHERE id = ?').run(account);
    db.prepare("DELETE FROM external_calendars WHERE source = 'caldav'").run();
    db.prepare('DELETE FROM users WHERE id = ?').run(user);
  });
  /** @type {unknown[]} */
  const uploads = [];
  const calendar = { url, displayName: 'Sched', components: ['VEVENT'] };
  const client = {
    fetchCalendars: async () => [calendar],
    fetchCalendarObjects: async () => [{
      url: `${url}remote.ics`, etag: '"1"',
      data: 'BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:sched-remote\r\nDTSTART:20350711T100000Z\r\nDTEND:20350711T110000Z\r\nSUMMARY:Remote\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n',
    }],
    createCalendarObject: async (/** @type {unknown} */ params) => { uploads.push(params); return { ok: true, status: 201 }; },
  };
  return { createClient: async () => client, uploads };
}

test('a CalDAV sync reads the connection only at its start, never from caldav-sync/', async (t) => {
  // The run lists the accounts, imports the remote event, uploads the local one
  // and books it: everything under caldav-sync/ on the connection it was handed.
  const { createClient, uploads } = seedCaldavAccount(t);
  caldavSyncReads = 0;
  group10Reads = 0;
  const result = await caldavSync.sync({ createClient });
  assert.equal(result.syncedAccounts, 1, 'the account was synced');
  assert.equal(uploads.length, 1, 'the run uploaded the local event');
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM calendar_events WHERE title = 'Remote'").get().n, 1, 'and imported the remote one');
  assert.equal(caldavSyncReads, 0);
  assert.equal(group10Reads, 0, 'the outbound and the upload notes read no connection of their own');
});

test('the CalDAV immediate attempt reads the connection only at its start, never from caldav-sync/', async (t) => {
  const { createClient, uploads } = seedCaldavAccount(t);
  caldavSyncReads = 0;
  group10Reads = 0;
  await caldavSync.flushOutbound({ createClient });
  assert.equal(uploads.length, 1, 'the attempt uploaded the local event');
  assert.equal(caldavSyncReads, 0);
  assert.equal(group10Reads, 0, 'the outbound and the upload notes read no connection of their own');
});

test('the CalDAV sync and immediate attempt ask the current connection, never a held one', async () => {
  // Same shape as the outbound test below, for the CalDAV entries themselves:
  // after a swap each pass asks the new connection and never the closed one.
  const Database = /** @type {any} */ (db).constructor;
  const first = new Database(':memory:');
  const second = new Database(':memory:');
  realDb.migrate(first);
  realDb.migrate(second);
  /** @param {any} handle */
  const countPrepares = (handle) => {
    const counter = { n: 0 };
    const prepare = handle.prepare.bind(handle);
    handle.prepare = (/** @type {string} */ sql) => { counter.n++; return prepare(sql); };
    return counter;
  };
  const onFirst = countPrepares(first);
  const onSecond = countPrepares(second);
  try {
    realDb._setTestDatabase(first);
    await caldavSync.sync();
    await caldavSync.flushOutbound();
    assert.ok(onFirst.n > 0, 'the first passes asked the first connection');
    realDb._setTestDatabase(second);
    first.close();
    const before = onFirst.n;
    await caldavSync.flushOutbound();
    const afterFlush = onSecond.n;
    assert.ok(afterFlush > 0, 'the next immediate attempt asked the new connection');
    await caldavSync.sync();
    assert.ok(onSecond.n > afterFlush, 'the next sync asked the new connection');
    assert.equal(onFirst.n, before, 'the closed connection was not asked again');
  } finally {
    realDb._resetTestDatabase();
    if (first.open) first.close();
    second.close();
  }
});

test('the CalDAV status reads no connection of its own', () => {
  caldavSyncReads = 0;
  const status = caldavSync.getStatus(db);
  assert.equal(typeof status.totalAccounts, 'number');
  assert.equal(caldavSyncReads, 0);
});

/**
 * One CalDAV account with a reminder list mapped to Tasks (a parent and a
 * child VTODO) and one mapped to Shopping (one item, no local list yet).
 * @param {import('node:test').TestContext} t
 */
function seedReminderAccount(t) {
  const base = 'https://sched-todo.dav.test/';
  const tasksUrl = `${base}tasks/`;
  const shoppingUrl = `${base}shopping/`;
  const account = Number(db.prepare(`
    INSERT INTO caldav_accounts (name, caldav_url, username, password) VALUES ('SchedTodo', ?, 'u', 'p')
  `).run(base).lastInsertRowid);
  db.prepare(`
    INSERT INTO caldav_reminder_selection (account_id, list_url, list_name, target_module, enabled)
    VALUES (?, ?, 'Tasks', 'tasks', 1), (?, ?, 'Shopping', 'shopping', 1)
  `).run(account, tasksUrl, account, shoppingUrl);
  t.after(() => {
    db.prepare("DELETE FROM tasks WHERE external_account_id = ?").run(account);
    db.prepare("DELETE FROM shopping_items WHERE external_account_id = ?").run(account);
    const lists = db.prepare('SELECT target_list_id FROM caldav_reminder_selection WHERE account_id = ?').all(account);
    db.prepare('DELETE FROM caldav_accounts WHERE id = ?').run(account);
    for (const { target_list_id: id } of lists) if (id) db.prepare('DELETE FROM shopping_lists WHERE id = ?').run(id);
  });
  /** @param {string} uid @param {string} summary @param {string[]} [extra] */
  const vtodo = (uid, summary, extra = []) => ['BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VTODO', `UID:${uid}`,
    'DTSTAMP:20350101T090000Z', `SUMMARY:${summary}`, 'STATUS:NEEDS-ACTION', ...extra, 'END:VTODO', 'END:VCALENDAR'].join('\r\n');
  /** @type {Record<string, unknown[]>} */
  const objects = {
    [tasksUrl]: [
      { url: `${tasksUrl}parent.ics`, etag: '"1"', data: vtodo('sched-parent', 'Sched parent') },
      { url: `${tasksUrl}child.ics`, etag: '"1"', data: vtodo('sched-child', 'Sched child', ['RELATED-TO:sched-parent']) },
    ],
    [shoppingUrl]: [{ url: `${shoppingUrl}milk.ics`, etag: '"1"', data: vtodo('sched-milk', 'Sched milk') }],
  };
  const client = {
    fetchCalendars: async () => [
      { url: tasksUrl, displayName: 'Tasks', components: ['VTODO'] },
      { url: shoppingUrl, displayName: 'Shopping', components: ['VTODO'] },
    ],
    fetchCalendarObjects: async (/** @type {any} */ { calendar }) => objects[calendar.url] ?? [],
  };
  return { account, createClient: async () => client };
}

const APPLE_KEYS = "('apple_caldav_url', 'apple_username', 'apple_app_password')";

/**
 * The iCloud connection with one calendar, one object on the server and one
 * local event waiting for its upload there; and one queued change of an
 * event that already lives there, so the outbound (caldav-outbound.js) runs.
 * @param {import('node:test').TestContext} t
 * @param {any} [conn]
 */
function seedApple(t, conn = db) {
  const url = 'https://sched.icloud.test/cal/';
  appleCalendar.saveCredentials(conn, 'https://sched.icloud.test/', 'u', 'p');
  const user = conn.prepare(`
    INSERT INTO users (username, display_name, password_hash, role) VALUES ('apple', 'Apple', 'x', 'member')
  `).run().lastInsertRowid;
  const local = conn.prepare(`
    INSERT INTO calendar_events (title, start_datetime, end_datetime, all_day, external_source, created_by)
    VALUES ('Apple local', '2035-07-10T14:00', '2035-07-10T15:00', 0, 'local', ?)
  `).run(user).lastInsertRowid;
  const calRef = conn.prepare(`
    INSERT INTO external_calendars (source, external_id, name, color) VALUES ('apple', ?, 'Sched', '#FC3C44') RETURNING id
  `).get(url).id;
  const changed = conn.prepare(`
    INSERT INTO calendar_events (title, start_datetime, end_datetime, all_day, external_source,
      external_calendar_id, external_object_url, calendar_ref_id, outbound_dirty, created_by)
    VALUES ('Apple changed', '2035-07-11T14:00', '2035-07-11T15:00', 0, 'apple', 'sched-changed', ?, ?, 1, ?)
  `).run(`${url}changed.ics`, calRef, user).lastInsertRowid;
  t.after(() => {
    if (!conn.open) return;
    conn.prepare('DELETE FROM calendar_events WHERE id IN (?, ?) OR external_source = ?').run(local, changed, 'apple');
    conn.prepare("DELETE FROM external_calendars WHERE source = 'apple'").run();
    conn.prepare(`DELETE FROM sync_config WHERE key IN ${APPLE_KEYS} OR key LIKE 'apple_last_%'`).run();
    conn.prepare('DELETE FROM caldav_upload_attempts').run();
    conn.prepare('DELETE FROM users WHERE id = ?').run(user);
  });
  /** @type {unknown[]} */
  const uploads = [];
  /** @type {unknown[]} */
  const updates = [];
  const calendar = { url, displayName: 'Sched', components: ['VEVENT'] };
  const object = (/** @type {string} */ uid, /** @type {string} */ title) => ({
    url: `${url}${uid === 'sched-changed' ? 'changed' : uid}.ics`, etag: '"1"',
    data: `BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:${uid}\r\nDTSTART:20350711T100000Z\r\nDTEND:20350711T110000Z\r\nSUMMARY:${title}\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n`,
  });
  const client = {
    fetchCalendars: async () => [calendar],
    fetchCalendarObjects: async () => [object('apple-remote', 'Apple remote'), object('sched-changed', 'Apple changed')],
    calendarMultiget: async () => [object('sched-changed', 'Apple changed')],
    createCalendarObject: async (/** @type {unknown} */ params) => { uploads.push(params); return { ok: true, status: 201 }; },
    updateCalendarObject: async (/** @type {unknown} */ params) => { updates.push(params); return { ok: true, status: 204, headers: new Headers() }; },
    deleteCalendarObject: async () => ({ ok: true, status: 204 }),
  };
  return { makeClient: async () => client, uploads, updates };
}

test('an iCloud sync reads the connection once, and nothing of group 10 reads its own', async (t) => {
  // The run imports the remote event, sends the queued change through
  // caldav-outbound.js, uploads the local event with its upload note and books
  // it, and records the outcome: all on the connection it read at its start.
  const { makeClient, uploads, updates } = seedApple(t);
  group10Reads = 0;
  assert.equal(await readsDuring(() => appleCalendar.sync({ makeClient })), 1);
  assert.equal(group10Reads, 0);
  assert.equal(uploads.length, 1, 'the run uploaded the local event');
  assert.equal(updates.length, 1, 'and sent the queued change');
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM calendar_events WHERE title = 'Apple remote'").get().n, 1, 'and imported the remote one');
});

test('the iCloud immediate attempt reads the connection once, and nothing of group 10 reads its own', async (t) => {
  const { makeClient, uploads, updates } = seedApple(t);
  group10Reads = 0;
  assert.equal(await readsDuring(() => appleCalendar.flushOutbound({ makeClient })), 1);
  assert.equal(group10Reads, 0);
  assert.equal(uploads.length, 1, 'the attempt uploaded the local event');
  assert.equal(updates.length, 1, 'and sent the queued change');
});

test('the iCloud sync and immediate attempt ask the current connection, never a held one', async (t) => {
  const Database = /** @type {any} */ (db).constructor;
  const first = new Database(':memory:');
  const second = new Database(':memory:');
  realDb.migrate(first);
  realDb.migrate(second);
  /** @param {any} handle */
  const countPrepares = (handle) => {
    const counter = { n: 0 };
    const prepare = handle.prepare.bind(handle);
    handle.prepare = (/** @type {string} */ sql) => { counter.n++; return prepare(sql); };
    return counter;
  };
  try {
    const onFirst = countPrepares(first);
    const { makeClient: firstClient } = seedApple(t, first);
    realDb._setTestDatabase(first);
    await appleCalendar.sync({ makeClient: firstClient });
    await appleCalendar.flushOutbound({ makeClient: firstClient });
    assert.ok(onFirst.n > 0, 'the first passes asked the first connection');
    const { makeClient, uploads } = seedApple(t, second);
    const onSecond = countPrepares(second);
    realDb._setTestDatabase(second);
    first.close();
    const before = onFirst.n;
    await appleCalendar.flushOutbound({ makeClient });
    assert.equal(uploads.length, 1, 'the next immediate attempt uploaded from the new connection');
    const afterFlush = onSecond.n;
    assert.ok(afterFlush > 0, 'the next immediate attempt asked the new connection');
    await appleCalendar.sync({ makeClient });
    assert.ok(onSecond.n > afterFlush, 'the next sync asked the new connection');
    assert.equal(second.prepare("SELECT COUNT(*) AS n FROM calendar_events WHERE title = 'Apple remote'").get().n, 1,
      'and stored the remote event there');
    assert.equal(onFirst.n, before, 'the closed connection was not asked again');
  } finally {
    realDb._resetTestDatabase();
    if (first.open) first.close();
    second.close();
  }
});

test('the iCloud entries of the routes ask the connection they are handed, never a held one', async () => {
  // The routes and the scheduler hand their connection to the status, the
  // credentials, the clean-up and the question whether local events go up.
  // Each entry is called with a SECOND connection: what it reads and writes
  // has to be there, and the module-wide one stays untouched.
  const Database = /** @type {any} */ (db).constructor;
  const other = new Database(':memory:');
  realDb.migrate(other);
  try {
    db.prepare(`DELETE FROM sync_config WHERE key IN ${APPLE_KEYS}`).run();
    group10Reads = 0;
    appleCalendar.saveCredentials(other, 'https://other.icloud.test/', 'u', 'p');
    assert.equal(other.prepare("SELECT value FROM sync_config WHERE key = 'apple_caldav_url'").get()?.value,
      'https://other.icloud.test/', 'the credentials went to the connection handed in');
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM sync_config WHERE key IN " + APPLE_KEYS).get().n, 0,
      'and not to the module-wide one');
    assert.equal(appleCalendar.uploadsLocalEvents(other), true);
    assert.equal(appleCalendar.uploadsLocalEvents(db), false);
    assert.equal(appleCalendar.getStatus(other).connected, true);
    assert.equal(appleCalendar.getStatus(db).connected, false);
    // No credentials on the connection handed in: the test stops before the
    // network, even though the module-wide connection would have them.
    appleCalendar.saveCredentials(db, 'https://held.icloud.test/', 'u', 'p');
    const empty = new Database(':memory:');
    realDb.migrate(empty);
    try {
      await assert.rejects(appleCalendar.testConnection(empty), /No credentials/);
    } finally {
      empty.close();
    }
    db.prepare(`DELETE FROM sync_config WHERE key IN ${APPLE_KEYS}`).run();

    const user = other.prepare(`
      INSERT INTO users (username, display_name, password_hash, role) VALUES ('apple-other', 'Other', 'x', 'member')
    `).run().lastInsertRowid;
    other.prepare(`
      INSERT INTO calendar_events (title, start_datetime, end_datetime, all_day, external_source, external_calendar_id, created_by)
      VALUES ('Mirrored', '2035-07-10T14:00', '2035-07-10T15:00', 0, 'apple', 'mirrored-1', ?), ('Mirrored 2', '2035-07-11T14:00', '2035-07-11T15:00', 0, 'apple', 'mirrored-2', ?)
    `).run(user, user);
    other.prepare(`
      INSERT INTO caldav_upload_attempts (source, account_id, kind, row_id, collection_url, uid, object_url)
      VALUES ('apple', NULL, 'event', 1, 'https://other.icloud.test/cal/', 'note-1', 'https://other.icloud.test/cal/note-1.ics')
    `).run();
    assert.equal(appleCalendar.getStatus(other).mirroredEvents, 2);
    assert.equal(appleCalendar.clearMirroredEvents(other), 1 + 1, 'the clean-up removed the mirrored events there');
    other.prepare(`
      INSERT INTO calendar_events (title, start_datetime, end_datetime, all_day, external_source, external_calendar_id, created_by)
      VALUES ('Mirrored 3', '2035-07-12T14:00', '2035-07-12T15:00', 0, 'apple', 'mirrored-3', ?)
    `).run(user);
    assert.deepEqual(appleCalendar.clearCredentials(other, { deleteEvents: true }), { removed: 1 });
    assert.equal(other.prepare("SELECT COUNT(*) AS n FROM sync_config WHERE key LIKE 'apple_%'").get().n, 0,
      'disconnecting cleared the credentials there');
    assert.equal(other.prepare('SELECT COUNT(*) AS n FROM caldav_upload_attempts').get().n, 0,
      'and the upload notes of the connection');
    assert.equal(group10Reads, 0);
  } finally {
    db.prepare(`DELETE FROM sync_config WHERE key IN ${APPLE_KEYS}`).run();
    other.close();
  }
});

test('the outbound moves and the upload notes read no connection of their own', async (t) => {
  // The rarer passes of group 10, each under the counter: a move books its
  // target (applyMove), a move whose event the user deleted meanwhile asks for
  // the route's tombstone (deletedByUser), and the upload notes are looked up,
  // checked and their leftover removed (uploadAttemptsAt, hasUploadAttempt,
  // attemptById). All on the connection they were handed.
  const caldavOutbound = await import('../server/services/caldav-outbound.js');
  const notes = await import('../server/services/caldav-upload-attempts.js');
  const from = 'https://sched-move.icloud.test/a/';
  const to = 'https://sched-move.icloud.test/b/';
  const user = db.prepare(`
    INSERT INTO users (username, display_name, password_hash, role) VALUES ('mover', 'Mover', 'x', 'member')
  `).run().lastInsertRowid;
  const calRef = db.prepare(`
    INSERT INTO external_calendars (source, external_id, name, color) VALUES ('apple', ?, 'A', '#FC3C44') RETURNING id
  `).get(from).id;
  /** @param {string} uid */
  const seedMove = (uid) => Number(db.prepare(`
    INSERT INTO calendar_events (title, start_datetime, end_datetime, all_day, external_source,
      external_calendar_id, external_object_url, calendar_ref_id, outbound_move_to, created_by)
    VALUES ('Mover', '2035-07-12T14:00', '2035-07-12T15:00', 0, 'apple', ?, ?, ?, ?, ?)
  `).run(uid, `${from}${uid}.ics`, calRef, to, user).lastInsertRowid);
  const moved = seedMove('sched-move');
  const gone = seedMove('sched-gone');
  t.after(() => {
    db.prepare("DELETE FROM calendar_events WHERE external_source = 'apple' OR created_by = ?").run(user);
    db.prepare("DELETE FROM calendar_pending_deletions WHERE source = 'apple'").run();
    db.prepare("DELETE FROM external_calendars WHERE source = 'apple'").run();
    db.prepare('DELETE FROM caldav_upload_attempts').run();
    db.prepare('DELETE FROM users WHERE id = ?').run(user);
  });
  /** @param {string} uid */
  const object = (uid) => `BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:${uid}\r\nDTSTART:20350712T120000Z\r\nDTEND:20350712T130000Z\r\nSUMMARY:Mover\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n`;
  const index = new Map(['sched-move', 'sched-gone'].map((uid) => [uid, {
    url: `${from}${uid}.ics`, etag: '"1"', data: object(uid), calendarUrl: from,
  }]));
  const client = {
    createCalendarObject: async (/** @type {any} */ { filename }) => {
      // The user deletes the second event while its copy is on the way.
      if (String(filename).includes('sched-gone')) {
        // The tombstone of the delete route, for the object in the source.
        db.prepare(`
          INSERT INTO calendar_pending_deletions (source, calendar_external_id, event_external_id, object_url)
          VALUES ('apple', ?, 'sched-gone', ?)
        `).run(from, `${from}sched-gone.ics`);
        db.prepare('DELETE FROM calendar_events WHERE id = ?').run(gone);
      }
      return { ok: true, status: 201 };
    },
    updateCalendarObject: async () => ({ ok: true, status: 204, headers: new Headers() }),
    deleteCalendarObject: async () => ({ ok: true, status: 204 }),
  };
  group10Reads = 0;
  await caldavOutbound.processPendingUpdates(db, client, 'apple', index, new Map([[to, { url: to, displayName: 'B' }]]));
  assert.equal(group10Reads, 0, 'the moves read no connection of their own');
  assert.equal(db.prepare('SELECT external_object_url AS u FROM calendar_events WHERE id = ?').get(moved).u,
    `${to}sched-move.ics`, 'the move was booked at its target');
  assert.ok(db.prepare("SELECT 1 FROM calendar_pending_deletions WHERE source = 'apple' AND calendar_external_id = ?").get(to),
    'the copy of the deleted event is queued for removal');

  const attempt = { source: 'apple', kind: 'event', rowId: 999_999, collectionUrl: to, uid: 'sched-note', objectUrl: `${to}sched-note.ics` };
  notes.noteUploadAttempt(db, attempt);
  group10Reads = 0;
  assert.equal(notes.uploadAttemptsAt(db, { source: 'apple', kind: 'event', uid: 'sched-note', collectionUrl: to }).length, 1);
  assert.equal(notes.hasUploadAttempt(db, { source: 'apple', kind: 'event', rowId: 999_999, collectionUrl: to }), true);
  const removed = await notes.removeLeftoverUploads(db, {
    fetchCalendarObjects: async () => [{ url: attempt.objectUrl, etag: '"1"', data: object('sched-note') }],
    deleteCalendarObject: async () => ({ ok: true, status: 204 }),
  }, { source: 'apple', kinds: ['event'], stateOf: () => 'leftover', label: 'sched' });
  assert.equal(removed, 1, 'the leftover was removed');
  assert.equal(group10Reads, 0, 'the upload notes read no connection of their own');
});

test('a CalDAV reminders sync reads the connection only at its start, never from caldav-reminders-sync.js', async (t) => {
  // The run lists the accounts, imports a parent and a child task and a
  // shopping item into a new list, wires the hierarchy, prunes and books the
  // run: everything in caldav-reminders-sync.js on the connection it was handed.
  const { account, createClient } = seedReminderAccount(t);
  remindersSyncReads = 0;
  const result = await caldavReminders.sync({ createClient });
  assert.equal(result.syncedAccounts, 1, 'the account was synced');
  const child = db.prepare("SELECT parent_task_id FROM tasks WHERE external_uid = 'sched-child'").get();
  const parent = db.prepare("SELECT id FROM tasks WHERE external_uid = 'sched-parent'").get();
  assert.ok(parent && child, 'the run imported both tasks');
  assert.equal(child.parent_task_id, parent.id, 'and wired the child to its parent');
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM shopping_items WHERE external_uid = 'sched-milk'").get().n, 1, 'and imported the shopping item');
  assert.ok(db.prepare('SELECT last_sync FROM caldav_accounts WHERE id = ?').get(account).last_sync, 'and booked the run');
  assert.equal(remindersSyncReads, 0);
});

test('the CalDAV reminders sync asks the current connection, never a held one', async () => {
  // After a swap the next run asks the new connection and never the closed one.
  const Database = /** @type {any} */ (db).constructor;
  const first = new Database(':memory:');
  const second = new Database(':memory:');
  realDb.migrate(first);
  realDb.migrate(second);
  /** @param {any} handle */
  const countPrepares = (handle) => {
    const counter = { n: 0 };
    const prepare = handle.prepare.bind(handle);
    handle.prepare = (/** @type {string} */ sql) => { counter.n++; return prepare(sql); };
    return counter;
  };
  const onFirst = countPrepares(first);
  const onSecond = countPrepares(second);
  try {
    realDb._setTestDatabase(first);
    await caldavReminders.sync();
    assert.ok(onFirst.n > 0, 'the first run asked the first connection');
    realDb._setTestDatabase(second);
    first.close();
    const before = onFirst.n;
    await caldavReminders.sync();
    assert.ok(onSecond.n > 0, 'the next run asked the new connection');
    assert.equal(onFirst.n, before, 'the closed connection was not asked again');
  } finally {
    realDb._resetTestDatabase();
    if (first.open) first.close();
    second.close();
  }
});

test('the CalDAV reminders status and stored lists read no connection of their own', async (t) => {
  const { account } = seedReminderAccount(t);
  db.prepare("UPDATE caldav_accounts SET reminders_discovered_at = '2035-01-01T00:00:00Z' WHERE id = ?").run(account);
  remindersSyncReads = 0;
  const status = caldavReminders.getStatus(db);
  assert.equal(status.totalEnabledLists, 2);
  assert.equal(remindersSyncReads, 0, 'the status');
  const lists = await caldavReminders.getReminderLists(db, account);
  assert.equal(lists.length, 2);
  assert.equal(remindersSyncReads, 0, 'the stored lists');
  caldavReminders.updateReminderSelection(db, account, 'https://sched-todo.dav.test/tasks/', { enabled: false });
  assert.equal(remindersSyncReads, 0, 'the selection update');
});

test('the CalDAV reminders entries ask the connection they are handed, never a held one', async (t) => {
  // Status, stored lists, the selection update and the task upsert are called
  // with a connection; each call asks the one it gets, not one an earlier call
  // left behind.
  const { account } = seedReminderAccount(t);
  db.prepare("UPDATE caldav_accounts SET reminders_discovered_at = '2035-01-01T00:00:00Z' WHERE id = ?").run(account);
  const owner = Number(db.prepare(`
    INSERT INTO users (username, display_name, password_hash, role) VALUES ('held-a', 'Held', 'x', 'member')
  `).run().lastInsertRowid);
  t.after(() => db.prepare('DELETE FROM users WHERE id = ?').run(owner));
  const todo = { uid: 'held-todo', summary: 'Held', description: null, tags: [] };
  // First on the module connection.
  caldavReminders.getStatus(db);
  await caldavReminders.getReminderLists(db, account);
  caldavReminders.updateReminderSelection(db, account, 'https://sched-todo.dav.test/tasks/', { enabled: true });
  caldavReminders.upsertTask(db, todo, account, owner);

  const Database = /** @type {any} */ (db).constructor;
  const other = new Database(':memory:');
  realDb.migrate(other);
  try {
    const otherUser = Number(other.prepare(`
      INSERT INTO users (username, display_name, password_hash, role) VALUES ('held-b', 'Held', 'x', 'member')
    `).run().lastInsertRowid);
    const otherAccount = Number(other.prepare(`
      INSERT INTO caldav_accounts (name, caldav_url, username, password, reminders_discovered_at)
      VALUES ('Other', 'https://other.dav.test/', 'u', 'p', '2035-01-01T00:00:00Z')
    `).run().lastInsertRowid);
    other.prepare(`
      INSERT INTO caldav_reminder_selection (account_id, list_url, list_name, target_module, enabled)
      VALUES (?, 'https://other.dav.test/only/', 'Only here', 'tasks', 0)
    `).run(otherAccount);

    assert.deepEqual(caldavReminders.getStatus(other).accounts.map((/** @type {any} */ a) => a.name), ['Other'], 'the status');
    const lists = await caldavReminders.getReminderLists(other, otherAccount);
    assert.deepEqual(lists.map((/** @type {any} */ l) => l.listName), ['Only here'], 'the stored lists');
    caldavReminders.updateReminderSelection(other, otherAccount, 'https://other.dav.test/only/', { enabled: true });
    assert.equal(other.prepare('SELECT enabled FROM caldav_reminder_selection').get().enabled, 1, 'the selection update');
    caldavReminders.upsertTask(other, { ...todo, uid: 'held-other' }, otherAccount, otherUser);
    assert.equal(other.prepare("SELECT COUNT(*) AS n FROM tasks WHERE external_uid = 'held-other'").get().n, 1, 'the task upsert');
  } finally {
    other.close();
  }
});

/**
 * One CalDAV account with work for every sending pass of the VTODO outbound
 * (strand 4S, group 9): a queued deletion, a mirrored task with a waiting
 * change, a local task that waits for its upload, and a shopping item that
 * moved from list A to list B and whose object follows it. The server is a
 * small in-memory store.
 * @param {import('node:test').TestContext} t
 */
function seedTodoOutbound(t, { refuseCarry = false } = {}) {
  const base = 'https://sched-todo-out.dav.test/';
  const tasksUrl = `${base}tasks/`;
  const fromUrl = `${base}shop-a/`;
  const toUrl = `${base}shop-b/`;
  /** @param {string} uid @param {string} summary */
  const vtodo = (uid, summary) => ['BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VTODO', `UID:${uid}`,
    'DTSTAMP:20350101T090000Z', `SUMMARY:${summary}`, 'STATUS:NEEDS-ACTION', 'END:VTODO', 'END:VCALENDAR'].join('\r\n');
  const user = Number(db.prepare(`
    INSERT INTO users (username, display_name, password_hash, role) VALUES ('todo-out', 'Todo', 'x', 'member')
  `).run().lastInsertRowid);
  const account = Number(db.prepare(`
    INSERT INTO caldav_accounts (name, caldav_url, username, password) VALUES ('SchedTodoOut', ?, 'u', 'p')
  `).run(base).lastInsertRowid);
  const listA = Number(db.prepare("INSERT INTO shopping_lists (name, created_by) VALUES ('Sched A', ?)").run(user).lastInsertRowid);
  const listB = Number(db.prepare("INSERT INTO shopping_lists (name, created_by) VALUES ('Sched B', ?)").run(user).lastInsertRowid);
  db.prepare(`
    INSERT INTO caldav_reminder_selection (account_id, list_url, list_name, target_module, target_list_id, enabled)
    VALUES (?, ?, 'Tasks', 'tasks', NULL, 1), (?, ?, 'A', 'shopping', ?, 1), (?, ?, 'B', 'shopping', ?, 1)
  `).run(account, tasksUrl, account, fromUrl, listA, account, toUrl, listB);
  const upload = Number(db.prepare(`
    INSERT INTO tasks (title, created_by, external_source, target_caldav_account_id, target_caldav_list_url)
    VALUES ('Sched upload', ?, 'local', ?, ?)
  `).run(user, account, tasksUrl).lastInsertRowid);
  db.prepare(`
    INSERT INTO tasks (title, created_by, external_source, external_uid, external_account_id, external_object_url, outbound_dirty)
    VALUES ('Sched changed', ?, 'caldav', 'sched-upd', ?, ?, 1)
  `).run(user, account, `${tasksUrl}upd.ics`);
  db.prepare(`
    INSERT INTO caldav_todo_pending_deletions (account_id, module, uid, object_url) VALUES (?, 'tasks', 'sched-gone', ?)
  `).run(account, `${tasksUrl}gone.ics`);
  const carried = Number(db.prepare(`
    INSERT INTO shopping_items (list_id, name, external_source, external_uid, external_account_id, external_object_url,
                                outbound_move, outbound_move_since)
    VALUES (?, 'Sched carry', 'caldav', 'sched-carry', ?, ?, 1, datetime('now'))
  `).run(listB, account, `${fromUrl}carry.ics`).lastInsertRowid);
  t.after(() => {
    db.prepare('DELETE FROM tasks WHERE created_by = ?').run(user);
    db.prepare('DELETE FROM caldav_accounts WHERE id = ?').run(account);
    db.prepare('DELETE FROM shopping_items WHERE list_id IN (?, ?)').run(listA, listB);
    db.prepare('DELETE FROM shopping_lists WHERE id IN (?, ?)').run(listA, listB);
    db.prepare('DELETE FROM users WHERE id = ?').run(user);
  });
  /** @type {Map<string, { data: string, etag: string }>} */
  const store = new Map([
    [`${tasksUrl}upd.ics`, { data: vtodo('sched-upd', 'Sched changed'), etag: '"1"' }],
    [`${fromUrl}carry.ics`, { data: vtodo('sched-carry', 'Sched carry'), etag: '"1"' }],
  ]);
  const sent = { created: 0, updated: 0, deleted: 0 };
  const client = {
    fetchCalendars: async () => [
      { url: tasksUrl, displayName: 'Tasks', components: ['VTODO'] },
      { url: fromUrl, displayName: 'A', components: ['VTODO'] },
      { url: toUrl, displayName: 'B', components: ['VTODO'] },
    ],
    fetchCalendarObjects: async (/** @type {any} */ { calendar, objectUrls }) => [...store]
      .filter(([url]) => url.startsWith(calendar.url) && (!objectUrls || objectUrls.includes(url)))
      .map(([url, obj]) => ({ url, ...obj })),
    createCalendarObject: async (/** @type {any} */ { calendar, filename, iCalString }) => {
      if (refuseCarry && calendar.url === toUrl) throw Object.assign(new Error('refused'), { status: 403 });
      sent.created++;
      store.set(`${calendar.url}${String(filename).replace(/^\.\//, '')}`, { data: iCalString, etag: '"n"' });
      return { ok: true, status: 201 };
    },
    updateCalendarObject: async (/** @type {any} */ { calendarObject }) => {
      sent.updated++;
      store.set(calendarObject.url, { data: calendarObject.data, etag: '"u"' });
      return { ok: true, status: 204 };
    },
    deleteCalendarObject: async (/** @type {any} */ { calendarObject }) => {
      sent.deleted++;
      store.delete(calendarObject.url);
      return { ok: true, status: 204 };
    },
  };
  /** Where each piece of work ended up. */
  const outcome = () => ({
    uploaded: db.prepare('SELECT external_source FROM tasks WHERE id = ?').get(upload).external_source === 'caldav',
    changed: db.prepare("SELECT outbound_dirty FROM tasks WHERE external_uid = 'sched-upd'").get().outbound_dirty === 0,
    queued: db.prepare('SELECT COUNT(*) AS n FROM caldav_todo_pending_deletions WHERE account_id = ?').get(account).n,
    carriedTo: db.prepare('SELECT external_object_url FROM shopping_items WHERE id = ?').get(carried).external_object_url,
  });
  return { sent, outcome, toUrl, carried, createClient: async () => client };
}

test('a CalDAV reminders sync that sends reads no connection from caldav-todo-outbound/', async (t) => {
  // The run deletes, changes, uploads and carries: every outbound pass on the
  // connection the run was handed.
  const { sent, outcome, toUrl, createClient } = seedTodoOutbound(t);
  todoOutboundReads = 0;
  remindersSyncReads = 0;
  await caldavReminders.sync({ createClient });
  assert.deepEqual(outcome(), { uploaded: true, changed: true, queued: 0, carriedTo: `${toUrl}carry.ics` }, JSON.stringify(sent));
  assert.equal(todoOutboundReads, 0);
  assert.equal(remindersSyncReads, 0);
});

test('the VTODO immediate attempt reads no connection from caldav-todo-outbound/', async (t) => {
  const { sent, outcome, toUrl, createClient } = seedTodoOutbound(t);
  todoOutboundReads = 0;
  await todoOutbound.flushOutbound({ createClient });
  assert.deepEqual(outcome(), { uploaded: true, changed: true, queued: 0, carriedTo: `${toUrl}carry.ics` }, JSON.stringify(sent));
  assert.equal(todoOutboundReads, 0);
});

test('a refused carry counts its attempt on the connection of the attempt', async (t) => {
  // The target refuses the item (403): the move stays and counts one attempt.
  const { carried, createClient } = seedTodoOutbound(t, { refuseCarry: true });
  todoOutboundReads = 0;
  await todoOutbound.flushOutbound({ createClient });
  assert.equal(db.prepare('SELECT outbound_move_attempts AS n FROM shopping_items WHERE id = ?').get(carried).n, 1);
  assert.equal(todoOutboundReads, 0);
});

test('deleting a CalDAV account detaches its VTODO rows on the connection it was handed', () => {
  const account = Number(db.prepare(`
    INSERT INTO caldav_accounts (name, caldav_url, username, password) VALUES ('SchedGone', 'https://sched-gone.dav.test/', 'u', 'p')
  `).run().lastInsertRowid);
  const task = Number(db.prepare(`
    INSERT INTO tasks (title, created_by, external_source, external_uid, external_account_id)
    VALUES ('Sched detached', (SELECT MIN(id) FROM users), 'caldav', 'sched-detached', ?)
  `).run(account).lastInsertRowid);
  try {
    caldavSyncReads = 0;
    todoOutboundReads = 0;
    caldavSync.deleteAccount(db, account);
    assert.equal(db.prepare('SELECT external_account_id FROM tasks WHERE id = ?').get(task).external_account_id, null, 'the row was detached');
    assert.equal(caldavSyncReads, 0);
    assert.equal(todoOutboundReads, 0);
  } finally {
    db.prepare('DELETE FROM tasks WHERE id = ?').run(task);
    db.prepare('DELETE FROM caldav_accounts WHERE id = ?').run(account);
  }
});

test('the VTODO immediate attempt asks the current connection, never a held one', async () => {
  // After a swap the next attempt asks the new connection and never the closed one.
  const Database = /** @type {any} */ (db).constructor;
  const first = new Database(':memory:');
  const second = new Database(':memory:');
  realDb.migrate(first);
  realDb.migrate(second);
  /** @param {any} handle */
  const countPrepares = (handle) => {
    const counter = { n: 0 };
    const prepare = handle.prepare.bind(handle);
    handle.prepare = (/** @type {string} */ sql) => { counter.n++; return prepare(sql); };
    return counter;
  };
  const onFirst = countPrepares(first);
  const onSecond = countPrepares(second);
  try {
    realDb._setTestDatabase(first);
    assert.deepEqual(await todoOutbound.flushOutbound(), { deleted: 0, updated: 0, created: 0 });
    assert.ok(onFirst.n > 0, 'the first attempt asked the first connection');
    realDb._setTestDatabase(second);
    first.close();
    const before = onFirst.n;
    assert.deepEqual(await todoOutbound.flushOutbound(), { deleted: 0, updated: 0, created: 0 });
    assert.ok(onSecond.n > 0, 'the next attempt asked the new connection');
    assert.equal(onFirst.n, before, 'the closed connection was not asked again');
  } finally {
    realDb._resetTestDatabase();
    if (first.open) first.close();
    second.close();
  }
});

test('each VTODO entry of the routes reads the current connection once', () => {
  // The routes under tasks/ and shopping/ still call these without a connection
  // (the wrappers in queue.js): each call reads it once, at the call, so after a
  // swap it asks the new connection - a closed one would throw.
  const mirrored = { id: 1, external_source: 'caldav', external_uid: 'sched-x', external_account_id: 999999, external_object_url: 'https://x.test/l/x.ics' };
  const series = { ...mirrored, external_rrule: 'FREQ=DAILY', is_recurring: 1, recurrence_rule: 'FREQ=DAILY', due_date: '2035-01-01' };
  const calls = {
    queueTodoDeletion: () => todoOutbound.queueTodoDeletion('tasks', mirrored),
    queueTodoDeletions: () => todoOutbound.queueTodoDeletions('tasks', [mirrored]),
    moveShoppingMirror: () => todoOutbound.moveShoppingMirror(mirrored, 1),
    markTodoOutbound: () => todoOutbound.markTodoOutbound('tasks', { ...mirrored, title: 'a' }, { ...mirrored, title: 'b' }),
    recurrenceFollowupTarget: () => todoOutbound.recurrenceFollowupTarget({ id: 1, external_source: 'local', target_caldav_account_id: 999999, target_caldav_list_url: 'https://x.test/l/' }),
    handOverForeignSeries: () => todoOutbound.handOverForeignSeries(series, 2),
    takeBackForeignSeries: () => todoOutbound.takeBackForeignSeries({ id: 3 }, mirrored),
  };
  const Database = /** @type {any} */ (db).constructor;
  const first = new Database(':memory:');
  const second = new Database(':memory:');
  realDb.migrate(first);
  realDb.migrate(second);
  try {
    realDb._setTestDatabase(first);
    for (const call of Object.values(calls)) call();
    realDb._setTestDatabase(second);
    first.close();
    for (const [name, call] of Object.entries(calls)) {
      reads = 0;
      todoOutboundReads = 0;
      assert.doesNotThrow(call, `${name} asked the closed connection`);
      assert.equal(reads, 1, `${name} reads the connection once`);
      assert.equal(todoOutboundReads, 1, `${name} reads it in the wrapper`);
    }
  } finally {
    realDb._resetTestDatabase();
    if (first.open) first.close();
    second.close();
  }
});

test('the immediate outbound attempt reads the connection once, with nothing queued', async () => {
  // It asks every provider for queued deletions, changes and waiting uploads
  // before it loads one; all of that on the connection it read at its start.
  assert.deepEqual(await calendarOutbound.flushOutbound(), { deleted: 0, updated: 0 });
  assert.equal(await readsDuring(() => calendarOutbound.flushOutbound()), 1);
});

test('the immediate outbound attempt asks the current connection, never a held one', async () => {
  // A restore closes the old connection and puts a new one behind db.get(). Each
  // attempt has to ask the connection that is current when it starts: the first
  // one the first, the next one the new one, never a handle held from before.
  const Database = /** @type {any} */ (db).constructor;
  const first = new Database(':memory:');
  const second = new Database(':memory:');
  realDb.migrate(first);
  realDb.migrate(second);
  /** @param {any} handle */
  const countPrepares = (handle) => {
    const counter = { n: 0 };
    const prepare = handle.prepare.bind(handle);
    handle.prepare = (/** @type {string} */ sql) => { counter.n++; return prepare(sql); };
    return counter;
  };
  const onFirst = countPrepares(first);
  const onSecond = countPrepares(second);
  try {
    realDb._setTestDatabase(first);
    assert.deepEqual(await calendarOutbound.flushOutbound(), { deleted: 0, updated: 0 });
    assert.ok(onFirst.n > 0, 'the first attempt asked the first connection');
    realDb._setTestDatabase(second);
    first.close();
    const before = onFirst.n;
    assert.deepEqual(await calendarOutbound.flushOutbound(), { deleted: 0, updated: 0 });
    assert.ok(onSecond.n > 0, 'the next attempt asked the new connection');
    assert.equal(onFirst.n, before, 'the closed connection was not asked again');
  } finally {
    realDb._resetTestDatabase();
    if (first.open) first.close();
    second.close();
  }
});

test('a queued serialized run reads the connection when it starts, not when it queues', async () => {
  /** @type {() => void} */
  let release = () => {};
  const gate = new Promise((resolve) => { release = () => resolve(undefined); });
  reads = 0;
  const first = runSerializedDb('test-queue', 'sync', () => gate);
  const second = runSerializedDb('test-queue', 'flush', (/** @type {unknown} */ conn) => conn);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(reads, 1, 'only the running pass has read');
  release();
  await first;
  assert.equal(await second, realDb.get(), 'the queued pass gets the connection');
  assert.equal(reads, 2, 'it read once, at its start');
});

test('a queued serialized run skips a restore that began while it waited, without reading', async () => {
  /** @type {() => void} */
  let release = () => {};
  const gate = new Promise((resolve) => { release = () => resolve(undefined); });
  reads = 0;
  const first = runSerializedDb('test-restore', 'sync', () => gate);
  const second = runSerializedDb('test-restore', 'flush', () => 'ran');
  await new Promise((resolve) => setImmediate(resolve));
  restoreState.setRestoreRunning(true);
  try {
    release();
    await first;
    assert.notEqual(await second, 'ran', 'the queued pass did not run');
    assert.equal(reads, 1, 'and did not read the connection');
  } finally {
    restoreState.setRestoreRunning(false);
  }
});

test('each holidays sync reads the connection once while refreshing the cache', async (t) => {
  const holidays = await import('../server/services/holidays.js');
  const set = db.prepare(`
    INSERT INTO sync_config (key, value) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `);
  set.run('holiday_country', 'DE');
  set.run('holiday_show_public', '1');
  set.run('holiday_show_school', '0');
  let name = 'First name';
  holidays.__setFetchImpl((/** @type {string} */ url) => {
    const day = new URL(url).searchParams.get('validFrom');
    return Promise.resolve({
      ok: true,
      json: async () => [{ startDate: day, endDate: day, name }],
    });
  });
  t.after(() => holidays.__setFetchImpl(null));

  const count = db.prepare("SELECT COUNT(*) AS n FROM holiday_cache WHERE country = 'DE' AND name = ?");
  assert.equal(await readsDuring(() => holidays.sync(true)), 1);
  assert.ok(count.get(name).n > 0, 'the first run populated the cache');

  name = 'Refreshed name';
  assert.equal(await readsDuring(() => holidays.sync(true)), 1);
  assert.ok(count.get(name).n > 0, 'the next run refreshed the cache');
});
