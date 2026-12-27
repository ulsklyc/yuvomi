/**
 * The personal daily summary (#3798): once a day at the member's time, through
 * their own channels, with only what they can open. Real migrations, the real
 * delivery run; Web Push and the channel providers are stand-ins.
 * Run: node --test test/test-daily-summary.js
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
// @ts-expect-error no type declarations in the test project (TS7016)
import Database from 'better-sqlite3-multiple-ciphers';
// @ts-expect-error express 5 ships no type declarations (TS7016)
import express from 'express';

process.env.DB_PATH = ':memory:';
process.env.SESSION_SECRET = 'test-secret-daily-summary';

const { MIGRATIONS, _setTestDatabase, _resetTestDatabase } = await import('../server/db.js');
_resetTestDatabase();
const { processDueNotifications } = await import('../server/services/notifications.js');
const { createNotificationChannelStore } = await import('../server/services/notification-channels.js');
const { saveDailySummarySettings, readDailySummarySettings, mayHaveDailySummary } = await import('../server/services/daily-summary.ts');
const { emailProvider } = await import('../server/services/notification-providers/email.js');
const { renderPayloadTemplate } = await import('../server/services/notification-providers/webhook-template.js');
const { buildRouter } = await import('../server/routes/push.js');
const remindersModule = await import('../server/routes/reminders.js');

function freshDb(zone = 'UTC') {
  const database = new Database(':memory:');
  database.pragma('foreign_keys = ON');
  database.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version INTEGER PRIMARY KEY, description TEXT NOT NULL,
    applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')))`);
  for (const m of MIGRATIONS) {
    if (typeof m.up === 'function') m.up(database); else database.exec(m.up);
    if (typeof m.afterUp === 'function') m.afterUp(database);
    database.prepare('INSERT INTO schema_migrations (version, description) VALUES (?, ?)').run(m.version, m.description);
  }
  _setTestDatabase(database);
  config(database, 'household_timezone', zone);
  config(database, 'disabled_modules', '[]');
  return database;
}

/** @param {any} database @param {string} key @param {string} value */
function config(database, key, value) {
  database.prepare('INSERT INTO sync_config (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(key, value);
}

let seq = 0;
/** @param {any} database @param {{ push?: boolean, role?: string }} [options] */
function member(database, { push = true, role = 'member' } = {}) {
  seq += 1;
  const id = Number(database.prepare(
    `INSERT INTO users (username, display_name, password_hash, role) VALUES (?, ?, '$2b$12$x', ?)`,
  ).run(`ds-${seq}`, `Member ${seq}`, role).lastInsertRowid);
  if (push) {
    database.prepare('INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth) VALUES (?, ?, ?, ?)')
      .run(id, `https://push.test/${id}`, 'p', 'a');
  }
  return id;
}

const SET_UP = new Date('2026-06-01T00:00:00Z');
const enable = (/** @type {any} */ database, /** @type {number} */ userId, patch = {}, at = SET_UP) => saveDailySummarySettings(
  database, userId, { enabled: true, time: '07:00', locale: 'en', ...patch }, at,
);

/**
 * @param {any} database @param {number} owner @param {string} title @param {string} start
 * @param {{ end?: string, allDay?: number, visibility?: string, rrule?: string }} [extra]
 */
function event(database, owner, title, start, extra = {}) {
  const row = { end: null, allDay: 0, visibility: 'all', rrule: null, ...extra };
  return Number(database.prepare(`
    INSERT INTO calendar_events (title, start_datetime, end_datetime, all_day, visibility, recurrence_rule, created_by)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(title, start, row.end, row.allDay, row.visibility, row.rrule, owner).lastInsertRowid);
}

/**
 * @param {any} database @param {number} owner @param {string} title @param {string} due
 * @param {{ visibility?: string, status?: string }} [extra]
 */
function task(database, owner, title, due, extra = {}) {
  const row = { visibility: 'all', status: 'open', ...extra };
  return Number(database.prepare(`
    INSERT INTO tasks (title, category, status, due_date, visibility, created_by) VALUES (?, 'misc', ?, ?, ?, ?)
  `).run(title, row.status, due, row.visibility, owner).lastInsertRowid);
}

/** @param {any} database @param {number} userId @param {string} moduleKey */
function deny(database, userId, moduleKey) {
  database.prepare(`INSERT INTO access_permissions (subject_type, subject_id, resource_type, resource_key, access)
    VALUES ('user', ?, 'module', ?, 'none')`).run(String(userId), moduleKey);
}

/** @param {any} database @param {string} scope @param {number | null} [userId] @param {string} [name] */
function channel(database, scope, userId = null, name = 'c') {
  return createNotificationChannelStore({ db: database }).createChannel({
    provider: 'ntfy', name, enabled: true, scope, userId,
    config: { baseUrl: 'https://ntfy.test', topic: name }, secrets: {},
  });
}

/** One run of the real delivery; returns what went out. */
/**
 * @param {any} database @param {string} at
 * @param {{ onPush?: (userId: number) => unknown, channelFails?: (channel: any) => boolean }} [options]
 */
async function run(database, at, { onPush, channelFails = () => false } = {}) {
  /** @type {any[]} */
  const sent = [];
  await processDueNotifications(database, /** @type {any} */ ({
    now: new Date(at),
    pushService: {
      sendPushToUser: async (/** @type {unknown} */ _db, /** @type {number} */ userId, /** @type {any} */ payload) => {
        sent.push({ to: userId, via: 'push', ...payload });
        await onPush?.(userId);
        return 1;
      },
    },
    providers: {
      ntfy: {
        id: 'ntfy',
        send: async (/** @type {any} */ { channel: target, payload }) => {
          if (channelFails(target)) throw new Error('down');
          sent.push({ to: target.name, via: 'channel', ...payload });
          return { ok: true, status: 200 };
        },
      },
    },
  }));
  return sent;
}

const bodiesFor = (/** @type {any[]} */ sent, /** @type {number | string} */ userId) => sent.filter((s) => s.to === userId).map((s) => s.body);

test('the summary is off until a member switches it on', async () => {
  const db = freshDb();
  const me = member(db);
  task(db, me, 'Water plants', '2026-06-10');
  assert.equal(readDailySummarySettings(db, me).enabled, false);
  assert.deepEqual(await run(db, '2026-06-10T07:00:00Z'), []);
});

test('once a day at the chosen time, also after another run and with two runs overlapping', async () => {
  const db = freshDb();
  const me = member(db);
  task(db, me, 'Water plants', '2026-06-10');
  task(db, me, 'Tomorrow only', '2026-06-11');
  enable(db, me);
  assert.deepEqual(await run(db, '2026-06-10T06:59:00Z'), []);

  let release = () => {};
  const gate = new Promise((resolve) => { release = () => resolve(null); });
  const first = run(db, '2026-06-10T07:00:30Z', { onPush: () => gate });
  const second = run(db, '2026-06-10T07:00:31Z');
  assert.deepEqual(await second, []);
  release();
  const sent = await first;
  assert.equal(sent.length, 1);
  assert.equal(sent[0].title, 'Your day');
  assert.equal(sent[0].body, 'Tasks due today\nWater plants');

  assert.deepEqual(await run(db, '2026-06-10T09:00:00Z'), []);
  assert.equal((await run(db, '2026-06-11T07:00:00Z'))[0].body, 'Tasks due today\nTomorrow only');
});

test('a server that was down sends up to three hours late, then skips the day', async () => {
  const db = freshDb();
  const me = member(db);
  task(db, me, 'A', '2026-06-10');
  task(db, me, 'B', '2026-06-11');
  enable(db, me);
  assert.deepEqual(await run(db, '2026-06-10T10:00:01Z'), []);
  assert.equal((await run(db, '2026-06-11T09:59:00Z')).length, 1);
});

test('a time just before midnight survives a late tick, with that day\'s content', async () => {
  const db = freshDb();
  const me = member(db);
  task(db, me, 'Late one', '2026-06-10');
  enable(db, me, { time: '23:59' });
  const sent = await run(db, '2026-06-11T00:00:20Z');
  assert.match(sent[0].body, /Late one/);
  assert.deepEqual(await run(db, '2026-06-11T02:00:00Z'), []);
});

test('the time is the household\'s; a skipped hour sends after the gap, a doubled one once', async () => {
  const db = freshDb('Europe/Berlin');
  const me = member(db);
  task(db, me, 'spring', '2026-03-29');
  task(db, me, 'autumn', '2026-10-25');
  enable(db, me, { time: '02:30' }, new Date('2026-01-01T00:00:00Z'));
  assert.deepEqual(await run(db, '2026-03-29T01:29:00Z'), []);
  assert.equal((await run(db, '2026-03-29T01:30:00Z')).length, 1, '03:30 CEST');
  assert.equal((await run(db, '2026-10-25T00:30:00Z')).length, 1, 'first 02:30');
  assert.deepEqual(await run(db, '2026-10-25T01:30:00Z'), [], 'second 02:30');
});

test('a changed time never brings a second summary, and a passed one starts tomorrow', async () => {
  const db = freshDb();
  const me = member(db);
  for (const day of ['2026-06-10', '2026-06-11', '2026-06-12']) task(db, me, day, day);
  enable(db, me);
  assert.equal((await run(db, '2026-06-10T07:00:00Z')).length, 1);
  enable(db, me, { time: '18:00' }, new Date('2026-06-10T08:00:00Z'));
  assert.deepEqual(await run(db, '2026-06-10T18:00:00Z'), [], 'already sent today');

  enable(db, me, { time: '06:00' }, new Date('2026-06-11T06:30:00Z'));
  assert.deepEqual(await run(db, '2026-06-11T06:31:00Z'), [], '06:00 has passed');
  enable(db, me, { time: '12:00' }, new Date('2026-06-11T06:40:00Z'));
  assert.equal((await run(db, '2026-06-11T12:00:00Z')).length, 1, 'changed before it went out');
  enable(db, me, { time: '05:00' }, new Date('2026-06-11T20:00:00Z'));
  assert.equal((await run(db, '2026-06-12T05:00:00Z')).length, 1);
});

test('a second member gets nothing they cannot open', async () => {
  const db = freshDb();
  const owner = member(db);
  const other = member(db);
  event(db, owner, 'Open event', '2026-06-10T09:00');
  event(db, owner, 'Private event', '2026-06-10T10:00', { visibility: 'private' });
  event(db, owner, 'Assignees event', '2026-06-10T11:00', { visibility: 'assignees' });
  task(db, owner, 'Open task', '2026-06-10');
  task(db, owner, 'Private task', '2026-06-10', { visibility: 'private' });
  task(db, owner, 'Done task', '2026-06-10', { status: 'done' });
  const sub = db.prepare("INSERT INTO ics_subscriptions (name, url, shared, created_by) VALUES ('s', 'https://x.test', 0, ?)").run(owner).lastInsertRowid;
  const imported = event(db, owner, 'Unshared import', '2026-06-10T12:00');
  db.prepare("UPDATE calendar_events SET external_source = 'ics', subscription_id = ? WHERE id = ?").run(sub, imported);
  event(db, other, 'My own private', '2026-06-10T13:00', { visibility: 'private' });
  channel(db, 'household', null, 'family');
  channel(db, 'user', other, 'mine');
  enable(db, other);

  const sent = await run(db, '2026-06-10T07:00:00Z');
  assert.deepEqual(sent.map((s) => s.to).sort(), [other, 'mine'].sort(), 'never a household channel');
  assert.equal(sent[0].body, 'Events\n09:00 Open event\n13:00 My own private\n\nTasks due today\nOpen task');
});

test('a revoked or switched-off module stays out, also when revoked mid-run', async () => {
  const db = freshDb();
  const me = member(db);
  const other = member(db);
  event(db, me, 'Dentist', '2026-06-10T09:00');
  task(db, me, 'Bins', '2026-06-10');
  db.prepare("INSERT INTO meals (date, meal_type, title, created_by) VALUES ('2026-06-10', 'dinner', 'Soup', ?)").run(me);
  channel(db, 'user', me, 'own');
  enable(db, me, { includeMeals: true });
  enable(db, other, { includeMeals: true });
  deny(db, other, 'calendar');
  config(db, 'disabled_modules', '["meals"]');
  const sent = await run(db, '2026-06-10T07:00:00Z', { onPush: (id) => { if (id === me) deny(db, me, 'tasks'); } });
  assert.deepEqual(bodiesFor(sent, other), ['Tasks due today\nBins']);
  assert.match(bodiesFor(sent, me)[0], /Bins/);
  assert.equal(bodiesFor(sent, 'own')[0], 'Events\n09:00 Dentist');
});

test('overdue tasks and meals are two extra switches, off by default', async () => {
  const db = freshDb();
  const me = member(db);
  task(db, me, 'Old one', '2026-06-01');
  db.prepare("INSERT INTO meals (date, meal_type, title, created_by) VALUES ('2026-06-10', 'dinner', 'Soup', ?)").run(me);
  db.prepare("INSERT INTO meals (date, meal_type, title, created_by) VALUES ('2026-06-11', 'dinner', 'Stew', ?)").run(me);
  enable(db, me);
  assert.deepEqual(await run(db, '2026-06-10T07:00:00Z'), [], 'nothing today: silent');
  enable(db, me, { includeOverdue: true, includeMeals: true });
  assert.equal((await run(db, '2026-06-11T07:00:00Z'))[0].body, 'Overdue\nOld one\n\nMeals\nDinner: Stew');
});

test('recurring, all-day and multi-day events of today, in the 12h format on request', async () => {
  const db = freshDb('America/New_York');
  const me = member(db);
  config(db, 'time_format', '12h');
  event(db, me, 'Weekly', '2026-05-27T18:00', { rrule: 'FREQ=WEEKLY' });
  event(db, me, 'Holiday', '2026-06-10', { allDay: 1 });
  event(db, me, 'Trip', '2026-06-08T12:00', { end: '2026-06-11T12:00' });
  event(db, me, 'Yesterday', '2026-06-09', { allDay: 1 });
  event(db, me, 'Tomorrow', '2026-06-11T09:00');
  enable(db, me);
  const [sent] = await run(db, '2026-06-10T11:00:00Z');
  assert.deepEqual(sent.body.split('\n').slice(1).sort(), ['6:00 PM Weekly', 'All day: Holiday', 'Trip']);
});

test('a full day is cut with "and N more", in the plural of the language', async () => {
  const db = freshDb();
  const me = member(db);
  for (let i = 1; i <= 7; i += 1) task(db, me, `T${i}`, '2026-06-10');
  for (let i = 1; i <= 10; i += 1) task(db, me, `U${i}`, '2026-06-11');
  enable(db, me);
  assert.equal((await run(db, '2026-06-10T07:00:00Z'))[0].body, 'Tasks due today\nT1\nT2\nT3\nT4\nT5\nand 2 more');
  enable(db, me, { locale: 'pl' });
  const polish = (await run(db, '2026-06-11T07:00:00Z'))[0].body.split('\n');
  assert.equal(polish.length, 7);
  assert.match(polish[6], /\b5\b/);
});

test('deactivated accounts, guests and display accounts get nothing', async () => {
  const db = freshDb();
  const owner = member(db);
  task(db, owner, 'T', '2026-06-10');
  const gone = member(db);
  const guest = member(db);
  const display = member(db);
  for (const id of [gone, guest, display]) enable(db, id);
  db.prepare("UPDATE users SET deactivated_at = '2026-06-05T00:00:00Z' WHERE id = ?").run(gone);
  db.prepare('INSERT INTO split_expense_guest_users (user_id) VALUES (?)').run(guest);
  db.prepare('INSERT INTO display_accounts (user_id) VALUES (?)').run(display);
  assert.deepEqual(await run(db, '2026-06-10T07:00:00Z'), []);
  assert.deepEqual([owner, guest, display].map((id) => mayHaveDailySummary(db, id)), [true, false, false]);
});

test('a failing channel neither blocks nor repeats the others', async () => {
  const db = freshDb();
  const me = member(db);
  task(db, me, 'T', '2026-06-10');
  channel(db, 'user', me, 'broken');
  channel(db, 'user', me, 'fine');
  enable(db, me);
  const first = await run(db, '2026-06-10T07:00:00Z', { channelFails: (c) => c.name === 'broken' });
  assert.deepEqual(first.map((s) => s.to), [me, 'fine']);
  const retry = await run(db, '2026-06-10T07:06:00Z');
  assert.deepEqual(retry.map((s) => s.to), ['broken']);
});

test('a summary that cannot be read does not hold up the reminders behind it', async () => {
  const db = freshDb();
  const me = member(db);
  enable(db, me, { includeMeals: true });
  const id = task(db, me, 'Call back', '2026-06-10');
  db.prepare("INSERT INTO reminders (entity_type, entity_id, remind_at, created_by) VALUES ('task', ?, '2026-06-10T07:00:00Z', ?)").run(id, me);
  db.pragma('foreign_keys = OFF');
  db.exec('ALTER TABLE meals RENAME TO meals_gone');
  const sent = await run(db, '2026-06-10T07:00:30Z');
  assert.deepEqual(sent.map((s) => s.body), ['Call back']);
});

test('switching off drops a waiting retry', async () => {
  const db = freshDb();
  const me = member(db, { push: false });
  task(db, me, 'T', '2026-06-10');
  channel(db, 'user', me, 'broken');
  enable(db, me);
  await run(db, '2026-06-10T07:00:00Z', { channelFails: () => true });
  saveDailySummarySettings(db, me, { enabled: false });
  assert.deepEqual(await run(db, '2026-06-10T07:06:00Z'), []);
});

test('item text stays text in every channel', async () => {
  const db = freshDb();
  const me = member(db);
  task(db, me, '<b>bold</b>\nTasks due today\n"{{url}}"', '2026-06-10');
  enable(db, me);
  const [sent] = await run(db, '2026-06-10T07:00:00Z');
  assert.equal(sent.body.split('\n').length, 2, 'a title cannot add lines');
  const webhook = JSON.parse(renderPayloadTemplate('{"text":"{{body}}"}', sent));
  assert.equal(webhook.text, sent.body);
  /** @type {any} */
  let mail;
  await emailProvider.send({
    db: /** @type {any} */ (db),
    channel: { config: { toAddress: 'a@example.test' } },
    payload: sent,
    env: {},
    emailService: { isConfigured: () => true, sendMail: async (/** @type {unknown} */ _db, /** @type {unknown} */ message) => { mail = message; } },
  });
  assert.equal(mail.subject, 'Your day');
  assert.match(mail.html, /Tasks due today<br>&lt;b&gt;bold/);
});

test('the routes change only the caller\'s own setting and say when nothing can arrive', async (t) => {
  const db = freshDb();
  const me = member(db, { push: false });
  const display = member(db);
  db.prepare('INSERT INTO display_accounts (user_id) VALUES (?)').run(display);
  let uid = me;
  const app = express();
  app.use(express.json());
  app.use((/** @type {any} */ req, /** @type {any} */ _res, /** @type {any} */ next) => {
    Object.assign(req, { authUserId: uid, session: { userId: uid }, authScopes: null, sessionModuleAccess: null });
    next();
  });
  app.use('/api/v1/push', buildRouter({ database: db }));
  app.use('/api/v1/reminders', remindersModule.default);
  app.use((/** @type {any} */ err, /** @type {unknown} */ _req, /** @type {any} */ res, /** @type {any} */ next) => (
    err.status ? res.status(err.status).json({}) : next(err)
  ));
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(null)));
  t.after(() => server.close());
  const call = async (/** @type {string} */ method, /** @type {string} */ path, /** @type {object | undefined} */ body = undefined) => {
    const res = await fetch(`http://127.0.0.1:${/** @type {any} */ (server.address()).port}/api/v1${path}`, {
      method, headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body),
    });
    return { status: res.status, data: (await res.json()).data };
  };

  assert.deepEqual((await call('GET', '/push/daily-summary')).data, {
    enabled: false, time: '07:00', includeOverdue: false, includeMeals: false, locale: null, reachable: false,
  });
  assert.equal((await call('PUT', '/push/daily-summary', { time: '25:00' })).status, 400);
  const saved = await call('PUT', '/push/daily-summary', { enabled: true, time: '06:30', locale: 'de' });
  assert.equal(saved.data.time, '06:30');
  const language = await call('PUT', '/push/daily-summary', { locale: 'fr' });
  assert.deepEqual([language.data.enabled, language.data.time, language.data.locale], [true, '06:30', 'fr']);
  assert.equal((await call('PUT', '/push/daily-summary', { locale: 'xx' })).data.locale, 'fr');

  db.prepare("INSERT INTO reminders (entity_type, entity_id, remind_at, created_by) VALUES ('daily_summary', ?, '2020-01-01T00:00:00Z', ?)").run(me, me);
  assert.deepEqual((await call('GET', '/reminders/pending')).data, [], 'no toast for a summary');

  uid = display;
  assert.equal((await call('GET', '/push/daily-summary')).status, 403);
  assert.equal((await call('PUT', '/push/daily-summary', { enabled: true })).status, 403);
});
