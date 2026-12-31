/**
 * Test: export of a split group as CSV and JSON (#2591)
 * Purpose: through the real router - the per-person sums of the file are the
 *          balances the group shows, the export is readable by whoever reads the
 *          group, and no cell or file name can be abused.
 * Run: node --test test/test-split-export.js
 */

process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret';
process.env.DB_PATH = ':memory:';

import test from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error express 5 ships no type declarations (TS7016)
import express from 'express';

const dbmod = await import('../server/db.js');
const { default: splitRouter } = await import('../server/routes/split-expenses/index.ts');
const { defaultEmptyBody } = await import('../server/middleware/empty-body.js');
const { createErrorHandler } = await import('../server/middleware/error-handler.js');
const { minorUnit } = await import('../server/services/split-expenses.js');
const db = dbmod.get();

function mkUser(/** @type {any} */ username, displayName = username, role = 'member') {
  return Number(db.prepare(
    `INSERT INTO users (username, display_name, password_hash, role) VALUES (?, ?, 'x', ?)`,
  ).run(username, displayName, role).lastInsertRowid);
}
const OWNER = mkUser('owner', 'Alex');
const EVIL = mkUser('evil', '=HYPERLINK("http://x","y")');
const ODD = mkUser('odd', 'Comma, "Quote"\nNewline 🎉');
const TWIN1 = mkUser('twin1', 'Sam');
const TWIN2 = mkUser('twin2', 'Sam');
const GUEST = mkUser('guest', 'Gina Guest');
const OUTSIDER = mkUser('outsider', 'Outsider');
const ADMIN = mkUser('admin', 'Admin', 'admin');

let actor = { id: OWNER, role: 'member' };

const app = express();
app.use(express.json());
app.use(defaultEmptyBody);
app.use((/** @type {any} */ req, /** @type {any} */ _res, /** @type {any} */ next) => {
  req.authUserId = actor.id;
  req.authRole = actor.role;
  req.session = { userId: actor.id, role: actor.role };
  req.sessionModuleAccess = null;
  req.authScopes = null;
  next();
});
app.use('/api/v1/split-expenses', splitRouter);
app.use(createErrorHandler({ warn: () => {}, error: () => {} }));
const server = app.listen(0, '127.0.0.1');
const base = await new Promise((r) => server.on('listening', () => r(`http://127.0.0.1:${server.address().port}/api/v1/split-expenses`)));
test.after(() => server.close());

async function call(/** @type {any} */ method, /** @type {any} */ path, { as = OWNER, role = 'member', body } = /** @type {any} */ ({})) {
  actor = { id: as, role };
  const res = await fetch(`${base}${path}`, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const bytes = Buffer.from(await res.arrayBuffer());
  const text = bytes.toString('utf8');
  let json = null;
  try { json = JSON.parse(text); } catch { /* CSV */ }
  return { status: res.status, headers: res.headers, bytes, text, body: json };
}

async function mkGroup(/** @type {any} */ name, /** @type {number[]} */ members = []) {
  const res = await call('POST', '/groups', { body: { name, default_currency: 'EUR' } });
  assert.equal(res.status, 201, res.text);
  const id = res.body.data.id;
  for (const uid of members) {
    db.prepare("INSERT INTO expense_group_members (group_id, user_id, role) VALUES (?, ?, 'guest')").run(id, uid);
  }
  return id;
}

async function mkExpense(/** @type {any} */ group, /** @type {any} */ body) {
  const res = await call('POST', `/groups/${group}/expenses`, { body: { title: 'Item', currency: 'EUR', expense_date: '2026-03-01', ...body } });
  assert.equal(res.status, 201, res.text);
  return res.body.data.id;
}

async function mkSettlement(/** @type {any} */ group, /** @type {any} */ body) {
  const res = await call('POST', `/groups/${group}/settlements`, { body: { currency: 'EUR', ...body } });
  assert.equal(res.status, 201, res.text);
  return res.body.data.id;
}

/** RFC 4180 with a comma, as a spreadsheet reads it. */
function parseCsv(/** @type {any} */ text) {
  /** @type {string[][]} */
  const rows = [[]];
  let cell = '';
  let quoted = false;
  const src = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < src.length; i += 1) {
    const c = src[i];
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') { cell += '"'; i += 1; } else if (c === '"') quoted = false; else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { rows.at(-1)?.push(cell); cell = ''; }
    else if (c === '\n') { rows.at(-1)?.push(cell); cell = ''; rows.push([]); }
    else cell += c;
  }
  rows.at(-1)?.push(cell);
  return rows;
}

async function csvOf(/** @type {any} */ group, opts = /** @type {any} */ (undefined)) {
  const res = await call('GET', `/groups/${group}/export?format=csv`, opts);
  assert.equal(res.status, 200, res.text);
  const [header, ...rows] = parseCsv(res.text);
  for (const row of rows) assert.equal(row.length, header.length, `row width: ${row.join('|')}`);
  return { res, header, rows: rows.map((row) => Object.fromEntries(header.map((h, i) => [h, row[i]]))) };
}

const minor = (/** @type {any} */ text, /** @type {any} */ currency) => Math.round(Number(text || 0) * 10 ** minorUnit(currency));

/** Sum of every `<prefix><name>` column per person and currency, in minor units. */
function columnSums(/** @type {any} */ { header, rows }, /** @type {any} */ prefix) {
  /** @type {Record<string, number>} */
  const out = {};
  for (const column of header.filter((/** @type {any} */ h) => h.startsWith(prefix))) {
    for (const row of rows) {
      const currency = row['Balance currency'];
      const value = minor(row[column], currency);
      if (!value) continue;
      const key = `${column.slice(prefix.length)}|${currency}`;
      out[key] = (out[key] || 0) + value;
      if (!out[key]) delete out[key];
    }
  }
  return out;
}

async function shownByLabel(/** @type {any} */ group, /** @type {any} */ labels) {
  const res = await call('GET', `/groups/${group}/balances`);
  /** @type {Record<string, number>} */
  const balances = {};
  for (const row of res.body.data.balances) balances[`${labels.get(row.user_id)}|${row.currency}`] = row.net_minor;
  /** @type {Record<string, number>} */
  const shares = {};
  for (const row of res.body.data.member_totals) {
    if (row.share_minor) shares[`${labels.get(row.user_id)}|${row.currency}`] = row.share_minor;
  }
  return { balances, shares };
}

test('the columns of the CSV add up to the balances and shares the group shows', async () => {
  const members = [EVIL, ODD, TWIN1, TWIN2, GUEST];
  const group = await mkGroup('Trip', members);
  db.prepare('INSERT INTO split_expense_guest_users (user_id, group_id, created_by) VALUES (?, ?, ?)').run(GUEST, group, OWNER);
  const all = [OWNER, ...members];
  // every split method, with amounts that leave a remainder
  await mkExpense(group, { amount: '100.00', payer_id: OWNER, participants: all, split_method: 'equal' });
  await mkExpense(group, { amount: '10.01', payer_id: TWIN1, participants: [TWIN1, TWIN2, GUEST], split_method: 'exact', splits: [{ user_id: TWIN1, amount: '3.34' }, { user_id: TWIN2, amount: '3.33' }, { user_id: GUEST, amount: '3.34' }] });
  await mkExpense(group, { amount: '0.05', payer_id: ODD, participants: [ODD, EVIL, OWNER], split_method: 'percentage', splits: [{ user_id: ODD, percentage: '33.33' }, { user_id: EVIL, percentage: '33.33' }, { user_id: OWNER, percentage: '33.34' }] });
  await mkExpense(group, { amount: '1000', currency: 'JPY', payer_id: GUEST, participants: [OWNER, TWIN2, GUEST], split_method: 'shares', splits: [{ user_id: OWNER, shares: 3 }, { user_id: TWIN2, shares: 2 }, { user_id: GUEST, shares: 2 }] });
  // entered in USD, booked in EUR
  await mkExpense(group, { amount: '20.00', currency: 'USD', converted_amount: '17.99', converted_currency: 'EUR', payer_id: EVIL, participants: all });
  // edited and deleted expenses
  const edited = await mkExpense(group, { amount: '50.00', payer_id: OWNER, participants: all });
  const put = await call('PUT', `/expenses/${edited}`, { body: { title: 'Item', amount: '41.00', description: null, currency: 'EUR', converted_amount: null, converted_currency: 'EUR', exchange_snapshot: null, split_method: 'equal', expense_date: '2026-03-02' } });
  assert.equal(put.status, 200, put.text);
  const gone = await mkExpense(group, { title: 'Deleted one', amount: '999.00', payer_id: OWNER, participants: all });
  assert.equal((await call('DELETE', `/expenses/${gone}`)).status, 200);
  // settlements, one of them reversed
  await mkSettlement(group, { payer_id: TWIN1, payee_id: OWNER, amount: '7.77' });
  const reversed = await mkSettlement(group, { payer_id: ODD, payee_id: OWNER, amount: '5.00' });
  assert.equal((await call('POST', `/groups/${group}/settlements/${reversed}/reverse`)).status, 200);
  await mkSettlement(group, { payer_id: OWNER, payee_id: GUEST, amount: '100', currency: 'JPY' });

  const file = await csvOf(group);
  const labels = new Map([
    [OWNER, 'Alex'], [EVIL, '=HYPERLINK("http://x","y")'], [ODD, 'Comma, "Quote"\nNewline 🎉'],
    [TWIN1, `Sam (#${TWIN1})`], [TWIN2, `Sam (#${TWIN2})`], [GUEST, 'Gina Guest'],
  ]);
  const shown = await shownByLabel(group, labels);
  assert.deepEqual(columnSums(file, 'Balance: '), shown.balances);
  assert.deepEqual(columnSums(file, 'Share: '), shown.shares);

  assert.equal(file.rows.length, 9, '6 active expenses and 3 settlements');
  assert.ok(!file.rows.some((r) => r.Title === 'Deleted one'), 'a deleted expense is not in the file');
  assert.deepEqual(file.rows.filter((r) => r.Type === 'Settlement').map((r) => r.Status).sort(), ['Booked', 'Booked', 'Reversed']);
});

test('text is safe in a spreadsheet and survives the round trip', async () => {
  const group = await mkGroup('Cells', [EVIL, ODD]);
  await mkExpense(group, { title: '=1+1', description: '@SUM(A1), "q"\nline', amount: '9.00', payer_id: EVIL, participants: [OWNER, EVIL, ODD] });
  const file = await csvOf(group);
  assert.deepEqual([...file.res.bytes.subarray(0, 3)], [0xEF, 0xBB, 0xBF], 'byte order mark');
  const [row] = file.rows;
  assert.equal(row.Title, "'=1+1");
  assert.equal(row.Notes, "'@SUM(A1), \"q\"\nline");
  assert.equal(row['Paid by'], "'=HYPERLINK(\"http://x\",\"y\")");
  assert.equal(row['Balance: Alex'], '-3.00', 'a negative number stays a number');
  assert.match(file.res.headers.get('content-type') ?? '', /^text\/csv; charset=utf-8/);
});

test('the file name is safe whatever the group is called', async () => {
  const odd = await mkGroup('../../etc "x"\r\n; filename=a.exe');
  const res = await call('GET', `/groups/${odd}/export?format=csv`);
  assert.equal(res.headers.get('content-disposition'), `attachment; filename="split-etc-x-filename-a-exe-${odd}.csv"`);
  const emoji = await mkGroup('🎉 Ünï');
  const json = await call('GET', `/groups/${emoji}/export?format=json`);
  assert.equal(json.headers.get('content-disposition'), `attachment; filename="split-uni-${emoji}.json"`);
  const none = await mkGroup('旅行');
  assert.equal((await call('GET', `/groups/${none}/export?format=json`)).headers.get('content-disposition'), `attachment; filename="split-${none}.json"`);
});

test('an empty group exports a header row and empty lists', async () => {
  const group = await mkGroup('Empty');
  const file = await csvOf(group);
  assert.deepEqual(file.rows, []);
  assert.ok(file.header.includes('Share: Alex'));
  const { body } = await call('GET', `/groups/${group}/export?format=json`);
  assert.deepEqual([body.data.expenses, body.data.settlements, body.data.recurring], [[], [], []]);
  assert.equal(body.data.participants.length, 1);
});

test('the JSON carries group, participants, shares, settlements and recurring templates', async () => {
  const group = await mkGroup('Flat', [GUEST]);
  db.prepare('INSERT OR REPLACE INTO split_expense_guest_users (user_id, group_id, created_by) VALUES (?, ?, ?)').run(GUEST, group, OWNER);
  await mkExpense(group, { title: 'Rent', amount: '10.01', payer_id: OWNER, participants: [OWNER, GUEST], budget_category: 'housing' });
  const paid = await mkSettlement(group, { payer_id: GUEST, payee_id: OWNER, amount: '1.00', notes: 'cash' });
  await call('POST', `/groups/${group}/settlements/${paid}/reverse`);
  const series = await call('POST', `/groups/${group}/recurring`, { body: { title: 'Net', amount: '30.00', frequency: 'monthly', participants: [OWNER, GUEST], next_run_date: '2099-01-01' } });
  assert.equal(series.status, 201, series.text);

  const res = await call('GET', `/groups/${group}/export?format=json`);
  assert.equal(res.status, 200, res.text);
  assert.match(res.headers.get('content-disposition') ?? '', /\.json"$/);
  const { data } = res.body;
  assert.equal(data.group.name, 'Flat');
  assert.deepEqual(data.participants.map((/** @type {any} */ p) => [p.id, p.name, p.guest]), [[OWNER, 'Alex', false], [GUEST, 'Gina Guest', true]]);
  assert.deepEqual(data.expenses[0].shares, [{ user_id: OWNER, amount: '5.01' }, { user_id: GUEST, amount: '5.00' }]);
  assert.equal(data.expenses[0].category_name, 'Housing / Home');
  assert.equal(data.settlements[0].notes, 'cash');
  assert.ok(data.settlements[0].reversed_at);
  assert.equal(data.recurring[0].title, 'Net');
  assert.equal(data.recurring[0].amount, '30.00');
  assert.deepEqual(data.recurring[0].participants, [OWNER, GUEST]);
  assert.doesNotMatch(res.text, /password|username|email|phone|proof_document/);

  // A guest gets the category by its key (the budget catalog is closed to guests).
  const asGuest = (await call('GET', `/groups/${group}/export?format=json`, { as: GUEST })).body.data;
  assert.equal(asGuest.expenses[0].category_name, 'housing');
});

test('the note of a settlement goes only to whoever may change that settlement', async () => {
  const group = await mkGroup('Notes', [TWIN1, TWIN2, GUEST]);
  db.prepare('INSERT OR REPLACE INTO split_expense_guest_users (user_id, group_id, created_by) VALUES (?, ?, ?)').run(GUEST, group, OWNER);
  await mkSettlement(group, { payer_id: TWIN1, payee_id: OWNER, amount: '1.00', notes: 'by the owner' });
  const own = await call('POST', `/groups/${group}/settlements`, { as: TWIN1, body: { currency: 'EUR', payer_id: TWIN1, payee_id: TWIN2, amount: '2.00', notes: 'by Sam' } });
  assert.equal(own.status, 201, own.text);

  /** Both formats, by amount. @param {any} opts */
  const notes = async (opts) => {
    const { data } = (await call('GET', `/groups/${group}/export?format=json`, opts)).body;
    const json = Object.fromEntries(data.settlements.map((/** @type {any} */ s) => [s.amount, s.notes]));
    const csv = Object.fromEntries((await csvOf(group, opts)).rows.map((r) => [r.Amount, r.Notes || null]));
    assert.deepEqual(csv, json, 'CSV and JSON agree');
    return json;
  };
  const both = { '1.00': 'by the owner', '2.00': 'by Sam' };
  assert.deepEqual(await notes({ as: OWNER }), both, 'manages the group');
  assert.deepEqual(await notes({ as: ADMIN, role: 'admin' }), both, 'admin');
  assert.deepEqual(await notes({ as: TWIN1 }), { '1.00': null, '2.00': 'by Sam' }, 'entered one of the two');
  assert.deepEqual(await notes({ as: TWIN2 }), { '1.00': null, '2.00': null }, 'payee, but may change neither');
  assert.deepEqual(await notes({ as: GUEST }), { '1.00': null, '2.00': null }, 'guest');
  // The same people the reversal answers.
  const [first] = db.prepare('SELECT id FROM settlements WHERE group_id = ? ORDER BY id').all(group);
  assert.equal((await call('POST', `/groups/${group}/settlements/${first.id}/reverse`, { as: TWIN2 })).status, 403);
});

test('the export has the permission of reading the group', async () => {
  const mine = await mkGroup('Mine', [GUEST]);
  const other = await mkGroup('Other', [GUEST]);
  db.prepare('INSERT OR REPLACE INTO split_expense_guest_users (user_id, group_id, created_by) VALUES (?, ?, ?)').run(GUEST, mine, OWNER);
  for (const format of ['csv', 'json']) {
    const read = (/** @type {any} */ group, /** @type {any} */ opts) => call('GET', `/groups/${group}/export?format=${format}`, opts);
    assert.equal((await read(mine, { as: OUTSIDER })).status, 404);
    assert.equal((await read(mine, { as: GUEST })).status, 200);
    assert.equal((await read(other, { as: GUEST })).status, 404, 'a guest is confined to the own group');
    assert.equal((await read(mine, { as: ADMIN, role: 'admin' })).status, 200, 'like reading the group');
    assert.equal((await read(999999, {})).status, 404);
  }
  assert.equal((await call('GET', `/groups/${mine}/export?format=xlsx`)).status, 400);
});

test('an archived group still exports, and no format means CSV', async () => {
  const group = await mkGroup('Old');
  await call('POST', `/groups/${group}/archive`);
  const res = await call('GET', `/groups/${group}/export`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type') ?? '', /^text\/csv/);
});

test('a former member keeps a column and can no longer export', async () => {
  const group = await mkGroup('Moved out', [TWIN1]);
  await mkExpense(group, { amount: '10.00', payer_id: TWIN1, participants: [OWNER, TWIN1] });
  db.prepare('DELETE FROM expense_group_members WHERE group_id = ? AND user_id = ?').run(group, TWIN1);
  const file = await csvOf(group);
  assert.equal(file.rows[0]['Balance: Sam'], '5.00');
  assert.equal(file.rows[0]['Share: Sam'], '5.00');
  assert.equal(file.rows[0]['Paid by'], 'Sam');
  const { data } = (await call('GET', `/groups/${group}/export?format=json`)).body;
  assert.equal(data.participants.find((/** @type {any} */ p) => p.id === TWIN1).role, null);
  assert.equal((await call('GET', `/groups/${group}/export`, { as: TWIN1 })).status, 404);
});

test('a series keeps the day it is meant for, also after a short month', async () => {
  const group = await mkGroup('Series');
  const made = await call('POST', `/groups/${group}/recurring`, { body: { title: 'Rent', amount: '30.00', frequency: 'monthly', participants: [OWNER], next_run_date: '2099-01-31' } });
  assert.equal(made.status, 201, made.text);
  // What a run leaves behind in February (split-expenses-scheduler.js).
  db.prepare("UPDATE recurring_expenses SET next_run_date = '2099-02-28' WHERE id = ?").run(made.body.data.id);
  const { data } = (await call('GET', `/groups/${group}/export?format=json`)).body;
  assert.deepEqual([data.recurring[0].next_run_date, data.recurring[0].anchor_day], ['2099-02-28', 31]);
});

test('no two people share a column, also when a name looks like a label', async () => {
  const look = mkUser('lookalike', `Sam (#${TWIN1})`);
  const group = await mkGroup('Lookalike', [TWIN1, TWIN2, look]);
  await mkExpense(group, { amount: '4.00', payer_id: look, participants: [OWNER, TWIN1, TWIN2, look] });
  const file = await csvOf(group);
  assert.equal(new Set(file.header).size, file.header.length, file.header.join(' | '));
  assert.deepEqual(columnSums(file, 'Balance: '), {
    [`Alex (#${OWNER})|EUR`]: -100, [`Sam (#${TWIN1})|EUR`]: -100, [`Sam (#${TWIN2})|EUR`]: -100, [`Sam (#${TWIN1}) (#${look})|EUR`]: 300,
  });
  assert.equal(file.rows[0]['Paid by'], `Sam (#${TWIN1}) (#${look})`);
});

test('every formula lead is neutralised', async () => {
  const group = await mkGroup('Leads');
  const titles = ['+1', '-2+3', '=1', '@a', 'a\tb'];
  for (const title of titles) await mkExpense(group, { title, amount: '1.00', payer_id: OWNER, participants: [OWNER] });
  // The route trims a leading tab; a stored one must still be guarded.
  db.prepare("UPDATE expenses SET description = ? WHERE group_id = ?").run('\t=1', group);
  const file = await csvOf(group);
  assert.deepEqual(file.rows.map((r) => r.Title), ["'+1", "'-2+3", "'=1", "'@a", 'a\tb']);
  assert.equal(file.rows[0].Notes, "'\t=1");
});

test('a large group still adds up', async () => {
  const people = Array.from({ length: 30 }, (_, i) => mkUser(`crowd${i}`, `Crowd ${i}`));
  const group = await mkGroup('Crowd', people);
  for (let i = 0; i < 300; i += 1) {
    await mkExpense(group, { amount: '100.01', payer_id: people[i % 30], participants: [OWNER, ...people] });
  }
  const file = await csvOf(group);
  const labels = new Map([[OWNER, 'Alex']]);
  people.forEach((id, i) => labels.set(id, `Crowd ${i}`));
  const shown = await shownByLabel(group, labels);
  assert.equal(file.rows.length, 300);
  assert.deepEqual(columnSums(file, 'Balance: '), shown.balances);
  assert.deepEqual(columnSums(file, 'Share: '), shown.shares);
});

/** A household's own subcategory of Food, as the category manager stores it. */
function mkSubcategory(/** @type {string} */ key, /** @type {string} */ name) {
  db.prepare("INSERT INTO budget_subcategories (key, category_key, name, sort_order) VALUES (?, 'food', ?, 99)").run(key, name);
}

async function subcategoriesOf(/** @type {any} */ group, /** @type {any} */ opts = undefined) {
  const res = await call('GET', `/groups/${group}/export?format=json`, opts);
  assert.equal(res.status, 200, res.text);
  const file = await csvOf(group, opts);
  return {
    text: res.text + file.res.text,
    data: res.body.data,
    header: file.header,
    json: Object.fromEntries(res.body.data.expenses.map((/** @type {any} */ e) => [e.title, [e.budget_subcategory, e.subcategory_name]])),
    csv: Object.fromEntries(file.rows.map((r) => [r.Type === 'Expense' ? r.Title : r.Type, r.Subcategory])),
  };
}

test('both formats name the subcategory of an expense, a guest by its key', async () => {
  const group = await mkGroup('Sub', [GUEST]);
  db.prepare('INSERT OR REPLACE INTO split_expense_guest_users (user_id, group_id, created_by) VALUES (?, ?, ?)').run(GUEST, group, OWNER);
  mkSubcategory('food_sweets', "Grandma's Sweets");
  const base = { amount: '2.00', payer_id: OWNER, participants: [OWNER, GUEST] };
  await mkExpense(group, { ...base, title: 'Shipped', budget_category: 'food', budget_subcategory: 'groceries' });
  await mkExpense(group, { ...base, title: 'Own', budget_category: 'food', budget_subcategory: 'food_sweets' });
  await mkExpense(group, { ...base, title: 'None', budget_category: 'food' });
  await mkSettlement(group, { payer_id: GUEST, payee_id: OWNER, amount: '1.00' });

  const member = await subcategoriesOf(group);
  assert.deepEqual(member.json, { Shipped: ['groceries', 'Groceries'], Own: ['food_sweets', "Grandma's Sweets"], None: [null, null] });
  assert.deepEqual(member.csv, { Shipped: 'Groceries', Own: "Grandma's Sweets", None: '', Settlement: '' });
  // Appended behind the person columns: every column of before keeps its place.
  assert.equal(member.header.indexOf('Subcategory'), member.header.length - 1);
  assert.equal(member.header.indexOf('Status'), 12);

  const guest = await subcategoriesOf(group, { as: GUEST });
  assert.deepEqual(guest.json, { Shipped: ['groceries', 'groceries'], Own: ['food_sweets', 'food_sweets'], None: [null, null] });
  assert.deepEqual(guest.csv, { Shipped: 'groceries', Own: 'food_sweets', None: '', Settlement: '' });
  assert.doesNotMatch(guest.text, /Grandma/);

  db.prepare("UPDATE budget_subcategories SET name = 'Treats' WHERE key = 'food_sweets'").run();
  const renamed = await subcategoriesOf(group);
  assert.deepEqual(renamed.json.Own, ['food_sweets', 'Treats']);
  assert.equal(renamed.csv.Own, 'Treats');

  // The routes refuse to delete a subcategory in use; an orphaned key still shows.
  db.prepare("DELETE FROM budget_subcategories WHERE key = 'food_sweets'").run();
  const deleted = await subcategoriesOf(group);
  assert.deepEqual(deleted.json.Own, ['food_sweets', 'food_sweets']);
  assert.equal(deleted.csv.Own, 'food_sweets');
});

test('a subcategory name is as safe in the CSV as a category name', async () => {
  const group = await mkGroup('Sub cells');
  const names = ['=1+1', '+1', '-1', '@a', 'Comma, "Quote"\nline'];
  for (const [i, name] of names.entries()) {
    mkSubcategory(`food_cell${i}`, name);
    await mkExpense(group, { title: `c${i}`, amount: '1.00', payer_id: OWNER, participants: [OWNER], budget_category: 'food', budget_subcategory: `food_cell${i}` });
  }
  const { csv, json } = await subcategoriesOf(group);
  assert.deepEqual(Object.values(csv), ["'=1+1", "'+1", "'-1", "'@a", 'Comma, "Quote"\nline']);
  assert.deepEqual(Object.values(json).map((v) => v[1]), names, 'JSON carries the name as stored');
});
