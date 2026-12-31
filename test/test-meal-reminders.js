/**
 * Test: planned-meal reminders (#1702)
 * Covers:
 *   1. Migration 0334: foreignKeysOff rebuild preserves existing reminders and
 *      notification_deliveries, adds nullable `note`, widens entity_type CHECK
 *      to include 'meal', and installs trg_reminders_meals_ad.
 *   2. API lifecycle (POST/GET/PUT/DELETE/pending/upcoming/dismiss) with
 *      optional note, validation (404 missing meal, 400 too-long note), and
 *      per-user isolation.
 *   3. Cascade cleanup on meal delete (single, scope=future, scope=series).
 *   4. Recurring series: reminder attaches only to the single meal instance.
 *   5. GET /api/v1/meals `has_reminder` flag (per-user, suppressed for
 *      audience=household and without calendar read access).
 *   6. `meals` module switch (disabled_modules) and permission enforcement
 *      (denied module & API token scopes).
 *   7. Notification delivery path (title, body with/without note, deep-link url).
 *
 * Run: node --test test/test-meal-reminders.js
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { join } from 'node:path';
// @ts-expect-error untyped package in test harness
import express from 'express';
// @ts-expect-error untyped package in test harness
import Database from 'better-sqlite3-multiple-ciphers';
import { tempDir } from './tmp-dir.js';

process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret';
process.env.DB_PATH = join(tempDir('yuvomi-meal-reminders-'), 'unused.db');

const { MIGRATIONS, _setTestDatabase } = await import('../server/db.js');
const { default: remindersRouter, VALID_ENTITY_TYPES, SETTABLE_ENTITY_TYPES } = await import('../server/routes/reminders.js');
const { default: mealsRouter } = await import('../server/routes/meals.js');
const { ORIGIN_MODULE } = await import('../server/services/reminder-origins.js');
const { processDueNotifications } = await import('../server/services/notifications.js');
const { createNotificationChannelStore } = await import('../server/services/notification-channels.js');

const V334 = MIGRATIONS.find((m) => m.version === 334);

function buildDb() {
  const database = new Database(':memory:');
  database.pragma('foreign_keys = ON');
  database.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version INTEGER PRIMARY KEY, description TEXT NOT NULL,
    applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')))`);
  for (const m of MIGRATIONS) {
    if (m.foreignKeysOff) database.pragma('foreign_keys = OFF');
    if (typeof m.up === 'function') m.up(database); else database.exec(m.up);
    if (typeof m.afterUp === 'function') m.afterUp(database);
    if (m.foreignKeysOff) database.pragma('foreign_keys = ON');
    database.prepare('INSERT INTO schema_migrations (version, description) VALUES (?, ?)').run(m.version, m.description);
  }
  return database;
}

function buildPreV334Db() {
  const database = new Database(':memory:');
  database.pragma('foreign_keys = ON');
  database.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version INTEGER PRIMARY KEY, description TEXT NOT NULL,
    applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')))`);
  for (const m of MIGRATIONS) {
    if (m.version >= 334) break;
    if (m.foreignKeysOff) database.pragma('foreign_keys = OFF');
    if (typeof m.up === 'function') m.up(database); else database.exec(m.up);
    if (typeof m.afterUp === 'function') m.afterUp(database);
    if (m.foreignKeysOff) database.pragma('foreign_keys = ON');
    database.prepare('INSERT INTO schema_migrations (version, description) VALUES (?, ?)').run(m.version, m.description);
  }
  return database;
}

/** @param {any} database @param {string[]} modules */
function setDisabled(database, modules) {
  database.prepare(`
    INSERT INTO sync_config (key, value) VALUES ('disabled_modules', ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `).run(JSON.stringify(modules));
}

/** @param {any} database */
function freshApp(database) {
  _setTestDatabase(database);
  database.prepare(`
    INSERT INTO sync_config (key, value) VALUES ('household_timezone', 'UTC')
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `).run();
  setDisabled(database, []);

  const app = express();
  app.use(express.json());
  app.use((/** @type {any} */ req, /** @type {any} */ _res, /** @type {any} */ next) => {
    req.session = { userId: Number(req.headers['x-user-id'] || 1) };
    req.authUserId = req.session.userId;
    if (req.headers['x-denied']) {
      const denied = String(req.headers['x-denied']).split(',').filter(Boolean);
      req.sessionModuleAccess = Object.fromEntries(denied.map((m) => [m, 'none']));
    }
    if (req.headers['x-scopes']) {
      req.authScopes = String(req.headers['x-scopes']).split(',').filter(Boolean);
    }
    next();
  });
  app.use('/api/v1/reminders', remindersRouter);
  app.use('/api/v1/meals', mealsRouter);
  app.use((/** @type {any} */ err, /** @type {any} */ _req, /** @type {any} */ res, /** @type {any} */ _next) => {
    res.status(err.status || 500).json({ error: 'Internal server error.' });
  });
  return app;
}

/** @typedef {(method: string, path: string, opts?: { userId?: number, body?: unknown, denied?: string, scopes?: string }) => Promise<{ status: number, body: any }>} CallFn */

/** @param {any} database @param {(call: CallFn) => Promise<void>} fn */
async function withServer(database, fn) {
  const app = freshApp(database);
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const { port } = addr;
  /** @type {CallFn} */
  const call = async (method, path, { userId = 1, body, denied, scopes } = {}) => {
    /** @type {Record<string, string>} */
    const headers = { 'x-user-id': String(userId), connection: 'close' };
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (denied) headers['x-denied'] = denied;
    if (scopes) headers['x-scopes'] = scopes;
    const res = await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  };
  try {
    await fn(call);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

let userSeq = 0;
/** @param {any} database @param {string | null} [name] */
function makeUser(database, name = null) {
  userSeq += 1;
  return Number(database.prepare(
    `INSERT INTO users (username, display_name, password_hash, role) VALUES (?, ?, '$2b$12$x', 'member')`,
  ).run(`mr-u${userSeq}`, name ?? `User ${userSeq}`).lastInsertRowid);
}

/** @param {any} database @param {number} owner @param {{ date?: string, meal_type?: string, title?: string, recurrence_template_id?: number | null }} [overrides] */
function makeMeal(database, owner, overrides = {}) {
  const { date = '2026-12-24', meal_type = 'dinner', title = 'Slow-cooker chili', recurrence_template_id = null } = overrides;
  return Number(database.prepare(`
    INSERT INTO meals (date, meal_type, title, recurrence_template_id, created_by)
    VALUES (?, ?, ?, ?, ?)
  `).run(date, meal_type, title, recurrence_template_id, owner).lastInsertRowid);
}

// --------------------------------------------------------------------------
// 1. Metadata & Migration 0334
// --------------------------------------------------------------------------

test('VALID_ENTITY_TYPES, SETTABLE_ENTITY_TYPES and ORIGIN_MODULE register meal', () => {
  assert.ok(VALID_ENTITY_TYPES.includes('meal'));
  assert.ok(SETTABLE_ENTITY_TYPES.includes('meal'));
  assert.equal(ORIGIN_MODULE.meal, 'meals');
});

test('v334 keeps every reminder, delivery, index and trigger of an existing database and adds the meal ones', () => {
  assert.ok(V334);
  assert.equal(V334.foreignKeysOff, true);
  const database = buildPreV334Db();
  const user = makeUser(database);
  const other = makeUser(database);
  const taskId = Number(database.prepare(
    `INSERT INTO tasks (title, category, status, created_by) VALUES ('Buy herbs', 'General', 'open', ?)`,
  ).run(user).lastInsertRowid);
  const mealId = makeMeal(database, user, { title: 'Beef stew' });
  // One row of every origin the old CHECK allowed, every column filled once.
  // 'event_rule' came after v334 (v336).
  const types = VALID_ENTITY_TYPES.filter((t) => t !== 'meal' && t !== 'event_rule');
  const insert = database.prepare(`
    INSERT INTO reminders (entity_type, entity_id, remind_at, dismissed, created_by, pushed_at, assigned_from)
    VALUES (?, ?, '2026-12-20T09:00:00', ?, ?, ?, ?)
  `);
  types.forEach((/** @type {string} */ type, /** @type {number} */ i) => insert.run(type, type === 'task' ? taskId : i + 100, i % 2, user,
    i % 3 ? null : '2026-12-20T09:00:05Z', i % 4 ? null : other));
  database.prepare(`
    INSERT INTO notification_deliveries (reminder_id, provider, target_key, status, sent_at)
    SELECT id, 'gotify', 'default', 'sent', '2026-12-20T09:00:06Z' FROM reminders
  `).run();

  const rows = () => database.prepare(`SELECT id, entity_type, entity_id, remind_at, dismissed, created_by,
    created_at, pushed_at, assigned_from FROM reminders ORDER BY id`).all();
  const deliveries = () => database.prepare('SELECT * FROM notification_deliveries ORDER BY id').all();
  // Indexes and triggers on the table, and every trigger that writes to it.
  const objects = () => new Map(database.prepare(`
    SELECT name, sql FROM sqlite_master
    WHERE type IN ('index', 'trigger') AND sql IS NOT NULL
      AND (tbl_name = 'reminders' OR sql LIKE '%FROM reminders%')
  `).all().map((/** @type {{ name: string, sql: string }} */ r) => [r.name, r.sql.replace(/\s+/g, ' ')]));
  const columns = () => database.prepare('PRAGMA table_info(reminders)').all();
  const foreignKeys = () => database.prepare('PRAGMA foreign_key_list(reminders)').all();
  // The origins the CHECK allows, read from the table itself rather than from the route's list.
  const origins = () => database.prepare(`SELECT sql FROM sqlite_master WHERE name = 'reminders'`).get().sql
    .match(/entity_type IN \(([^)]*)\)/)[1].split(',').map((/** @type {string} */ v) => v.trim()).sort();
  const before = { rows: rows(), deliveries: deliveries(), objects: objects(), columns: columns(), foreignKeys: foreignKeys(), origins: origins() };
  assert.equal(before.rows.length, types.length);
  assert.equal(before.deliveries.length, types.length);

  database.pragma('foreign_keys = OFF');
  database.exec(V334.up);
  database.pragma('foreign_keys = ON');

  assert.deepEqual(rows(), before.rows);
  assert.deepEqual(deliveries(), before.deliveries);
  assert.deepEqual(columns().slice(0, -1), before.columns);
  assert.equal(columns().at(-1).name, 'note');
  assert.deepEqual(foreignKeys(), before.foreignKeys);
  assert.deepEqual(origins(), [...before.origins, "'meal'"].sort());
  const after = objects();
  assert.deepEqual([...after.keys()].sort(), [...before.objects.keys(), 'trg_reminders_meals_ad'].sort());
  for (const [name, sql] of before.objects) assert.equal(after.get(name), sql, name);
  assert.deepEqual(database.pragma('foreign_key_check'), []);
  assert.equal(database.prepare('SELECT COUNT(*) AS c FROM reminders WHERE note IS NOT NULL').get().c, 0);

  database.prepare(`
    INSERT INTO reminders (entity_type, entity_id, remind_at, created_by, note)
    VALUES ('meal', ?, '2026-12-24T09:00:00', ?, 'Thaw the beef')
  `).run(mealId, user);
  database.prepare('DELETE FROM meals WHERE id = ?').run(mealId);
  assert.equal(database.prepare(`SELECT COUNT(*) AS c FROM reminders WHERE entity_type = 'meal'`).get().c, 0);
});

// --------------------------------------------------------------------------
// 2. API lifecycle, validation, per-user isolation & GET /meals flag
// --------------------------------------------------------------------------

test('meal reminder API lifecycle, validation, per-user isolation and GET /meals has_reminder', async () => {
  const database = buildDb();
  const alice = makeUser(database, 'Alice');
  const bob = makeUser(database, 'Bob');
  const mealId = makeMeal(database, alice, { date: '2026-12-24', title: 'Roast' });

  await withServer(database, async (call) => {
    // Missing meal -> 404
    const missing = await call('POST', '/api/v1/reminders', {
      userId: alice,
      body: { entity_type: 'meal', entity_id: 999999, remind_at: '2026-12-24T09:00:00' },
    });
    assert.equal(missing.status, 404);

    // Note too long -> 400
    const tooLong = await call('POST', '/api/v1/reminders', {
      userId: alice,
      body: { entity_type: 'meal', entity_id: mealId, remind_at: '2026-12-24T09:00:00', note: 'x'.repeat(201) },
    });
    assert.equal(tooLong.status, 400);

    // Create meal reminder with note
    const created = await call('POST', '/api/v1/reminders', {
      userId: alice,
      body: { entity_type: 'meal', entity_id: mealId, remind_at: '2020-01-01T09:00:00', note: '  Thaw the beef  ' },
    });
    assert.equal(created.status, 201);
    assert.equal(created.body.data.entity_type, 'meal');
    assert.equal(created.body.data.entity_id, mealId);
    assert.equal(created.body.data.note, 'Thaw the beef');
    assert.equal(created.body.data.created_by, alice);

    // GET /meals shows has_reminder only to Alice, never to Bob or wall audience
    const aliceWeek = await call('GET', '/api/v1/meals?week=2026-12-24', { userId: alice });
    assert.equal(aliceWeek.status, 200);
    assert.equal(aliceWeek.body.data.find((/** @type {any} */ m) => m.id === mealId).has_reminder, true);

    const bobWeek = await call('GET', '/api/v1/meals?week=2026-12-24', { userId: bob });
    assert.equal(bobWeek.body.data.find((/** @type {any} */ m) => m.id === mealId).has_reminder, false);

    const wallWeek = await call('GET', '/api/v1/meals?week=2026-12-24&audience=household', { userId: alice });
    assert.equal(wallWeek.body.data.find((/** @type {any} */ m) => m.id === mealId).has_reminder, false);

    const noCalWeek = await call('GET', '/api/v1/meals?week=2026-12-24', { userId: alice, denied: 'calendar' });
    assert.equal(noCalWeek.body.data.find((/** @type {any} */ m) => m.id === mealId).has_reminder, false);

    // Pending shows Alice's reminder with title, note, and target_url
    const pending = await call('GET', '/api/v1/reminders/pending', { userId: alice });
    assert.equal(pending.status, 200);
    const row = pending.body.data.find((/** @type {any} */ r) => r.entity_type === 'meal' && r.entity_id === mealId);
    assert.ok(row);
    assert.equal(row.entity_title, 'Roast');
    assert.equal(row.note, 'Thaw the beef');
    assert.equal(row.target_url, `/meals?open=${mealId}&date=2026-12-24`);

    // Household pending stays empty
    const wallPending = await call('GET', '/api/v1/reminders/pending?audience=household', { userId: alice });
    assert.deepEqual(wallPending.body.data, []);

    // Bob does not see Alice's reminder
    const bobGet = await call('GET', `/api/v1/reminders?entity_type=meal&entity_id=${mealId}`, { userId: bob });
    assert.equal(bobGet.body.data, null);

    // Update reminder (empty note -> null)
    const updated = await call('POST', '/api/v1/reminders', {
      userId: alice,
      body: { entity_type: 'meal', entity_id: mealId, remind_at: '2026-12-24T11:30:00', note: '   ' },
    });
    assert.equal(updated.status, 201);
    assert.equal(updated.body.data.remind_at, '2026-12-24T11:30:00');
    assert.equal(updated.body.data.note, null);

    // Delete reminder
    const del = await call('DELETE', `/api/v1/reminders?entity_type=meal&entity_id=${mealId}`, { userId: alice });
    assert.equal(del.status, 204);
    const afterDel = await call('GET', `/api/v1/reminders?entity_type=meal&entity_id=${mealId}`, { userId: alice });
    assert.equal(afterDel.body.data, null);
  });
});

// --------------------------------------------------------------------------
// 3. Cascade cleanup & recurring series (single instance)
// --------------------------------------------------------------------------

test('deleting single meal, scope=future and scope=series removes attached reminders; reminder stays single-instance', async () => {
  const database = buildDb();
  const alice = makeUser(database, 'Alice');

  await withServer(database, async (call) => {
    const createRes = await call('POST', '/api/v1/meals', {
      userId: alice,
      body: { date: '2026-12-07', meal_type: 'dinner', title: 'Taco Monday', repeat_weekly: true },
    });
    assert.equal(createRes.status, 201);
    const m1 = createRes.body.data.id;

    // Materialize week 2 and week 3
    const w2 = await call('GET', '/api/v1/meals?week=2026-12-14', { userId: alice });
    const m2 = w2.body.data.find((/** @type {any} */ m) => m.date === '2026-12-14').id;
    const w3 = await call('GET', '/api/v1/meals?week=2026-12-21', { userId: alice });
    const m3 = w3.body.data.find((/** @type {any} */ m) => m.date === '2026-12-21').id;

    // Attach reminder to m1 only -> m2/m3 do not get it
    await call('POST', '/api/v1/reminders', {
      userId: alice,
      body: { entity_type: 'meal', entity_id: m1, remind_at: '2026-12-07T09:00:00', note: 'Start crockpot' },
    });
    const w1Check = await call('GET', '/api/v1/meals?week=2026-12-07', { userId: alice });
    const w2Check = await call('GET', '/api/v1/meals?week=2026-12-14', { userId: alice });
    assert.equal(w1Check.body.data.find((/** @type {any} */ m) => m.id === m1).has_reminder, true);
    assert.equal(w2Check.body.data.find((/** @type {any} */ m) => m.id === m2).has_reminder, false);

    // Delete m1 (single) -> its reminder is gone
    const del1 = await call('DELETE', `/api/v1/meals/${m1}`, { userId: alice });
    assert.equal(del1.status, 204);
    assert.equal(database.prepare(`SELECT COUNT(*) AS c FROM reminders WHERE entity_type = 'meal' AND entity_id = ?`).get(m1).c, 0);

    // Attach reminders to m2 and m3, then delete future from m2 -> both removed
    await call('POST', '/api/v1/reminders', {
      userId: alice,
      body: { entity_type: 'meal', entity_id: m2, remind_at: '2026-12-14T09:00:00' },
    });
    await call('POST', '/api/v1/reminders', {
      userId: alice,
      body: { entity_type: 'meal', entity_id: m3, remind_at: '2026-12-21T09:00:00' },
    });
    const delFuture = await call('DELETE', `/api/v1/meals/${m2}?scope=future`, { userId: alice });
    assert.equal(delFuture.status, 204);
    assert.equal(database.prepare(`SELECT COUNT(*) AS c FROM reminders WHERE entity_type = 'meal'`).get().c, 0);
  });
});

// --------------------------------------------------------------------------
// 4. Module switch, permissions, token scopes & notification delivery
// --------------------------------------------------------------------------

test('meals module switch and permission enforcement gate meal reminders without deleting them', async () => {
  const database = buildDb();
  const alice = makeUser(database, 'Alice');
  const mealId = makeMeal(database, alice, { date: '2026-12-24', title: 'Slow-cooker chili' });

  await withServer(database, async (call) => {
    const created = await call('POST', '/api/v1/reminders', {
      userId: alice,
      body: { entity_type: 'meal', entity_id: mealId, remind_at: '2000-01-01T09:00:00', note: 'Start crockpot at 11:30' },
    });
    assert.equal(created.status, 201);

    // Denied meals permission -> 403 on write and hidden from pending
    const deniedWrite = await call('POST', '/api/v1/reminders', {
      userId: alice,
      denied: 'meals',
      body: { entity_type: 'meal', entity_id: mealId, remind_at: '2000-01-01T09:00:00' },
    });
    assert.equal(deniedWrite.status, 403);
    const deniedPending = await call('GET', '/api/v1/reminders/pending', { userId: alice, denied: 'meals' });
    assert.deepEqual(deniedPending.body.data, []);

    // Token with calendar:read only (no meals:read) cannot see meal reminder
    const scopedPending = await call('GET', '/api/v1/reminders/pending', { userId: alice, scopes: 'calendar:read' });
    assert.deepEqual(scopedPending.body.data, []);
    const mealsScopedPending = await call('GET', '/api/v1/reminders/pending', { userId: alice, scopes: 'calendar:read,meals:read' });
    assert.equal(mealsScopedPending.body.data.length, 1);

    // Household disabled_modules: ['meals'] skips in /pending without deleting
    setDisabled(database, ['meals']);
    const offPending = await call('GET', '/api/v1/reminders/pending', { userId: alice });
    assert.deepEqual(offPending.body.data, []);
    assert.equal(database.prepare(`SELECT COUNT(*) AS c FROM reminders WHERE entity_type = 'meal' AND entity_id = ?`).get(mealId).c, 1);

    // Delivery also skips while meals is disabled
    /** @type {any[]} */
    const sent = [];
    const store = createNotificationChannelStore({ db: database });
    store.createChannel({
      provider: 'ntfy',
      name: 'Household ntfy',
      enabled: true,
      config: { baseUrl: 'https://ntfy.test', topic: 'family' },
      secrets: {},
    });
    /** @type {any} */
    const providers = {
      ntfy: {
        id: 'ntfy',
        async send(/** @type {any} */ { payload }) { sent.push(payload); return { ok: true, status: 200 }; },
      },
    };
    /** @type {any} */
    const pushService = { async sendPushNotification() { return { sent: 0, expired: [] }; } };
    await processDueNotifications(database, {
      now: new Date('2026-12-24T12:00:00Z'),
      channelStore: store,
      providers,
      pushService,
    });
    assert.equal(sent.length, 0);

    // Re-enabling meals lets the same reminder deliver with title and deep-link URL
    setDisabled(database, []);
    await processDueNotifications(database, {
      now: new Date('2026-12-24T12:00:00Z'),
      channelStore: store,
      providers,
      pushService,
    });
    assert.equal(sent.length, 1);
    assert.equal(sent[0].body, 'Slow-cooker chili', 'the household channel gets the meal, not the note');
    assert.equal(sent[0].url, `/meals?open=${mealId}&date=2026-12-24`);
  });
});

test('the note of a meal reminder reaches only its owner: push and own channel, never a household channel', async () => {
  const database = buildDb();
  _setTestDatabase(database);
  setDisabled(database, []);
  const alice = makeUser(database, 'Alice');
  const mealId = makeMeal(database, alice, { title: 'Lentil soup' });
  database.prepare(`
    INSERT INTO reminders (entity_type, entity_id, remind_at, created_by, note)
    VALUES ('meal', ?, '2026-12-24T09:00:00', ?, 'Thaw the beef')
  `).run(mealId, alice);
  database.prepare(`
    INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth) VALUES (?, 'https://push.test/a', 'k', 'a')
  `).run(alice);
  const store = createNotificationChannelStore({ db: database });
  const channel = { provider: 'ntfy', enabled: true, config: { baseUrl: 'https://ntfy.test', topic: 'x' }, secrets: {} };
  store.createChannel({ ...channel, name: 'household' });
  store.createChannel({ ...channel, name: 'own', scope: 'user', userId: alice });

  /** @type {Record<string, string>} */
  const heard = {};
  await processDueNotifications(database, {
    now: new Date('2026-12-24T12:00:00Z'),
    channelStore: store,
    providers: /** @type {any} */ ({ ntfy: { id: 'ntfy', async send(/** @type {any} */ { channel: to, payload }) { heard[to.name] = payload.body; return { ok: true, status: 200 }; } } }),
    pushService: /** @type {any} */ ({ async sendPushToUser(/** @type {any} */ _db, /** @type {number} */ _user, /** @type {any} */ payload) { heard.push = payload.body; return 1; } }),
  });
  assert.deepEqual(heard, {
    household: 'Lentil soup', own: 'Lentil soup - Thaw the beef', push: 'Lentil soup - Thaw the beef',
  });
});

test('notification delivery omits dash when meal reminder has no note', async () => {
  const database = buildDb();
  _setTestDatabase(database);
  database.prepare(`
    INSERT INTO sync_config (key, value) VALUES ('household_timezone', 'UTC')
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `).run();
  setDisabled(database, []);
  const alice = makeUser(database, 'Alice');
  const mealId = makeMeal(database, alice, { date: '2026-12-24', title: 'Lentil soup' });
  database.prepare(`
    INSERT INTO reminders (entity_type, entity_id, remind_at, created_by)
    VALUES ('meal', ?, '2026-12-24T09:00:00', ?)
  `).run(mealId, alice);

  /** @type {any[]} */
  const sent = [];
  const store = createNotificationChannelStore({ db: database });
  store.createChannel({
    provider: 'ntfy',
    name: 'Household ntfy',
    enabled: true,
    config: { baseUrl: 'https://ntfy.test', topic: 'family' },
    secrets: {},
  });
  await processDueNotifications(database, {
    now: new Date('2026-12-24T12:00:00Z'),
    channelStore: store,
    providers: /** @type {any} */ ({ ntfy: { id: 'ntfy', async send(/** @type {any} */ { payload }) { sent.push(payload); return { ok: true, status: 200 }; } } }),
    pushService: /** @type {any} */ ({ async sendPushNotification() { return { sent: 0, expired: [] }; } }),
  });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].body, 'Lentil soup');
  assert.equal(sent[0].url, `/meals?open=${mealId}&date=2026-12-24`);
});

// --------------------------------------------------------------------------
// 5. A moved or replaced meal
// --------------------------------------------------------------------------

test('moving a meal moves every member\'s reminder by the same days at the same household time', async () => {
  const database = buildDb();
  const alice = makeUser(database, 'Alice');
  const bob = makeUser(database, 'Bob');

  await withServer(database, async (call) => {
    database.prepare(`UPDATE sync_config SET value = 'Europe/Berlin' WHERE key = 'household_timezone'`).run();
    const mealId = makeMeal(database, alice, { date: '2099-03-28' });
    // Alice: 09:00 Berlin the day before (CET). Bob: 11:30 on the day, note kept.
    /** @type {[number, string, string | null][]} */
    const both = [[alice, '2099-03-27T08:00:00', 'Thaw'], [bob, '2099-03-28T10:30:00', null]];
    for (const [userId, remind_at, note] of both) {
      await call('POST', '/api/v1/reminders', { userId, body: { entity_type: 'meal', entity_id: mealId, remind_at, note } });
    }
    database.prepare(`UPDATE reminders SET pushed_at = '2099-01-01T00:00:00Z', dismissed = 1`).run();
    database.prepare(`INSERT INTO notification_deliveries (reminder_id, provider, target_key, status)
      SELECT id, 'ntfy', 'x', 'sent' FROM reminders`).run();
    const rows = () => database.prepare(
      'SELECT created_by, remind_at, note, dismissed, pushed_at FROM reminders ORDER BY created_by').all();

    // Another slot on the same day leaves the reminders alone.
    await call('PUT', `/api/v1/meals/${mealId}`, { body: { meal_type: 'lunch' } });
    assert.equal(rows()[0].dismissed, 1);

    // 28 March -> 4 April 2099 crosses the change to summer time (29 March).
    const moved = await call('PUT', `/api/v1/meals/${mealId}`, { userId: bob, body: { date: '2099-04-04' } });
    assert.equal(moved.status, 200);
    assert.deepEqual(rows(), [
      { created_by: alice, remind_at: '2099-04-03T07:00:00', note: 'Thaw', dismissed: 0, pushed_at: null },
      { created_by: bob, remind_at: '2099-04-04T09:30:00', note: null, dismissed: 0, pushed_at: null },
    ]);
    assert.equal(database.prepare('SELECT COUNT(*) AS c FROM notification_deliveries').get().c, 0);

    // Into the past: the time moves, a sent or dismissed one stays quiet.
    database.prepare(`UPDATE reminders SET pushed_at = '2099-01-01T00:00:00Z', dismissed = 1`).run();
    await call('PUT', `/api/v1/meals/${mealId}`, { body: { date: '2001-04-04' } });
    assert.ok(rows().every((/** @type {any} */ r) => r.remind_at.startsWith('2001-') && r.dismissed === 1 && r.pushed_at));
  });
});

test('one save of a meal keeps its new time and duration and moves the reminder with the day', async () => {
  const database = buildDb();
  await withServer(database, async (call) => {
    const alice = makeUser(database, 'Alice');
    const mealId = makeMeal(database, alice, { date: '2099-12-24' });
    database.prepare(`INSERT INTO reminders (entity_type, entity_id, remind_at, created_by, note)
      VALUES ('meal', ?, '2099-12-23T17:00:00', ?, 'Thaw the beef')`).run(mealId, alice);
    const reminder = () => database.prepare(`SELECT remind_at, note FROM reminders WHERE entity_type = 'meal' AND entity_id = ?`).all(mealId);
    const saved = await call('PUT', `/api/v1/meals/${mealId}`, {
      userId: alice, body: { date: '2099-12-26', start_time: '19:15', duration_minutes: 50 },
    });
    assert.equal(saved.status, 200);
    const row = database.prepare('SELECT date, start_time, duration_minutes FROM meals WHERE id = ?').get(mealId);
    assert.deepEqual({ ...row }, { date: '2099-12-26', start_time: '19:15', duration_minutes: 50 });
    assert.deepEqual(reminder().map((/** @type {any} */ r) => ({ ...r })), [{ remind_at: '2099-12-25T17:00:00', note: 'Thaw the beef' }]);

    // A save of the time alone leaves the day, and with it the reminder, where they are.
    await call('PUT', `/api/v1/meals/${mealId}`, { userId: alice, body: { start_time: '20:00' } });
    const later = database.prepare('SELECT date, start_time, duration_minutes FROM meals WHERE id = ?').get(mealId);
    assert.deepEqual({ ...later }, { date: '2099-12-26', start_time: '20:00', duration_minutes: 50 });
    assert.equal(reminder()[0].remind_at, '2099-12-25T17:00:00');
  });
});

test('a meal replaced by apply-plan takes its reminder with it; other types keep no note', async () => {
  const database = buildDb();
  const alice = makeUser(database, 'Alice');
  const mealId = makeMeal(database, alice, { date: '2026-12-24' });
  const taskId = Number(database.prepare(
    `INSERT INTO tasks (title, category, status, created_by) VALUES ('T', 'General', 'open', ?)`,
  ).run(alice).lastInsertRowid);

  await withServer(database, async (call) => {
    await call('POST', '/api/v1/reminders', { userId: alice, body: { entity_type: 'meal', entity_id: mealId, remind_at: '2026-12-24T09:00:00' } });
    const task = await call('POST', '/api/v1/reminders', { userId: alice, body: { entity_type: 'task', entity_id: taskId, remind_at: '2026-12-24T09:00:00', note: 'ignored' } });
    assert.equal(task.body.data.note, null);

    const applied = await call('POST', '/api/v1/meals/apply-plan', {
      userId: alice,
      body: { replace_existing: true, assignments: [{ date: '2026-12-24', meal_type: 'dinner', title: 'New plan' }] },
    });
    assert.equal(applied.status, 201);
    assert.equal(database.prepare(`SELECT COUNT(*) AS c FROM reminders WHERE entity_type = 'meal'`).get().c, 0);
  });
});

// An open app remembers the ids it has shown (public/reminders.ts), so a reminder
// that is due again after a move has to come back under a new one.
test('a reminder a move puts back into the future comes back as a new, undelivered one', async () => {
  const database = buildDb();
  const alice = makeUser(database, 'Alice');

  await withServer(database, async (call) => {
    const mealId = makeMeal(database, alice, { date: '2099-03-10' });
    const made = await call('POST', '/api/v1/reminders', { userId: alice, body: {
      entity_type: 'meal', entity_id: mealId, remind_at: '2099-03-09T09:00:00', note: 'Thaw' } });
    database.prepare(`UPDATE reminders SET pushed_at = '2099-03-09T09:00:05Z'`).run();

    await call('PUT', `/api/v1/meals/${mealId}`, { body: { date: '2099-03-17' } });
    const now = (await call('GET', `/api/v1/reminders?entity_type=meal&entity_id=${mealId}`, { userId: alice })).body.data;
    assert.notEqual(now.id, made.body.data.id);
    assert.deepEqual(
      [now.remind_at, now.note, now.pushed_at, now.dismissed],
      ['2099-03-16T09:00:00', 'Thaw', null, 0],
    );
  });
});

// Europe/Berlin skips 02:00-03:00 on 29 March 2099. The dialog reads a time in
// that gap as the one an hour later, and the server has to agree with it.
test('a moved reminder that lands in the skipped hour fires after the gap, as in the dialog', async () => {
  const database = buildDb();
  const alice = makeUser(database, 'Alice');

  await withServer(database, async (call) => {
    database.prepare(`UPDATE sync_config SET value = 'Europe/Berlin' WHERE key = 'household_timezone'`).run();
    const mealId = makeMeal(database, alice, { date: '2099-03-28' });
    await call('POST', '/api/v1/reminders', { userId: alice, body: {
      entity_type: 'meal', entity_id: mealId, remind_at: '2099-03-28T01:30:00' } });

    await call('PUT', `/api/v1/meals/${mealId}`, { body: { date: '2099-03-29' } });
    const row = database.prepare('SELECT remind_at FROM reminders').get();
    assert.equal(row.remind_at, '2099-03-29T01:30:00');
  });
});

test('a due meal reminder goes out once by push and stays one row in the app until dismissed', async () => {
  const database = buildDb();
  const alice = makeUser(database, 'Alice');
  const mealId = makeMeal(database, alice, { date: '2026-01-05', title: 'Risotto' });
  database.prepare(`INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth)
    VALUES (?, 'https://push.test/a', 'k', 's')`).run(alice);

  await withServer(database, async (call) => {
    await call('POST', '/api/v1/reminders', { userId: alice, body: {
      entity_type: 'meal', entity_id: mealId, remind_at: '2026-01-05T09:00:00', note: 'Stock' } });

    /** @type {any[]} */
    const pushed = [];
    const run = () => processDueNotifications(database, {
      now: new Date('2026-01-05T12:00:00Z'),
      pushService: /** @type {any} */ ({ async sendPushToUser(/** @type {any} */ _db, /** @type {number} */ userId) {
        pushed.push(userId);
        return { sent: 1, expired: [] };
      } }),
    });
    await run();
    await run();
    assert.equal(pushed.length, 1);

    const pending = async () => (await call('GET', '/api/v1/reminders/pending', { userId: alice })).body.data;
    const [row, ...rest] = await pending();
    assert.deepEqual([row.entity_title, row.target_url, rest.length], ['Risotto', `/meals?open=${mealId}&date=2026-01-05`, 0]);
    await call('PATCH', `/api/v1/reminders/${row.id}/dismiss`, { userId: alice });
    assert.deepEqual(await pending(), []);
  });
});

// Push and channels ask the recipient's own module rights, not the household's.
test('a member who lost the meals module gets no push; the other member does, and nothing is lost', async () => {
  const database = buildDb();
  _setTestDatabase(database);
  setDisabled(database, []);
  const alice = makeUser(database, 'Alice');
  const bob = makeUser(database, 'Bob');
  const mealId = makeMeal(database, alice, { date: '2026-01-05' });
  for (const userId of [alice, bob]) {
    database.prepare(`INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth)
      VALUES (?, ?, 'k', 's')`).run(userId, `https://push.test/${userId}`);
    database.prepare(`INSERT INTO reminders (entity_type, entity_id, remind_at, created_by)
      VALUES ('meal', ?, '2026-01-05T09:00:00', ?)`).run(mealId, userId);
  }
  database.prepare(`INSERT INTO access_permissions (subject_type, subject_id, resource_type, resource_key, access)
    VALUES ('user', ?, 'module', 'meals', 'none')`).run(String(bob));

  /** @type {number[]} */
  const pushed = [];
  const run = () => processDueNotifications(database, {
    now: new Date('2026-01-05T12:00:00Z'),
    pushService: /** @type {any} */ ({ async sendPushToUser(/** @type {any} */ _db, /** @type {number} */ userId) {
      pushed.push(userId);
      return { sent: 1, expired: [] };
    } }),
  });
  await run();
  assert.deepEqual(pushed, [alice]);
  assert.equal(database.prepare('SELECT pushed_at FROM reminders WHERE created_by = ?').get(bob).pushed_at, null);

  database.prepare('DELETE FROM access_permissions').run();
  await run();
  assert.deepEqual(pushed, [alice, bob]);
});
