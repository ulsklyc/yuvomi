/**
 * Test: the chosen stock row of a take-over from Shopping (#1630)
 * Purpose: `target_item_id` and `create_new` of POST /pantry/import-shopping over the real
 *          routers: the row that was named gets the amount, nothing is converted, a refusal
 *          writes nothing. The matching without a target stays in test-pantry-routes.js.
 * Run: npm run test:pantry-import-target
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
app.use(express.json({ limit: '10mb' }));
app.use(defaultEmptyBody);
app.use((/** @type {any} */ req, /** @type {any} */ _res, /** @type {() => void} */ next) => {
  req.authUserId = USER;
  req.authRole = 'member';
  req.session = { userId: USER, role: 'member' };
  next();
});
// At their real prefix: validateRequest() reads the operation from the mount (#2810).
app.use((/** @type {any} */ req, /** @type {any} */ _res, /** @type {() => void} */ next) => { if (/^\/(pantry|shopping)(\/|\?|$)/.test(req.url)) req.url = `/api/v1${req.url}`; next(); });
app.use('/api/v1/pantry', pantryRouter);
app.use('/api/v1/shopping', shoppingRouter);
app.use(createErrorHandler({ warn: () => {}, error: () => {} }));
const server = app.listen(0, '127.0.0.1');
const baseUrl = await new Promise((r) => server.on('listening', () => r(`http://127.0.0.1:${server.address().port}`)));
test.after(() => server.close());

/** @param {string} method @param {string} path @param {any} [body] */
async function call(method, path, body) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try { json = await res.json(); } catch { /* 204/leer */ }
  return { status: res.status, body: json };
}

const itemRow = (/** @type {any} */ id) => db.prepare('SELECT * FROM pantry_items WHERE id = ?').get(id);

async function checkedOn(/** @type {any} */ listId, /** @type {string} */ name) {
  const item = await call('POST', `/shopping/${listId}/items`, { name });
  await call('PATCH', `/shopping/items/${item.body.data.id}`, { is_checked: 1 });
  return item.body.data.id;
}
const fridgeId = () => db.prepare("SELECT id FROM pantry_locations WHERE name = 'Kühlschrank'").get().id;
const shelfId = () => db.prepare("SELECT id FROM pantry_locations WHERE name = 'Vorratsschrank'").get().id;

test('#1630 import-shopping: target_item_id bucht direkt in eine anders benannte Zeile (auch anderer Ort/MHD)', async () => {
  db.prepare('DELETE FROM pantry_items').run();
  const target = await call('POST', '/pantry', {
    name: 'Bio Vollmilch 3,5%',
    quantity: 1,
    unit: 'l',
    location_id: fridgeId(),
  });
  const targetId = target.body.data.id;
  const list = (await call('POST', '/shopping', { name: 'TargetRow' })).body.data.id;
  const shopItemId = await checkedOn(list, 'Milch');

  const r = await call('POST', '/pantry/import-shopping', {
    list_id: list,
    items: [{
      shopping_item_id: shopItemId,
      quantity: 2,
      unit: 'l',
      target_item_id: targetId,
      location_id: shelfId(),
      expires_on: '2027-10-01',
    }],
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.added, 0);
  assert.equal(r.body.data.merged, 1);
  assert.deepEqual(r.body.data.changes, [
    { pantry_item_id: targetId, kind: 'merged', quantity_added: 2, expires_set: true },
  ]);
  const updated = itemRow(targetId);
  assert.equal(updated.name, 'Bio Vollmilch 3,5%');
  assert.equal(updated.quantity, 3);
  assert.equal(updated.unit, 'l');
  assert.equal(updated.location_id, fridgeId(), 'target row keeps its own location');
  assert.equal(updated.expires_on, '2027-10-01');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM shopping_items WHERE id = ?').get(shopItemId).n, 1,
    'pantry route must not touch shopping items');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM pantry_items').get().n, 1);

  const undo = await call('POST', '/pantry/import-shopping/undo', { changes: r.body.data.changes });
  assert.equal(undo.status, 200);
  assert.equal(itemRow(targetId).quantity, 1);
  assert.equal(itemRow(targetId).expires_on, null);
});

test('#1630 import-shopping: target_item_id weist abweichende Einheit mit 400 ab (keine Umrechnung)', async () => {
  db.prepare('DELETE FROM pantry_items').run();
  const flour = await call('POST', '/pantry', { name: 'Mehl Type 405', quantity: 1, unit: 'kg', location_id: shelfId() });
  const milk = await call('POST', '/pantry', { name: 'Hafermilch', quantity: 1, unit: 'l', location_id: fridgeId() });
  const list = (await call('POST', '/shopping', { name: 'Mismatch' })).body.data.id;
  const goodItem = await checkedOn(list, 'Mehl');
  const badItem = await checkedOn(list, 'Hafermilch');

  // Even convertible units (ml vs l, g vs kg) MUST be rejected with 400 when target_item_id is used.
  const r = await call('POST', '/pantry/import-shopping', {
    list_id: list,
    items: [
      { shopping_item_id: goodItem, quantity: 1, unit: 'kg', target_item_id: flour.body.data.id },
      { shopping_item_id: badItem, quantity: 500, unit: 'ml', target_item_id: milk.body.data.id },
    ],
  });
  assert.equal(r.status, 400);
  assert.equal(r.body.reason, 'pantry_unit_mismatch');
  assert.equal(itemRow(flour.body.data.id).quantity, 1, 'no partial write when a later row mismatches');
  assert.equal(itemRow(milk.body.data.id).quantity, 1, 'no arithmetic or conversion on target row');

  // Non-convertible unit mismatch also returns 400.
  const r2 = await call('POST', '/pantry/import-shopping', {
    list_id: list,
    items: [{ shopping_item_id: goodItem, quantity: 2, unit: 'pcs', target_item_id: flour.body.data.id }],
  });
  assert.equal(r2.status, 400);
  assert.equal(r2.body.reason, 'pantry_unit_mismatch');
});

test('#1630 import-shopping: unbekannte target_item_id → 400, create_new erzwingt neue Zeile, Kombination → 400', async () => {
  db.prepare('DELETE FROM pantry_items').run();
  const existing = await call('POST', '/pantry', { name: 'Zucker', quantity: 1, unit: 'kg', location_id: shelfId() });
  const list = (await call('POST', '/shopping', { name: 'CreateNew' })).body.data.id;
  const shopItem = await checkedOn(list, 'Zucker');

  const missing = await call('POST', '/pantry/import-shopping', {
    list_id: list,
    items: [{ shopping_item_id: shopItem, quantity: 1, unit: 'kg', target_item_id: 999999 }],
  });
  assert.equal(missing.status, 400);
  assert.equal(missing.body.reason, 'pantry_target_not_found');

  const conflict = await call('POST', '/pantry/import-shopping', {
    list_id: list,
    items: [{ shopping_item_id: shopItem, quantity: 1, unit: 'kg', target_item_id: existing.body.data.id, create_new: true }],
  });
  assert.equal(conflict.status, 400);
  assert.equal(conflict.body.reason, 'pantry_target_conflict');

  const created = await call('POST', '/pantry/import-shopping', {
    list_id: list,
    items: [{ shopping_item_id: shopItem, quantity: 1, unit: 'kg', location_id: shelfId(), create_new: true }],
  });
  assert.equal(created.status, 200);
  assert.equal(created.body.data.added, 1);
  assert.equal(created.body.data.merged, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM pantry_items').get().n, 2, 'create_new creates a separate row');
  assert.equal(itemRow(existing.body.data.id).quantity, 1, 'existing row untouched');
});
