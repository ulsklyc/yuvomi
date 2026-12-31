/**
 * Test: a meal and the shopping list (#3968)
 * Zweck: A meal transfer reopens a ticked-off item instead of writing a second
 *        one, its undo ticks that item off again and never deletes it, and the
 *        meal says which ingredients are listed or bought.
 *        Own file: test-meals-routes.js is at the line limit of one file.
 * Run: node --test test/test-meals-shopping-reuse.js
 */

process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret';
process.env.DB_PATH = ':memory:';

import test from 'node:test';
import assert from 'node:assert/strict';
import { createContactsMealsApp } from './contacts-meals-app.js';

const dbmod = await import('../server/db.js');
const { default: shoppingRouter } = await import('../server/routes/shopping/index.ts');
const db = dbmod.get();

const U = db.prepare(`INSERT INTO users (username, display_name, password_hash, role) VALUES ('u','U','x','member')`).run().lastInsertRowid;

/** @type {{ id: any, moduleAccess?: Record<string, string>, scopes?: string[] }} */
let actor = { id: U };
const app = await createContactsMealsApp({
  mount: ['meals'],
  auth: (/** @type {any} */ req, /** @type {any} */ _res, /** @type {any} */ next) => {
    req.authUserId = actor.id;
    req.authRole = 'member';
    req.session = { userId: actor.id, role: 'member' };
    req.sessionModuleAccess = actor.moduleAccess;
    req.authScopes = actor.scopes;
    next();
  },
  after: [['/api/v1/shopping', shoppingRouter]],
});
const server = app.listen(0, '127.0.0.1');
const baseUrl = await new Promise((r) => server.on('listening', () => r(`http://127.0.0.1:${/** @type {any} */ (server.address()).port}`)));
test.after(() => server.close());

/**
 * A path below the meal plan, or one that starts with /shopping.
 * @param {string} method @param {string} path @param {unknown} [body]
 * @returns {Promise<{ status: number, body: any }>}
 */
async function call(method, path, body) {
  const prefix = path.startsWith('/shopping') ? '/api/v1' : '/api/v1/meals';
  const res = await fetch(`${baseUrl}${prefix}${path}`, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json() };
}

const createMeal = (/** @type {Record<string, unknown>} */ fields) => call('POST', '/', { date: '2027-08-02', meal_type: 'lunch', title: 'R', ...fields });
const d2List = (/** @type {string} */ name) => db.prepare('INSERT INTO shopping_lists (name, created_by) VALUES (?, ?)').run(name, U).lastInsertRowid;

// --------------------------------------------------------------------------
// #3968: a ticked-off item is reused, not written a second time
// --------------------------------------------------------------------------
const listRows = (/** @type {any} */ list) => db.prepare(
  "SELECT name, quantity, is_checked AS checked FROM shopping_items WHERE list_id = ? AND name <> '__seed__' ORDER BY id",
).all(list).map((/** @type {any} */ r) => [r.name, r.quantity, r.checked]);
const putItem = (/** @type {any} */ list, /** @type {string} */ name, /** @type {string|null} */ quantity, checked = 1) => Number(db.prepare(
  'INSERT INTO shopping_items (list_id, name, quantity, is_checked) VALUES (?, ?, ?, ?)',
).run(list, name, quantity, checked).lastInsertRowid);
const send = async (/** @type {any} */ list, /** @type {unknown[]} */ ingredients) => {
  const meal = (await createMeal({ date: '2027-08-02', title: 'R', ingredients })).body.data;
  return { meal, data: (await call('POST', `/${meal.id}/to-shopping-list`, { listId: list })).body.data };
};
const undoTransfer = (/** @type {any} */ data) => call('POST', '/shopping/items/undo-transfer', {
  ids: data.added_ids, ingredient_ids: data.ingredient_ids, updated_items: data.updated_items, reopened_items: data.reopened_items,
});
const marks = (/** @type {any} */ meal) => db.prepare('SELECT on_shopping_list FROM meal_ingredients WHERE meal_id = ? ORDER BY id')
  .all(meal.id).map((/** @type {any} */ i) => i.on_shopping_list);

test('#3968 a ticked-off item of the same name is reopened as it is, and the undo ticks it again', async () => {
  const list = d2List('3968-reopen');
  const id = putItem(list, 'Öl', '1 l');
  db.prepare("UPDATE shopping_items SET notes = 'the green bottle', category = 'Backwaren' WHERE id = ?").run(id);
  const row = () => db.prepare('SELECT name, quantity, is_checked, notes, category FROM shopping_items WHERE id = ?').get(id);
  const before = row();

  const { meal, data } = await send(list, [{ name: ' öl ', quantity: '2 EL' }]);
  assert.deepEqual(listRows(list), [['Öl', '2 EL', 0]]);
  assert.deepEqual([data.transferred, data.updated, data.skipped, data.added_ids], [1, 0, 0, []]);
  assert.deepEqual(data.reopened_items, [{ id, before: '1 l', after: '2 EL' }]);

  assert.deepEqual((await undoTransfer(data)).body.data, { removed: 0, restored: 1 });
  assert.deepEqual(row(), before, 'the household\'s own item is back as it was, not deleted');
  assert.deepEqual(marks(meal), [0]);
});

test('#3968 which item is reused: this list only, an open one first, else the newest ticked one', async () => {
  const [list, other] = [d2List('3968-which'), d2List('3968-other')];
  putItem(other, 'Ei', '6');
  putItem(list, 'Ei', '4');
  putItem(list, 'Ei', '10');
  putItem(list, 'Mehl', '1 kg', 0);
  putItem(list, 'Mehl', '5 kg');
  await send(list, [{ name: 'Ei' }, { name: 'Mehl', quantity: '1 kg' }]);
  assert.deepEqual(listRows(list), [['Ei', '4', 1], ['Ei', '10', 0], ['Mehl', '2 kg', 0], ['Mehl', '5 kg', 1]], 'without an amount the item keeps its own');
  assert.deepEqual(listRows(other), [['Ei', '6', 1]]);
});

test('#3968 the price of a bought item stays in the history; the undo hands it back to the item', async () => {
  const list = d2List('3968-price');
  const id = putItem(list, 'Kaffee', null);
  db.prepare('UPDATE shopping_items SET price_cents = 599 WHERE id = ?').run(id);
  const purchase = Number(db.prepare("INSERT INTO shopping_purchases (item_name, price_cents, shopping_item_id) VALUES ('Kaffee', 599, ?)").run(id).lastInsertRowid);
  const state = () => [
    db.prepare('SELECT price_cents FROM shopping_items WHERE id = ?').get(id).price_cents,
    db.prepare('SELECT shopping_item_id FROM shopping_purchases WHERE id = ?').get(purchase)?.shopping_item_id,
  ];

  const { data } = await send(list, [{ name: 'Kaffee', quantity: '1' }]);
  assert.deepEqual(state(), [null, null], 'the bought one is history now: ticking the item again writes a purchase of its own');
  await undoTransfer(data);
  assert.deepEqual(state(), [599, id]);
});

test('#3968 the undo leaves a reopened item alone once somebody else ticked or changed it', async () => {
  for (const [label, sql] of [['ticked', 'is_checked = 1'], ['changed', "quantity = '12'"]]) {
    const list = d2List(`3968-race-${label}`);
    const id = putItem(list, 'Ei', '6');
    const { meal, data } = await send(list, [{ name: 'Ei', quantity: '4' }]);
    db.prepare(`UPDATE shopping_items SET ${sql} WHERE id = ?`).run(id);
    const after = listRows(list);
    assert.deepEqual((await undoTransfer(data)).body.data, { removed: 0, restored: 0 }, label);
    assert.deepEqual(listRows(list), after);
    assert.deepEqual(marks(meal), [1], 'still on the list, so not offered a second time');
  }
});

test('#3968 an amount joined over several ingredients can be undone on a reopened item', async () => {
  const list = d2List('3968-long');
  putItem(list, 'Salz', null);
  const long = ['a', 'b'].map((c) => ({ name: 'Salz', quantity: c.repeat(90) }));
  const { data } = await send(list, long);
  assert.equal((await undoTransfer(data)).status, 200);
  assert.deepEqual(listRows(list), [['Salz', null, 1]]);
});

test('#3968 "From the meal plan" reuses a ticked item and counts it as added', async () => {
  const list = d2List('3968-import');
  const id = putItem(list, 'Reis', '1 kg');
  await createMeal({ date: '2031-03-03', title: 'R', ingredients: [{ name: 'Reis', quantity: '500 g' }] });
  const { data } = (await call('POST', `/shopping/${list}/import-meal-plan`, { from: '2031-03-03', to: '2031-03-03' })).body;
  assert.deepEqual(listRows(list), [['Reis', '500 g', 0]]);
  assert.deepEqual([data.added, data.reopened_items], [1, [{ id, before: '1 kg', after: '500 g' }]]);
});

test('#3968 reopening and undoing a mirrored item is queued for the CalDAV server', async () => {
  const account = db.prepare("INSERT INTO caldav_accounts (name, caldav_url, username, password) VALUES ('c', 'https://dav.invalid/3968', 'u', 'p')").run().lastInsertRowid;
  const list = d2List('3968-caldav');
  const id = putItem(list, 'Milch', null);
  db.prepare("UPDATE shopping_items SET external_source = 'caldav', external_account_id = ?, external_uid = 'uid-3968' WHERE id = ?").run(account, id);
  const dirty = () => db.prepare('SELECT outbound_dirty FROM shopping_items WHERE id = ?').get(id).outbound_dirty;

  const { data } = await send(list, [{ name: 'Milch' }]);
  assert.equal(dirty(), 1, 'or the next sync ticks it off again');
  db.prepare('UPDATE shopping_items SET outbound_dirty = 0 WHERE id = ?').run(id);
  await undoTransfer(data);
  assert.equal(dirty(), 1);
  // The accounts would otherwise be pushed to for the rest of the file.
  db.prepare('DELETE FROM caldav_accounts WHERE id = ?').run(account);
});

test('#3968 the week says which ingredients are on a list and which of the sent ones are bought', async () => {
  // Names of their own: a state is read across every list of the household.
  const [list, other] = [d2List('3968-state'), d2List('3968-state-other')];
  const meal = (await createMeal({
    date: '2031-05-05', title: 'State', ingredients: [{ name: 'Quitte' }, { name: ' dill ' }, { name: 'Safran' }, { name: 'Kurkuma' }],
  })).body.data;
  const states = async () => (await call('GET', '/?week=2031-05-05')).body.data[0].ingredients.map((/** @type {any} */ i) => i.shopping_state ?? null);
  putItem(other, 'DILL', null, 0);
  putItem(other, 'Safran', null, 1);
  assert.deepEqual(await states(), [null, 'open', null, null], 'open on any list; a tick from before says nothing about a meal not sent yet');

  await call('POST', `/${meal.id}/to-shopping-list`, { listId: list });
  assert.deepEqual(await states(), ['open', 'open', 'open', 'open']);
  db.prepare("UPDATE shopping_items SET is_checked = 1 WHERE list_id = ? AND name IN ('Quitte', 'dill')").run(list);
  db.prepare("DELETE FROM shopping_items WHERE list_id = ? AND name = 'Kurkuma'").run(list);
  assert.deepEqual(await states(), ['bought', 'open', 'open', null], 'another open one wins over the ticked one; a deleted one says nothing');
});

test('#3968 without access to the shopping list a meal says nothing about it', async () => {
  const list = d2List('3968-hidden');
  putItem(list, 'Estragon', null, 0);
  await createMeal({ date: '2031-05-12', title: 'Hidden', ingredients: [{ name: 'Estragon' }] });
  const ingredient = async () => (await call('GET', '/?week=2031-05-12')).body.data[0].ingredients[0];
  const plain = actor;
  try {
    const denied = [['member', { moduleAccess: { shopping: 'none' } }], ['token', { scopes: ['meals:read'] }]];
    for (const [label, access] of /** @type {[string, Partial<typeof actor>][]} */ (denied)) {
      actor = { ...plain, ...access };
      assert.ok(!('shopping_state' in await ingredient()), label);
    }
    for (const access of [{ moduleAccess: { shopping: 'read' } }, { scopes: ['meals:read', 'shopping:read'] }]) {
      actor = { ...plain, ...access };
      assert.equal((await ingredient()).shopping_state, 'open');
    }
  } finally {
    actor = plain;
  }
});
