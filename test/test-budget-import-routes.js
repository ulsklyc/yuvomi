/**
 * Test: bank file import (#1000), server/routes/budget/import.js, with the
 * client reader in front of it: the file Yuvomi exports is read back.
 * Run: node --test test/test-budget-import-routes.js
 */

process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret';
process.env.DB_PATH = ':memory:';

import test from 'node:test';
import assert from 'node:assert/strict';
import { createBudgetApp } from './budget-app.js';
import { readTable, guessMapping, assignColumn, mapRows, headerKey } from '../public/utils/bank-csv.ts';
import { tokenAccessRequirement } from '../server/scopes.js';

const dbmod = await import('../server/db.js');
const db = dbmod.get();
const user = (/** @type {string} */ name) => db.prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES (?,?,'x','member')").run(name, name).lastInsertRowid;
const A = user('a');
const B = user('b');
const account = (/** @type {string} */ name) => db.prepare("INSERT INTO budget_accounts (name, type, created_by) VALUES (?, 'checking', ?)")
  .run(name, A).lastInsertRowid;

let actor = A;
const app = await createBudgetApp({
  mount: ['budget'],
  jsonLimit: '2mb',
  auth: (/** @type {any} */ req, /** @type {any} */ _res, /** @type {() => void} */ next) => { req.authUserId = actor; req.authRole = 'member'; req.session = { userId: actor }; next(); },
});
const server = app.listen(0, '127.0.0.1');
const base = await new Promise((/** @type {(value: string) => void} */ r) => server.on('listening', () => r(`http://127.0.0.1:${server.address().port}/api/v1/budget`)));
test.after(() => server.close());

const setMode = (/** @type {string} */ mode) => db.prepare(`INSERT INTO sync_config (key, value) VALUES ('budget_mode', ?)
  ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(mode);
test.beforeEach(() => {
  actor = A;
  setMode('shared');
  db.exec('DELETE FROM budget_entries; DELETE FROM budget_import_mappings; DELETE FROM budget_accounts');
});

async function send(/** @type {object} */ body) {
  const res = await fetch(`${base}/import`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { status: res.status, body: await res.json() };
}
const row = (/** @type {Record<string, unknown>} */ patch = {}) => ({ line: 2, date: '2026-03-01', amount: -4.5, title: 'Coffee', key: 'k1', ...patch });
const entries = () => db.prepare('SELECT * FROM budget_entries ORDER BY id').all();

function fileRows(/** @type {string} */ text) {
  const table = readTable(text);
  const keys = new Set(db.prepare('SELECT key FROM budget_categories').all().map((/** @type {any} */ c) => c.key));
  return { table, ...mapRows(table, guessMapping(table), (v) => (keys.has(v) ? v : null), 'EUR') };
}

test('round trip: what the export writes is read back with no mapping, and twice adds nothing', async () => {
  const insert = db.prepare('INSERT INTO budget_entries (title, amount, category, date, is_pending, created_by, owner_id) VALUES (?,?,?,?,?,?,?)');
  insert.run('Rent, "flat"', -900, 'housing', '2026-03-01', 0, A, A);
  insert.run('=SUM(A1)', 12.34, '', '2026-03-02', 1, A, A);
  insert.run('Coffee', -4.5, 'food', '2026-03-03', 0, A, A);
  insert.run('Coffee', -4.5, 'food', '2026-03-03', 0, A, A);
  const csv = await (await fetch(`${base}/export?month=2026-03`)).text();
  const plain = () => entries().map((/** @type {any} */ e) => [e.date, e.title, e.amount, e.category, e.is_pending]);
  const before = plain();
  db.exec('DELETE FROM budget_entries');

  const { rows, failed } = fileRows(csv);
  assert.deepEqual(failed, []);
  const first = await send({ rows });
  assert.equal(first.status, 200);
  assert.equal(first.body.data.imported, 4, 'two equal rows in one file are two entries');
  assert.deepEqual(plain(), before);

  const again = await send({ rows });
  assert.equal(again.body.data.imported, 0);
  assert.equal(again.body.data.skipped.length, 4);
  assert.equal(entries().length, 4);
});

test('a currency column that is not the one of the amount: leaving it out brings the one row, not the others again', async () => {
  const table = readTable('Date;Text;Amount;Billed;Currency\n2026-12-13;Shop;-10,00;-10,00;EUR\n2026-12-14;Hotel;-110,00;-120,00;USD\n2026-12-15;Bar;-5,00;-5,00;EUR\n');
  const mapping = assignColumn(table, guessMapping(table), 'amount', 2);
  assert.equal(mapping.currency, 4);
  assert.equal((await send({ rows: mapRows(table, mapping, () => null, 'EUR').rows })).body.data.imported, 2);
  const { data } = (await send({ rows: mapRows(table, assignColumn(table, mapping, 'currency', null), () => null, 'EUR').rows })).body;
  assert.deepEqual([data.imported, data.skipped.length], [1, 2]);
  assert.deepEqual(entries().map((/** @type {any} */ e) => e.title), ['Shop', 'Bar', 'Hotel']);
});

const setCurrency = (/** @type {string | null} */ code) => (code
  ? db.prepare("INSERT INTO sync_config (key, value) VALUES ('currency', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(code)
  : db.prepare("DELETE FROM sync_config WHERE key = 'currency'").run());

test('after a change of the household currency a file that names none adds nothing again (#4017)', async () => {
  const text = 'Date;Text;Amount\n2026-12-13;Shop;-10,00\n2026-12-13;Shop;-10,00\n2026-12-14;Bar;-5,00\n';
  const read = (/** @type {string} */ content, /** @type {string} */ currency) => {
    const table = readTable(content);
    return mapRows(table, assignColumn(table, guessMapping(table), 'amount', 2), () => null, currency).rows;
  };
  const counts = async (/** @type {object} */ body) => {
    const { data } = (await send(body)).body;
    return [data.imported, data.skipped.length];
  };
  const own = db.prepare("INSERT INTO budget_accounts (name, type, currency, created_by) VALUES (?, 'checking', ?, ?)");
  try {
    setCurrency('EUR');
    const shared = account('no currency of its own');
    assert.deepEqual(await counts({ rows: read(text, 'EUR') }), [3, 0]);
    setCurrency('CHF');
    assert.deepEqual(await counts({ rows: read(text, 'CHF') }), [0, 3]);
    assert.deepEqual(await counts({ rows: read(`${text}2026-12-13;Shop;-10,00\n`, 'CHF') }), [1, 3], 'a third equal payment is a new one');
    assert.deepEqual(await counts({ account_id: shared, rows: read(text, 'CHF') }), [0, 3], 'an account without a currency follows the household');

    // The same line in another currency is another booking.
    const dollars = own.run('dollars', 'USD', A).lastInsertRowid;
    assert.deepEqual(await counts({ account_id: dollars, rows: read(text, 'USD') }), [3, 0]);
    // The row names its currency: so did the one that is stored, and it was another one.
    db.exec('DELETE FROM budget_entries');
    const named = (/** @type {string} */ code) => read(`Date;Text;Amount;Currency\n2026-12-13;Shop;-10,00;${code}\n2026-12-14;Bar;-5,00;${code}\n`, code);
    assert.deepEqual(await counts({ rows: named('EUR') }), [2, 0]);
    assert.deepEqual(await counts({ rows: named('CHF') }), [2, 0]);
  } finally {
    setCurrency(null);
  }
});

const unnamed = (/** @type {string} */ currency, line = 2) => row({ line, key: JSON.stringify([currency, '2026-03-01', 'Coffee', '-4.5']), names_currency: false });

test('after a currency change the accounts stay apart, and an account follows its own currency (#4017)', async () => {
  const imported = async (/** @type {object} */ body) => (await send(body)).body.data.imported;
  try {
    setCurrency('EUR');
    const one = account('one');
    const two = account('two');
    assert.equal(await imported({ account_id: one, rows: [unnamed('EUR')] }), 1);
    setCurrency('CHF');
    assert.equal(await imported({ account_id: two, rows: [unnamed('CHF')] }), 1, 'another account');
    assert.equal(await imported({ account_id: one, rows: [unnamed('CHF')] }), 0, 'the same account, in the currency of the household');
    db.prepare("UPDATE budget_accounts SET currency = 'USD' WHERE id = ?").run(one);
    assert.equal(await imported({ account_id: one, rows: [unnamed('USD')] }), 0, 'its own currency was changed');
  } finally {
    setCurrency(null);
  }
});

test('after a currency change a skip tells nothing about somebody else\'s hidden entry (#4017)', async () => {
  setMode('personal');
  try {
    for (const visibility of ['private', 'shared_amount', 'shared']) {
      db.exec('DELETE FROM budget_entries');
      setCurrency('EUR');
      actor = A;
      await send({ rows: [unnamed('EUR')] });
      db.prepare('UPDATE budget_entries SET visibility = ?').run(visibility);
      setCurrency('CHF');
      actor = B;
      const { data } = (await send({ rows: [unnamed('CHF')] })).body;
      assert.deepEqual([data.imported, data.skipped.length], visibility === 'shared' ? [0, 1] : [1, 0], visibility);
    }
  } finally {
    setCurrency(null);
  }
});

test('a row that names its currency is not used up by one of another currency (#4017)', async () => {
  try {
    setCurrency('EUR');
    await send({ rows: [unnamed('EUR')] });
    setCurrency('CHF');
    const { data } = (await send({ rows: [{ ...unnamed('CHF', 2), names_currency: true }, unnamed('CHF', 3)] })).body;
    assert.deepEqual([data.imported, data.skipped.map((/** @type {any} */ s) => s.line)], [1, [3]]);
    // One is stored under each now: the row without a currency leaves the exact one to the row that needs it.
    const again = (await send({ rows: [unnamed('CHF', 2), { ...unnamed('CHF', 3), names_currency: true }] })).body.data;
    assert.deepEqual([again.imported, again.skipped.length], [0, 2]);
  } finally {
    setCurrency(null);
  }
});

test('an entry booked in the currency of its account is not taken for one of the household (#4017)', async () => {
  const euros = db.prepare("INSERT INTO budget_accounts (name, type, currency, created_by) VALUES ('euros', 'checking', 'EUR', ?)").run(A).lastInsertRowid;
  try {
    await send({ account_id: euros, rows: [unnamed('EUR')] });
    setCurrency('CHF');
    assert.equal((await send({ rows: [unnamed('CHF')] })).body.data.imported, 1);
  } finally {
    setCurrency(null);
  }
});

test('a row that cannot be written is reported, the others are written', async () => {
  const res = await send({ rows: [
    row(), row({ line: 3, date: '2026-02-30', key: 'k2' }), row({ line: 4, category: 'Private', key: 'k3' }),
    row({ line: 5, title: '', key: 'k4' }), row({ line: 6, amount: 'x', key: 'k5' }),
  ] });
  assert.equal(res.body.data.imported, 1);
  assert.deepEqual(res.body.data.failed.map((/** @type {any} */ f) => [f.line, f.problem]), [[3, 'date'], [4, 'category'], [5, 'title'], [6, 'amount']]);
  assert.equal(entries()[0].category, '', 'nothing is assigned where no column was mapped');
});

test('one transaction: an unexpected failure writes nothing', async () => {
  db.exec(`CREATE TRIGGER t_fail BEFORE INSERT ON budget_entries WHEN NEW.title = 'boom' BEGIN SELECT RAISE(ABORT, 'boom'); END`);
  try {
    const res = await send({ rows: [row(), row({ title: 'boom', key: 'k2' })] });
    assert.equal(res.status, 500);
    assert.equal(entries().length, 0);
  } finally { db.exec('DROP TRIGGER t_fail'); }
});

test('a long key counts in full: the row is written, and only the same one is a duplicate', async () => {
  const long = 'x'.repeat(5000);
  const first = (await send({ rows: [row({ key: `${long}1` })] })).body.data;
  assert.deepEqual([first.imported, first.failed], [1, []]);
  const next = (await send({ rows: [row({ key: `${long}1` }), row({ line: 3, key: `${long}2` })] })).body.data;
  assert.deepEqual([next.imported, next.skipped.map((/** @type {any} */ s) => s.line)], [1, [2]]);
});

test('duplicates are looked for within the account of the file', async () => {
  const one = account('one');
  const two = account('two');
  assert.equal((await send({ account_id: one, rows: [row()] })).body.data.imported, 1);
  assert.equal((await send({ account_id: two, rows: [row()] })).body.data.imported, 1);
  assert.equal((await send({ account_id: one, rows: [row()] })).body.data.imported, 0);
  assert.equal((await send({ rows: [row()] })).body.data.imported, 0, 'without an account: anywhere');
  assert.deepEqual(entries().map((/** @type {any} */ e) => e.account_id), [one, two]);
});

test('the fingerprint is stored: changing an entry afterwards does not bring the row back', async () => {
  await send({ rows: [row()] });
  db.prepare("UPDATE budget_entries SET title = 'renamed', category = 'food'").run();
  assert.equal((await send({ rows: [row()] })).body.data.imported, 0);
  db.exec('DELETE FROM budget_entries');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM budget_import_fingerprints').get().n, 0);
});

test('personal mode: entries are private, somebody else\'s private ones neither count nor show', async () => {
  setMode('personal');
  const mine = account('mine');
  await send({ account_id: mine, rows: [row({ key: 'k0' })] });
  db.exec('DELETE FROM budget_entries');
  await send({ account_id: mine, rows: [row()] });
  assert.equal(entries()[0].visibility, 'private');
  actor = B;
  const other = await send({ rows: [row()] });
  assert.equal(other.body.data.imported, 1);
  assert.equal(other.body.data.skipped.length, 0);
  assert.equal(entries()[1].owner_id, B);
  const foreign = await send({ account_id: mine + 99, rows: [row({ key: 'k9' })] });
  assert.equal(foreign.status, 400);
  assert.equal(entries().length, 2);
});

test('the mapping is saved under its header and listed', async () => {
  const header_key = headerKey(['Date', 'Text', 'Amount']);
  await send({ header_key, mapping: { delimiter: ';', date: 0 }, rows: [row()] });
  await send({ header_key, mapping: { delimiter: ';', date: 1 }, rows: [row()] });
  const res = await (await fetch(`${base}/import/mappings`)).json();
  assert.deepEqual(res.data, [{ header_key, mapping: { delimiter: ';', date: 1 } }]);
  // Each person sees their own; the mapping file is how one is handed on.
  actor = B;
  assert.deepEqual((await (await fetch(`${base}/import/mappings`)).json()).data, []);
  await send({ header_key, mapping: { delimiter: ',' }, rows: [row({ key: 'k2' })] });
  actor = A;
  assert.deepEqual((await (await fetch(`${base}/import/mappings`)).json()).data[0].mapping, { delimiter: ';', date: 1 });
});

test('a key that is no header row is not saved: the dialog of everyone reading it would fail', async () => {
  for (const header_key of ['abc', '{}', '[]', '[1]', '["","",""]']) await send({ header_key, mapping: { delimiter: ';' }, rows: [row()] });
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM budget_import_mappings').get().n, 0);
});

test('values of the wrong type cost their row, not the request', async () => {
  const bad = { toString: 1 };
  const res = await send({ rows: [
    row({ title: bad }), row({ line: 3, category: bad, key: 'k2' }),
    row({ line: 4, category: 'food', subcategory: bad, key: 'k3' }), row({ line: 5, key: 'k4' }),
  ] });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.data.failed.map((/** @type {any} */ f) => [f.line, f.problem]), [[2, 'title'], [3, 'category'], [4, 'category']]);
  assert.equal(res.body.data.imported, 1);
});

test('a category that is no text is unknown, whatever its truth value (#3990)', async () => {
  const res = await send({ rows: [false, 0, null, undefined, ''].map((category, i) => row({ line: i + 2, key: `k${i}`, category })) });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.data.failed.map((/** @type {any} */ f) => [f.line, f.problem]), [[2, 'category'], [3, 'category']]);
  assert.deepEqual(entries().map((/** @type {any} */ e) => e.category), ['', '', '']);
});

test('row count is limited, and writing needs budget write access', async () => {
  const res = await send({ rows: Array.from({ length: 3001 }, (_, i) => row({ key: `k${i}` })) });
  assert.equal(res.status, 400);
  assert.equal(entries().length, 0);
  assert.deepEqual(tokenAccessRequirement('/budget/import', 'POST'), { moduleKey: 'budget', access: 'write' });
});

test('a row imported without an account is not added again when the file is then given one', async () => {
  const giro = account('giro');
  assert.equal((await send({ rows: [row()] })).body.data.imported, 1);
  assert.equal((await send({ account_id: giro, rows: [row()] })).body.data.imported, 0);
  assert.equal(entries().length, 1);
});

test('a skip does not tell what somebody else\'s amount-only entry is for', async () => {
  setMode('personal');
  await send({ rows: [row()] });
  db.prepare("UPDATE budget_entries SET visibility = 'shared_amount'").run();
  actor = B;
  const guess = await send({ rows: [row()] });
  assert.deepEqual([guess.body.data.imported, guess.body.data.skipped.length], [1, 0]);
});
