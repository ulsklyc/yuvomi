/**
 * Tests: totals across accounts are in the household currency (#3785)
 * Module: server/services/budget-household-amount.ts, server/routes/budget/entries.js,
 *         server/routes/budget/stats.js, server/routes/budget/plans.js,
 *         server/routes/budget/accounts.js, server/services/budget-slices.ts
 *
 * An entry is in the currency of its account (#2302). Added up as they are, 500 EUR and
 * 20,000 JPY were 20,500 of something. A total converts with the cached rate and says so;
 * an amount without a rate is left out and named.
 *
 * The real routes over a migrated in-memory database; the rates are rows of the cache.
 *
 * Run: npm run test:budget-household-totals
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createBudgetApp } from './budget-app.js';

process.env.DB_PATH = ':memory:';
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'budget-household-totals-test-secret';
delete process.env.FIXER_API_KEY;

const dbmod = await import('../server/db.js');
const { budgetOverviewSlice } = await import('../server/services/budget-slices.ts');
const { refreshAccountRates } = await import('../server/services/budget-household-amount.ts');

const db = dbmod.get();
const ADA = db.prepare(
  'INSERT INTO users (username, display_name, password_hash, role) VALUES (?, ?, ?, ?)',
).run('ada', 'Ada', 'x', 'admin').lastInsertRowid;
db.prepare(`INSERT INTO sync_config (key, value) VALUES ('currency', 'EUR')
            ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run();

// At their real prefix with the central error handler (#2810): validateRequest()
// finds its operation by the mount and answers through next(err).
const app = await createBudgetApp({
  mount: ['subscriptions', 'budget'],
  auth: (/** @type {any} */ req, /** @type {any} */ _res, /** @type {() => void} */ next) => {
    req.authUserId = ADA;
    req.authRole = 'admin';
    req.session = { userId: ADA, role: 'admin' };
    next();
  },
});
const server = http.createServer(app);
await new Promise((r) => { server.listen(0, '127.0.0.1', () => r(null)); });
test.after(() => new Promise((r) => server.close(r)));
const base = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}/api/v1/budget`;

async function call(/** @type {string} */ method, /** @type {string} */ path, /** @type {unknown} */ body = undefined) {
  const res = await fetch(`${base}${path}`, {
    method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}
async function account(/** @type {string} */ name, /** @type {string} */ currency) {
  const r = await call('POST', '/accounts', { name, type: 'checking', starting_balance: 0, currency });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body.data.id;
}

async function book(/** @type {number} */ amount, /** @type {number} */ accountId, extra = {}) {
  const r = await call('POST', '/', {
    title: 'Hotel', amount, category: 'housing', date: '2026-10-06', account_id: accountId, ...extra,
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body.data;
}
const get = async (/** @type {string} */ path) => {
  const r = await call('GET', path);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.data;
};
/** One unit of `currency` is `rate` EUR. */
const cacheRate = (/** @type {string} */ currency, /** @type {number} */ rate) => db.prepare(`
  INSERT INTO subscription_exchange_rates (base_currency, quote_currency, rate, fetched_at) VALUES ('EUR', ?, ?, ?)
`).run(currency, rate, '2026-10-01T06:00:00Z');
const tile = () => budgetOverviewSlice(db, { userId: ADA, wall: false }, /** @type {any} */ ({}), { month: '2026-10' }).budget;
const housing = (/** @type {any[]} */ rows) => rows.find((/** @type {any} */ row) => row.category === 'housing');

/** @type {number} */
let giro;
/** @type {number} */
let tokyo;
test.beforeEach(async () => {
  for (const table of ['budget_entries', 'budget_plans', 'budget_subscriptions', 'budget_accounts', 'subscription_exchange_rates']) {
    db.prepare(`DELETE FROM ${table}`).run();
  }
  giro = await account('Giro', 'EUR');
  tokyo = await account('Tokyo', 'JPY');
  assert.equal((await call('PUT', '/plans/housing', { amount: 800 })).status, 200);
});

const CONVERTED = { approx: true, rates_at: '2026-10-01T06:00:00Z', unconverted: [] };
const LEFT_OUT = { approx: false, rates_at: null, unconverted: [{ currency: 'JPY', income: 0, expenses: -20000, transfers: 0 }] };

test('with a rate every total is in the household currency and says that it is converted', async () => {
  cacheRate('JPY', 0.006);
  await book(-500, giro);
  await book(-20000, tokyo);

  const summary = await get('/summary?month=2026-10');
  assert.deepEqual([summary.income, summary.expenses, summary.balance], [0, -620, -620]);
  assert.deepEqual([housing(summary.byCategory).expenses, housing(summary.byCategory).total], [-620, -620]);
  assert.deepEqual(summary.conversion, CONVERTED);

  const stats = await get('/stats?range=month&anchor=2026-10-10');
  assert.deepEqual(stats.totals, { income: 0, expenses: -620, balance: -620 });
  assert.equal(housing(stats.byCategory).total, -620);
  assert.equal(stats.series.find((/** @type {any} */ row) => row.period === '2026-10-06').expenses, -620);
  assert.deepEqual(stats.conversion, CONVERTED);
  const { comparison, conversion } = await get('/stats?range=month&anchor=2026-11-10');
  assert.equal(comparison.expenses, -620);
  assert.equal(comparison.conversion.approx, true, 'the previous period says itself that it was converted');
  assert.equal(conversion, undefined, 'the current one holds nothing to convert');

  const plans = await get('/plans?month=2026-10');
  assert.deepEqual([housing(plans.plans).actual, plans.totalActual], [620, 620]);
  assert.deepEqual(plans.conversion, CONVERTED);

  assert.deepEqual([tile().expenses, tile().balance, tile().topExpenseAmount], [620, -620, 620]);
  assert.deepEqual(tile().conversion, CONVERTED);
});

test('a rate so small that JavaScript writes it with an exponent converts as well', async () => {
  // The rate stands in the query as a number literal: 4e-7, not 0.0000004.
  assert.match(String(0.0000004), /e-/);
  cacheRate('JPY', 0.0000004);
  await book(-500, giro);
  await book(-50000000, tokyo);
  assert.equal((await get('/summary?month=2026-10')).expenses, -520);
  assert.equal((await get('/stats?range=month&anchor=2026-10-10')).totals.expenses, -520);
  assert.equal(tile().expenses, 520);
});

test('without a rate the amount is left out of the total and named', async () => {
  await book(-500, giro);
  await book(-20000, tokyo);

  const summary = await get('/summary?month=2026-10');
  assert.deepEqual([summary.expenses, summary.balance, housing(summary.byCategory).total], [-500, -500, -500]);
  assert.deepEqual(summary.conversion, LEFT_OUT);
  const stats = await get('/stats?range=month&anchor=2026-10-10');
  assert.equal(stats.totals.expenses, -500);
  assert.deepEqual(stats.conversion, LEFT_OUT);
  const plans = await get('/plans?month=2026-10');
  assert.equal(housing(plans.plans).actual, 500);
  assert.deepEqual(plans.conversion, LEFT_OUT);
  assert.deepEqual([tile().expenses, tile().topExpenseAmount], [500, 500]);
  assert.deepEqual(tile().conversion, LEFT_OUT);
});

test('filtered to one account, the figures stay in the currency of that account', async () => {
  cacheRate('JPY', 0.006);
  await book(-20000, tokyo);
  const summary = await get(`/summary?month=2026-10&account_id=${tokyo}`);
  assert.equal(summary.expenses, -20000);
  assert.equal('conversion' in summary, false);
});

test('a period without a foreign amount answers as before', async () => {
  await book(-500, giro);
  await book(-20000, tokyo, { date: '2026-09-06' });
  for (const answer of [await get('/summary?month=2026-10'), await get('/stats?range=month&anchor=2026-10-10'), await get('/plans?month=2026-10'), tile()]) {
    assert.equal('conversion' in answer, false);
  }
});

test('what is expected is converted too, bookings and subscription payments', async () => {
  cacheRate('JPY', 0.006);
  await book(-20000, tokyo, { date: '2030-02-06', is_pending: true });
  const sub = await call('POST', '/subscriptions', {
    name: 'Gym', amount: 10000, currency: 'JPY', billing_cycle: 'monthly', next_payment_date: '2030-01-15', account_id: tokyo,
  });
  assert.equal(sub.status, 201, JSON.stringify(sub.body));
  const { pending } = await get('/summary?month=2030-02');
  assert.equal(pending.count, 2);
  assert.equal(pending.expenses, -180);
  assert.deepEqual(pending.conversion, CONVERTED);
});

test('an account in another currency names its rate, and the export names the currency of each amount', async () => {
  cacheRate('JPY', 0.006);
  await book(-500, giro);
  await book(-20000, tokyo);
  const { accounts } = await get('/accounts');
  assert.equal(accounts.find((/** @type {any} */ row) => row.id === tokyo).household_rate, 0.006);
  assert.equal('household_rate' in accounts.find((/** @type {any} */ row) => row.id === giro), false);
  const usd = await account('Chase', 'USD');
  assert.equal((await get('/accounts')).accounts.find((/** @type {any} */ row) => row.id === usd).household_rate, null);

  const res = await fetch(`${base}/export?month=2026-10`);
  const [header, ...rows] = (await res.text()).trim().split('\n');
  const column = header.split(',').indexOf('Currency');
  assert.ok(column > 0, header);
  assert.deepEqual(rows.map((row) => row.split(',')[column]).sort(), ['EUR', 'JPY']);
});

test('an account without a currency follows the household, also when that changes later', async () => {
  const setHousehold = db.prepare("UPDATE sync_config SET value = ? WHERE key = 'currency'");
  test.after(() => setHousehold.run('EUR'));
  const cash = await account('Cash', '');
  await book(-500, cash);
  await book(-20000, tokyo);
  setHousehold.run('USD');
  db.prepare("INSERT INTO subscription_exchange_rates (base_currency, quote_currency, rate, fetched_at) VALUES ('USD', 'JPY', 0.007, '2026-10-01T06:00:00Z')").run();
  const summary = await get('/summary?month=2026-10');
  assert.equal(summary.expenses, -640);
  setHousehold.run('JPY');
  assert.equal((await get('/summary?month=2026-10')).expenses, -20500, 'the yen account is now the household currency, and needs no rate');
  setHousehold.run('EUR');
});

test('picking a currency fetches its rate where a rate service is set up, and only then', async () => {
  const realFetch = globalThis.fetch;
  /** @type {string[]} */
  const asked = [];
  process.env.FIXER_API_KEY = 'test-key';
  globalThis.fetch = /** @type {typeof fetch} */ (async (input, init) => {
    const url = new URL(String(input));
    if (url.hostname !== 'data.fixer.io') return realFetch(input, init);
    asked.push(String(url.searchParams.get('symbols')).split(',').sort().join(','));
    return new Response(JSON.stringify({ success: true, base: 'EUR', rates: { EUR: 1, CHF: 0.8 } }));
  });
  try {
    const swiss = await account('Zurich', 'CHF');
    assert.deepEqual(asked, ['CHF,EUR,JPY']);
    await book(-80, swiss);
    assert.equal((await get('/summary?month=2026-10')).expenses, -100);
    // Still fresh: another save asks nothing, nor does a read.
    assert.equal((await call('PUT', `/accounts/${swiss}`, { name: 'Basel' })).status, 200);
    await refreshAccountRates(db);
    assert.equal(asked.length, 1);
  } finally {
    globalThis.fetch = realFetch;
    delete process.env.FIXER_API_KEY;
  }
});

test('a stored code no rate service knows does not hold back the rates of the others', async () => {
  const realFetch = globalThis.fetch;
  /** @type {string[]} */
  const asked = [];
  process.env.FIXER_API_KEY = 'test-key';
  // Free text from before #2302. Fixer answers an unknown symbol with an error for the whole request.
  const old = db.prepare("INSERT INTO budget_accounts (name, currency, created_by) VALUES ('Old', 'XYZ1', ?)").run(ADA).lastInsertRowid;
  test.after(() => db.prepare('DELETE FROM budget_accounts WHERE id = ?').run(old));
  globalThis.fetch = /** @type {typeof fetch} */ (async (input, init) => {
    const url = new URL(String(input));
    if (url.hostname !== 'data.fixer.io') return realFetch(input, init);
    const symbols = String(url.searchParams.get('symbols')).split(',');
    asked.push(symbols.sort().join(','));
    if (symbols.includes('XYZ1')) return new Response(JSON.stringify({ success: false, error: { code: 202, info: 'Invalid currency codes.' } }));
    return new Response(JSON.stringify({ success: true, base: 'EUR', rates: { EUR: 1, SEK: 11 } }));
  });
  try {
    await account('Stockholm', 'SEK');
    assert.ok(db.prepare("SELECT 1 FROM subscription_exchange_rates WHERE base_currency = 'EUR' AND quote_currency = 'SEK'").get(), asked.join(' | '));
  } finally {
    globalThis.fetch = realFetch;
    delete process.env.FIXER_API_KEY;
  }
});
