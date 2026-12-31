/**
 * Test: a housekeeper without billing (rate type `none`, #1704)
 * Purpose: the migration widens the rate check without losing anything; a visit
 *          of such a worker carries no amount and no payment; visits recorded
 *          before the switch keep amount and paid state; switching back charges
 *          nothing afterwards; daily and hourly workers answer as before.
 * Run: npm run test:housekeeping-unbilled
 */

// @ts-expect-error the package ships no type declarations (TS7016)
import Database from 'better-sqlite3-multiple-ciphers';
import { join } from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { tempDir } from './tmp-dir.js';
import { createTasksApp } from './tasks-app.js';

process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret';
process.env.DB_PATH = ':memory:';

const dbmod = await import('../server/db.js');
const { MIGRATIONS, migrate } = dbmod;
const { default: housekeepingRouter } = await import('../server/routes/housekeeping/index.ts');
const { finishedVisitsInMonth } = await import('../server/services/housekeeping-month.js');
const db = dbmod.get();

// --------------------------------------------------------------------------
// Migration
// --------------------------------------------------------------------------
const V = MIGRATIONS.find((m) => m.description === 'Housekeeping: a worker without billing (#1704)');
assert.ok(V, 'the migration is registered');

/** Every object of the schema, the new rate value taken out of the one check that gains it. */
const schemaOf = (/** @type {any} */ database) => database.prepare(
  "SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name"
).all().map((/** @type {any} */ row) => ({
  ...row,
  sql: row.sql?.replace("'daily', 'hourly', 'none'", "'daily', 'hourly'")
    .replace(/^CREATE TABLE "housekeeping_workers"/, 'CREATE TABLE housekeeping_workers') ?? null,
}));

test('migration: the rebuild keeps every row, key, index and trigger of housekeeping_workers', () => {
  const old = new Database(join(tempDir('yuvomi-unbilled-'), 'db.sqlite'));
  old.pragma('foreign_keys = ON');
  migrate(old, MIGRATIONS.filter((m) => m.version < V.version));
  const user = (/** @type {string} */ name) => old.prepare(
    "INSERT INTO users (username, display_name, password_hash, role) VALUES (?, ?, 'x', 'member')"
  ).run(name, name).lastInsertRowid;
  const worker = old.prepare(`
    INSERT INTO housekeeping_workers (user_id, daily_rate, payment_schedule, notes, created_at, updated_at, calendar_color, rate_type, hourly_rate)
    VALUES (?, ?, 'twice_monthly', 'note', '2026-01-01T00:00:00Z', '2026-02-01T00:00:00Z', '#123456', ?, ?)
  `);
  const admin = user('admin');
  const a = worker.run(user('a'), 45, 'daily', 0).lastInsertRowid;
  const b = worker.run(user('b'), 0, 'hourly', 12.5).lastInsertRowid;
  // The highest id is gone: it must not be handed out again after the rebuild.
  const gone = worker.run(user('gone'), 1, 'daily', 0).lastInsertRowid;
  old.prepare('DELETE FROM housekeeping_workers WHERE id = ?').run(gone);
  const visit = old.prepare("INSERT INTO housekeeping_work_sessions (worker_id, check_in, daily_rate, created_by) VALUES (?, '2026-09-01T08:00:00.000Z', 45, ?)");
  visit.run(a, admin);
  visit.run(b, admin);

  const before = {
    schema: schemaOf(old),
    workers: old.prepare('SELECT * FROM housekeeping_workers ORDER BY id').all(),
    visits: old.prepare('SELECT * FROM housekeeping_work_sessions ORDER BY id').all(),
    keys: old.pragma('foreign_key_list(housekeeping_work_sessions)'),
  };
  migrate(old, MIGRATIONS.filter((m) => m.version <= V.version));

  assert.deepEqual(schemaOf(old), before.schema);
  assert.deepEqual(old.prepare('SELECT * FROM housekeeping_workers ORDER BY id').all(), before.workers);
  assert.deepEqual(old.prepare('SELECT * FROM housekeeping_work_sessions ORDER BY id').all(), before.visits);
  assert.deepEqual(old.pragma('foreign_key_list(housekeeping_work_sessions)'), before.keys);
  assert.deepEqual(old.pragma('foreign_key_check'), []);
  assert.equal(old.pragma('foreign_keys', { simple: true }), 1);
  const next = worker.run(user('c'), 0, 'none', 0).lastInsertRowid;
  assert.ok(next > gone, `id ${next} must be above the deleted ${gone}`);
  assert.throws(() => worker.run(user('d'), 0, 'weekly', 0), /CHECK/);
  // The key still points at the rebuilt table, and still acts.
  old.prepare('DELETE FROM housekeeping_workers WHERE id = ?').run(a);
  assert.equal(old.prepare('SELECT worker_id FROM housekeeping_work_sessions ORDER BY id').get().worker_id, null);
  old.close();
});

// --------------------------------------------------------------------------
// Routes
// --------------------------------------------------------------------------
const ADMIN = db.prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES ('boss', 'Boss', 'x', 'admin')").run().lastInsertRowid;
db.prepare("INSERT INTO sync_config (key, value) VALUES ('household_timezone', 'UTC'), ('housekeeping_payment_tasks', '1')").run();

const app = await createTasksApp({
  auth: (/** @type {any} */ req, /** @type {any} */ _res, /** @type {() => void} */ next) => {
    req.authUserId = ADMIN;
    req.authRole = 'admin';
    req.session = { userId: ADMIN, role: 'admin' };
    req.sessionModuleAccess = null;
    next();
  },
  after: [['/api/v1/housekeeping', housekeepingRouter]],
});
const server = app.listen(0, '127.0.0.1');
const base = await new Promise((r) => server.on('listening', () => r(`http://127.0.0.1:${server.address().port}/api/v1/housekeeping`)));
test.after(() => server.close());

/** @param {string} method @param {string} path @param {Record<string, unknown>} [body] */
async function call(method, path, body) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json() };
}

/** @param {Record<string, unknown>} body */
async function save(body) {
  const r = await call('POST', '/worker', { daily_rate: 0, ...body });
  assert.ok(r.status === 200 || r.status === 201, JSON.stringify(r.body));
  return r.body.data;
}
const checkIn = async (/** @type {any} */ worker, extra = {}) => (await call('POST', '/work-sessions/check-in', { worker_id: worker.id, ...extra })).body.data;
const checkOut = async (/** @type {any} */ worker, extra = {}) => (await call('POST', '/work-sessions/check-out', { worker_id: worker.id, ...extra })).body.data;
const stored = (/** @type {number} */ id) => db.prepare('SELECT * FROM housekeeping_work_sessions WHERE id = ?').get(id);
const visits = async (/** @type {any} */ worker) => (await call('GET', `/visits?worker_id=${worker.id}`)).body.data;
const taskCount = () => db.prepare('SELECT COUNT(*) AS n FROM tasks').get().n;
const MONEY = ['daily_rate', 'hourly_rate', 'extras', 'paid_at', 'payment_task_id'];
const assertNoMoney = (/** @type {any} */ session) => {
  for (const key of MONEY) assert.equal(session[key], null, key);
};

test('a worker without billing: no rate is stored, whatever an older client sends', async () => {
  const w = await save({ display_name: 'Nadia', rate_type: 'none', daily_rate: 80, hourly_rate: 9 });
  assert.equal(w.rate_type, 'none');
  assert.equal(w.daily_rate, null);
  assert.equal(w.hourly_rate, null);
  const row = db.prepare('SELECT daily_rate, hourly_rate FROM housekeeping_workers WHERE id = ?').get(w.id);
  assert.deepEqual(row, { daily_rate: 0, hourly_rate: 0 });
  // A negative rate is ignored like any other.
  await save({ id: w.id, display_name: 'Nadia', rate_type: 'none', daily_rate: -1 });
});

test('only workers without billing: the module offers no payments and no amounts', async () => {
  const [w] = (await call('GET', '/workers')).body.data;
  const tasksBefore = taskCount();
  const open = await checkIn(w, { daily_rate: 80, extras: 5 });
  assert.equal(open.rate_type, 'none');
  assertNoMoney(open);
  const done = await checkOut(w, { extras: 7 });
  assertNoMoney(done);
  assert.equal(taskCount(), tasksBefore, 'no payment task');
  assert.equal(stored(done.id).daily_rate, 0);
  assert.equal(stored(done.id).extras, 0);

  const report = await visits(w);
  assert.equal(report.totals, null);
  const [visit] = report.visits;
  assert.equal(visit.total_amount, null);
  assert.equal(visit.can_mark_paid, false);
  assert.equal(visit.can_mark_unpaid, false);
  assert.equal(visit.can_edit, true);

  const paid = await call('POST', `/visits/${done.id}/pay`);
  assert.equal(paid.status, 200);
  assert.equal(stored(done.id).paid_at, null);

  const edited = await call('PUT', `/visits/${done.id}`, { date: done.check_in.slice(0, 10), daily_rate: 80, extras: 3 });
  assert.equal(edited.status, 200);
  assertNoMoney(edited.body.data);
  assert.equal(stored(done.id).daily_rate + stored(done.id).extras, 0);
  // Without any amount at all the edit passes too.
  assert.equal((await call('PUT', `/visits/${done.id}`, { date: done.check_in.slice(0, 10) })).status, 200);

  const detail = (await call('GET', `/visits/${done.id}`)).body.data;
  assert.equal(detail.total_amount, null);
  const dash = (await call('GET', '/dashboard')).body.data;
  assert.equal(dash.pending_payments, null);
  assert.equal(dash.paid_this_month, null);
  assert.equal(dash.monthly_payments, null);
  assert.equal(dash.visits_this_month, 1);
  assert.equal((await call('GET', '/summary')).body.data.default_daily_rate, 0);
});

test('a mix of workers: totals count the billed ones, daily and hourly answer as before', async () => {
  const daily = await save({ display_name: 'Dana', rate_type: 'daily', daily_rate: 45 });
  const hourly = await save({ display_name: 'Hugo', rate_type: 'hourly', hourly_rate: 20 });
  assert.equal(daily.daily_rate, 45);
  assert.equal(daily.hourly_rate, 0);
  const first = await checkIn(daily, { daily_rate: 45, extras: 5 });
  assert.deepEqual(MONEY.map((key) => first[key] !== null), [true, true, true, false, true]);
  await checkOut(daily);
  const report = await visits(daily);
  assert.deepEqual(report.totals, { total: 50, paid: 0, pending: 50 });
  assert.equal(report.visits[0].total_amount, 50);
  assert.equal(report.visits[0].can_mark_paid, true);
  const all = (await call('GET', '/visits')).body.data;
  assert.equal(all.totals.total, 50);
  assert.equal(all.visits.length, 2);

  await checkIn(hourly, { daily_rate: 0 });
  db.prepare("UPDATE housekeeping_work_sessions SET check_in = ? WHERE worker_id = ?")
    .run(new Date(Date.now() - 60 * 60_000).toISOString(), hourly.id);
  assert.equal((await checkOut(hourly)).daily_rate, 20);

  const dash = (await call('GET', '/dashboard')).body.data;
  assert.equal(dash.pending_payments, 70);
  assert.equal(dash.paid_this_month, 0);
  assert.equal(dash.monthly_payments.length, 6);
  // One person's month without a visit: no sums for who is not billed.
  const [nadia] = (await call('GET', '/workers')).body.data.filter((/** @type {any} */ w) => w.rate_type === 'none');
  assert.equal((await call('GET', `/visits?month=2001-01&worker_id=${nadia.id}`)).body.data.totals, null);
  assert.deepEqual((await call('GET', `/visits?month=2001-01&worker_id=${daily.id}`)).body.data.totals, { total: 0, paid: 0, pending: 0 });
  const month = new Date().toISOString().slice(0, 7);
  assert.equal(finishedVisitsInMonth(db, month, 'UTC').unpaid, 70);
});

test('the default rate of the summary skips a worker without billing', async () => {
  // Alphabetically "Ada" comes before "Dana".
  await save({ display_name: 'Ada', rate_type: 'none' });
  assert.equal((await call('GET', '/summary')).body.data.default_daily_rate, 45);
});

test('nobody billed: an earlier rate is no default', async () => {
  const workers = (await call('GET', '/workers')).body.data;
  // Dana's day rate is the latest one recorded.
  assert.equal((await call('GET', '/visits')).body.data.visits.some((/** @type {any} */ v) => v.daily_rate === 45), true);
  for (const w of workers) await save({ id: w.id, display_name: w.display_name, rate_type: 'none' });
  assert.equal((await call('GET', '/summary')).body.data.default_daily_rate, 0);
  for (const w of workers) await save({ ...w, daily_rate: w.daily_rate ?? 0 });
});

test('switching to none keeps recorded visits, switching back charges nothing afterwards', async () => {
  const w = await save({ display_name: 'Sam', rate_type: 'daily', daily_rate: 60 });
  const paidOne = await checkIn(w, { daily_rate: 60 });
  await checkOut(w);
  await call('POST', `/visits/${paidOne.id}/pay`);
  const openOne = await checkIn(w, { daily_rate: 60 });
  await checkOut(w);
  const paidAt = stored(paidOne.id).paid_at;

  await save({ id: w.id, display_name: 'Sam', rate_type: 'none' });
  assert.equal(stored(paidOne.id).paid_at, paidAt);
  assert.equal((await visits(w)).totals.paid, 60);
  assert.equal((await visits(w)).totals.pending, 60);
  // What is still open can still be settled.
  await call('POST', `/visits/${openOne.id}/pay`);
  assert.ok(stored(openOne.id).paid_at);

  const free = await checkIn(w);
  await checkOut(w);
  await save({ id: w.id, display_name: 'Sam', rate_type: 'daily', daily_rate: 60 });
  const report = await visits(w);
  assert.deepEqual(report.totals, { total: 120, paid: 120, pending: 0 });
  const unbilled = report.visits.find((/** @type {any} */ v) => v.id === free.id);
  assert.equal(unbilled.rate_type, 'none');
  assert.equal(unbilled.total_amount, null);
  assert.equal(unbilled.can_mark_paid, false);
});

test('switched while checked in on a day rate: the recorded amount stays', async () => {
  const w = await save({ display_name: 'Ines', rate_type: 'daily', daily_rate: 33 });
  const open = await checkIn(w, { daily_rate: 33 });
  await save({ id: w.id, display_name: 'Ines', rate_type: 'none' });
  const done = await checkOut(w);
  assert.equal(done.rate_type, 'daily');
  assert.equal(done.daily_rate, 33);
  assert.equal(stored(open.id).payment_task_id, open.payment_task_id);
});

test('switched while checked in on an hourly rate: billed at the rate it was begun with', async () => {
  const w = await save({ display_name: 'Omar', rate_type: 'hourly', hourly_rate: 20 });
  const open = await checkIn(w, { daily_rate: 0 });
  assert.ok(open.payment_task_id);
  db.prepare('UPDATE housekeeping_work_sessions SET check_in = ? WHERE id = ?')
    .run(new Date(Date.now() - 60 * 60_000).toISOString(), open.id);
  await save({ id: w.id, display_name: 'Omar', rate_type: 'none' });
  const done = await checkOut(w);
  assert.equal(done.rate_type, 'hourly');
  assert.equal(done.hourly_rate, 20);
  assert.equal(done.minutes_worked, 60);
  assert.equal(done.daily_rate, 20);
  assert.equal(done.payment_task_id, open.payment_task_id);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM tasks WHERE id = ?').get(open.payment_task_id).n, 1);
  // Taking the check-out back and doing it again keeps that rate.
  assert.equal((await call('POST', `/work-sessions/${done.id}/reopen`, {})).status, 200);
  const again = await checkOut(w);
  assert.deepEqual([again.rate_type, again.daily_rate], ['hourly', 20]);
});

test('switched back while checked in: the visit begun without billing stays without', async () => {
  const w = await save({ display_name: 'Lou', rate_type: 'none' });
  await checkIn(w);
  await save({ id: w.id, display_name: 'Lou', rate_type: 'hourly', hourly_rate: 20 });
  const done = await checkOut(w, { extras: 4 });
  assert.equal(done.rate_type, 'none');
  assertNoMoney(done);
  assert.equal(stored(done.id).daily_rate + stored(done.id).extras, 0);
});
