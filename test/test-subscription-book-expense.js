/**
 * Test: a subscription that is active but not booked as an expense (#3788)
 * Module: server/routes/subscriptions.js (POST, PUT, renew, undo, the hourly
 *         run), routes/subscription-history.ts, migration 327
 *
 * `enabled` says the subscription runs: overview, reminder, renewal.
 * `book_expense` says its payments are written into the budget. With it off
 * there is no entry, neither expected nor booked, and switching it never
 * creates or loses one that was paid.
 *
 * Run: npm run test:subscription-book-expense
 */

process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret';
process.env.DB_PATH = ':memory:';
delete process.env.FIXER_API_KEY;

import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { createBudgetApp } from './budget-app.js';
import { tempDir } from './tmp-dir.js';

const Database = createRequire(import.meta.url)('better-sqlite3-multiple-ciphers');
const dbmod = await import('../server/db.js');
const { bookDueSubscriptions, _setRatesForTest } = await import('../server/routes/subscriptions.js');
const { MIGRATIONS, migrate } = dbmod;
const db = dbmod.get();

const user = (/** @type {string} */ name) => Number(db.prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES (?, ?, 'x', 'member')").run(name, name).lastInsertRowid);
const ADA = user('ada');
const BOB = user('bob');
const config = (/** @type {string} */ key, /** @type {string} */ value) => db.prepare(`
  INSERT INTO sync_config (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value
`).run(key, value);
config('currency', 'EUR');
config('budget_mode', 'shared');
config('household_timezone', 'UTC');

let actor = ADA;
const app = await createBudgetApp({
  auth: (/** @type {any} */ req, /** @type {any} */ _res, /** @type {() => void} */ next) => {
    req.authUserId = actor; req.authRole = 'member'; req.session = { userId: actor, role: 'member' };
    next();
  },
  after: [['/api/v1/budget/subscriptions', (await import('../server/routes/subscription-history.ts')).default]],
});
const server = app.listen(0, '127.0.0.1');
await new Promise((resolve) => { server.on('listening', () => resolve(undefined)); });
const address = /** @type {import('node:net').AddressInfo} */ (server.address());
test.after(() => { server.close(); });

/** @returns {Promise<{ status: number, body: any }>} */
async function call(/** @type {string} */ method, /** @type {string} */ route, /** @type {unknown} */ body = undefined) {
  const res = await fetch(`http://127.0.0.1:${address.port}/api/v1/budget${route}`, {
    method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: res.headers.get('content-type')?.includes('json') ? JSON.parse(text) : text };
}
const BASE = {
  name: 'Radio', amount: 10, currency: 'EUR', billing_cycle: 'monthly', cycle_interval: 1,
  next_payment_date: '2030-01-15', reminder_enabled: true, reminder_days: 3,
};
/** @returns {Promise<any>} */
async function create(/** @type {Record<string, unknown>} */ fields = {}) {
  const res = await call('POST', '/subscriptions', { ...BASE, book_expense: false, ...fields });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.data;
}
/** @returns {Promise<any>} */
async function put(/** @type {number} */ id, /** @type {Record<string, unknown>} */ fields) {
  const res = await call('PUT', `/subscriptions/${id}`, fields);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return res.body.data;
}
const renew = (/** @type {number} */ id) => call('POST', `/subscriptions/${id}/renew`, {});
const undo = (/** @type {number} */ id, /** @type {any} */ renewed) => call('POST', `/subscriptions/${id}/renew/undo`, renewed.body.undo);
const row = (/** @type {number} */ id) => /** @type {any} */ (db.prepare('SELECT * FROM budget_subscriptions WHERE id = ?').get(id));
/** Every subscription entry as "day amount". */
const entries = () => /** @type {any[]} */ (db.prepare(
  "SELECT date, amount FROM budget_entries WHERE category = 'subscriptions' ORDER BY date, id",
).all()).map((entry) => `${entry.date} ${entry.amount}`);
const reminder = (/** @type {number} */ id) => /** @type {any} */ (db.prepare("SELECT remind_at FROM reminders WHERE entity_type = 'subscription' AND entity_id = ?").get(id))?.remind_at;
const run = (/** @type {string} */ iso) => bookDueSubscriptions(new Date(iso));
const summary = async () => (await call('GET', '/subscriptions')).body.data.summary;

test.afterEach(() => {
  actor = ADA;
  config('budget_mode', 'shared');
  config('currency', 'EUR');
  _setRatesForTest(null);
  db.prepare('DELETE FROM budget_subscriptions').run();
  db.prepare('DELETE FROM budget_entries').run();
  db.prepare('DELETE FROM budget_accounts').run();
});

test('migration 327: every stored subscription keeps booking, paused and completed ones too', () => {
  const version = MIGRATIONS.find((m) => m.description.includes('#3788'))?.version ?? 0;
  assert.equal(version, 327);
  const old = new Database(join(tempDir('yuvomi-bookexpense-'), 'db.sqlite'));
  migrate(old, MIGRATIONS.filter((m) => m.version < version));
  const owner = old.prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES ('a', 'A', 'x', 'member')").run().lastInsertRowid;
  const add = old.prepare(`
    INSERT INTO budget_subscriptions (name, amount, currency, billing_cycle, next_payment_date, enabled, completed_at, created_by)
    VALUES (?, 1, 'EUR', 'monthly', '2030-01-01', ?, ?, ?)
  `);
  add.run('active', 1, null, owner);
  add.run('paused', 0, null, owner);
  add.run('completed', 0, '2029-01-01T00:00:00Z', owner);
  migrate(old, MIGRATIONS);
  assert.deepEqual(old.prepare('SELECT name, enabled, book_expense FROM budget_subscriptions ORDER BY id').all(), [
    { name: 'active', enabled: 1, book_expense: 1 },
    { name: 'paused', enabled: 0, book_expense: 1 },
    { name: 'completed', enabled: 0, book_expense: 1 },
  ]);
  old.close();
});

test('not booked: counted and reminded like any active one, without an entry', async () => {
  const sub = await create();
  assert.equal(sub.book_expense, false);
  assert.equal(sub.enabled, true);
  assert.equal(sub.status, 'active');
  assert.deepEqual(entries(), []);
  assert.equal(reminder(sub.id), '2030-01-12T09:00:00Z'.slice(0, reminder(sub.id).length));
  const totals = await summary();
  assert.equal(totals.active_count, 1);
  assert.equal(totals.monthly_total, 10);
});

test('a create and a PUT without the field: booked by default, the stored choice kept', async () => {
  const plain = await call('POST', '/subscriptions', { ...BASE, name: 'Old client' });
  assert.equal(plain.body.data.book_expense, true);
  assert.deepEqual(entries(), ['2030-01-15 -10']);
  const sub = await create();
  const saved = await put(sub.id, { name: 'Renamed' });
  assert.equal(saved.book_expense, false);
  assert.deepEqual(entries(), ['2030-01-15 -10']);
  assert.equal((await call('POST', '/subscriptions', { ...BASE, book_expense: 'no' })).status, 400);
});

test('no projection into the budget: month, summary, export and plans leave it out', async () => {
  await create();
  for (const month of ['2030-01', '2030-02', '2030-03']) {
    assert.deepEqual((await call('GET', `?month=${month}`)).body.data, [], month);
    const totals = (await call('GET', `/summary?month=${month}`)).body.data;
    assert.equal(totals.expenses, 0, month);
    assert.equal(totals.pending.count, 0, month);
    assert.deepEqual(totals.byCategory, [], month);
    assert.ok(!(await call('GET', `/export?month=${month}`)).body.includes('Radio'), month);
    assert.ok(!JSON.stringify((await call('GET', `/plans?month=${month}`)).body.data).includes('subscriptions'), month);
  }
  assert.equal((await summary()).monthly_total, 10);
});

test('switching off removes only the expected entry; on again writes the next one, nothing in between', async () => {
  const sub = await create({ book_expense: true });
  assert.equal((await renew(sub.id)).status, 200);
  assert.deepEqual(entries(), ['2030-01-15 -10', '2030-02-15 -10']);
  await put(sub.id, { book_expense: false });
  assert.deepEqual(entries(), ['2030-01-15 -10']);
  assert.equal(row(sub.id).budget_entry_id, null);
  assert.equal((await renew(sub.id)).status, 200);
  assert.equal((await renew(sub.id)).status, 200);
  assert.deepEqual(entries(), ['2030-01-15 -10']);
  await put(sub.id, { book_expense: true });
  assert.deepEqual(entries(), ['2030-01-15 -10', '2030-04-15 -10']);
  assert.equal(row(sub.id).occurrences_done, 3);
});

test('booked again with an old date and automatic renewal: the time in between is not booked', async () => {
  const sub = await create({ auto_renew: true });
  // The server was off: the stored date lies far back and the run has not been there yet.
  db.prepare("UPDATE budget_subscriptions SET next_payment_date = '2020-01-15' WHERE id = ?").run(sub.id);
  const saved = await put(sub.id, { book_expense: true });
  assert.ok(saved.next_payment_date > '2026-01-01', saved.next_payment_date);
  assert.deepEqual(entries(), [`${saved.next_payment_date} -10`]);
});

test('an old date without booking is not asked about: the first due date from today, nothing counted', async () => {
  const sub = await create({ auto_renew: true, next_payment_date: '2020-01-15', missed: 'book' });
  assert.ok(sub.next_payment_date > '2026-01-01', sub.next_payment_date);
  assert.equal(sub.occurrences_done, 0);
  assert.deepEqual(entries(), []);
});

test('the hourly run moves the date and counts, writes nothing and asks for no rate', async () => {
  let asked = 0;
  _setRatesForTest(async () => { asked += 1; return { rates: {} }; });
  const account = db.prepare("INSERT INTO budget_accounts (name, currency, created_by) VALUES ('USD', 'USD', ?)").run(ADA).lastInsertRowid;
  const sub = await create({ auto_renew: true, account_id: Number(account), end_type: 'after_count', occurrence_count: 3 });
  assert.deepEqual(await run('2030-02-20T12:00:00Z'), { booked: 2, failed: 0 });
  assert.equal(row(sub.id).next_payment_date, '2030-03-15');
  assert.equal(row(sub.id).occurrences_done, 2);
  assert.equal(reminder(sub.id).slice(0, 10), '2030-03-12');
  assert.deepEqual(await run('2030-03-20T12:00:00Z'), { booked: 1, failed: 0 });
  assert.ok(row(sub.id).completed_at);
  assert.equal(reminder(sub.id), undefined);
  assert.deepEqual(entries(), []);
  assert.equal(asked, 0);
});

test('renewed by hand without a rate, and taken back', async () => {
  const account = db.prepare("INSERT INTO budget_accounts (name, currency, created_by) VALUES ('USD', 'USD', ?)").run(ADA).lastInsertRowid;
  const sub = await create({ currency: 'CHF', account_id: Number(account), end_type: 'after_count', occurrence_count: 1 });
  const renewed = await renew(sub.id);
  assert.equal(renewed.status, 200, JSON.stringify(renewed.body));
  assert.equal(renewed.body.data.status, 'completed');
  assert.equal(renewed.body.data.occurrences_done, 1);
  assert.deepEqual(entries(), []);
  const back = await undo(sub.id, renewed);
  assert.equal(back.status, 200, JSON.stringify(back.body));
  assert.equal(back.body.data.status, 'active');
  assert.equal(back.body.data.next_payment_date, '2030-01-15');
  assert.equal(back.body.data.occurrences_done, 0);
  assert.deepEqual(entries(), []);
});

test('no undo after booking was switched in between: no entry appears or goes', async () => {
  // Paid with booking on, then switched off: the paid entry stays where it is.
  const booked = await create({ book_expense: true, end_type: 'after_count', occurrence_count: 1 });
  const first = await renew(booked.id);
  await put(booked.id, { book_expense: false });
  const refused = await undo(booked.id, first);
  assert.equal(refused.status, 409);
  assert.equal(refused.body.reason, 'subscriptions_renew_undo_stale');
  assert.deepEqual(entries(), ['2030-01-15 -10']);
  db.prepare('DELETE FROM budget_entries').run();

  // Renewed without booking, then switched on: the entry of the next payment stays.
  const open = await create({ end_type: 'after_count', occurrence_count: 1 });
  const second = await renew(open.id);
  await put(open.id, { book_expense: true, enabled: true, end_type: 'never' });
  assert.equal((await undo(open.id, second)).status, 409);
  assert.deepEqual(entries(), ['2030-02-15 -10']);
});

test('account moved, its currency changed, archived, household currency changed: no entry comes back', async () => {
  const account = Number(db.prepare("INSERT INTO budget_accounts (name, created_by) VALUES ('Giro', ?)").run(ADA).lastInsertRowid);
  const sub = await create();
  await put(sub.id, { account_id: account });
  for (const change of [{ currency: 'USD' }, { archived: true }]) {
    const res = await call('PUT', `/accounts/${account}`, { name: 'Giro', ...change });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.deepEqual(entries(), [], JSON.stringify(change));
  }
  assert.equal((await call('DELETE', `/accounts/${account}`)).status, 204);
  config('currency', 'CHF');
  await put(sub.id, { name: 'After the currency' });
  assert.deepEqual(entries(), []);
});

test('earlier payments are refused while nothing is booked', async () => {
  const sub = await create();
  const range = { from: '2025-01-01', to: '2025-04-30', amount: 10, currency: 'EUR' };
  for (const route of ['history/preview', 'history']) {
    const res = await call('POST', `/subscriptions/${sub.id}/${route}`, route === 'history'
      ? { ...range, booking_currency: 'EUR', account_id: null, rows: [{ date: '2025-01-15', status: 'paid', shown: 'new', counted: false }] } : range);
    assert.equal(res.status, 409, route);
    assert.equal(res.body.reason, 'subscriptions_history_not_booked');
  }
  assert.deepEqual(entries(), []);
  assert.equal(row(sub.id).occurrences_done, 0);
});

test('personal mode: a second member sees no private one and cannot switch its booking', async () => {
  config('budget_mode', 'personal');
  const mine = await create({ visibility: 'private' });
  const shared = await create({ name: 'Shared', visibility: 'shared' });
  actor = BOB;
  const listed = (await call('GET', '/subscriptions')).body.data.subscriptions.map((/** @type {any} */ s) => s.name);
  assert.deepEqual(listed, ['Shared']);
  assert.equal((await call('PUT', `/subscriptions/${mine.id}`, { book_expense: true })).status, 403);
  assert.equal((await call('PUT', `/subscriptions/${shared.id}`, { book_expense: true })).status, 403);
  assert.equal(row(mine.id).book_expense, 0);
  assert.deepEqual((await call('GET', '?month=2030-01')).body.data, []);
  assert.deepEqual(entries(), []);
});

test('booked again: a payment counted without booking is left out and named as counted', async () => {
  const sub = await create({ next_payment_date: '2025-09-15', end_type: 'after_count', occurrence_count: 12 });
  await renew(sub.id);
  await renew(sub.id);
  const third = await renew(sub.id);
  assert.equal((await undo(sub.id, third)).status, 200);
  await put(sub.id, { book_expense: true });
  const range = { from: '2025-09-01', to: '2025-11-30', amount: 10, currency: 'EUR' };
  const preview = (await call('POST', `/subscriptions/${sub.id}/history/preview`, range)).body.data;
  assert.deepEqual(preview.rows.map((/** @type {any} */ r) => `${r.date} ${r.status}`),
    ['2025-09-15 counted', '2025-10-15 counted']);
  assert.ok(preview.rows.every((/** @type {any} */ r) => r.counted === true));
  assert.equal(row(sub.id).occurrences_done, 2);
  // The undone third renewal took its record back.
  assert.deepEqual(db.prepare('SELECT due_date FROM subscription_unbooked_payments ORDER BY due_date').pluck().all(),
    ['2025-09-15', '2025-10-15']);
});

test('a day counted without booking is counted once, also when the date is set back', async () => {
  const SET = { next_payment_date: '2025-09-15', end_type: 'after_count', occurrence_count: 12 };
  const sub = await create(SET);
  await renew(sub.id);
  await put(sub.id, { next_payment_date: '2025-09-15' });
  const again = await renew(sub.id);
  assert.deepEqual([row(sub.id).occurrences_done, row(sub.id).next_payment_date], [1, '2025-10-15']);
  // Taking back the second one leaves the first one counted and remembered.
  assert.equal((await undo(sub.id, again)).status, 200);
  assert.deepEqual([row(sub.id).occurrences_done, row(sub.id).next_payment_date], [1, '2025-09-15']);
  await renew(sub.id);
  assert.equal(row(sub.id).occurrences_done, 1);
});

test('booked again with the date set back: the day gets its entry and is not counted again', async () => {
  const sub = await create({ next_payment_date: '2025-09-15', end_type: 'after_count', occurrence_count: 2 });
  await renew(sub.id);
  await put(sub.id, { next_payment_date: '2025-09-15', book_expense: true });
  const booked = await renew(sub.id);
  assert.equal(booked.body.data.status, 'active');
  assert.equal(row(sub.id).occurrences_done, 1);
  assert.deepEqual(entries(), ['2025-09-15 -10', '2025-10-15 -10']);
  const back = await undo(sub.id, booked);
  assert.equal(back.status, 200, JSON.stringify(back.body));
  assert.deepEqual([row(sub.id).occurrences_done, row(sub.id).next_payment_date], [1, '2025-09-15']);
  assert.deepEqual(entries(), ['2025-09-15 -10']);
  // The hourly run books it the same way.
  await put(sub.id, { auto_renew: true, missed: 'book' });
  await run('2025-09-20T12:00:00Z');
  assert.equal(row(sub.id).occurrences_done, 1);
  assert.deepEqual(entries(), ['2025-09-15 -10', '2025-10-15 -10']);
});

test('a counted day booked after a February stays counted once its entry is deleted (#4111)', async () => {
  const sub = await create({ next_payment_date: '2025-01-31', end_type: 'after_count', occurrence_count: 5 });
  await renew(sub.id);
  assert.equal(row(sub.id).occurrences_done, 1);
  await put(sub.id, { book_expense: true });
  const range = { from: '2025-01-01', to: '2025-01-31', amount: 10, currency: 'EUR' };
  const { rows } = (await call('POST', `/subscriptions/${sub.id}/history/preview`, range)).body.data;
  assert.deepEqual(rows.map((/** @type {any} */ r) => `${r.date} ${r.status}`), ['2025-01-28 counted']);
  const booked = await call('POST', `/subscriptions/${sub.id}/history`, { ...range, booking_currency: 'EUR', account_id: null,
    rows: rows.map((/** @type {any} */ r) => ({ date: r.date, status: 'paid', shown: r.status, counted: r.counted === true })) });
  assert.equal(booked.status, 200, JSON.stringify(booked.body));
  assert.equal(row(sub.id).occurrences_done, 1);
  db.prepare("DELETE FROM budget_entries WHERE date = '2025-01-28'").run();
  await put(sub.id, { next_payment_date: '2025-01-28', book_expense: true });
  const again = await renew(sub.id);
  assert.equal(again.status, 200, JSON.stringify(again.body));
  assert.equal(row(sub.id).occurrences_done, 1);
});

test('a normally booked payment stays counted once its entry is deleted (#4135)', async () => {
  const sub = await create({ next_payment_date: '2025-09-15', end_type: 'after_count', occurrence_count: 5, book_expense: true });
  const renewed = await renew(sub.id);
  assert.equal(renewed.status, 200, JSON.stringify(renewed.body));
  assert.equal(row(sub.id).occurrences_done, 1);
  const [paid] = /** @type {any[]} */ (db.prepare("SELECT id FROM budget_entries WHERE date = '2025-09-15'").all());
  assert.ok(paid);
  const deleted = await call('DELETE', `/${paid.id}`);
  assert.equal(deleted.status, 204, JSON.stringify(deleted.body));
  await put(sub.id, { next_payment_date: '2025-09-15' });
  const again = await renew(sub.id);
  assert.equal(again.status, 200, JSON.stringify(again.body));
  assert.equal(row(sub.id).occurrences_done, 1);
});

test('booked again after a February: the 31st that was counted is not offered as missing', async () => {
  const sub = await create({ next_payment_date: '2025-01-31', end_type: 'after_count', occurrence_count: 12 });
  for (let i = 0; i < 3; i += 1) await renew(sub.id);
  await put(sub.id, { book_expense: true });
  const { rows } = (await call('POST', `/subscriptions/${sub.id}/history/preview`, { from: '2025-01-01', to: '2025-04-20', amount: 10, currency: 'EUR' })).body.data;
  assert.deepEqual(rows.map((/** @type {any} */ r) => `${r.date} ${r.status}`), ['2025-01-28 counted', '2025-02-28 counted', '2025-03-28 counted']);
  assert.ok(rows.every((/** @type {any} */ r) => r.counted === true));
});

test('moved to an account in another currency while booking is switched off: no rate is needed', async () => {
  const account = Number(db.prepare("INSERT INTO budget_accounts (name, currency, created_by) VALUES ('USD', 'USD', ?)").run(ADA).lastInsertRowid);
  const sub = await create({ book_expense: true });
  let asked = 0;
  _setRatesForTest(async () => { asked += 1; return { rates: {} }; });
  const saved = await put(sub.id, { account_id: account, book_expense: false });
  assert.deepEqual([saved.account_id, saved.book_expense, asked], [account, false, 0]);
  assert.deepEqual(entries(), []);
});

test('earlier payments book a counted day on purpose, without counting it or using up what is left', async () => {
  const sub = await create({ next_payment_date: '2025-09-15', end_type: 'after_count', occurrence_count: 3 });
  await renew(sub.id);
  await renew(sub.id);
  await put(sub.id, { book_expense: true });
  const range = { from: '2025-08-01', to: '2025-10-31', amount: 10, currency: 'EUR' };
  const shown = async () => (await call('POST', `/subscriptions/${sub.id}/history/preview`, range)).body.data;
  const { rows, remaining } = await shown();
  assert.deepEqual([rows.map((/** @type {any} */ r) => `${r.date} ${r.status} ${r.counted === true}`), remaining],
    [['2025-08-15 new false', '2025-09-15 counted true', '2025-10-15 counted true'], 1]);
  const res = await call('POST', `/subscriptions/${sub.id}/history`, { ...range, booking_currency: 'EUR', account_id: null,
    rows: rows.map((/** @type {any} */ r) => ({ date: r.date, status: r.date === '2025-08-15' ? 'skip' : 'paid', shown: r.status, counted: r.counted === true })) });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.deepEqual([res.body.data.created, row(sub.id).occurrences_done, res.body.data.subscription.status], [2, 2, 'active']);
  assert.deepEqual((await shown()).rows.map((/** @type {any} */ r) => r.status), ['new', 'existing', 'existing']);
  // Deleted from the budget it can be booked again, still without a second count.
  db.prepare("DELETE FROM budget_entries WHERE date = '2025-09-15'").run();
  assert.deepEqual((await shown()).rows[1], { date: '2025-09-15', status: 'counted', counted: true });
});

test('the question about missed payments names what the run books, with counted days among them', async () => {
  const { missedPaymentsToBook } = await import('../server/utils/interval-date.js');
  const sub = await create({ next_payment_date: '2025-09-15', end_type: 'after_count', occurrence_count: 3 });
  await renew(sub.id);
  await renew(sub.id);
  const [listed] = (await call('GET', '/subscriptions')).body.data.subscriptions;
  assert.deepEqual(listed.counted_days, ['2025-09-15', '2025-10-15']);
  const asked = missedPaymentsToBook('2025-09-15', 'monthly', 1, '2025-12-28', { left: 3 - listed.occurrences_done, paid: listed.paid_days, counted: listed.counted_days });
  await put(sub.id, { next_payment_date: '2025-09-15', book_expense: true, auto_renew: true, missed: 'book' });
  await run('2025-12-28T12:00:00Z');
  assert.equal(row(sub.id).occurrences_done, 3);
  assert.deepEqual(entries(), ['2025-09-15 -10', '2025-10-15 -10', '2025-11-15 -10']);
  assert.equal(asked, 3);
});

test('switched twice in between: the undo takes back its own renewal and never one that was booked since', async () => {
  const booked = await create({ book_expense: true });
  const first = await renew(booked.id);
  await put(booked.id, { book_expense: false });
  await put(booked.id, { book_expense: true });
  assert.equal((await undo(booked.id, first)).status, 409);
  assert.equal(entries()[0], '2030-01-15 -10');
  db.prepare('DELETE FROM budget_subscriptions').run();
  db.prepare('DELETE FROM budget_entries').run();

  const open = await create();
  const second = await renew(open.id);
  await put(open.id, { book_expense: true });
  await put(open.id, { book_expense: false });
  assert.equal((await undo(open.id, second)).status, 200);
  assert.deepEqual([row(open.id).occurrences_done, row(open.id).next_payment_date], [0, '2030-01-15']);

  // Counted without booking, then booked by the hourly run: the old token takes nothing back.
  const late = await create({ next_payment_date: '2025-09-15' });
  const third = await renew(late.id);
  await put(late.id, { next_payment_date: '2025-09-15', book_expense: true, auto_renew: true, missed: 'book' });
  await run('2025-09-20T12:00:00Z');
  await put(late.id, { book_expense: false });
  assert.equal((await undo(late.id, third)).status, 409);
  assert.equal(row(late.id).occurrences_done, 1);
});

test('a paused one renewed by hand counts its day once too', async () => {
  const sub = await create({ book_expense: true, enabled: false, end_type: 'after_count', occurrence_count: 12 });
  const first = await renew(sub.id);
  assert.equal((await undo(sub.id, first)).status, 200);
  assert.equal(row(sub.id).occurrences_done, 0);
  await renew(sub.id);
  await put(sub.id, { enabled: true, next_payment_date: '2030-01-15' });
  await renew(sub.id);
  assert.equal(row(sub.id).occurrences_done, 1);
  assert.deepEqual(entries(), ['2030-01-15 -10', '2030-02-15 -10']);
});

/** The payments dialog on this subscription: what it shows, and booking `days` of it. */
const RANGE_2025 = { from: '2025-01-01', to: '2025-04-20', amount: 10, currency: 'EUR' };
const shownRows = async (/** @type {number} */ id, /** @type {object} */ range = {}) =>
  (await call('POST', `/subscriptions/${id}/history/preview`, { ...RANGE_2025, ...range })).body.data.rows;
const bookRows = (/** @type {number} */ id, /** @type {any[]} */ rows, /** @type {string[]} */ days, /** @type {object} */ range = {}) =>
  call('POST', `/subscriptions/${id}/history`, { ...RANGE_2025, ...range, booking_currency: 'EUR', account_id: null,
    rows: rows.filter((r) => r.status !== 'existing').map((r) => ({ date: r.date, status: days.includes(r.date) ? 'paid' : 'skip', shown: r.status, counted: r.counted === true })) });
const asText = (/** @type {any[]} */ rows) => rows.map((r) => `${r.date} ${r.status} ${r.counted === true}`);

test('a counted day booked afterwards on the day of the rhythm: the old undo takes nothing back', async () => {
  const sub = await create({ book_expense: true, enabled: false, next_payment_date: '2025-01-31', end_type: 'after_count', occurrence_count: 5 });
  const first = await renew(sub.id);
  const rows = await shownRows(sub.id, { to: '2025-02-10' });
  assert.deepEqual(asText(rows), ['2025-01-28 counted true']);
  assert.equal((await bookRows(sub.id, rows, ['2025-01-28'], { to: '2025-02-10' })).status, 200);
  assert.equal(row(sub.id).occurrences_done, 1);
  assert.equal((await undo(sub.id, first)).status, 409);
  assert.deepEqual([row(sub.id).occurrences_done, row(sub.id).next_payment_date], [1, '2025-02-28']);
  assert.deepEqual(entries(), ['2025-01-28 -10']);
});

test('a counted day that has an entry after all says so, not that nothing is booked', async () => {
  // Entered by hand while booking was off.
  const sub = await create({ next_payment_date: '2025-02-15' });
  await renew(sub.id);
  db.prepare("INSERT INTO budget_entries (title, amount, category, date, created_by, owner_id) VALUES ('Radio', -10, 'subscriptions', '2025-02-15', ?, ?)").run(ADA, ADA);
  await put(sub.id, { book_expense: true });
  assert.deepEqual(asText(await shownRows(sub.id, { from: '2025-02-01', to: '2025-02-28' })), ['2025-02-15 similar true']);
  db.prepare('DELETE FROM budget_entries').run();

  // Booked afterwards on the 28th, then the next payment corrected to the 31st.
  const end = await create({ name: 'Month end', next_payment_date: '2025-01-31' });
  await renew(end.id);
  await renew(end.id);
  await put(end.id, { book_expense: true });
  const rows = await shownRows(end.id, { to: '2025-01-31' });
  assert.equal((await bookRows(end.id, rows, ['2025-01-28'], { to: '2025-01-31' })).status, 200);
  await put(end.id, { next_payment_date: '2025-03-31' });
  assert.deepEqual(asText(await shownRows(end.id, { to: '2025-01-31' })), ['2025-01-31 similar true']);
});

test('a row that is no longer counted since the preview is asked about again', async () => {
  const sub = await create({ next_payment_date: '2025-01-31', end_type: 'after_count', occurrence_count: 5 });
  await renew(sub.id);
  await put(sub.id, { book_expense: true });
  const rows = await shownRows(sub.id, { to: '2025-01-31' });
  assert.deepEqual(asText(rows), ['2025-01-28 counted true']);
  await put(sub.id, { next_payment_date: '2025-01-31' });
  await renew(sub.id);
  const res = await bookRows(sub.id, rows, ['2025-01-28'], { to: '2025-01-31' });
  assert.deepEqual([res.status, res.body.reason], [409, 'subscriptions_history_changed']);
  assert.equal(row(sub.id).occurrences_done, 1);
  assert.deepEqual(entries(), ['2025-01-31 -10', '2025-02-28 -10']);
});

test('similar before and after, but no longer counted: asked about again as well', async () => {
  const sub = await create({ next_payment_date: '2025-01-31', end_type: 'after_count', occurrence_count: 5 });
  await renew(sub.id);
  await put(sub.id, { book_expense: true });
  db.prepare("INSERT INTO budget_entries (title, amount, category, date, created_by, owner_id) VALUES ('Radio', -3, 'subscriptions', '2025-01-28', ?, ?)").run(ADA, ADA);
  const rows = await shownRows(sub.id, { to: '2025-01-31' });
  assert.deepEqual(asText(rows), ['2025-01-28 similar true']);
  await put(sub.id, { next_payment_date: '2025-01-31' });
  await renew(sub.id);
  assert.deepEqual(asText(await shownRows(sub.id, { to: '2025-01-31' })), ['2025-01-28 similar false']);
  assert.equal((await bookRows(sub.id, rows, ['2025-01-28'], { to: '2025-01-31' })).status, 409);
  assert.equal(row(sub.id).occurrences_done, 1);
});

test('the question about missed payments and the hourly run agree, over ends, month ends and mixed days', async () => {
  const { missedPaymentsToBook } = await import('../server/utils/interval-date.js');
  /** @type {[Record<string, any>, string[], string[]][]} fields, counted days, paid days */
  const cases = [
    [{ end_type: 'after_count', occurrence_count: 4 }, ['2025-01-31', '2025-02-28'], []],
    [{ end_type: 'after_count', occurrence_count: 4 }, ['2025-01-31', '2025-03-28'], ['2025-02-28', '2025-03-28']],
    [{ end_type: 'on_date', end_date: '2025-04-30' }, ['2025-02-28'], ['2025-01-31']],
    [{ end_type: 'never' }, ['2025-01-31', '2025-05-28'], ['2025-05-28']],
    [{ end_type: 'after_count', occurrence_count: 3 }, ['2025-04-28'], []],
  ];
  for (const [fields, counted, paid] of cases) {
    const sub = await create({ next_payment_date: '2025-01-31', ...fields });
    const entry = Number(db.prepare("INSERT INTO budget_entries (title, amount, category, date, created_by) VALUES ('paid', -1, 'other', '2025-01-01', ?)").run(ADA).lastInsertRowid);
    for (const day of counted) db.prepare('INSERT INTO subscription_unbooked_payments (subscription_id, due_date) VALUES (?, ?)').run(sub.id, day);
    for (const day of paid) db.prepare('INSERT INTO subscription_payments (subscription_id, due_date, budget_entry_id) VALUES (?, ?, ?)').run(sub.id, day, entry);
    const done = new Set([...counted, ...paid]).size;
    db.prepare('UPDATE budget_subscriptions SET occurrences_done = ? WHERE id = ?').run(done, sub.id);
    const asked = missedPaymentsToBook('2025-01-31', 'monthly', 1, '2025-06-10', { lastDay: fields.end_date, left: fields.occurrence_count && fields.occurrence_count - done, paid, counted });
    await put(sub.id, { book_expense: true, auto_renew: true, missed: 'book', next_payment_date: '2025-01-31' });
    await run('2025-06-10T12:00:00Z');
    assert.equal(asked, entries().filter((e) => e < '2025-06-10').length, JSON.stringify([fields, counted, paid]));
    db.prepare('DELETE FROM budget_subscriptions').run();
    db.prepare('DELETE FROM budget_entries').run();
  }
});
