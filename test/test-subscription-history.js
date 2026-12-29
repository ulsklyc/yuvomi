/**
 * Test: the payments that were due before a subscription was entered (#1056)
 * Module: server/routes/subscription-history.ts, services/subscription-history.ts
 *
 * Money is written for the past, so what counts: each due date once, the counter
 * of "ends after N" moves with the rows, nothing in a wrong currency, and only
 * who may change the subscription.
 *
 * Run: npm run test:subscription-history
 */

process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret';
process.env.DB_PATH = ':memory:';
delete process.env.FIXER_API_KEY;

import test from 'node:test';
import assert from 'node:assert/strict';
import { createBudgetApp } from './budget-app.js';

const dbmod = await import('../server/db.js');
const { _setRatesForTest, bookDueSubscriptions } = await import('../server/routes/subscriptions.js');
const { pastDueDates } = await import('../server/services/subscription-history.ts');
const { expectedSubscriptionEntries } = await import('../server/services/subscription-budget-projection.js');
const { todayKey } = await import('../server/utils/timezone.js');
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
  mount: ['subscriptions'],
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
async function call(/** @type {string} */ method, /** @type {string} */ route, /** @type {unknown} */ body) {
  const res = await fetch(`http://127.0.0.1:${address.port}/api/v1/budget/subscriptions${route}`, {
    method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}

/** @returns {Promise<any>} */
async function create(/** @type {Record<string, unknown>} */ fields = {}) {
  const res = await call('POST', '', {
    name: 'Radio', amount: 29.99, currency: 'EUR', billing_cycle: 'monthly', cycle_interval: 1,
    next_payment_date: '2030-01-15', reminder_enabled: true, reminder_days: 3, ...fields,
  });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.data;
}
const RANGE = { from: '2025-01-01', to: '2025-04-30', amount: 23.99, currency: 'EUR' };
const preview = (/** @type {number} */ id, /** @type {object} */ range = {}) => call('POST', `/${id}/history/preview`, { ...RANGE, ...range });
/** What the dialog sends: the preview, every row paid unless `choose` says otherwise. */
async function payload(/** @type {number} */ id, /** @type {object} */ range = {}, /** @type {Record<string, string>} */ choose = {}) {
  const res = await preview(id, range);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const { currency, booking_currency: booking, account_id: account, rows } = res.body.data;
  return {
    ...RANGE, ...range, currency, booking_currency: booking, account_id: account,
    rows: rows.filter((/** @type {any} */ r) => r.status !== 'existing')
      .map((/** @type {any} */ r) => ({ date: r.date, status: choose[r.date] ?? (r.status === 'similar' ? 'skip' : 'paid'), shown: r.status, counted: r.counted === true })),
  };
}
const add = async (/** @type {number} */ id, /** @type {object} */ range = {}, /** @type {Record<string, string>} */ choose = {}) =>
  call('POST', `/${id}/history`, await payload(id, range, choose));
const row = (/** @type {number} */ id) => /** @type {any} */ (db.prepare('SELECT * FROM budget_subscriptions WHERE id = ?').get(id));
const entries = () => /** @type {any[]} */ (db.prepare("SELECT * FROM budget_entries WHERE category = 'subscriptions' ORDER BY date, id").all());
/** Without the expected entry of the next payment. */
const past = () => entries().filter((e) => e.date < '2029-01-01').map((e) => `${e.date} ${e.amount}${e.is_pending ? ' pending' : ''}`);
const reminder = (/** @type {number} */ id) => /** @type {any} */ (db.prepare("SELECT remind_at FROM reminders WHERE entity_type = 'subscription' AND entity_id = ?").get(id))?.remind_at;

test.afterEach(() => {
  actor = ADA;
  config('budget_mode', 'shared');
  _setRatesForTest(null);
  db.prepare('DELETE FROM budget_subscriptions').run();
  db.prepare('DELETE FROM budget_entries').run();
  db.prepare('DELETE FROM budget_accounts').run();
});

test('the due dates run backwards from the next payment, on its rhythm', () => {
  const dates = (/** @type {string} */ next, /** @type {string} */ cycle, /** @type {number} */ interval, /** @type {string} */ from, /** @type {string} */ to) =>
    pastDueDates({ next_payment_date: next, billing_cycle: cycle, cycle_interval: interval }, from, to);
  assert.deepEqual(dates('2026-05-31', 'monthly', 1, '2026-01-01', '2026-12-31'), ['2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30']);
  assert.deepEqual(dates('2029-02-28', 'yearly', 1, '2024-01-01', '2028-12-31'), ['2024-02-28', '2025-02-28', '2026-02-28', '2027-02-28', '2028-02-28']);
  assert.deepEqual(dates('2028-02-29', 'yearly', 1, '2024-01-01', '2028-12-31'), ['2024-02-29', '2025-02-28', '2026-02-28', '2027-02-28']);
  assert.deepEqual(dates('2028-03-01', 'daily', 1, '2028-02-28', '2028-03-31'), ['2028-02-28', '2028-02-29']);
  assert.deepEqual(dates('2026-03-10', 'weekly', 2, '2026-02-01', '2026-02-24'), ['2026-02-10', '2026-02-24']);
  assert.deepEqual(dates('2026-07-31', 'monthly', 3, '2026-01-01', '2026-12-31'), ['2026-01-31', '2026-04-30']);
  assert.deepEqual(dates('2026-01-01', 'monthly', 1, '2026-02-01', '2026-03-01'), [], 'from the next payment on nothing is earlier');
  assert.equal(dates('2030-01-01', 'daily', 1, '2028-01-01', '2029-12-31'), null, 'too many');
  assert.equal(dates('2030-01-01', 'daily', 1, '1900-01-01', '1900-01-10')?.length, 10, 'a short range long ago');
  assert.deepEqual(dates('9999-01-02', 'weekly', 1, '2026-01-01', '2026-01-14')?.length, 2, 'a next payment far ahead');
});

test('a next payment far ahead costs no long walk, on every rhythm', () => {
  for (const cycle of ['daily', 'weekly', 'monthly', 'yearly']) {
    const started = performance.now();
    const dates = pastDueDates({ next_payment_date: '9999-12-31', billing_cycle: cycle, cycle_interval: 1 }, '2020-02-01', '2021-02-28');
    assert.ok(performance.now() - started < 500, cycle);
    if (cycle === 'monthly') assert.deepEqual(dates?.slice(0, 3), ['2020-02-29', '2020-03-31', '2020-04-30']);
    if (cycle === 'yearly') assert.deepEqual(dates, ['2020-12-31']);
  }
});

test('preview writes nothing and names each due date', async () => {
  const { id } = await create();
  const before = entries().length;
  const res = await preview(id);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.deepEqual(res.body.data.rows, ['2025-01-15', '2025-02-15', '2025-03-15', '2025-04-15'].map((date) => ({ date, status: 'new' })));
  assert.equal(res.body.data.amount, 23.99);
  assert.equal(res.body.data.remaining, null);
  assert.equal(entries().length, before);
});

test('the rows are what a renewal writes; next date and reminder stay; two prices', async () => {
  const { id } = await create();
  const next = row(id).next_payment_date;
  const remind = reminder(id);
  const expected = () => expectedSubscriptionEntries(db, { from: '2030-01-01', to: '2030-12-31', today: '2030-01-01' }).entries;
  const forecast = expected();
  const res = await add(id, {}, { '2025-04-15': 'pending' });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.data.created, 4);
  assert.equal((await add(id, { from: '2025-05-01', to: '2025-06-30', amount: 29.99 })).body.data.created, 2);
  assert.deepEqual(past(), ['2025-01-15 -23.99', '2025-02-15 -23.99', '2025-03-15 -23.99', '2025-04-15 -23.99 pending', '2025-05-15 -29.99', '2025-06-15 -29.99']);
  assert.equal(row(id).next_payment_date, next);
  assert.equal(reminder(id), remind);
  assert.equal(row(id).occurrences_done, 6);
  assert.deepEqual(expected(), forecast, 'the forecast does not count them again');

  // The same columns as a payment booked by a renewal.
  assert.equal((await call('POST', `/${id}/renew`, {})).status, 200);
  const renewed = entries().find((e) => e.date === next);
  const added = entries().find((e) => e.date === '2025-06-15');
  for (const column of ['title', 'category', 'subcategory', 'is_recurring', 'recurrence_parent_id', 'is_pending', 'created_by', 'owner_id', 'visibility', 'account_id']) {
    assert.equal(added[column], renewed[column], column);
  }
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM subscription_payments WHERE subscription_id = ?').get(id).n, 7);
});

test('a date that is booked is shown and never booked again: retry, double tap, renewal', async () => {
  const { id } = await create();
  const body = await payload(id);
  const answers = await Promise.all([call('POST', `/${id}/history`, body), call('POST', `/${id}/history`, body)]);
  assert.deepEqual(answers.map((a) => a.body.data.created).sort(), [0, 4]);
  assert.equal((await call('POST', `/${id}/history`, body)).body.data.created, 0);
  assert.equal(past().length, 4);
  assert.equal(row(id).occurrences_done, 4);
  assert.ok((await preview(id)).body.data.rows.every((/** @type {any} */ r) => r.status === 'existing'));
  // A renewal of a date set back onto an added one books nothing a second time.
  db.prepare("UPDATE budget_subscriptions SET next_payment_date = '2025-04-15' WHERE id = ?").run(id);
  await call('POST', `/${id}/renew`, {});
  assert.equal(entries().filter((e) => e.date === '2025-04-15').length, 1);
  assert.equal(row(id).occurrences_done, 4);
});

test('an unlinked entry of the same name on the day is left out unless chosen', async () => {
  const { id } = await create();
  db.prepare("INSERT INTO budget_entries (title, amount, category, date, created_by, owner_id) VALUES ('Radio', -23.99, 'subscriptions', '2025-02-15', ?, ?)").run(ADA, ADA);
  assert.deepEqual((await preview(id)).body.data.rows.map((/** @type {any} */ r) => r.status), ['new', 'similar', 'new', 'new']);
  assert.equal((await add(id)).body.data.created, 3);
});

test('a payment recorded on another day is not offered as missing: a February, a moved next payment', async () => {
  const record = (/** @type {number} */ id, /** @type {string} */ day) => {
    const entry = db.prepare("INSERT INTO budget_entries (title, amount, category, date, created_by, owner_id) VALUES ('Paid', -5, 'subscriptions', ?, ?, ?)").run(day, ADA, ADA).lastInsertRowid;
    db.prepare('INSERT INTO subscription_payments (subscription_id, due_date, budget_entry_id) VALUES (?, ?, ?)').run(id, day, entry);
  };
  const shown = async (/** @type {number} */ id) => (await preview(id)).body.data.rows.map((/** @type {any} */ r) => `${r.date} ${r.status}`);
  // Renewed from the 31st: February made it the 28th for good.
  const february = await create({ name: 'February', next_payment_date: '2025-04-28' });
  for (const day of ['2025-01-31', '2025-02-28', '2025-03-28']) record(february.id, day);
  assert.deepEqual(await shown(february.id), ['2025-01-28 similar', '2025-02-28 existing', '2025-03-28 existing']);
  assert.equal((await add(february.id)).body.data.created, 0);
  // Payments on the 15th, then the next one moved to the 20th.
  const moved = await create({ name: 'Moved', next_payment_date: '2025-04-20' });
  for (const day of ['2025-02-15', '2025-03-15']) record(moved.id, day);
  assert.deepEqual(await shown(moved.id), ['2025-01-20 new', '2025-02-20 similar', '2025-03-20 similar']);
  // One recorded just outside the range still stands for the row inside it.
  assert.deepEqual((await preview(moved.id, { from: '2025-02-18', to: '2025-02-25' })).body.data.rows.map((/** @type {any} */ r) => r.status), ['similar']);
  assert.equal((await add(moved.id)).body.data.created, 1);
});

test('a recorded payment stands for its own neighbour, whatever range is asked for (#4079)', async () => {
  const { id } = await create({ name: 'Month end', next_payment_date: '2025-05-31' });
  const entry = db.prepare("INSERT INTO budget_entries (title, amount, category, date, created_by, owner_id) VALUES ('Paid', -5, 'subscriptions', '2025-03-28', ?, ?)").run(ADA, ADA).lastInsertRowid;
  db.prepare("INSERT INTO subscription_payments (subscription_id, due_date, budget_entry_id) VALUES (?, '2025-03-28', ?)").run(id, entry);
  const shown = async (/** @type {string} */ from, /** @type {string} */ to) =>
    (await preview(id, { from, to })).body.data.rows.map((/** @type {any} */ r) => `${r.date} ${r.status}`);
  assert.deepEqual(await shown('2025-02-01', '2025-03-31'), ['2025-02-28 new', '2025-03-31 similar']);
  assert.deepEqual(await shown('2025-02-01', '2025-02-28'), ['2025-02-28 new']);
  assert.deepEqual(await shown('2025-04-01', '2025-04-30'), ['2025-04-30 new']);
});

test('an entry of the same name added after the preview is not booked over without a question (#4079)', async () => {
  const { id } = await create();
  const body = await payload(id);
  db.prepare("INSERT INTO budget_entries (title, amount, category, date, created_by, owner_id) VALUES ('Radio', -23.99, 'subscriptions', '2025-02-15', ?, ?)").run(ADA, ADA);
  const refused = await call('POST', `/${id}/history`, body);
  assert.deepEqual([refused.status, refused.body.reason], [409, 'subscriptions_history_changed']);
  assert.equal(past().length, 1);
  // Shown as similar and still chosen: booked on purpose.
  assert.equal((await add(id, {}, { '2025-02-15': 'paid' })).body.data.created, 4);
  // Left out, it does not matter what it became.
  const other = await create({ name: 'Paper' });
  const skipped = await payload(other.id, {}, { '2025-02-15': 'skip' });
  db.prepare("INSERT INTO budget_entries (title, amount, category, date, created_by, owner_id) VALUES ('Paper', -5, 'subscriptions', '2025-02-15', ?, ?)").run(ADA, ADA);
  assert.equal((await call('POST', `/${other.id}/history`, skipped)).body.data.created, 3);
});

test('the request only chooses per row: another date, a missing one or another currency is refused', async () => {
  const { id } = await create();
  const body = await payload(id);
  for (const rows of [body.rows.slice(1), [...body.rows, { date: '2025-01-16', status: 'paid', shown: 'new', counted: false }], [...body.rows, body.rows[0]]]) {
    const res = await call('POST', `/${id}/history`, { ...body, rows });
    assert.equal(res.status, 409, JSON.stringify(res.body));
    assert.equal(res.body.reason, 'subscriptions_history_changed');
  }
  assert.equal((await call('POST', `/${id}/history`, { ...body, booking_currency: 'USD' })).status, 409);
  assert.equal((await call('POST', `/${id}/history`, { ...body, currency: 'USD' })).status, 409);
  assert.equal((await call('POST', `/${id}/history`, { ...body, rows: [{ date: '2025-01-15', status: 'gift', shown: 'new', counted: false }] })).status, 400);
  assert.equal(past().length, 0);
});

test('a price entered in a currency the subscription no longer has is refused before anything is converted', async () => {
  const { id } = await create();
  let asked = 0;
  _setRatesForTest(async () => { asked += 1; return { rates: { USD: 0.5, EUR: 1 }, source: 'test', fetchedAt: null }; });
  db.prepare("UPDATE budget_subscriptions SET currency = 'USD' WHERE id = ?").run(id);
  const res = await preview(id, { amount: 10 });
  assert.deepEqual([res.status, res.body.reason, asked], [409, 'subscriptions_history_changed', 0], '10 EUR are not 10 USD');
  assert.equal((await preview(id, { amount: 10, currency: 'USD' })).status, 200);
  const { currency: _left, ...bare } = RANGE;
  assert.equal((await call('POST', `/${id}/history/preview`, bare)).status, 400, 'a price without its currency says nothing');
});

test('only the past of the household, and a range it can hold', async () => {
  const { id } = await create({ billing_cycle: 'daily', next_payment_date: '2030-01-01' });
  const today = todayKey(db);
  const reason = async (/** @type {object} */ range) => (await preview(id, range)).body.reason;
  assert.equal(await reason({ from: '2025-01-01', to: today }), 'subscriptions_history_not_past');
  assert.equal(await reason({ from: '2025-02-01', to: '2025-01-01' }), 'subscriptions_history_range');
  assert.equal(await reason({ from: '1800-01-01', to: '1800-02-01' }), 'subscriptions_history_range');
  assert.equal(await reason({ from: '2024-01-01', to: '2025-06-01' }), 'subscriptions_history_too_long');
  assert.equal((await preview(id, { from: '2025-02-30', to: '2025-03-01' })).status, 400);
  assert.equal((await preview(id, { amount: -1 })).status, 400);
  assert.equal((await preview(9999)).status, 404);
  // "Today" is the household's: in Auckland yesterday is UTC's today.
  try {
    config('household_timezone', 'Pacific/Kiritimati');
    const there = todayKey(db);
    assert.equal(await reason({ from: there, to: there }), 'subscriptions_history_not_past');
  } finally { config('household_timezone', 'UTC'); }
});

test('ends after N: the counter moves, nothing overshoots, the last one completes it', async () => {
  const { id } = await create({ end_type: 'after_count', occurrence_count: 3 });
  assert.equal((await preview(id)).body.data.remaining, 3);
  const all = await add(id);
  assert.equal(all.status, 400);
  assert.equal(all.body.reason, 'subscriptions_history_too_many');
  assert.equal(past().length, 0);
  assert.equal((await add(id, {}, { '2025-03-15': 'skip', '2025-04-15': 'skip' })).body.data.created, 2);
  assert.equal(row(id).occurrences_done, 2);
  assert.equal(row(id).completed_at, null);
  // A pending payment is one of the three as well.
  const last = await add(id, {}, { '2025-03-15': 'pending', '2025-04-15': 'skip' });
  assert.equal(last.body.data.subscription.status, 'completed');
  assert.equal(row(id).occurrences_done, 3);
  assert.equal(row(id).next_payment_date, '2030-01-15');
  assert.equal(entries().length, 3, 'the expected entry is gone');
  assert.equal(row(id).budget_entry_id, null);
  assert.equal(reminder(id), undefined);
  assert.equal((await preview(id)).body.data.remaining, 0);
  assert.equal((await add(id, {}, { '2025-04-15': 'paid' })).body.reason, 'subscriptions_history_too_many');
});

test('a paused one stays paused and takes its history; a completed one by date too', async () => {
  const paused = await create({ name: 'Paused', enabled: false });
  assert.equal((await add(paused.id)).body.data.created, 4);
  assert.equal(row(paused.id).enabled, 0);
  assert.equal(row(paused.id).budget_entry_id, null);
  const dated = await create({ name: 'Dated', end_type: 'on_date', end_date: '2030-01-15' });
  db.prepare("UPDATE budget_subscriptions SET enabled = 0, completed_at = '2029-12-01T00:00:00Z' WHERE id = ?").run(dated.id);
  assert.equal((await add(dated.id)).body.data.created, 4);
  assert.equal(row(dated.id).completed_at, '2029-12-01T00:00:00Z');
  // The run books nothing for what was added.
  assert.deepEqual(await bookDueSubscriptions(new Date('2029-01-01T00:00:00Z')), { booked: 0, failed: 0 });
});

test('a failing row writes none of them', async () => {
  const { id } = await create();
  db.exec("CREATE TRIGGER stop_march BEFORE INSERT ON budget_entries WHEN NEW.date = '2025-03-15' BEGIN SELECT RAISE(ABORT, 'no'); END");
  try {
    assert.equal((await add(id)).status, 500);
    assert.equal(past().length, 0);
    assert.equal(row(id).occurrences_done, 0);
  } finally { db.exec('DROP TRIGGER stop_march'); }
});

test('a private subscription gives private entries of its owner; a second member sees nothing and adds nothing', async () => {
  config('budget_mode', 'personal');
  const { id } = await create({ visibility: 'private' });
  const body = await payload(id);
  actor = BOB;
  assert.equal((await preview(id)).status, 403);
  assert.equal((await call('POST', `/${id}/history`, body)).status, 403);
  assert.equal(past().length, 0);
  actor = ADA;
  assert.equal((await call('POST', `/${id}/history`, body)).body.data.created, 4);
  assert.ok(entries().every((e) => e.visibility === 'private' && e.owner_id === ADA));
});

test('another currency: converted with the current rate, and never without one', async () => {
  const { id } = await create({ currency: 'USD' });
  const usd = { currency: 'USD' };
  _setRatesForTest(async () => ({ rates: {}, source: 'none', fetchedAt: null }));
  const none = await preview(id, usd);
  assert.equal(none.status, 409);
  assert.equal(none.body.reason, 'subscriptions_no_exchange_rate');
  _setRatesForTest(async () => ({ rates: { USD: 0.5, EUR: 1 }, source: 'test', fetchedAt: null }));
  const res = await preview(id, { ...usd, amount: 10 });
  assert.deepEqual([res.body.data.amount, res.body.data.currency, res.body.data.booking_currency], [5, 'USD', 'EUR']);
  assert.equal((await add(id, { ...usd, amount: 10 })).body.data.created, 4);
  assert.ok(entries().filter((e) => e.date < '2029-01-01').every((e) => e.amount === -5 && e.title === 'Radio (USD)'));
});

test('on an account: its currency and id; archived, the entries go without it', async () => {
  const account = Number(db.prepare("INSERT INTO budget_accounts (name, currency, created_by) VALUES ('Giro', 'EUR', ?)").run(ADA).lastInsertRowid);
  const { id } = await create({ account_id: account });
  assert.equal((await add(id, { to: '2025-01-31' })).status, 200);
  assert.equal(entries().find((e) => e.date === '2025-01-15').account_id, account);
  // Archived between the preview and the confirmation: not where the preview said.
  const stale = await payload(id);
  db.prepare('UPDATE budget_accounts SET archived = 1 WHERE id = ?').run(account);
  assert.equal((await call('POST', `/${id}/history`, stale)).body.reason, 'subscriptions_history_changed');
  const res = await preview(id);
  assert.equal(res.body.data.account_archived, true);
  assert.equal((await add(id)).status, 200);
  assert.equal(entries().find((e) => e.date === '2025-02-15').account_id, null);
});

test('on an account: a paid one lowers its balance, one still open does not, as the dialog says', async () => {
  const { listAccounts } = await import('../server/routes/budget/helpers.js');
  const account = Number(db.prepare("INSERT INTO budget_accounts (name, currency, starting_balance, created_by) VALUES ('Giro', 'EUR', 100, ?)").run(ADA).lastInsertRowid);
  const { id } = await create({ account_id: account });
  const balance = () => listAccounts().find((/** @type {any} */ a) => a.id === account)?.current_balance;
  assert.equal(balance(), 100);
  assert.equal((await add(id, { amount: 10 }, { '2025-02-15': 'pending', '2025-03-15': 'skip', '2025-04-15': 'skip' })).body.data.created, 2);
  assert.equal(balance(), 90);
});
