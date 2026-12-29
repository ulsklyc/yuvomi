/**
 * Test: Aufteilen beim Anlegen einer Buchung und Unterkategorie der Aufteilung (#2592)
 * Zweck: POST /api/v1/budget mit `split` legt Buchung und Aufteilungs-Ausgabe
 *        zusammen oder gar nicht an; Rechte an der Gruppe, Cent-Rundung,
 *        Waehrung; `budget_subcategory` einer Ausgabe samt Loesch-/Umbenenn-Regel.
 * Ausführen: node --test test/test-split-while-creating.js
 */

process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret';
process.env.DB_PATH = ':memory:';

import test from 'node:test';
import assert from 'node:assert/strict';
import { createBudgetApp } from './budget-app.js';
import { budgetPaths } from '../server/openapi/paths/budget.js';

const { splitGuestMayReach } = await import('../server/split-guest-scope.js');
const dbmod = await import('../server/db.js');
const { default: splitRouter } = await import('../server/routes/split-expenses/index.ts');
const db = dbmod.get();

const user = (/** @type {string} */ name, role = 'member') => Number(db.prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES (?, ?, 'x', ?)").run(name, name, role).lastInsertRowid);
const A = user('a');
const B = user('b');
const C = user('c');
const OUT = user('out');

let actor = A;
const app = await createBudgetApp({
  mount: ['subscriptions', 'budget'],
  auth: (req, _res, next) => { req.authUserId = actor; req.authRole = 'member'; req.session = { userId: actor }; next(); },
  after: [['/api/v1/split-expenses', splitRouter]],
});
const server = app.listen(0, '127.0.0.1');
const baseUrl = await new Promise((r) => server.on('listening', () => r(`http://127.0.0.1:${server.address().port}/api/v1`)));
test.after(() => server.close());

/**
 * @param {string} method
 * @param {string} route
 * @param {object} [body]
 * @param {number} [as]
 */
async function call(method, route, body, as = A) {
  actor = as;
  const res = await fetch(`${baseUrl}${route}`, {
    method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body && JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

const count = (/** @type {string} */ table) => db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
const counts = () => [count('budget_entries'), count('expenses'), count('expense_splits'), count('expense_ledger_entries'), count('expense_activity')];

/**
 * @param {string} name
 * @param {number[]} members
 */
function group(name, members, { status = 'active', currency = 'EUR' } = {}) {
  const id = Number(db.prepare('INSERT INTO expense_groups (name, type, default_currency, status, created_by) VALUES (?, ?, ?, ?, ?)')
    .run(name, 'general', currency, status, members[0]).lastInsertRowid);
  members.forEach((/** @type {number} */ uid, /** @type {number} */ i) => db.prepare('INSERT INTO expense_group_members (group_id, user_id, role) VALUES (?, ?, ?)').run(id, uid, i ? 'guest' : 'owner'));
  return id;
}

const home = group('Home', [A, B, C]);
const foreign = group('Foreign', [OUT]);
const archived = group('Old', [A, B], { status: 'archived' });

const entry = (extra = {}) => ({
  title: 'Dinner', amount: -10, category: 'food', subcategory: 'restaurants_bars', date: '2026-03-04', ...extra,
});
const split = (extra = {}) => ({ group_id: home, participants: [A, B, C], ...extra });

test('one call creates the entry and the split expense, with category, subcategory and exact cents', async () => {
  const res = await call('POST', '/budget', entry({ split: split() }));
  assert.equal(res.status, 201, JSON.stringify(res.body));
  const expense = db.prepare('SELECT * FROM expenses WHERE id = ?').get(res.body.data.split_expense.id);
  assert.equal(res.body.data.split_expense.group_id, home);
  assert.deepEqual(
    [expense.title, expense.amount_minor, expense.currency, expense.converted_currency, expense.payer_id, expense.expense_date, expense.budget_category, expense.budget_subcategory],
    ['Dinner', 1000, 'EUR', 'EUR', A, '2026-03-04', 'food', 'restaurants_bars']);
  const shares = db.prepare('SELECT amount_minor FROM expense_splits WHERE expense_id = ? ORDER BY user_id').all(expense.id).map((/** @type {{ amount_minor: number }} */ r) => r.amount_minor);
  assert.deepEqual(shares, [334, 333, 333]);
});

test('the currency is the one of the account, not of the group', async () => {
  const account = Number(db.prepare("INSERT INTO budget_accounts (name, type, currency, created_by) VALUES ('Yen', 'checking', 'JPY', ?)").run(A).lastInsertRowid);
  const res = await call('POST', '/budget', entry({ amount: -100, account_id: account, split: split() }));
  assert.equal(res.status, 201, JSON.stringify(res.body));
  const expense = db.prepare('SELECT * FROM expenses WHERE id = ?').get(res.body.data.split_expense.id);
  assert.deepEqual([expense.currency, expense.converted_currency, expense.amount_minor], ['JPY', 'JPY', 100]);
});

test('a failing split saves nothing', async (t) => {
  /** @type {Array<[string, object, number, string?]>} */
  const cases = [
    ['a group the caller does not belong to', entry({ split: split({ group_id: foreign, payer_id: OUT, participants: [OUT] }) }), 400, 'entry_split_not_member'],
    ['an archived group', entry({ split: split({ group_id: archived, participants: [A, B] }) }), 409, 'entry_split_archived'],
    ['a participant outside the group', entry({ split: split({ participants: [A, OUT] }) }), 400, 'entry_split_not_member'],
    ['a payer outside the group', entry({ split: split({ payer_id: OUT }) }), 400, 'entry_split_not_member'],
    ['exact shares that do not add up', entry({ split: split({ split_method: 'exact', participants: [A, B], splits: [{ user_id: A, amount: '1.00' }, { user_id: B, amount: '2.00' }] }) }), 400],
    ['more decimals than the currency has', entry({ amount: -10.005, split: split() }), 400],
    ['income', entry({ amount: 10, category: 'Erwerbseinkommen', subcategory: '', split: split() }), 400],
    ['a recurring entry', entry({ is_recurring: 1, split: split() }), 400],
    ['a pending entry', entry({ is_pending: 1, split: split() }), 400],
  ];
  for (const [name, body, status, reason = 'entry_split_invalid'] of cases) {
    await t.test(name, async () => {
      const before = counts();
      const res = await call('POST', '/budget', body);
      assert.equal(res.status, status, JSON.stringify(res.body));
      assert.equal(res.body.reason, reason);
      assert.deepEqual(counts(), before);
    });
  }
});

test('a write that fails in the middle of the split rolls the entry back', async () => {
  db.exec("CREATE TRIGGER split_boom BEFORE INSERT ON expense_splits BEGIN SELECT RAISE(ABORT, 'boom'); END");
  try {
    const before = counts();
    const res = await call('POST', '/budget', entry({ split: split() }));
    assert.equal(res.status, 500);
    assert.deepEqual(counts(), before);
  } finally {
    db.exec('DROP TRIGGER split_boom');
  }
});

test('a split expense takes a subcategory of its category only, and keeps it on update', async () => {
  const post = (/** @type {object} */ extra) => call('POST', `/split-expenses/groups/${home}/expenses`, { title: 'X', amount: '5.00', participants: [A], ...extra });
  for (const extra of [
    { budget_category: 'food', budget_subcategory: 'fuel' },
    { budget_subcategory: 'groceries' },
  ]) {
    const res = await post(extra);
    assert.equal(res.status, 400, JSON.stringify(res.body));
    assert.equal(res.body.reason, 'unknown_budget_subcategory');
  }
  const created = await post({ budget_category: 'food', budget_subcategory: 'groceries' });
  assert.equal(created.body.data.budget_subcategory, 'groceries');
  const full = {
    title: 'X', amount: '6.00', description: null, currency: 'EUR', converted_amount: '6.00', converted_currency: 'EUR',
    exchange_snapshot: null, split_method: 'equal', expense_date: '2026-03-04',
  };
  const id = created.body.data.id;
  const kept = await call('PUT', `/split-expenses/expenses/${id}`, full);
  assert.equal(kept.body.data.budget_subcategory, 'groceries', JSON.stringify(kept.body));
  const moved = await call('PUT', `/split-expenses/expenses/${id}`, { ...full, budget_category: 'transport' });
  assert.equal(moved.body.data.budget_category, 'transport');
  assert.equal(moved.body.data.budget_subcategory, null);
});

test('a subcategory that split expenses use cannot be deleted; renamed stays, deleted stays on the row', async () => {
  const sub = (await call('POST', '/budget/categories/food/subcategories', { name: 'Market' })).body.data.key;
  const created = await call('POST', `/split-expenses/groups/${home}/expenses`, { title: 'M', amount: '2.00', participants: [A], budget_category: 'food', budget_subcategory: sub });
  const id = created.body.data.id;
  const refused = await call('DELETE', `/budget/categories/food/subcategories/${sub}`);
  assert.equal(refused.status, 409, JSON.stringify(refused.body));
  assert.equal(refused.body.reason, 'subcategory_in_use');
  assert.equal((await call('PUT', `/budget/categories/food/subcategories/${sub}`, { name: 'Weekly market' })).status, 200);
  db.prepare('DELETE FROM budget_subcategories WHERE key = ?').run(sub);
  const res = await call('PUT', `/split-expenses/expenses/${id}`, {
    title: 'M2', amount: '2.00', description: null, currency: 'EUR', converted_amount: '2.00', converted_currency: 'EUR',
    exchange_snapshot: null, split_method: 'equal', expense_date: '2026-03-04', budget_category: 'food', budget_subcategory: sub,
  });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.data.budget_subcategory, sub);
});

test('a deleted split expense no longer holds its subcategory', async () => {
  const sub = (await call('POST', '/budget/categories/food/subcategories', { name: 'Kiosk' })).body.data.key;
  const add = async () => (await call('POST', `/split-expenses/groups/${home}/expenses`, { title: 'K', amount: '2.00', participants: [A], budget_category: 'food', budget_subcategory: sub })).body.data.id;
  const [first, second] = [await add(), await add()];
  assert.equal((await call('DELETE', `/split-expenses/expenses/${first}`)).status, 200);
  const refused = await call('DELETE', `/budget/categories/food/subcategories/${sub}`);
  assert.deepEqual([refused.status, refused.body.count], [409, 1], 'only the expense that still stands counts');
  assert.equal((await call('DELETE', `/split-expenses/expenses/${second}`)).status, 200);
  assert.equal((await call('DELETE', `/budget/categories/food/subcategories/${sub}`)).status, 204);
});

test('a deleted split expense no longer holds its category', async () => {
  const key = (await call('POST', '/budget/categories', { name: 'Garden', type: 'expense' })).body.data.key;
  const add = async () => (await call('POST', `/split-expenses/groups/${home}/expenses`, { title: 'G', amount: '2.00', participants: [A], budget_category: key })).body.data.id;
  const [first, second] = [await add(), await add()];
  assert.equal((await call('DELETE', `/split-expenses/expenses/${first}`)).status, 200);
  const refused = await call('DELETE', `/budget/categories/${key}`);
  assert.deepEqual([refused.status, refused.body.count], [409, 1], 'only the expense that still stands counts');
  assert.equal((await call('DELETE', `/split-expenses/expenses/${second}`)).status, 200);
  assert.equal((await call('DELETE', `/budget/categories/${key}`)).status, 204);
});

test('editing or deleting the entry afterwards leaves the split expense and its shares', async () => {
  const res = await call('POST', '/budget', entry({ split: split() }));
  const { id, split_expense: created } = res.body.data;
  const snapshot = () => [
    db.prepare('SELECT * FROM expenses WHERE id = ?').get(created.id),
    db.prepare('SELECT user_id, amount_minor FROM expense_splits WHERE expense_id = ? ORDER BY user_id').all(created.id),
  ];
  const before = snapshot();
  const edited = await call('PUT', `/budget/${id}`, entry({ title: 'Lunch', amount: -20 }));
  assert.equal(edited.status, 200, JSON.stringify(edited.body));
  assert.deepEqual(snapshot(), before);
  assert.equal((await call('DELETE', `/budget/${id}`)).status, 204);
  assert.deepEqual(snapshot(), before);
});

test('a split guest cannot reach the route that creates the entry and the split', () => {
  assert.equal(splitGuestMayReach('POST', '/budget'), false);
});

test('deleting a subscription category empties the subcategory of the split expenses that carry it', async () => {
  const category = (await call('POST', '/budget/subscriptions/categories', { name: 'Magazines', color: '#123456' })).body.data;
  const key = category.budget_subcategory_key;
  const post = (/** @type {object} */ extra) => call('POST', `/split-expenses/groups/${home}/expenses`, { title: 'S', amount: '3.00', participants: [A], ...extra });
  const linked = (await post({ budget_category: 'subscriptions', budget_subcategory: key })).body.data;
  const other = (await post({ budget_category: 'food', budget_subcategory: 'groceries' })).body.data;
  assert.equal(linked.budget_subcategory, key, 'precondition: the expense carries the linked subcategory');
  const res = await call('DELETE', `/budget/subscriptions/categories/${category.id}`);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const stored = (/** @type {number} */ id) => ({ ...db.prepare('SELECT budget_category, budget_subcategory FROM expenses WHERE id = ?').get(id) });
  assert.deepEqual(stored(linked.id), { budget_category: 'subscriptions', budget_subcategory: null });
  assert.deepEqual(stored(other.id), { budget_category: 'food', budget_subcategory: 'groceries' });
});

test('percentages and shares divide the entry as they divide a split expense', async () => {
  for (const [method, splits, expected] of /** @type {const} */ ([
    ['percentage', [{ user_id: A, percentage: '75' }, { user_id: B, percentage: '25' }], [750, 250]],
    ['shares', [{ user_id: A, shares: 1 }, { user_id: B, shares: 4 }], [200, 800]],
  ])) {
    const res = await call('POST', '/budget', entry({ split: split({ split_method: method, participants: [A, B], splits }) }));
    assert.equal(res.status, 201, JSON.stringify(res.body));
    const rows = db.prepare('SELECT amount_minor FROM expense_splits WHERE expense_id = ? ORDER BY user_id').all(res.body.data.split_expense.id);
    assert.deepEqual(rows.map((/** @type {{ amount_minor: number }} */ r) => r.amount_minor), expected, method);
  }
});

test('the API document names the split expense in the answer and every reason of a refused split', () => {
  const post = /** @type {any} */ (budgetPaths())['/api/v1/budget'].post;
  const answer = JSON.stringify(post.responses[201]);
  assert.match(answer, /split_expense/);
  assert.match(answer, /group_id/);
  const text = JSON.stringify(post);
  for (const reason of ['entry_split_archived', 'entry_split_not_member', 'entry_split_invalid']) assert.ok(text.includes(reason), reason);
});
