/**
 * Test: a budget month that starts on a chosen day (#2063)
 *
 * The naming rule and the period as pure functions, then the real server: every
 * reader of a budget month answers for the same days.
 *
 * Run: node --test test/test-budget-month-start.js
 */
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';

import { budgetPeriod, budgetMonthOf, normalizeBudgetMonthStart } from '../public/shared/budget-period.ts';
import { addLocalDays } from '../public/shared/date.ts';
import { startTestServer, cookieHeader } from './server-ready.js';

const range = (/** @type {string} */ month, /** @type {number} */ day) => { const p = budgetPeriod(month, day); return [p.from, p.end]; };

test('start day 1 is the calendar month, with the query bound it always had', () => {
  assert.deepEqual(budgetPeriod('2026-02', 1), { from: '2026-02-01', to: '2026-02-31', end: '2026-02-28' });
  assert.equal(budgetMonthOf('2026-02-28', 1), '2026-02');
});

test('1 to 15 names the month it starts in, 16 to 28 the month it ends in', () => {
  assert.deepEqual(range('2026-10', 6), ['2026-10-06', '2026-11-05']);
  assert.deepEqual(range('2026-10', 15), ['2026-10-15', '2026-11-14']);
  assert.deepEqual(range('2026-10', 16), ['2026-09-16', '2026-10-15']);
  assert.deepEqual(range('2026-10', 27), ['2026-09-27', '2026-10-26']);
});

test('across a year and across February', () => {
  assert.deepEqual(range('2026-12', 6), ['2026-12-06', '2027-01-05']);
  assert.deepEqual(range('2027-01', 27), ['2026-12-27', '2027-01-26']);
  assert.deepEqual(range('2026-02', 16), ['2026-01-16', '2026-02-15']);
  assert.deepEqual(range('2026-03', 16), ['2026-02-16', '2026-03-15']);
  assert.deepEqual(range('2028-03', 28), ['2028-02-28', '2028-03-27']);
  assert.deepEqual(range('2028-02', 28), ['2028-01-28', '2028-02-27']);
});

test('every day of five years falls in exactly the period its name covers, for every start day', () => {
  for (let day = 1; day <= 28; day += 1) {
    let previous = '';
    for (let key = '2025-12-01'; key < '2030-12-31'; key = addLocalDays(key, 1)) {
      const month = budgetMonthOf(key, day);
      const { from, to } = budgetPeriod(month, day);
      assert.ok(key >= from && key <= to, `${key} not in ${month} (start ${day})`);
      assert.ok(month >= previous, `${key}: the name went backwards (start ${day})`);
      previous = month;
    }
  }
});

test('an unusable stored value reads as 1', () => {
  for (const value of [undefined, null, '', '0', '29', '1.5', 'x']) assert.equal(normalizeBudgetMonthStart(value), 1);
  assert.equal(normalizeBudgetMonthStart('27'), 27);
});

// --------------------------------------------------------------------------
// The server
// --------------------------------------------------------------------------

mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-10-28T12:00:00Z') });

const { baseUrl: BASE } = await startTestServer({
  name: 'budget-month-start',
  env: { SESSION_SECRET: 'test-budget-month-start-secret-32c', TZ: 'UTC' },
});
const db = (await import('../server/db.js')).get();

const json = { 'Content-Type': 'application/json' };
/** @param {string} username @param {string} password */
async function login(username, password) {
  const res = await fetch(`${BASE}/api/v1/auth/login`, { method: 'POST', headers: json, body: JSON.stringify({ username, password }) });
  assert.equal(res.status, 200, 'login');
  const cookie = cookieHeader(res.headers.get('set-cookie'));
  const body = await res.json();
  return { cookie, csrf: body.csrfToken ?? /csrf-token=([^;]+)/.exec(cookie)?.[1] ?? '' };
}
await fetch(`${BASE}/api/v1/auth/setup`, { method: 'POST', headers: json, body: JSON.stringify({ username: 'admin', display_name: 'Admin', password: 'adminpass123' }) });
const admin = await login('admin', 'adminpass123');

/**
 * @param {{ cookie: string, csrf: string }} who @param {string} method @param {string} path @param {unknown} [body]
 * @returns {Promise<{ status: number, text: string, data: any }>}
 */
async function call(who, method, path, body) {
  const res = await fetch(`${BASE}/api/v1${path}`, {
    method,
    headers: { ...json, Cookie: who.cookie, 'X-CSRF-Token': who.csrf },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, text, data: res.headers.get('content-type')?.includes('json') ? JSON.parse(text).data : null };
}

const book = async (/** @type {string} */ date, /** @type {number} */ amount, category = 'food') => {
  const res = await call(admin, 'POST', '/budget', { title: `b ${date}`, amount, category, date });
  assert.equal(res.status, 201, res.text);
};

await book('2026-09-26', -1);
await book('2026-09-27', -10);
await book('2026-10-26', -100);
await book('2026-10-27', -1000);

test('only an admin may set the start day, and only 1 to 28', async () => {
  assert.equal((await call(admin, 'GET', '/preferences')).data.budget_month_start, 1);
  const created = await call(admin, 'POST', '/auth/users', { username: 'mem', display_name: 'Mem', password: 'memberpass123', role: 'member' });
  assert.equal(created.status, 201, created.text);
  const member = await login('mem', 'memberpass123');
  assert.equal((await call(member, 'PUT', '/preferences', { budget_month_start: 27 })).status, 403);
  for (const bad of [0, 29, 1.5, '27', null]) {
    assert.equal((await call(admin, 'PUT', '/preferences', { budget_month_start: bad })).status, 400, String(bad));
  }
  const saved = await call(admin, 'PUT', '/preferences', { budget_month_start: 27 });
  assert.equal(saved.status, 200, saved.text);
  assert.equal(saved.data.budget_month_start, 27);
});

test('list, summary and export read 27 Sep to 26 Oct as October', async () => {
  const list = (await call(admin, 'GET', '/budget?month=2026-10')).data;
  assert.deepEqual(list.map((/** @type {any} */ e) => e.date).sort(), ['2026-09-27', '2026-10-26']);
  assert.equal((await call(admin, 'GET', '/budget/summary?month=2026-10')).data.expenses, -110);
  const csv = (await call(admin, 'GET', '/budget/export?month=2026-10')).text;
  assert.deepEqual(csv.split('\n').slice(1).map((line) => line.slice(0, 10)).sort(), ['2026-09-27', '2026-10-26']);
});

test('without ?month= the current period is meant: 28 Oct is already November', async () => {
  assert.equal((await call(admin, 'GET', '/budget/summary')).data.month, '2026-11');
  assert.deepEqual((await call(admin, 'GET', '/budget')).data.map((/** @type {any} */ e) => e.date), ['2026-10-27']);
  assert.equal((await call(admin, 'GET', '/budget/export')).text.split('\n').length, 2);
});

test('the plan compares against the same days and judges the current period', async () => {
  assert.equal((await call(admin, 'PUT', '/budget/plans/food', { amount: 500 })).status, 200);
  const october = (await call(admin, 'GET', '/budget/plans?month=2026-10')).data;
  assert.equal(october.totalActual, 110);
  assert.equal(october.isCurrentMonth, false);
  const current = (await call(admin, 'GET', '/budget/plans')).data;
  assert.equal(current.month, '2026-11');
  assert.equal(current.isCurrentMonth, true);
});

test('statistics: month and year are made of periods', async () => {
  const month = (await call(admin, 'GET', '/budget/stats?range=month&anchor=2026-10-26')).data;
  assert.deepEqual([month.from, month.to], ['2026-09-27', '2026-10-26']);
  assert.equal(month.totals.expenses, -110);
  assert.equal(month.series.length, 30);
  assert.equal(month.comparison.expenses, -1);
  const year = (await call(admin, 'GET', '/budget/stats?range=year&anchor=2026-10-28')).data;
  assert.deepEqual([year.from, year.to], ['2025-12-27', '2026-12-26']);
  const bucket = Object.fromEntries(year.series.map((/** @type {any} */ row) => [row.period, row.expenses]));
  assert.deepEqual([bucket['2026-09'], bucket['2026-10'], bucket['2026-11']], [-1, -110, -1000]);
});

test('the overview tile carries the period it sums', async () => {
  const res = await fetch(`${BASE}/api/v1/dashboard`, { headers: { Cookie: admin.cookie } });
  const { budget } = await res.json();
  assert.equal(budget.month, '2026-11');
  assert.deepEqual(budget.period, { from: '2026-10-27', to: '2026-11-26' });
  assert.equal(budget.expenses, 1000);
});

test('a monthly series appears once in each period, on the right side of its boundary', async () => {
  const res = await call(admin, 'POST', '/budget', {
    title: 'rent', amount: -50, category: 'housing', date: '2026-07-29', is_recurring: 1, recurrence_interval: 'monthly',
  });
  assert.equal(res.status, 201, res.text);
  const rent = async (/** @type {string} */ month) => (await call(admin, 'GET', `/budget?month=${month}`)).data.filter((/** @type {any} */ e) => e.title === 'rent').map((/** @type {any} */ e) => e.date);
  assert.deepEqual(await rent('2026-10'), ['2026-09-29']);
  assert.deepEqual(await rent('2026-11'), ['2026-10-29']);
});

test('a loan names the budget month its due day falls in', async () => {
  const res = await call(admin, 'POST', '/budget/loans', {
    title: 'car', borrower: 'bank', total_amount: 1200, installment_count: 12, start_month: '2026-10', due_day: 28,
  });
  assert.equal(res.status, 201, res.text);
  assert.equal(res.data.next_due_date, '2026-10-28', 'the date itself does not move');
  assert.equal(res.data.next_due_month, '2026-11');
  assert.equal(res.data.projected_end_month, '2027-10');
});

test('changing the day back rewrites nothing and brings the calendar month back', async () => {
  const rows = () => JSON.stringify(db.prepare('SELECT * FROM budget_plans').all());
  const before = rows();
  assert.equal((await call(admin, 'PUT', '/preferences', { budget_month_start: 1 })).status, 200);
  assert.equal(rows(), before);
  const october = (await call(admin, 'GET', '/budget/summary?month=2026-10')).data;
  assert.equal(october.month, '2026-10');
  const budget = (await (await fetch(`${BASE}/api/v1/dashboard`, { headers: { Cookie: admin.cookie } })).json()).budget;
  assert.equal('period' in budget, false);
});

test('expected subscription payments start with the running budget month', async () => {
  const { expectedSubscriptionEntries } = await import('../server/services/subscription-budget-projection.js');
  const { id: user } = /** @type {{ id: number }} */ (db.prepare("SELECT id FROM users WHERE username = 'admin'").get());
  const entry = db.prepare(`INSERT INTO budget_entries (title, amount, category, date, created_by, owner_id)
    VALUES ('sub', -1, 'subscriptions', '2026-10-01', ?, ?)`).run(user, user).lastInsertRowid;
  db.prepare(`INSERT INTO budget_subscriptions (name, amount, currency, billing_cycle, cycle_interval, next_payment_date, created_by, owner_id, budget_entry_id)
    VALUES ('sub', 1, 'EUR', 'daily', 1, '2026-10-20', ?, ?, ?)`).run(user, user, entry);
  const window = { from: '2026-10-01', to: '2026-10-31', today: '2026-10-28' };
  const first = () => expectedSubscriptionEntries(db, window).entries.map((/** @type {any} */ e) => e.date).sort()[0];
  assert.equal((await call(admin, 'PUT', '/preferences', { budget_month_start: 27 })).status, 200);
  assert.equal(first(), '2026-10-27', 'what is before the running period stays empty');
  assert.equal((await call(admin, 'PUT', '/preferences', { budget_month_start: 1 })).status, 200);
  assert.equal(first(), '2026-10-21');
});

test('the current period is the household\'s: just before and on the start day in its zone', async () => {
  assert.equal((await call(admin, 'PUT', '/preferences', { budget_month_start: 27 })).status, 200);
  // Kiritimati is UTC+14: the household reaches the 27th at 10:00 UTC on the 26th.
  assert.equal((await call(admin, 'PUT', '/preferences', { timezone: 'Pacific/Kiritimati' })).status, 200);
  for (const [now, month] of [['2026-10-26T09:59:00Z', '2026-10'], ['2026-10-26T10:00:00Z', '2026-11']]) {
    mock.timers.setTime(Date.parse(now));
    assert.equal((await call(admin, 'GET', '/budget/summary')).data.month, month, `summary ${now}`);
    const plan = (await call(admin, 'GET', '/budget/plans')).data;
    assert.deepEqual([plan.month, plan.isCurrentMonth], [month, true], `plan ${now}`);
    const stats = (await call(admin, 'GET', '/budget/stats?range=month')).data;
    assert.equal(stats.from, month === '2026-10' ? '2026-09-27' : '2026-10-27', `stats ${now}`);
    const res = await fetch(`${BASE}/api/v1/budget/export`, { headers: { Cookie: admin.cookie } });
    assert.match(res.headers.get('content-disposition') ?? '', new RegExp(`budget-${month}\\.csv`), `export ${now}`);
    const csv = (await res.text()).split('\n').slice(1).map((line) => line.slice(0, 10));
    assert.equal(csv.includes('2026-10-27'), month === '2026-11', `export rows ${now}`);
  }
});

// --------------------------------------------------------------------------
// The rules decided in the review of #3676
// --------------------------------------------------------------------------

/** Runs `fn` with the household's clock and start day set, and puts both back. */
async function on(/** @type {string} */ day, /** @type {number} */ startDay, /** @type {() => Promise<void>} */ fn) {
  mock.timers.setTime(Date.parse(`${day}T12:00:00Z`));
  assert.equal((await call(admin, 'PUT', '/preferences', { timezone: 'UTC', budget_month_start: startDay })).status, 200);
  try { await fn(); } finally {
    assert.equal((await call(admin, 'PUT', '/preferences', { budget_month_start: 1 })).status, 200);
  }
}
/** Books the next installment the way the card does (loanPaymentDate). */
async function payNext(/** @type {any} */ loan, /** @type {string} */ today) {
  const res = await call(admin, 'POST', `/budget/loans/${loan.id}/payments`, { paid_date: loan.next_due_date || today });
  assert.equal(res.status, 201, res.text);
  return res.data;
}

test('a loan without a due day: the installment is booked in the budget month the card names', async () => {
  for (const [today, startDay, start, dates] of /** @type {[string, number, string, string[]][]} */ ([
    // The month is running: today.
    ['2026-10-28', 27, '2026-11', ['2026-10-28']],
    ['2026-10-10', 6, '2026-10', ['2026-10-10']],
    // Over: a day inside the named month, the 1st where the month holds it.
    ['2026-10-28', 27, '2026-09', ['2026-09-01', '2026-10-01', '2026-10-28']],
    ['2026-11-10', 6, '2026-09', ['2026-09-06', '2026-10-06', '2026-11-10']],
    ['2026-11-03', 6, '2026-09', ['2026-09-06', '2026-11-03']],
    // Behind across the turn of the year.
    ['2027-01-20', 16, '2026-12', ['2026-12-01', '2027-01-01', '2027-01-20']],
    ['2026-11-10', 1, '2026-09', ['2026-09-01', '2026-10-01', '2026-11-10']],
  ])) {
    await on(today, startDay, async () => {
      const where = `start ${startDay}, ${today}`;
      const created = await call(admin, 'POST', '/budget/loans', { title: 'none', borrower: 'bank', total_amount: 1200, installment_count: 12, start_month: start });
      assert.equal(created.status, 201, created.text);
      let loan = created.data;
      let month = start;
      for (const date of dates) {
        assert.equal(loan.next_due_month, month, `${where}: the card names the month the installment is counted in`);
        const { payment, loan: after } = await payNext(loan, today);
        assert.equal(payment.paid_date, date, where);
        assert.equal(budgetMonthOf(payment.paid_date, startDay), month, `${where}: booked where the card says`);
        const listed = (await call(admin, 'GET', `/budget?month=${month}`)).data;
        assert.ok(listed.some((/** @type {any} */ e) => e.id === payment.budget_entry_id), `${where}: ${month} lists it`);
        loan = after;
        month = new Date(Date.parse(`${month}-01T00:00:00Z`) + 32 * 86_400_000).toISOString().slice(0, 7);
      }
    });
  }
});

test('a loan without a due day, paid ahead of its month, is dated today', async () => {
  await on('2026-10-20', 27, async () => {
    const loan = (await call(admin, 'POST', '/budget/loans', { title: 'ahead', borrower: 'bank', total_amount: 1200, installment_count: 12, start_month: '2026-11' })).data;
    assert.equal(loan.next_due_month, '2026-11');
    assert.equal(loan.next_due_date, null, 'November starts on 27 October: no day in it is over');
    assert.equal((await payNext(loan, '2026-10-20')).payment.paid_date, '2026-10-20');
  });
});

test('a loan without a due day ends in the month of its last installment, counted from the running budget month', async () => {
  await on('2026-10-28', 27, async () => {
    const create = async (/** @type {string} */ start) => (await call(admin, 'POST', '/budget/loans', {
      title: 'end', borrower: 'bank', total_amount: 300, installment_count: 3, start_month: start,
    })).data;
    assert.equal((await create('2026-11')).projected_end_month, '2027-01');
    assert.equal((await create('2026-10')).projected_end_month, '2027-01', 'October is over: its installment is paid in November at the earliest');
    const fixed = await call(admin, 'POST', '/budget/loans', {
      title: 'fixed', borrower: 'bank', principal: 12000, start_month: '2026-11', interest_mode: 'fixed_then_variable',
      fixed_rate: 3, followup_rate: 4, fixed_period_months: 12, term_months: 60, initial_repayment_rate: 3,
    });
    assert.equal(fixed.status, 201, fixed.text);
    assert.equal(fixed.data.interest.binding_end_month, '2027-11');
    // The second installment is the first on the follow-up rate. It belongs to
    // November, and November runs from 27 October.
    const short = await call(admin, 'POST', '/budget/loans', {
      title: 'short', borrower: 'bank', principal: 12000, start_month: '2026-10', interest_mode: 'fixed_then_variable',
      fixed_rate: 3, followup_rate: 4, fixed_period_months: 1, term_months: 60, initial_repayment_rate: 3,
    });
    assert.equal(short.status, 201, short.text);
    const rateOn = async (/** @type {string} */ day) => {
      mock.timers.setTime(Date.parse(`${day}T12:00:00Z`));
      const { loans } = (await call(admin, 'GET', '/budget/loans')).data;
      return loans.find((/** @type {any} */ l) => l.id === short.data.id).interest.current_rate;
    };
    assert.deepEqual([await rateOn('2026-10-26'), await rateOn('2026-10-27')], [3, 4]);
  });
});

test('summary and plan say which days they sum, on the calendar month too', async () => {
  for (const [startDay, period] of /** @type {[number, { from: string, to: string }][]} */ ([
    [27, { from: '2026-09-27', to: '2026-10-26' }],
    [6, { from: '2026-10-06', to: '2026-11-05' }],
    [1, { from: '2026-10-01', to: '2026-10-31' }],
  ])) {
    await on('2026-10-28', startDay, async () => {
      assert.deepEqual((await call(admin, 'GET', '/budget/summary?month=2026-10')).data.period, period);
      assert.deepEqual((await call(admin, 'GET', '/budget/plans?month=2026-10')).data.period, period);
    });
  }
});

test('start day 6 over HTTP: every reader counts 6 December to 5 January as December', async () => {
  await on('2027-01-03', 6, async () => {
    const days = ['2026-12-05', '2026-12-06', '2026-12-31', '2027-01-05', '2027-01-06'];
    const ids = [];
    for (const [i, date] of days.entries()) {
      const res = await call(admin, 'POST', '/budget', { title: 'turn', amount: -(10 ** i), category: 'food', date });
      assert.equal(res.status, 201, res.text);
      ids.push(res.data.id);
    }
    const mine = (/** @type {any[]} */ rows) => rows.filter((e) => e.title === 'turn').map((e) => e.date).sort();
    assert.deepEqual(mine((await call(admin, 'GET', '/budget?month=2026-12')).data), days.slice(1, 4));
    assert.deepEqual(mine((await call(admin, 'GET', '/budget')).data), days.slice(1, 4), '3 January is still December');
    assert.equal((await call(admin, 'GET', '/budget/summary')).data.month, '2026-12');
    assert.equal((await call(admin, 'GET', '/budget/plans')).data.month, '2026-12');
    const spent = async (/** @type {string} */ path) => (await call(admin, 'GET', path)).data;
    const rows = (await spent('/budget?month=2026-12')).filter((/** @type {any} */ e) => !e.is_pending && !e.expected && e.amount < 0 && !e.transfer_entry_id);
    const listed = rows.reduce((/** @type {number} */ sum, /** @type {any} */ e) => sum + e.amount, 0);
    assert.equal((await spent('/budget/summary?month=2026-12')).expenses, listed, 'the total is the sum of the list');
    const year = await spent('/budget/stats?range=year&anchor=2027-01-03');
    assert.deepEqual([year.from, year.to], ['2026-01-06', '2027-01-05'], '3 January 2027 is in the budget year 2026');
    assert.equal(year.series.at(-1).period, '2026-12');
    assert.equal(year.series.at(-1).expenses, listed);
    const csv = (await call(admin, 'GET', '/budget/export')).text;
    assert.equal(csv.split('\n').filter((line) => line.includes('turn')).length, 3);
    for (const id of ids) assert.equal((await call(admin, 'DELETE', `/budget/${id}`)).status, 204);
  });
});
