/**
 * Test: the purchase date of a pantry batch (#2883)
 * Zweck: Over the real pantry and shopping routers: the optional `purchased_on`
 *        on create, replace and patch, the household's today and midnight, the
 *        date a take-over from a shopping list stamps and its undo, and that
 *        using, editing and merging a product keep each batch's own date.
 * Run: npm run test:pantry-purchase-date
 */

process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret';
process.env.DB_PATH = ':memory:';

import test from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error express 5 ships no type declarations (TS7016)
import express from 'express';

const dbmod = await import('../server/db.js');
const { default: pantryRouter } = await import('../server/routes/pantry.js');
const { default: shoppingRouter } = await import('../server/routes/shopping/index.ts');
const { defaultEmptyBody } = await import('../server/middleware/empty-body.js');
const { createErrorHandler } = await import('../server/middleware/error-handler.js');
const db = dbmod.get();

const USER = db.prepare(`
  INSERT INTO users (username, display_name, password_hash, role)
  VALUES ('owner', 'Owner', 'x', 'member')
`).run().lastInsertRowid;

const app = express();
app.use(express.json());
app.use(defaultEmptyBody);
app.use((/** @type {any} */ req, /** @type {any} */ _res, /** @type {() => void} */ next) => {
  req.authUserId = USER;
  req.authRole = 'member';
  req.session = { userId: USER, role: 'member' };
  // At their real prefix: validateRequest() reads the operation from the mount (#2810).
  req.url = `/api/v1${req.url}`;
  next();
});
app.use('/api/v1/pantry', pantryRouter);
app.use('/api/v1/shopping', shoppingRouter);
app.use(createErrorHandler({ warn: () => {}, error: () => {} }));
const server = app.listen(0, '127.0.0.1');
const baseUrl = await new Promise((r) => server.on('listening', () => r(`http://127.0.0.1:${/** @type {any} */ (server.address()).port}`)));
test.after(() => server.close());

/** @param {string} method @param {string} path @param {unknown} [body] */
async function call(method, path, body) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try { json = await res.json(); } catch { /* 204/empty */ }
  return { status: res.status, body: /** @type {any} */ (json) };
}

const itemRow = (/** @type {number} */ id) => /** @type {any} */ (db.prepare('SELECT * FROM pantry_items WHERE id = ?').get(id));

function freshStock() {
  db.prepare('DELETE FROM pantry_items').run();
  db.prepare('DELETE FROM pantry_products').run();
}

const { todayKey } = await import('../server/utils/timezone.js');
const { addLocalDays } = await import('../public/shared/date.ts');

/** @param {string} zone */
function setHouseholdZone(zone) {
  db.prepare("INSERT OR REPLACE INTO sync_config (key, value) VALUES ('household_timezone', ?)").run(zone);
}

/** A checked shopping item of its own list, ticked off at `checkedAt`. @param {string} name @param {string} [checkedAt] */
async function ticked(name, checkedAt = new Date().toISOString().slice(0, 19) + 'Z') {
  const list = await call('POST', '/shopping', { name: `Trip ${name} ${checkedAt}` });
  const listId = list.body.data.id;
  const id = db.prepare('INSERT INTO shopping_items (list_id, name, is_checked) VALUES (?, ?, 1)')
    .run(listId, name).lastInsertRowid;
  // The updated_at trigger would overwrite the tick time, so it steps aside.
  const { sql } = db.prepare("SELECT sql FROM sqlite_master WHERE name = 'trg_shopping_items_updated_at'").get();
  db.exec('DROP TRIGGER trg_shopping_items_updated_at');
  db.prepare('UPDATE shopping_items SET updated_at = ? WHERE id = ?').run(checkedAt, id);
  db.exec(sql);
  return { listId, id: Number(id) };
}

/** @param {string} name @param {{ quantity?: number, checkedAt?: string, target?: number }} [opts] */
async function bookIn(name, { quantity = 1, checkedAt, target } = {}) {
  const t = await ticked(name, checkedAt);
  const res = await call('POST', '/pantry/import-shopping', { list_id: t.listId, items: [{ shopping_item_id: t.id, quantity, target_item_id: target }] });
  assert.equal(res.status, 200);
  return res.body.data.changes;
}

test('#2883 POST: the purchase date is optional, checked as a calendar day, and never invented', async () => {
  const none = await call('POST', '/pantry', { name: 'Undated' });
  assert.equal(none.body.data.purchased_on, null);
  const dated = await call('POST', '/pantry', { name: 'Dated', purchased_on: '2026-01-05' });
  assert.equal(dated.status, 201);
  assert.equal(dated.body.data.purchased_on, '2026-01-05');
  assert.equal((await call('POST', '/pantry', { name: 'Blank', purchased_on: '' })).body.data.purchased_on, null);
  for (const bad of ['2026-02-30', '05.01.2026', 20260105, true]) {
    assert.equal((await call('POST', '/pantry', { name: 'Bad', purchased_on: bad })).status, 400, String(bad));
  }
});

test('#2883: a date after the household\'s today is refused, on every write', async () => {
  const item = (await call('POST', '/pantry', { name: 'Future' })).body.data;
  for (const zone of ['Etc/GMT+12', 'Pacific/Kiritimati']) {
    setHouseholdZone(zone);
    const today = todayKey(db);
    const tomorrow = addLocalDays(today, 1);
    assert.equal((await call('POST', '/pantry', { name: 'Today', purchased_on: today })).status, 201, zone);
    assert.equal((await call('POST', '/pantry', { name: 'Tomorrow', purchased_on: tomorrow })).status, 400, zone);
    assert.equal((await call('PUT', `/pantry/${item.id}`, { name: 'Future', purchased_on: tomorrow })).status, 400, zone);
    assert.equal((await call('PATCH', `/pantry/${item.id}`, { purchased_on: tomorrow })).status, 400, zone);
  }
  // A date already stored may be sent back unchanged (the household moved west).
  db.prepare("UPDATE pantry_items SET purchased_on = '2999-01-01' WHERE id = ?").run(item.id);
  const kept = await call('PUT', `/pantry/${item.id}`, { name: 'Renamed', purchased_on: '2999-01-01' });
  assert.equal(kept.status, 200);
  setHouseholdZone('UTC');
});

test('#2883: a write without the field keeps the date, null clears it', async () => {
  const loc = (await call('GET', '/pantry/locations')).body.data[0].id;
  const item = (await call('POST', '/pantry', { name: 'Tofu', purchased_on: '2026-01-05' })).body.data;
  const put = await call('PUT', `/pantry/${item.id}`, { name: 'Tofu', quantity: 2 });
  assert.equal(put.body.data.purchased_on, '2026-01-05', 'an older client\'s PUT');
  const moved = await call('PATCH', `/pantry/${item.id}`, { location_id: loc });
  assert.equal(moved.body.data.purchased_on, '2026-01-05', 'a move');
  const set = await call('PATCH', `/pantry/${item.id}`, { purchased_on: '2026-01-04' });
  assert.equal(set.body.data.purchased_on, '2026-01-04');
  const cleared = await call('PUT', `/pantry/${item.id}`, { name: 'Tofu', purchased_on: null });
  assert.equal(cleared.body.data.purchased_on, null);
});

test('#2883 import-shopping: a new batch gets the household day the item was ticked off', async () => {
  db.prepare('DELETE FROM pantry_items').run();
  setHouseholdZone('Pacific/Kiritimati');
  await bookIn('Spinat', { checkedAt: '2026-01-05T12:00:00Z' });
  assert.equal(db.prepare("SELECT purchased_on FROM pantry_items WHERE name = 'Spinat'").get().purchased_on, '2026-01-06');
  setHouseholdZone('UTC');
});

test('#2883 import-shopping: topping up stock keeps the older date and never dates old undated stock', async () => {
  db.prepare('DELETE FROM pantry_items').run();
  const old = (await call('POST', '/pantry', { name: 'Hack', purchased_on: '2026-01-05' })).body.data;
  const undated = (await call('POST', '/pantry', { name: 'Reis' })).body.data;
  const newer = (await call('POST', '/pantry', { name: 'Lauch', purchased_on: '2026-01-20' })).body.data;
  await bookIn('Hack');
  await bookIn('Reis');
  await bookIn('Lauch', { checkedAt: '2026-01-10T12:00:00Z' });
  assert.equal(itemRow(old.id).quantity, 2);
  assert.equal(itemRow(old.id).purchased_on, '2026-01-05');
  assert.equal(itemRow(undated.id).purchased_on, null);
  assert.equal(itemRow(newer.id).purchased_on, '2026-01-10');
});

test('#2883 import-shopping: a used-up batch takes the new date, and undo brings the old one back', async () => {
  db.prepare('DELETE FROM pantry_items').run();
  const dated = (await call('POST', '/pantry', { name: 'Milch', quantity: 0, purchased_on: '2026-01-05' })).body.data;
  const undated = (await call('POST', '/pantry', { name: 'Brot', quantity: 0 })).body.data;
  const milk = await bookIn('Milch');
  const bread = await bookIn('Brot');
  assert.equal(itemRow(dated.id).purchased_on, todayKey(db));
  assert.equal(itemRow(undated.id).purchased_on, todayKey(db));
  const undo = await call('POST', '/pantry/import-shopping/undo', { changes: [...milk, ...bread] });
  assert.equal(undo.status, 200);
  assert.equal(itemRow(dated.id).purchased_on, '2026-01-05');
  assert.equal(itemRow(undated.id).purchased_on, null);
});

test('#2883 import-shopping: a chosen row (#1630) follows the same rule, and undo restores it', async () => {
  db.prepare('DELETE FROM pantry_items').run();
  const older = (await call('POST', '/pantry', { name: 'Hack', purchased_on: '2026-01-05' })).body.data;
  const newer = (await call('POST', '/pantry', { name: 'Lauch', purchased_on: '2026-01-20' })).body.data;
  const empty = (await call('POST', '/pantry', { name: 'Milch', quantity: 0, purchased_on: '2026-01-05' })).body.data;
  const checkedAt = '2026-01-10T12:00:00Z';
  const changes = [
    ...await bookIn('Bio-Hack', { checkedAt, target: older.id }),
    ...await bookIn('Porree', { checkedAt, target: newer.id }),
    ...await bookIn('H-Milch', { checkedAt, target: empty.id }),
  ];
  const days = () => [older, newer, empty].map((row) => itemRow(row.id).purchased_on);
  assert.deepEqual(days(), ['2026-01-05', '2026-01-10', '2026-01-10']);
  await call('POST', '/pantry/import-shopping/undo', { changes });
  assert.deepEqual(days(), ['2026-01-05', '2026-01-20', '2026-01-05']);
});

test('#2883 import-shopping undo: a date someone set in between stays', async () => {
  db.prepare('DELETE FROM pantry_items').run();
  const item = (await call('POST', '/pantry', { name: 'Quark', quantity: 0 })).body.data;
  const changes = await bookIn('Quark');
  await call('PATCH', `/pantry/${item.id}`, { purchased_on: '2026-01-02' });
  await call('POST', '/pantry/import-shopping/undo', { changes });
  assert.equal(itemRow(item.id).purchased_on, '2026-01-02');
});

test('#2883 import-shopping undo: an invalid purchased_previous does not wipe the date', async () => {
  db.prepare('DELETE FROM pantry_items').run();
  const item = (await call('POST', '/pantry', { name: 'Joghurt', quantity: 0 })).body.data;
  const changes = await bookIn('Joghurt');
  const stamped = itemRow(item.id).purchased_on;
  await call('POST', '/pantry/import-shopping/undo', {
    changes: changes.map((/** @type {any} */ c) => ({ ...c, purchased_previous: 'not-a-date' })),
  });
  assert.equal(itemRow(item.id).purchased_on, stamped);
});

test('#2883 import-shopping undo: two rows into one empty batch give it its old date back', async () => {
  db.prepare('DELETE FROM pantry_items').run();
  const item = (await call('POST', '/pantry', { name: 'Feta', quantity: 0, purchased_on: '2026-01-02' })).body.data;
  const first = await ticked('Feta', '2026-01-20T12:00:00Z');
  const second = db.prepare('INSERT INTO shopping_items (list_id, name, is_checked) VALUES (?, ?, 1)').run(first.listId, 'Feta').lastInsertRowid;
  // Ticked off earlier than the first row, so the second one moves the date again.
  const { sql } = db.prepare("SELECT sql FROM sqlite_master WHERE name = 'trg_shopping_items_updated_at'").get();
  db.exec('DROP TRIGGER trg_shopping_items_updated_at');
  db.prepare("UPDATE shopping_items SET updated_at = '2026-01-10T12:00:00Z' WHERE id = ?").run(second);
  db.exec(sql);
  const res = await call('POST', '/pantry/import-shopping', { list_id: first.listId, items: [
    { shopping_item_id: first.id, quantity: 1 }, { shopping_item_id: Number(second), quantity: 1 },
  ] });
  assert.equal(itemRow(item.id).purchased_on, '2026-01-10');
  await call('POST', '/pantry/import-shopping/undo', { changes: res.body.data.changes });
  assert.equal(itemRow(item.id).purchased_on, '2026-01-02');
});

test('#4062 import-shopping undo: stock from a second take-over keeps the date from jumping forward', async () => {
  db.prepare('DELETE FROM pantry_items').run();
  const item = (await call('POST', '/pantry', { name: 'Hack', purchased_on: '2026-01-20' })).body.data;
  const first = await bookIn('Hack', { checkedAt: '2026-01-10T12:00:00Z' });
  await bookIn('Hack', { checkedAt: '2026-01-15T12:00:00Z' });
  await call('POST', '/pantry/import-shopping/undo', { changes: first });
  assert.equal(itemRow(item.id).purchased_on, '2026-01-10', 'the stock of the 15th is still in it, so the 20th would be too fresh');
  assert.equal(itemRow(item.id).quantity, 2, 'only the amount of the first one is gone');
});

test('#4062 import-shopping undo: an older day comes back even after the batch was written to', async () => {
  db.prepare('DELETE FROM pantry_items').run();
  const item = (await call('POST', '/pantry', { name: 'Brie', quantity: 1, purchased_on: '2026-01-02' })).body.data;
  await call('POST', `/pantry/${item.id}/take`, { amount: 1 });
  const changes = await bookIn('Brie');
  assert.notEqual(itemRow(item.id).purchased_on, '2026-01-02', 'precondition: the empty batch took the new day');
  await call('POST', `/pantry/${item.id}/take/undo`, { amount: 1 });
  await call('POST', '/pantry/import-shopping/undo', { changes });
  assert.equal(itemRow(item.id).quantity, 1);
  assert.equal(itemRow(item.id).purchased_on, '2026-01-02', 'what is left is the old piece');
});

test('#4062 import-shopping undo: changes without a version, from an older client, go back as before', async () => {
  db.prepare('DELETE FROM pantry_items').run();
  const item = (await call('POST', '/pantry', { name: 'Lachs', purchased_on: '2026-01-20' })).body.data;
  const changes = await bookIn('Lachs', { checkedAt: '2026-01-10T12:00:00Z' });
  await call('POST', '/pantry/import-shopping/undo', { changes: changes.map((/** @type {any} */ { version: _version, ...rest }) => rest) });
  assert.equal(itemRow(item.id).purchased_on, '2026-01-20');
});

test('#2883 import-shopping: the day turns at the household midnight', async () => {
  db.prepare('DELETE FROM pantry_items').run();
  setHouseholdZone('Europe/Berlin');
  await bookIn('Before', { checkedAt: '2026-01-05T22:59:59Z' });
  await bookIn('After', { checkedAt: '2026-01-05T23:00:00Z' });
  const day = (/** @type {string} */ name) => db.prepare('SELECT purchased_on FROM pantry_items WHERE name = ?').get(name).purchased_on;
  assert.equal(day('Before'), '2026-01-05');
  assert.equal(day('After'), '2026-01-06');
  setHouseholdZone('UTC');
});

test('#2883: using, editing and merging a product leave each batch its own date', async () => {
  freshStock();
  const a = (await call('POST', '/pantry', { name: 'Kefir', quantity: 2, unit: 'l', purchased_on: '2026-01-05' })).body.data;
  const b = (await call('POST', '/pantry', { name: 'Ayran', quantity: 1, unit: 'l', purchased_on: '2026-01-09' })).body.data;
  const dates = () => [itemRow(a.id).purchased_on, itemRow(b.id).purchased_on];
  await call('POST', `/pantry/${a.id}/take`, { amount: 2 });
  await call('PATCH', `/pantry/${a.id}`, { quantity: 1 });
  await call('POST', `/pantry/${a.id}/take/undo`, { amount: 2 });
  await call('PATCH', `/pantry/products/${a.product_id}`, { name: 'Kefir mild' });
  const merged = await call('POST', `/pantry/products/${b.product_id}/merge`, { into: a.product_id });
  assert.equal(merged.status, 200);
  assert.deepEqual(dates(), ['2026-01-05', '2026-01-09']);
});
