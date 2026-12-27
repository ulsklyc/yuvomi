/**
 * Test: automatic renewal of subscriptions (#1233)
 * Module: server/routes/subscriptions.js (bookDueSubscriptions, POST /:id/renew,
 *         PUT /:id), migration 303
 *
 * Money is booked without anybody looking, so what counts is that each due date
 * is booked exactly once: by the run, by hand, and by both at the same time. The
 * clock is an argument of the run; the household zone is set in the test.
 *
 * Run: npm run test:subscription-auto-renew
 */

process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret';
process.env.DB_PATH = ':memory:';
delete process.env.FIXER_API_KEY;

import test from 'node:test';
import assert from 'node:assert/strict';
import { createBudgetApp } from './budget-app.js';

const dbmod = await import('../server/db.js');
const { bookDueSubscriptions, _setRatesForTest } = await import('../server/routes/subscriptions.js');
const { runDueRenewals } = await import('../server/services/subscription-renewal-scheduler.js');
const { todayKey } = await import('../server/utils/timezone.js');
const { addBillingCycle } = await import('../server/services/subscriptions.js');
const { nextPaymentNotBefore, missedPaymentsToBook } = await import('../server/utils/interval-date.js');
const db = dbmod.get();

const ADA = Number(db.prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES ('ada', 'Ada', 'x', 'member')").run().lastInsertRowid);
const config = (/** @type {string} */ key, /** @type {string} */ value) => db.prepare(`
  INSERT INTO sync_config (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value
`).run(key, value);
config('currency', 'EUR');
config('budget_mode', 'shared');
config('household_timezone', 'UTC');

const app = await createBudgetApp({
  mount: ['subscriptions'],
  auth: (/** @type {any} */ req, /** @type {any} */ _res, /** @type {() => void} */ next) => {
    req.authUserId = ADA; req.authRole = 'member'; req.session = { userId: ADA, role: 'member' };
    next();
  },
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
async function create(/** @type {Record<string, unknown>} */ fields) {
  const res = await call('POST', '', {
    name: 'Radio', amount: 10, currency: 'EUR', billing_cycle: 'monthly', cycle_interval: 1,
    next_payment_date: '2030-01-15', auto_renew: true, reminder_enabled: false, ...fields,
  });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.data;
}
const row = (/** @type {number} */ id) => /** @type {any} */ (db.prepare('SELECT * FROM budget_subscriptions WHERE id = ?').get(id));
/** Every entry of the subscription as "day amount", the expected next one included. */
const entries = (/** @type {string} */ name) => /** @type {any[]} */ (db.prepare(
  'SELECT date, amount FROM budget_entries WHERE title LIKE ? ORDER BY date, id',
).all(`${name}%`)).map((entry) => `${entry.date} ${entry.amount}`);
const at = (/** @type {string} */ iso) => new Date(iso);
/** Ends every subscription of a test, so the next run does not see it. */
test.afterEach(() => { db.prepare('DELETE FROM budget_subscriptions').run(); db.prepare('DELETE FROM budget_entries').run(); });

test('the due day is booked once and the date moves on; the day before nothing happens', async () => {
  const { id } = await create({});
  assert.deepEqual(await bookDueSubscriptions(at('2030-01-14T23:59:00Z')), { booked: 0, failed: 0 });
  assert.deepEqual(await bookDueSubscriptions(at('2030-01-15T00:01:00Z')), { booked: 1, failed: 0 });
  assert.equal(row(id).next_payment_date, '2030-02-15');
  assert.equal(row(id).occurrences_done, 1);
  assert.deepEqual(entries('Radio'), ['2030-01-15 -10', '2030-02-15 -10']);
  assert.deepEqual(await bookDueSubscriptions(at('2030-01-15T01:01:00Z')), { booked: 0, failed: 0 }, 'a second run books nothing');
  assert.equal(entries('Radio').length, 2);
});

test('missed days are caught up one by one, on the grid of the subscription', async () => {
  const { id } = await create({ billing_cycle: 'weekly', cycle_interval: 2, next_payment_date: '2030-01-01' });
  assert.equal((await bookDueSubscriptions(at('2030-02-12T12:00:00Z'))).booked, 4);
  assert.deepEqual(entries('Radio').map((entry) => entry.slice(0, 10)),
    ['2030-01-01', '2030-01-15', '2030-01-29', '2030-02-12', '2030-02-26']);
  assert.equal(row(id).occurrences_done, 4);
});

test('the end condition completes the subscription, by number and by date', async () => {
  const counted = await create({ name: 'Counted', end_type: 'after_count', occurrence_count: 2 });
  const dated = await create({ name: 'Dated', end_type: 'on_date', end_date: '2030-03-15' });
  await bookDueSubscriptions(at('2030-12-31T12:00:00Z'));
  assert.deepEqual(entries('Counted'), ['2030-01-15 -10', '2030-02-15 -10']);
  assert.deepEqual(entries('Dated'), ['2030-01-15 -10', '2030-02-15 -10', '2030-03-15 -10']);
  for (const { id } of [counted, dated]) assert.ok(row(id).completed_at && !row(id).enabled);
});

test('a manual, a paused and a completed subscription are left alone', async () => {
  const manual = await create({ auto_renew: undefined });
  assert.equal(manual.auto_renew, false, 'off unless asked for');
  const paused = await create({ enabled: false });
  assert.deepEqual(await bookDueSubscriptions(at('2031-01-01T00:00:00Z')), { booked: 0, failed: 0 });
  for (const { id } of [manual, paused]) assert.equal(row(id).next_payment_date, '2030-01-15');
});

test('switched on again after a pause it continues from today, without the paused days', async () => {
  const today = todayKey(db);
  const day = (/** @type {number} */ offset) => /** @type {any} */ (db.prepare('SELECT date(?, ?) AS day').get(today, `${offset} days`)).day;
  const fields = { billing_cycle: 'daily', cycle_interval: 7, next_payment_date: day(-24) };
  const auto = await create({ ...fields, enabled: false });
  assert.equal((await call('PUT', `/${auto.id}`, { enabled: true, next_payment_date: day(-24) })).body.data.next_payment_date, day(4));
  assert.equal((await bookDueSubscriptions()).booked, 0);
  // Asked to book them, the chosen date is kept, and a manual subscription keeps waiting.
  const chosen = await create({ ...fields, enabled: false });
  assert.equal((await call('PUT', `/${chosen.id}`, { enabled: true, next_payment_date: day(-3), missed: 'book' })).body.data.next_payment_date, day(-3));
  const manual = await create({ ...fields, enabled: false, auto_renew: false });
  assert.equal((await call('PUT', `/${manual.id}`, { enabled: true })).body.data.next_payment_date, day(-24));
});

test('switched on with an old date it books nothing for the past unless asked to', async () => {
  const today = todayKey(db);
  const day = (/** @type {number} */ offset) => /** @type {any} */ (db.prepare('SELECT date(?, ?) AS day').get(today, `${offset} days`)).day;
  const fields = { billing_cycle: 'daily', cycle_interval: 7, next_payment_date: day(-24) };
  const next = (/** @type {any} */ res) => { assert.ok(res.status < 300, JSON.stringify(res.body)); return res.body.data.next_payment_date; };
  assert.equal((await create(fields)).next_payment_date, day(4), 'created');
  assert.equal((await create({ ...fields, missed: null })).next_payment_date, day(4), 'null is no choice');
  assert.equal((await create({ ...fields, next_payment_date: day(-21) })).next_payment_date, today, 'due today stays due today');
  assert.equal((await create({ ...fields, auto_renew: false })).next_payment_date, day(-24), 'a manual one is not moved');
  assert.equal((await create({ ...fields, enabled: false })).next_payment_date, day(-24), 'a paused one is not moved');
  const manual = await create({ ...fields, auto_renew: false });
  assert.equal(next(await call('PUT', `/${manual.id}`, { auto_renew: true })), day(4), 'switched on');
  assert.equal(next(await call('PUT', `/${manual.id}`, { next_payment_date: day(-10) })), day(4), 'and set back');
  db.prepare('DELETE FROM budget_subscriptions').run();
  db.prepare('DELETE FROM budget_entries').run();
  const booked = await create({ ...fields, missed: 'book' });
  assert.equal(booked.next_payment_date, day(-24));
  // The backlog of a running one is the server's: an edit does not drop it.
  assert.equal(next(await call('PUT', `/${booked.id}`, { notes: 'x', next_payment_date: day(-24) })), day(-24));
  assert.equal((await bookDueSubscriptions()).booked, 4);
  assert.equal(row(booked.id).next_payment_date, day(4));
  assert.equal((await call('POST', '', { ...fields, name: 'x', amount: 1, currency: 'EUR', missed: 'later' })).status, 400);
  // Past its end date nothing is left to renew: refused, not stored and completed.
  const over = await call('POST', '', { ...fields, name: 'x', amount: 1, currency: 'EUR', auto_renew: true, end_type: 'on_date', end_date: day(-5) });
  assert.equal(over.body.reason, 'subscriptions_end_before_next_payment');
});

test('the number in the question is the number the server books, on the same grid', () => {
  // By hand, one step at a time, as the run does it.
  const walk = (/** @type {string} */ from, /** @type {string} */ cycle, /** @type {number} */ interval, /** @type {string} */ today) => {
    let date = from; let skipped = 0;
    while (date < today) { date = addBillingCycle(date, cycle, interval); skipped += 1; }
    return { date, skipped };
  };
  for (const cycle of ['daily', 'weekly', 'monthly', 'yearly']) {
    for (const interval of [1, 2, 7]) {
      for (const from of ['2024-02-29', '2025-01-31', '2026-10-24', '2026-12-27', '2027-01-01']) {
        assert.deepEqual(nextPaymentNotBefore(from, cycle, interval, '2026-12-27'), walk(from, cycle, interval, '2026-12-27'), `${cycle} ${interval} ${from}`);
      }
    }
  }
  assert.deepEqual(nextPaymentNotBefore('2026-12-01', 'daily', 7, '2026-12-27', '2026-12-15'), { date: '2026-12-29', skipped: 3 }, 'the end day itself counts');
  assert.deepEqual(nextPaymentNotBefore('2026-01-31', 'monthly', 1, '2026-12-27', '2026-03-28'), { date: '2026-12-28', skipped: 3 });
});

test('the number of missed payments is what "book" books: paid days do not count', async () => {
  const today = todayKey(db);
  const day = (/** @type {number} */ offset) => /** @type {any} */ (db.prepare('SELECT date(?, ?) AS day').get(today, `${offset} days`)).day;
  const month = (/** @type {number} */ year, /** @type {number} */ m, /** @type {number} */ d) => new Date(Date.UTC(year, m, d)).toISOString().slice(0, 10);
  const [y, m] = today.split('-').map(Number);
  for (const [fields, paid] of /** @type {[any, string[]][]} */ ([
    [{ billing_cycle: 'daily', cycle_interval: 7, next_payment_date: day(-24) }, [day(-17), day(-3), day(-16)]],
    [{ billing_cycle: 'daily', cycle_interval: 7, next_payment_date: day(-24), end_type: 'on_date', end_date: day(-8) }, [day(-24)]],
    [{ billing_cycle: 'daily', cycle_interval: 7, next_payment_date: day(-24), end_type: 'after_count', occurrence_count: 2 }, [day(-24)]],
    // The 31st clamps and stays clamped: the grid of the run.
    [{ billing_cycle: 'monthly', cycle_interval: 1, next_payment_date: month(y - 1, 0, 31) }, [month(y - 1, 2, 28), month(y - 1, 3, 28)]],
  ])) {
    const { id } = await create({ ...fields, missed: 'book' });
    const entry = Number(db.prepare("INSERT INTO budget_entries (title, amount, category, date, created_by) VALUES ('paid', -10, 'subscriptions', ?, ?)").run(today, ADA).lastInsertRowid);
    for (const due of paid) db.prepare('INSERT INTO subscription_payments (subscription_id, due_date, budget_entry_id) VALUES (?, ?, ?)').run(id, due, entry);
    const listed = (await call('GET', '', undefined)).body.data.subscriptions.find((/** @type {any} */ s) => s.id === id);
    assert.deepEqual([...listed.paid_days].sort(), [...paid].sort(), 'the list names the paid days');
    const asked = missedPaymentsToBook(fields.next_payment_date, fields.billing_cycle, fields.cycle_interval, today, {
      lastDay: fields.end_date, left: fields.occurrence_count, paid: listed.paid_days,
    });
    await bookDueSubscriptions();
    const booked = /** @type {any} */ (db.prepare('SELECT COUNT(*) AS n FROM subscription_payments WHERE subscription_id = ? AND due_date < ?').get(id, today)).n
      - paid.filter((due) => due < today).length;
    assert.equal(asked, booked, JSON.stringify(fields));
    db.prepare('DELETE FROM budget_subscriptions').run();
    db.prepare('DELETE FROM budget_entries').run();
  }
  // A paid day off the grid or outside the range takes nothing away.
  assert.equal(missedPaymentsToBook('2026-12-01', 'daily', 7, '2026-12-27', { paid: ['2026-12-02', '2026-11-24', '2026-12-29'] }), 4);
  assert.equal(missedPaymentsToBook('2026-12-01', 'daily', 7, '2026-12-27', { paid: ['2026-12-01', '2026-12-08', '2026-12-15', '2026-12-22'] }), 0);
});

test('one that was created paused counts as never started until it is switched on', async () => {
  const paused = await create({ enabled: false });
  assert.equal(row(paused.id).never_started, 1);
  assert.equal((await call('PUT', `/${paused.id}`, { notes: 'x' })).status, 200);
  assert.equal(row(paused.id).never_started, 1, 'an edit while paused changes nothing');
  assert.equal((await call('PUT', `/${paused.id}`, { enabled: true })).status, 200);
  assert.equal(row(paused.id).never_started, 0);
  await call('PUT', `/${paused.id}`, { enabled: false });
  assert.equal(row(paused.id).never_started, 0, 'paused again, it has run');
  const running = await create({});
  await call('PUT', `/${running.id}`, { enabled: false });
  assert.equal(row(running.id).never_started, 0);
});

test('today is the day of the household, on both sides of UTC', async () => {
  try {
    for (const [zone, before, after] of [
      ['Pacific/Auckland', '2030-01-14T10:30:00Z', '2030-01-14T11:30:00Z'],
      ['America/Los_Angeles', '2030-01-15T07:30:00Z', '2030-01-15T08:30:00Z'],
    ]) {
      config('household_timezone', zone);
      const { id } = await create({ name: zone });
      await bookDueSubscriptions(at(before));
      assert.equal(row(id).next_payment_date, '2030-01-15', `${zone}: still the day before`);
      await bookDueSubscriptions(at(after));
      assert.equal(row(id).next_payment_date, '2030-02-15', `${zone}: the day has begun`);
      db.prepare('DELETE FROM budget_subscriptions').run();
    }
  } finally {
    config('household_timezone', 'UTC');
  }
});

test('a reminder of the due day goes out before that day is booked', async () => {
  const { id } = await create({ reminder_enabled: true, reminder_days: 0 });
  const remindAt = () => /** @type {any} */ (db.prepare("SELECT remind_at FROM reminders WHERE entity_type = 'subscription' AND entity_id = ?").get(id)).remind_at;
  assert.equal(remindAt(), '2030-01-15T09:00');
  await bookDueSubscriptions(at('2030-01-15T00:30:00Z'));
  assert.equal(remindAt(), '2030-01-15T09:00', 'the reminder of today is still there');
  await bookDueSubscriptions(at('2030-01-15T09:30:00Z'));
  assert.equal(row(id).next_payment_date, '2030-02-15');
  assert.equal(remindAt(), '2030-02-15T09:00');
  // A reminder ahead of time never holds a payment back, and neither does a missed day.
  const early = await create({ name: 'Early', reminder_enabled: true, reminder_days: 3 });
  const missed = await create({ name: 'Missed', reminder_enabled: true, reminder_days: 0, next_payment_date: '2030-01-14' });
  await bookDueSubscriptions(at('2030-01-15T00:30:00Z'));
  assert.equal(row(early.id).next_payment_date, '2030-02-15');
  assert.equal(row(missed.id).next_payment_date, '2030-02-14');
});

test('a click on a page from before the run books nothing more', async () => {
  const { id } = await create({});
  await bookDueSubscriptions(at('2030-01-15T12:00:00Z'));
  const stale = await call('POST', `/${id}/renew`, { due_date: '2030-01-15' });
  assert.equal(stale.status, 200);
  assert.equal(stale.body.data.next_payment_date, '2030-02-15');
  assert.equal(stale.body.undo, undefined, 'nothing happened, nothing to undo');
  assert.equal(entries('Radio').length, 2);
  const early = await call('POST', `/${id}/renew`, { due_date: '2030-02-15' });
  assert.equal(early.body.data.next_payment_date, '2030-03-15', 'paying ahead still works');
  assert.deepEqual(await bookDueSubscriptions(at('2030-02-15T12:00:00Z')), { booked: 0, failed: 0 });
});

test('the run and a click at the same moment book the due date once', async () => {
  const { id } = await create({});
  await Promise.all([
    bookDueSubscriptions(at('2030-01-15T12:00:00Z')), call('POST', `/${id}/renew`, { due_date: '2030-01-15' }),
    bookDueSubscriptions(at('2030-01-15T12:00:00Z')),
  ]);
  assert.deepEqual(entries('Radio'), ['2030-01-15 -10', '2030-02-15 -10']);
  assert.equal(row(id).occurrences_done, 1);
});

test('a form saved with the date from before the run does not book the payment again', async () => {
  const { id } = await create({ end_type: 'after_count', occurrence_count: 3 });
  await bookDueSubscriptions(at('2030-01-15T12:00:00Z'));
  await call('PUT', `/${id}`, { notes: 'x', next_payment_date: '2030-01-15' });
  await bookDueSubscriptions(at('2030-01-15T13:00:00Z'));
  assert.equal(row(id).next_payment_date, '2030-02-15');
  assert.equal(row(id).occurrences_done, 1, 'one payment, counted once');
  assert.deepEqual(entries('Radio'), ['2030-01-15 -10', '2030-02-15 -10']);
  // By hand the same, and the undo of that step brings back what was there.
  await call('PUT', `/${id}`, { next_payment_date: '2030-01-15' });
  const again = await call('POST', `/${id}/renew`, {});
  assert.deepEqual(entries('Radio'), ['2030-01-15 -10', '2030-02-15 -10']);
  const undone = await call('POST', `/${id}/renew/undo`, again.body.undo);
  assert.equal(undone.status, 200, JSON.stringify(undone.body));
  assert.equal(row(id).next_payment_date, '2030-01-15');
  assert.equal(row(id).occurrences_done, 1);
});

test('a payment taken back or deleted can be booked again', async () => {
  const { id } = await create({ auto_renew: false });
  const paid = await call('POST', `/${id}/renew`, {});
  assert.equal((await call('POST', `/${id}/renew/undo`, paid.body.undo)).status, 200);
  assert.deepEqual(entries('Radio'), ['2030-01-15 -10']);
  await call('POST', `/${id}/renew`, {});
  assert.deepEqual(entries('Radio'), ['2030-01-15 -10', '2030-02-15 -10']);
  assert.equal(row(id).occurrences_done, 1);
  db.prepare("DELETE FROM budget_entries WHERE date = '2030-01-15'").run();
  await call('PUT', `/${id}`, { next_payment_date: '2030-01-15' });
  await call('POST', `/${id}/renew`, {});
  assert.deepEqual(entries('Radio'), ['2030-01-15 -10', '2030-02-15 -10']);
});

test('one failing subscription does not stop the others, and the tick reports it', async () => {
  const broken = await create({ name: 'Broken' });
  const fine = await create({ name: 'Fine' });
  db.exec(`CREATE TEMP TRIGGER break_one BEFORE UPDATE OF next_payment_date ON budget_subscriptions
    WHEN OLD.id = ${Number(broken.id)} BEGIN SELECT RAISE(ABORT, 'broken'); END`);
  try {
    assert.deepEqual(await runDueRenewals(() => bookDueSubscriptions(at('2030-01-15T12:00:00Z'))), { booked: 1, failed: 1 });
  } finally {
    db.exec('DROP TRIGGER break_one');
  }
  assert.equal(row(broken.id).next_payment_date, '2030-01-15');
  assert.equal(row(fine.id).next_payment_date, '2030-02-15');
  assert.equal(await runDueRenewals(() => Promise.reject(new Error('no connection'))), null, 'the timer never sees a rejection');
});

test('with the budget module switched off nothing is booked; switched on, the days are caught up', async () => {
  const { id } = await create({});
  try {
    config('disabled_modules', '["budget"]');
    assert.deepEqual(await bookDueSubscriptions(at('2030-02-15T12:00:00Z')), { booked: 0, failed: 0 });
    assert.equal(row(id).next_payment_date, '2030-01-15');
  } finally {
    config('disabled_modules', '[]');
  }
  assert.equal((await bookDueSubscriptions(at('2030-02-15T12:00:00Z'))).booked, 2);
});

test('a long backlog is booked in portions and leaves the server answering', async () => {
  const { id } = await create({ billing_cycle: 'daily', next_payment_date: '2028-01-01' });
  let timerRan = false;
  setTimeout(() => { timerRan = true; }, 0);
  assert.equal((await bookDueSubscriptions(at('2030-01-15T12:00:00Z'))).booked, 400);
  assert.ok(timerRan, 'other work ran while it was booking');
  assert.equal(row(id).next_payment_date, '2029-02-04');
  assert.equal((await bookDueSubscriptions(at('2030-01-15T13:00:00Z'))).booked, 346, 'the next run goes on');
});

test('without an exchange rate to the currency of its account the run waits, and books once there is one', async () => {
  let rates = /** @type {Record<string, number>} */ ({});
  _setRatesForTest(async (/** @type {string} */ _base, /** @type {string[]} */ currencies) => ({
    rates: Object.fromEntries(currencies.filter((code) => rates[code]).map((code) => [code, rates[code]])),
  }));
  const account = Number(db.prepare("INSERT INTO budget_accounts (name, type, currency, created_by) VALUES ('Chase', 'checking', 'USD', ?)").run(ADA).lastInsertRowid);
  try {
    const { id } = await create({ account_id: account });
    for (const day of ['2030-01-15', '2030-02-15', '2030-03-15']) {
      assert.deepEqual(await bookDueSubscriptions(at(`${day}T12:00:00Z`)), { booked: 0, failed: 0 }, day);
    }
    assert.equal(row(id).next_payment_date, '2030-01-15', 'the date waits');
    assert.equal(row(id).occurrences_done, 0);
    assert.deepEqual(entries('Radio'), [], 'never 10 EUR as 10 USD');
    // One EUR is two USD: the days are caught up at the right amount.
    rates = { EUR: 2 };
    assert.deepEqual(await bookDueSubscriptions(at('2030-03-15T13:00:00Z')), { booked: 3, failed: 0 });
    assert.deepEqual(entries('Radio'), ['2030-01-15 -20', '2030-02-15 -20', '2030-03-15 -20', '2030-04-15 -20']);
    // The rate goes away again: the expected entry stays unpaid and keeps its amount.
    rates = {};
    assert.equal((await bookDueSubscriptions(at('2030-04-15T12:00:00Z'))).booked, 0);
    assert.equal(row(id).next_payment_date, '2030-04-15');
    // In the currency of the budget nothing waits: there the amount stands in for a missing rate, as everywhere.
    const plain = await create({ name: 'Plain', currency: 'USD' });
    assert.equal((await bookDueSubscriptions(at('2030-01-15T12:00:00Z'))).booked, 1);
    assert.equal(row(plain.id).next_payment_date, '2030-02-15');
  } finally {
    _setRatesForTest(null);
    db.prepare('DELETE FROM budget_subscriptions').run();
    db.prepare('DELETE FROM budget_accounts').run();
  }
});

test('an account changed while the rate is on its way is seen: no amount in the wrong currency', async () => {
  const account = (/** @type {string} */ currency) => Number(db.prepare("INSERT INTO budget_accounts (name, type, currency, created_by) VALUES (?, 'checking', ?, ?)").run(currency, currency, ADA).lastInsertRowid);
  const [usd, chf] = [account('USD'), account('CHF')];
  /** @type {(() => void) | null} */
  let meanwhile = null;
  // One EUR is two USD; there is no rate to CHF.
  _setRatesForTest(async (/** @type {string} */ base) => {
    meanwhile?.();
    meanwhile = null;
    return { rates: base === 'USD' ? { EUR: 2 } : {} };
  });
  try {
    const moved = await create({ account_id: usd });
    const linked = row(moved.id).budget_entry_id;
    meanwhile = () => { db.prepare('UPDATE budget_entries SET account_id = ? WHERE id = ?').run(chf, linked); };
    assert.deepEqual(await bookDueSubscriptions(at('2030-01-15T12:00:00Z')), { booked: 0, failed: 0 });
    assert.equal(row(moved.id).next_payment_date, '2030-01-15', 'it waits for a rate to the new account');
    db.prepare('DELETE FROM budget_subscriptions').run();
    db.prepare('DELETE FROM budget_entries').run();
    // The same without an entry, and the currency of the account itself changes.
    const bare = await create({ account_id: usd });
    db.prepare('DELETE FROM budget_entries').run();
    meanwhile = () => { db.prepare("UPDATE budget_accounts SET currency = 'CHF' WHERE id = ?").run(usd); };
    assert.deepEqual(await bookDueSubscriptions(at('2030-01-15T12:00:00Z')), { booked: 0, failed: 0 });
    assert.equal(row(bare.id).occurrences_done, 0, 'no payment counted without an entry');
  } finally {
    _setRatesForTest(null);
    db.prepare('DELETE FROM budget_subscriptions').run();
    db.prepare('DELETE FROM budget_accounts').run();
  }
});

/** Rates of a test: what one unit of each currency is in the base currency. Empty: there are none. */
const useRates = (/** @type {Record<string, number>} */ rates) => _setRatesForTest(async (/** @type {string} */ _base, /** @type {string[]} */ currencies) => ({
  rates: Object.fromEntries(currencies.filter((code) => rates[code]).map((code) => [code, rates[code]])),
}));
const usdAccount = () => Number(db.prepare("INSERT INTO budget_accounts (name, type, currency, created_by) VALUES ('Chase', 'checking', 'USD', ?)").run(ADA).lastInsertRowid);

test('an expected entry that somebody deleted is written again and booked, on every account', async () => {
  useRates({ EUR: 2, USD: 2 });
  try {
    for (const [label, fields, amount] of /** @type {[string, Record<string, unknown>, number][]} */ ([
      ['same currency', {}, -10],
      ['another currency than the budget', { currency: 'USD' }, -20],
      ['an account in another currency', { account_id: usdAccount() }, -20],
    ])) {
      const { id } = await create(fields);
      db.prepare('DELETE FROM budget_entries').run();
      assert.equal(row(id).budget_entry_id, null, label);
      assert.deepEqual(await bookDueSubscriptions(at('2030-01-15T12:00:00Z')), { booked: 1, failed: 0 }, label);
      assert.deepEqual(entries('Radio'), [`2030-01-15 ${amount}`, `2030-02-15 ${amount}`], label);
      assert.equal(row(id).occurrences_done, 1, label);
      const paid = /** @type {any} */ (db.prepare('SELECT due_date, budget_entry_id FROM subscription_payments WHERE subscription_id = ?').all(id));
      assert.deepEqual(paid.map((/** @type {any} */ p) => p.due_date), ['2030-01-15'], label);
      assert.notEqual(paid[0].budget_entry_id, row(id).budget_entry_id, label);
      db.prepare('DELETE FROM budget_subscriptions').run();
      db.prepare('DELETE FROM budget_entries').run();
    }
    // Set back to a due date that is paid, without an expected entry: nothing is written for it again.
    const { id } = await create({});
    await bookDueSubscriptions(at('2030-01-15T12:00:00Z'));
    await call('PUT', `/${id}`, { next_payment_date: '2030-01-15' });
    db.prepare('DELETE FROM budget_entries WHERE id = ?').run(row(id).budget_entry_id);
    await bookDueSubscriptions(at('2030-01-15T13:00:00Z'));
    assert.deepEqual(entries('Radio'), ['2030-01-15 -10', '2030-02-15 -10']);
    assert.equal(row(id).occurrences_done, 1);
  } finally {
    _setRatesForTest(null);
    db.prepare('DELETE FROM budget_subscriptions').run();
    db.prepare('DELETE FROM budget_accounts').run();
  }
});

test('"Mark as renewed" writes and books a missing expected entry too, and its undo takes it back', async () => {
  useRates({ EUR: 2, USD: 2 });
  const usd = usdAccount();
  try {
    for (const [label, fields, amount] of /** @type {[string, Record<string, unknown>, number][]} */ ([
      ['same currency', {}, -10],
      ['another currency than the budget', { currency: 'USD' }, -20],
      ['an account in another currency', { account_id: usd }, -20],
      ['the last payment', { end_type: 'after_count', occurrence_count: 1 }, -10],
    ])) {
      const { id } = await create({ auto_renew: false, ...fields });
      db.prepare('DELETE FROM budget_entries').run();
      const paid = await call('POST', `/${id}/renew`, { due_date: '2030-01-15' });
      assert.equal(paid.status, 200, `${label}: ${JSON.stringify(paid.body)}`);
      const last = fields.end_type === 'after_count';
      assert.deepEqual(entries('Radio'), [`2030-01-15 ${amount}`, ...(last ? [] : [`2030-02-15 ${amount}`])], label);
      assert.equal(row(id).occurrences_done, 1, label);
      assert.equal((await call('POST', `/${id}/renew/undo`, paid.body.undo)).status, 200, label);
      assert.deepEqual(entries('Radio'), [`2030-01-15 ${amount}`], `${label}: undone`);
      assert.equal(row(id).occurrences_done, 0, label);
      db.prepare('DELETE FROM budget_subscriptions').run();
      db.prepare('DELETE FROM budget_entries').run();
    }
    // Without a rate to the currency of the account nothing is counted, and the answer says why.
    useRates({});
    const { id } = await create({ auto_renew: false, account_id: usd });
    const refused = await call('POST', `/${id}/renew`, { due_date: '2030-01-15' });
    assert.deepEqual([refused.status, refused.body.reason], [409, 'subscriptions_no_exchange_rate']);
    assert.deepEqual([row(id).next_payment_date, row(id).occurrences_done, entries('Radio')], ['2030-01-15', 0, []]);
    // A paused one books nothing, as before.
    const paused = await create({ name: 'Paused', auto_renew: false, enabled: false });
    assert.equal((await call('POST', `/${paused.id}/renew`, {})).status, 200);
    assert.deepEqual(entries('Paused'), []);
  } finally {
    _setRatesForTest(null);
    db.prepare('DELETE FROM budget_subscriptions').run();
    db.prepare('DELETE FROM budget_accounts').run();
  }
});

test('a due date that is already paid: the next entry is never written in the wrong currency', async () => {
  const usd = usdAccount();
  try {
    /** Paid, the date set back to the paid day, the expected entry gone. */
    const paidBefore = async (/** @type {boolean} */ auto) => {
      useRates({ EUR: 2, USD: 2 });
      const { id } = await create({ auto_renew: auto, account_id: usd });
      assert.equal((await call('POST', `/${id}/renew`, {})).status, 200);
      db.prepare("DELETE FROM budget_entries WHERE date = '2030-02-15'").run();
      db.prepare("UPDATE budget_subscriptions SET next_payment_date = '2030-01-15' WHERE id = ?").run(id);
      return id;
    };
    const clear = () => { db.prepare('DELETE FROM budget_entries').run(); db.prepare('DELETE FROM budget_subscriptions').run(); };
    const id = await paidBefore(false);
    useRates({});
    const refused = await call('POST', `/${id}/renew`, {});
    assert.deepEqual([refused.status, refused.body.reason], [409, 'subscriptions_no_exchange_rate']);
    assert.deepEqual([row(id).next_payment_date, row(id).occurrences_done, entries('Radio')], ['2030-01-15', 1, ['2030-01-15 -20']]);
    // The rate is known when it is asked for, and gone right after.
    for (const auto of [false, true]) {
      clear();
      const paid = await paidBefore(auto);
      let asked = 0;
      _setRatesForTest(async () => { asked += 1; if (asked > 1) throw new Error('rates down'); return { rates: { EUR: 2, USD: 2 } }; });
      if (auto) assert.equal((await bookDueSubscriptions(at('2030-01-15T12:00:00Z'))).failed, 0);
      else assert.equal((await call('POST', `/${paid}/renew`, {})).status, 200);
      assert.deepEqual(entries('Radio'), ['2030-01-15 -20', '2030-02-15 -20'], auto ? 'run' : 'click');
      assert.equal(row(paid).occurrences_done, 1);
    }
    // The last date needs no next entry, and so no rate.
    clear();
    const last = await paidBefore(false);
    db.prepare("UPDATE budget_subscriptions SET end_type = 'on_date', end_date = '2030-01-20' WHERE id = ?").run(last);
    useRates({});
    assert.equal((await call('POST', `/${last}/renew`, {})).status, 200);
    assert.deepEqual([Boolean(row(last).completed_at), entries('Radio')], [true, ['2030-01-15 -20']]);
  } finally {
    _setRatesForTest(null);
    db.prepare('DELETE FROM budget_entries').run();
    db.prepare('DELETE FROM budget_subscriptions').run();
    db.prepare('DELETE FROM budget_accounts').run();
  }
});

test('the expected entry stands on another account: its amount does not become the next one in another currency', async () => {
  const usd = usdAccount();
  try {
    for (const auto of [true, false]) {
      useRates({ EUR: 2, USD: 2 });
      const { id } = await create({ auto_renew: auto, account_id: usd });
      // This one payment comes from the budget itself, in EUR.
      db.prepare('UPDATE budget_entries SET account_id = NULL, amount = -10').run();
      useRates({});
      if (auto) assert.deepEqual(await bookDueSubscriptions(at('2030-02-15T12:00:00Z')), { booked: 1, failed: 0 });
      else assert.equal((await call('POST', `/${id}/renew`, {})).status, 200);
      assert.deepEqual([entries('Radio'), row(id).budget_entry_id], [['2030-01-15 -10'], null], 'the next one waits for a rate');
      assert.equal(row(id).next_payment_date, '2030-02-15');
      useRates({ EUR: 2, USD: 2 });
      if (auto) await bookDueSubscriptions(at('2030-02-15T12:00:00Z'));
      else assert.equal((await call('POST', `/${id}/renew`, {})).status, 200);
      assert.deepEqual(entries('Radio'), ['2030-01-15 -10', '2030-02-15 -20', '2030-03-15 -20']);
      db.prepare('DELETE FROM budget_entries').run();
      db.prepare('DELETE FROM budget_subscriptions').run();
    }
  } finally {
    _setRatesForTest(null);
    db.prepare('DELETE FROM budget_entries').run();
    db.prepare('DELETE FROM budget_subscriptions').run();
    db.prepare('DELETE FROM budget_accounts').run();
  }
});

test('clicks that wait for the rate of a missing entry together book one payment, and ask everything again', async () => {
  /** Holds every rate until `count` clicks wait for one, does `meanwhile`, and lets go. */
  const together = async (/** @type {number} */ id, /** @type {object[]} */ bodies, meanwhile = () => {}) => {
    let release = () => {};
    const held = new Promise((resolve) => { release = () => resolve(undefined); });
    let asked = 0;
    _setRatesForTest(async () => { asked += 1; await held; return { rates: { USD: 2 } }; });
    const clicks = bodies.map((body) => call('POST', `/${id}/renew`, body));
    while (asked < bodies.length) await new Promise((resolve) => setImmediate(resolve));
    meanwhile();
    release();
    return (await Promise.all(clicks)).map((res) => res.status);
  };
  const missing = async () => {
    useRates({ USD: 2 });
    const { id } = await create({ auto_renew: false, currency: 'USD' });
    db.prepare('DELETE FROM budget_entries').run();
    return id;
  };
  try {
    for (const body of [{ due_date: '2030-01-15' }, {}]) {
      const id = await missing();
      assert.deepEqual(await together(id, [body, body]), [200, 200]);
      assert.deepEqual(entries('Radio'), ['2030-01-15 -20', '2030-02-15 -20'], JSON.stringify(body));
      assert.equal(row(id).occurrences_done, 1);
    }
    const moved = await missing();
    assert.deepEqual(await together(moved, [{}], () => db.prepare("UPDATE budget_subscriptions SET next_payment_date = '2030-06-01' WHERE id = ?").run(moved)), [200]);
    assert.deepEqual([row(moved).next_payment_date, row(moved).occurrences_done, entries('Radio')], ['2030-06-01', 0, []], 'another date is not booked');
    const gone = await missing();
    assert.deepEqual(await together(gone, [{}], () => db.prepare('DELETE FROM budget_subscriptions WHERE id = ?').run(gone)), [404]);
    assert.deepEqual(entries('Radio'), []);
  } finally {
    _setRatesForTest(null);
    db.prepare('DELETE FROM budget_subscriptions').run();
  }
});

test('an expected entry deleted while the run is deciding is written with a rate', async () => {
  useRates({ USD: 2 });
  try {
    const { id } = await create({ currency: 'USD' });
    const run = bookDueSubscriptions(at('2030-01-15T12:00:00Z'));
    db.prepare('DELETE FROM budget_entries').run();
    assert.deepEqual(await run, { booked: 1, failed: 0 });
    assert.deepEqual(entries('Radio'), ['2030-01-15 -20', '2030-02-15 -20']);
    assert.equal(row(id).occurrences_done, 1);
  } finally {
    _setRatesForTest(null);
  }
});

test('a run while the subscription is still being saved books an entry too', async () => {
  // The first request for a rate, the one of the save, is held back; the run gets its own.
  let release = () => {};
  const held = new Promise((resolve) => { release = () => resolve(undefined); });
  let asked = 0;
  _setRatesForTest(async () => {
    asked += 1;
    if (asked === 1) await held;
    return { rates: { USD: 2 } };
  });
  try {
    const saving = create({ currency: 'USD' });
    while (!asked) await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(entries('Radio'), [], 'stored, but its entry waits for the rate');
    assert.deepEqual(await bookDueSubscriptions(at('2030-01-15T12:00:00Z')), { booked: 1, failed: 0 });
    release();
    const { id } = await saving;
    assert.deepEqual(entries('Radio'), ['2030-01-15 -20', '2030-02-15 -20']);
    assert.equal(row(id).occurrences_done, 1);
  } finally {
    release();
    _setRatesForTest(null);
  }
});

test('the currency of the household changed while a subscription waits for a rate: it books an entry', async () => {
  useRates({});
  try {
    const { id } = await create({ account_id: usdAccount() });
    assert.equal((await bookDueSubscriptions(at('2030-01-15T12:00:00Z'))).booked, 0, 'it waits');
    config('currency', 'USD');
    assert.deepEqual(await bookDueSubscriptions(at('2030-01-15T13:00:00Z')), { booked: 1, failed: 0 });
    // The currency of the budget has its fallback, as everywhere: the amount as it is.
    assert.deepEqual(entries('Radio'), ['2030-01-15 -10', '2030-02-15 -10']);
    assert.equal(row(id).occurrences_done, 1);
  } finally {
    config('currency', 'EUR');
    _setRatesForTest(null);
    db.prepare('DELETE FROM budget_subscriptions').run();
    db.prepare('DELETE FROM budget_accounts').run();
  }
});
