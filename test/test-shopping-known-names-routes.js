/**
 * Test: remembered shopping names over the real routes (#2806)
 * Purpose: every write path reaches shopping_known_names.
 * Run: npm run test:shopping-known-names-routes
 */

process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret';
process.env.DB_PATH = ':memory:';

import test from 'node:test';
import assert from 'node:assert/strict';
import { createShoppingDocumentsApp } from './shopping-documents-app.js';
import { BODY_LIMIT } from '../server/utils/upload-limit.js';

const dbmod = await import('../server/db.js');
const db = dbmod.get();

const U = db.prepare(`INSERT INTO users (username, display_name, password_hash, role) VALUES ('u','U','x','member')`).run().lastInsertRowid;

let actor = { id: U, role: 'member' };
// At its real prefix with the central error handler (#2810): call() puts the prefix in front.
const app = await createShoppingDocumentsApp({
  mount: ['shopping'],
  // The body limit of server/index.js: a request with 40 000 ids must reach the route.
  jsonLimit: BODY_LIMIT,
  auth: (req, _res, next) => {
    req.authUserId = actor.id;
    req.authRole = actor.role;
    req.session = { userId: actor.id, role: actor.role };
    next();
  },
});
const server = app.listen(0, '127.0.0.1');
const baseUrl = await new Promise((r) => server.on('listening', () => r(`http://127.0.0.1:${server.address().port}`)));

/** @param {string} method @param {string} path @param {unknown} [body] */
async function call(method, path, body) {
  const res = await fetch(`${baseUrl}/api/v1/shopping${path}`, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try { json = await res.json(); } catch { /* leer */ }
  return { status: res.status, body: json };
}

async function newList(name = 'Liste') {
  const r = await call('POST', '/', { name });
  return r.body.data.id;
}

// --------------------------------------------------------------------------
// Remembered names (#2806): every write path reaches shopping_known_names
// --------------------------------------------------------------------------
const known = (/** @type {string} */ key) => {
  const row = db.prepare('SELECT name, category, quantity, use_count, last_used_at FROM shopping_known_names WHERE name_key = ?').get(key);
  return row && { ...row };
};
const age = (/** @type {string} */ key) => db.prepare("UPDATE shopping_known_names SET last_used_at = '2000-01-01T00:00:00Z' WHERE name_key = ?").run(key);
/** A category that exists whatever the earlier tests renamed or deleted. */
const someCategory = async () => (await call('GET', '/categories')).body.data[0].name;
const values = (/** @type {string} */ key) => {
  const row = known(key);
  return row && [row.name, row.category, row.quantity, row.use_count];
};

test('known names: adding counts one row per name; a value not sent stays, null clears', async () => {
  const list = await newList('Known add');
  const add = (/** @type {object} */ body) => call('POST', `/${list}/items`, body);
  const category = await someCategory();
  assert.equal((await add({ name: 'Äpfel', category, quantity: '1 l' })).status, 201);
  age('äpfel');
  await add({ name: ' äpfel ' });
  assert.deepEqual(values('äpfel'), ['äpfel', category, '1 l', 2]);
  assert.notEqual(known('äpfel').last_used_at, '2000-01-01T00:00:00Z');
  await add({ name: 'ÄPFEL', quantity: null });
  assert.deepEqual(values('äpfel'), ['ÄPFEL', category, null, 3]);
});

test('known names: a new name is remembered with the category its item was filed under', async () => {
  const list = await newList('Known default');
  const other = await newList('Known default elsewhere');
  const add = async (/** @type {number} */ to, /** @type {object} */ body) => (await call('POST', `/${to}/items`, body)).body.data;
  const item = await add(list, { name: 'Hafer' });
  assert.ok(item.category);
  assert.equal((await call('GET', '/suggestions?q=Hafer')).body.data[0].category, item.category);

  const own = (await call('GET', '/categories')).body.data.map((/** @type {{ name: string }} */ c) => c.name)
    .find((/** @type {string} */ name) => name !== item.category);
  await add(list, { name: 'Mehl', category: own });
  await add(other, { name: 'Mehl' });
  assert.equal(known('mehl').category, own, 'a known name keeps its own');

  const meal = db.prepare("INSERT INTO meals (date, meal_type, title, created_by) VALUES ('2031-02-01', 'lunch', 'Kisir', ?)").run(U).lastInsertRowid;
  db.prepare("INSERT INTO meal_ingredients (meal_id, name) VALUES (?, 'Bulgur')").run(meal);
  await call('POST', `/${list}/import-meal-plan`, { from: '2031-02-01', to: '2031-02-01' });
  const filed = db.prepare("SELECT category FROM shopping_items WHERE list_id = ? AND name = 'Bulgur'").get(list);
  assert.equal(known('bulgur').category, filed.category);
});

test('known names: duplicating a list is no use', async () => {
  const list = await newList('Known copy');
  await call('POST', `/${list}/items`, { name: 'Kopie' });
  assert.equal((await call('POST', `/${list}/duplicate`, { name: 'Known copy 2' })).status, 201);
  assert.equal(known('kopie').use_count, 1);
});

test('known names: an edit updates without counting a use; a new name starts at 1', async () => {
  const list = await newList('Known edit');
  const [first, second] = (await call('GET', '/categories')).body.data.map((/** @type {{ name: string }} */ c) => c.name);
  const item = (await call('POST', `/${list}/items`, { name: 'Reis', category: first, quantity: '1 kg' })).body.data;
  age('reis');
  await call('PATCH', `/items/${item.id}`, { quantity: '2 kg' });
  assert.deepEqual(known('reis'), { name: 'Reis', category: first, quantity: '2 kg', use_count: 1, last_used_at: '2000-01-01T00:00:00Z' });
  await call('PATCH', `/items/${item.id}`, { category: second });
  assert.deepEqual(values('reis'), ['Reis', second, '2 kg', 1]);
  await call('PATCH', `/items/${item.id}`, { name: 'Basmati' });
  assert.deepEqual(values('basmati'), ['Basmati', second, '2 kg', 1]);
});

test('known names: a PATCH that changes neither name, category nor amount leaves the table alone', async () => {
  const list = await newList('Known untouched');
  const item = (await call('POST', `/${list}/items`, { name: 'Salz' })).body.data;
  db.prepare("DELETE FROM shopping_known_names WHERE name_key = 'salz'").run();
  // The details dialog sends every field, an empty amount as "".
  await call('PATCH', `/items/${item.id}`, { name: 'Salz', category: item.category, quantity: '', notes: 'fein' });
  await call('PATCH', `/items/${item.id}`, { is_checked: 1 });
  await call('PATCH', `/items/${item.id}`, { is_checked: 0 });
  await call('PATCH', `/items/${item.id}`, { readded: true, is_checked: 0 });
  assert.equal(known('salz'), undefined);
});

test('known names: only a ticked item brought back by the quick-add counts', async () => {
  const list = await newList('Known back');
  const item = (await call('POST', `/${list}/items`, { name: 'Senf', quantity: '1' })).body.data;
  const patch = (/** @type {object} */ body) => call('PATCH', `/items/${item.id}`, body);
  await patch({ is_checked: 1 });
  await patch({ is_checked: 0 });
  assert.equal(known('senf').use_count, 1, 'unticking on the list');
  await patch({ is_checked: 1 });
  age('senf');
  await patch({ is_checked: 0, readded: true });
  assert.deepEqual(values('senf'), ['Senf', item.category, '1', 2]);
  assert.notEqual(known('senf').last_used_at, '2000-01-01T00:00:00Z');
  await patch({ is_checked: 1 });
  await patch({ is_checked: 0, readded: true, quantity: '3' });
  assert.deepEqual(values('senf'), ['Senf', item.category, '3', 3], 'one use, with the new amount');
});

test('known names: correcting a name forgets the old one only if it was used once', async () => {
  const list = await newList('Known typo');
  const add = async (/** @type {string} */ name) => (await call('POST', `/${list}/items`, { name })).body.data;
  const patch = (/** @type {{ id: number }} */ item, /** @type {object} */ body) => call('PATCH', `/items/${item.id}`, body);
  const suggested = async (/** @type {string} */ q) => (await call('GET', `/suggestions?q=${q}`)).body.data.map((/** @type {{ name: string }} */ s) => s.name);

  await patch(await add('Aroz'), { name: 'Arroz' });
  assert.deepEqual(await suggested('ar'), ['Arroz']);

  await add('Feijao');
  await patch(await add('Feijao'), { name: 'Fava' });
  assert.equal(known('feijao').use_count, 2);

  // An old date that survives shows the row was not removed and written again.
  const oil = await add('azeite');
  age('azeite');
  await patch(oil, { name: ' Azeite ' });
  await patch(oil, { quantity: '1 l' });
  await patch(oil, { category: await someCategory() });
  assert.equal(known('azeite').last_used_at, '2000-01-01T00:00:00Z');

  await add('Alho');
  await patch(await add('Alhoo'), { name: 'Alho' });
  assert.equal(known('alhoo'), undefined);
  assert.equal(known('alho').use_count, 1);

  const peas = await add('Ervilja');
  await patch(peas, { is_checked: 1 });
  await patch(peas, { is_checked: 0, readded: true, name: 'Ervilha' });
  assert.equal(known('ervilja'), undefined);
  assert.equal(known('ervilha').use_count, 1);
});

test('known names: a renamed or deleted category is followed', async () => {
  const list = await newList('Known category');
  const cat = (await call('POST', '/categories', { name: 'Kiosk' })).body.data;
  await call('POST', `/${list}/items`, { name: 'Zeitung', category: 'Kiosk' });
  await call('PUT', `/categories/${cat.id}`, { name: 'Laden' });
  assert.equal(known('zeitung').category, 'Laden');
  await call('DELETE', `/categories/${cat.id}`);
  const fallback = (await call('GET', '/categories')).body.data[0].name;
  assert.equal(known('zeitung').category, fallback);
});

test('known names: the kitchen counts only inserted rows and keeps category and amount', async () => {
  const list = await newList('Known kitchen');
  const other = await newList('Known elsewhere');
  const category = await someCategory();
  await call('POST', `/${other}/items`, { name: 'Linsen', category, quantity: '500 g' });
  const meal = (/** @type {string} */ date, /** @type {string} */ quantity) => {
    const id = db.prepare("INSERT INTO meals (date, meal_type, title, created_by) VALUES (?, 'lunch', 'Dal', ?)").run(date, U).lastInsertRowid;
    db.prepare('INSERT INTO meal_ingredients (meal_id, name, quantity) VALUES (?, ?, ?)').run(id, 'Linsen', quantity);
  };
  const transfer = async (/** @type {string} */ date) => (await call('POST', `/${list}/import-meal-plan`, { from: date, to: date })).body.data;

  meal('2031-01-01', '200 g');
  assert.equal((await transfer('2031-01-01')).added, 1);
  assert.deepEqual(values('linsen'), ['Linsen', category, '500 g', 2]);
  meal('2031-01-02', '100 g');
  assert.equal((await transfer('2031-01-02')).updated, 1);
  meal('2031-01-03', '');
  assert.equal((await transfer('2031-01-03')).skipped, 1);
  assert.equal(known('linsen').use_count, 2);
});

test.after(() => server.close());
